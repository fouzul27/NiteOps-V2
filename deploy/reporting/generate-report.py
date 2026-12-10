#!/usr/bin/env python3
"""
Partum Solutions - Remote Work & UltraViewer Activity Compliance Reporter
Option B: Automated Prometheus Telemetry Extraction and Executive Report Generator.

This script queries the Prometheus API, computes fleet-wide statistics for all
monitored workstations (up to 33+ endpoints), and generates:
  1. A structured CSV file (for Microsoft Excel analysis and archiving)
  2. A self-contained, executive HTML report (with color-coded risk flags)

Zero external dependencies required (uses standard Python libraries).
"""

import os
import sys
import json
import csv
import argparse
import urllib.request
import urllib.parse
from datetime import datetime, timezone, timedelta

def query_prometheus(base_url, promql):
    """Execute an instant PromQL query against the Prometheus HTTP API."""
    url = f"{base_url.rstrip('/')}/api/v1/query?{urllib.parse.urlencode({'query': promql})}"
    try:
        req = urllib.request.Request(url, headers={'User-Agent': 'PartumSolutions-Reporter/1.0'})
        with urllib.request.urlopen(req, timeout=15) as response:
            if response.status == 200:
                data = json.loads(response.read().decode('utf-8'))
                if data.get('status') == 'success':
                    return data.get('data', {}).get('result', [])
    except Exception as e:
        print(f"[WARN] Failed to query PromQL: '{promql}'. Reason: {e}", file=sys.stderr)
    return []

def format_duration(seconds):
    """Format seconds into human-readable hours, minutes, seconds."""
    if seconds is None or seconds < 0:
        return "0s"
    sec = int(seconds)
    hours = sec // 3600
    minutes = (sec % 3600) // 60
    remaining_sec = sec % 60
    if hours > 0:
        return f"{hours}h {minutes}m"
    if minutes > 0:
        return f"{minutes}m {remaining_sec}s"
    return f"{remaining_sec}s"

def generate_report(prometheus_url, output_dir, lookback_hours):
    """Extract metrics from Prometheus and produce executive CSV and HTML reports."""
    os.makedirs(output_dir, exist_ok=True)
    timestamp_str = datetime.now().strftime("%Y%m%d_%H%M%S")
    report_title = f"Partum Solutions - Remote Work & Activity Audit Report"
    
    print(f"[*] Querying Prometheus at: {prometheus_url}")
    print(f"[*] Analyzing telemetry for the past {lookback_hours} hours...")

    # 1. Query agent availability
    up_results = query_prometheus(prometheus_url, 'nitechspark_monitor_agent_up')
    
    # 2. Query UltraViewer process presence
    proc_results = query_prometheus(prometheus_url, 'nitechspark_ultraviewer_process_running')

    # 3. Query confirmed active session state
    session_results = query_prometheus(prometheus_url, 'nitechspark_ultraviewer_session_active')

    # 4. Query current endpoint idle seconds
    idle_results = query_prometheus(prometheus_url, 'nitechspark_endpoint_idle_seconds')

    # 5. Query active session duration
    duration_results = query_prometheus(prometheus_url, 'nitechspark_ultraviewer_session_duration_seconds')

    # 6. Query firing idle alerts
    alert_results = query_prometheus(prometheus_url, 'ALERTS{alertname="UltraViewerActiveSessionIdleExceeded", alertstate="firing"}')

    # Build workstation record map
    hosts = {}

    def get_host_key(item):
        labels = item.get('metric', {})
        return labels.get('host') or labels.get('instance', 'Unknown')

    for item in up_results:
        h = get_host_key(item)
        hosts[h] = {
            'host': h,
            'agent_up': float(item.get('value', [0, 0])[1]) == 1,
            'uv_running': False,
            'session_active': False,
            'idle_seconds': 0.0,
            'session_duration_sec': 0.0,
            'alert_firing': False
        }

    for item in proc_results:
        h = get_host_key(item)
        if h in hosts:
            hosts[h]['uv_running'] = float(item.get('value', [0, 0])[1]) == 1

    for item in session_results:
        h = get_host_key(item)
        if h in hosts:
            hosts[h]['session_active'] = float(item.get('value', [0, 0])[1]) == 1

    for item in idle_results:
        h = get_host_key(item)
        if h in hosts:
            hosts[h]['idle_seconds'] = float(item.get('value', [0, 0])[1])

    for item in duration_results:
        h = get_host_key(item)
        if h in hosts:
            hosts[h]['session_duration_sec'] = float(item.get('value', [0, 0])[1])

    for item in alert_results:
        h = get_host_key(item)
        if h in hosts:
            hosts[h]['alert_firing'] = True

    # Assess Risk and Compliance Level
    fleet_rows = []
    total_endpoints = len(hosts)
    total_active_sessions = 0
    total_violations = 0

    for h, data in sorted(hosts.items()):
        if data['session_active']:
            total_active_sessions += 1

        risk_level = "NORMAL"
        risk_color = "#10B981" # Green
        compliance_note = "Compliant activity"

        if not data['agent_up']:
            risk_level = "OFFLINE"
            risk_color = "#6B7280" # Gray
            compliance_note = "Agent unreachable or machine powered off"
        elif data['alert_firing'] or (data['session_active'] and data['idle_seconds'] > 300):
            risk_level = "CRITICAL VIOLATION"
            risk_color = "#EF4444" # Red
            compliance_note = f"Active session with unattended user idle ({format_duration(data['idle_seconds'])})"
            total_violations += 1
        elif data['session_active']:
            risk_level = "ACTIVE SESSION"
            risk_color = "#8B5CF6" # Purple
            compliance_note = f"Remote session active ({format_duration(data['session_duration_sec'])})"
        elif data['uv_running']:
            risk_level = "DORMANT APP"
            risk_color = "#F59E0B" # Amber
            compliance_note = "UltraViewer open without active connection"

        fleet_rows.append({
            'Workstation': h,
            'Agent Status': 'ONLINE' if data['agent_up'] else 'OFFLINE',
            'UltraViewer Process': 'OPEN' if data['uv_running'] else 'CLOSED',
            'Session State': 'ACTIVE' if data['session_active'] else 'INACTIVE',
            'Current Idle Time': format_duration(data['idle_seconds']),
            'Session Duration': format_duration(data['session_duration_sec']),
            'Risk Level': risk_level,
            'Risk Color': risk_color,
            'Compliance Notes': compliance_note
        })

    # Output 1: Generate CSV File
    csv_filename = os.path.join(output_dir, f"Partum_Compliance_Report_{timestamp_str}.csv")
    with open(csv_filename, 'w', newline='', encoding='utf-8') as f:
        writer = csv.writer(f)
        writer.writerow(["Partum Solutions - Remote Activity Compliance Report"])
        writer.writerow([f"Generated: {datetime.now().strftime('%Y-%m-%d %H:%M:%S')}"])
        writer.writerow([f"Total Workstations Monitored: {total_endpoints}"])
        writer.writerow([f"Active Remote Sessions: {total_active_sessions}"])
        writer.writerow([f"Idle Session Violations: {total_violations}"])
        writer.writerow([])
        writer.writerow([
            "Workstation", "Agent Status", "UltraViewer Process", "Session State",
            "Current Idle Time", "Session Duration", "Risk Level", "Compliance Notes"
        ])
        for r in fleet_rows:
            writer.writerow([
                r['Workstation'], r['Agent Status'], r['UltraViewer Process'], r['Session State'],
                r['Current Idle Time'], r['Session Duration'], r['Risk Level'], r['Compliance Notes']
            ])

    print(f"[+] CSV Report successfully generated: {csv_filename}")

    # Output 2: Generate Executive HTML Report
    html_filename = os.path.join(output_dir, f"Partum_Compliance_Report_{timestamp_str}.html")
    
    table_rows_html = ""
    for r in fleet_rows:
        table_rows_html += f"""
        <tr>
            <td style="font-weight: 600; color: #1F2937;">{r['Workstation']}</td>
            <td><span style="display: inline-block; padding: 2px 8px; border-radius: 4px; font-size: 12px; font-weight: 600; background: {'#D1FAE5' if r['Agent Status'] == 'ONLINE' else '#F3F4F6'}; color: {'#065F46' if r['Agent Status'] == 'ONLINE' else '#4B5563'};">{r['Agent Status']}</span></td>
            <td>{r['UltraViewer Process']}</td>
            <td>{r['Session State']}</td>
            <td>{r['Current Idle Time']}</td>
            <td>{r['Session Duration']}</td>
            <td><span style="display: inline-block; padding: 3px 10px; border-radius: 9999px; font-size: 11px; font-weight: 700; color: white; background: {r['Risk Color']};">{r['Risk Level']}</span></td>
            <td style="font-size: 13px; color: #4B5563;">{r['Compliance Notes']}</td>
        </tr>
        """

    html_content = f"""<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <title>{report_title}</title>
    <style>
        body {{ font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; background: #F9FAFB; margin: 0; padding: 24px; color: #111827; }}
        .header {{ background: #1E293B; color: white; padding: 24px 32px; border-radius: 8px 8px 0 0; display: flex; justify-content: space-between; align-items: center; }}
        .title {{ font-size: 22px; font-weight: 700; margin: 0; }}
        .subtitle {{ font-size: 13px; color: #94A3B8; margin-top: 4px; }}
        .stats-grid {{ display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; background: white; padding: 24px 32px; border-bottom: 1px solid #E5E7EB; }}
        .stat-card {{ background: #F8FAFC; padding: 16px; border-radius: 6px; border: 1px solid #E2E8F0; }}
        .stat-label {{ font-size: 12px; color: #64748B; text-transform: uppercase; font-weight: 600; letter-spacing: 0.5px; }}
        .stat-val {{ font-size: 26px; font-weight: 700; color: #0F172A; margin-top: 6px; }}
        .card-container {{ background: white; border-radius: 0 0 8px 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); overflow: hidden; }}
        table {{ width: 100%; border-collapse: collapse; text-align: left; }}
        th {{ background: #F1F5F9; color: #475569; font-size: 12px; text-transform: uppercase; letter-spacing: 0.5px; padding: 14px 18px; border-bottom: 1px solid #E2E8F0; }}
        td {{ padding: 14px 18px; border-bottom: 1px solid #F1F5F9; font-size: 14px; }}
        tr:hover {{ background: #F8FAFC; }}
        .footer {{ text-align: center; margin-top: 24px; font-size: 12px; color: #9CA3AF; }}
    </style>
</head>
<body>
    <div class="card-container">
        <div class="header">
            <div>
                <h1 class="title">Partum Solutions</h1>
                <div class="subtitle">Workstation Remote Access & Idle Time Compliance Report</div>
            </div>
            <div style="text-align: right; font-size: 13px; color: #CBD5E1;">
                Report Date: {datetime.now().strftime('%B %d, %Y %H:%M:%S')}<br>
                Scope: Entire Managed Fleet
            </div>
        </div>
        <div class="stats-grid">
            <div class="stat-card">
                <div class="stat-label">Total Workstations</div>
                <div class="stat-val">{total_endpoints}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label">Active Remote Sessions</div>
                <div class="stat-val" style="color: #8B5CF6;">{total_active_sessions}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label">Unattended Session Alerts</div>
                <div class="stat-val" style="color: {'#EF4444' if total_violations > 0 else '#10B981'};">{total_violations}</div>
            </div>
            <div class="stat-card">
                <div class="stat-label">Fleet Compliance Rate</div>
                <div class="stat-val" style="color: #10B981;">{((total_endpoints - total_violations) / max(total_endpoints, 1)) * 100:.1f}%</div>
            </div>
        </div>
        <table>
            <thead>
                <tr>
                    <th>Workstation</th>
                    <th>Agent Status</th>
                    <th>UltraViewer Process</th>
                    <th>Session State</th>
                    <th>Current Idle Time</th>
                    <th>Session Duration</th>
                    <th>Risk Assessment</th>
                    <th>Compliance Notes</th>
                </tr>
            </thead>
            <tbody>
                {table_rows_html}
            </tbody>
        </table>
    </div>
    <div class="footer">
        Generated automatically by Partum Solutions Windows Endpoint Monitoring Infrastructure.
    </div>
</body>
</html>
"""
    with open(html_filename, 'w', encoding='utf-8') as f:
        f.write(html_content)

    print(f"[+] Executive HTML Report successfully generated: {html_filename}")
    return csv_filename, html_filename

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Partum Solutions Compliance Reporter")
    parser.add_argument("--prometheus-url", default="http://localhost:9090", help="Prometheus server base URL")
    parser.add_argument("--output-dir", default="./reports", help="Directory where reports will be saved")
    parser.add_argument("--hours", type=int, default=24, help="Analysis lookback window in hours")
    args = parser.parse_args()

    generate_report(args.prometheus_url, args.output_dir, args.hours)

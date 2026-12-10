#!/usr/bin/env python3
"""
Prometheus HTTP Service Discovery Hub for Partum Solutions Windows Fleet
Secured by NitechSpark Cryptographic License Verification Guard.

Provides:
  - POST /api/register  : Agent registration / heartbeat endpoint (License-guarded)
  - GET  /api/targets   : Prometheus HTTP_SD JSON targets specification (License-guarded)
  - GET  /api/status    : JSON agent registry overview
  - GET  /              : Live Web Status Dashboard (Displays License Info & Host Health)
"""

import json
import os
import sys
import time
from datetime import datetime, timezone
from http.server import HTTPServer, BaseHTTPRequestHandler
from threading import Lock

# Import Cryptographic License Guard
try:
    from license_guard import verify_license_file, LicenseStatus
except ImportError:
    # If in same directory
    import sys
    sys.path.append(os.path.dirname(os.path.abspath(__file__)))
    from license_guard import verify_license_file, LicenseStatus

PORT = int(os.environ.get("DISCOVERY_PORT", 8088))
DATA_FILE = os.environ.get("TARGETS_FILE", "targets_db.json")
LICENSE_FILE = os.environ.get("LICENSE_FILE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "license.lic"))
OFFLINE_THRESHOLD_SECONDS = int(os.environ.get("OFFLINE_THRESHOLD_SECONDS", 300)) # 5 mins

registry_lock = Lock()
registry = {}

def get_current_license():
    return verify_license_file(LICENSE_FILE)

def load_registry():
    global registry
    if os.path.exists(DATA_FILE):
        try:
            with open(DATA_FILE, "r") as f:
                registry = json.load(f)
                print(f"[DiscoveryHub] Loaded {len(registry)} hosts from {DATA_FILE}")
        except Exception as e:
            print(f"[DiscoveryHub] Error loading {DATA_FILE}: {e}")

def save_registry():
    try:
        with open(DATA_FILE, "w") as f:
            json.dump(registry, f, indent=2)
    except Exception as e:
        print(f"[DiscoveryHub] Error saving {DATA_FILE}: {e}")

class DiscoveryHandler(BaseHTTPRequestHandler):
    def _send_json(self, status_code, data):
        try:
            body = json.dumps(data, indent=2).encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Access-Control-Allow-Origin", "*")
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _send_html(self, status_code, html_content):
        try:
            body = html_content.encode("utf-8")
            self.send_response(status_code)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def check_license_active(self):
        lic = get_current_license()
        if not lic.is_valid:
            self._send_json(403, {
                "error": "LICENSE_INVALID_OR_EXPIRED",
                "message": lic.error_msg,
                "vendor": "NitechSpark Technologies"
            })
            return False, lic
        return True, lic

    def do_POST(self):
        is_active, lic = self.check_license_active()
        if not is_active:
            return

        if self.path in ("/api/register", "/api/register/"):
            content_length = int(self.headers.get("Content-Length", 0))
            raw_body = self.rfile.read(content_length) if content_length > 0 else b""
            print(f"[DiscoveryHub] RAW POST from {self.client_address[0]}: {raw_body.decode('utf-8', errors='ignore')}", flush=True)

            data = {}
            if raw_body:
                try:
                    data = json.loads(raw_body.decode("utf-8"))
                except Exception as e:
                    print(f"[DiscoveryHub] JSON decode warning: {e}", flush=True)
                    data = {}

            # Resilient key lookup (handles camelCase, PascalCase, or fallback to client IP/DNS)
            raw_host = (
                data.get("host") or data.get("Host") or 
                data.get("hostname") or data.get("Hostname") or 
                data.get("machine") or data.get("Machine") or
                data.get("computerName") or data.get("ComputerName") or ""
            ).strip()

            if raw_host:
                host = raw_host
            else:
                # Attempt Reverse DNS to resolve real Windows Computer Name
                try:
                    import socket
                    resolved_dns = socket.gethostbyaddr(self.client_address[0])[0].split('.')[0]
                    host = resolved_dns.upper() if resolved_dns else f"workstation-{self.client_address[0].replace('.', '-')}"
                except Exception:
                    host = f"workstation-{self.client_address[0].replace('.', '-')}"
            ip = (
                data.get("ip") or data.get("Ip") or 
                data.get("ip_address") or data.get("IpAddress") or 
                self.client_address[0]
            )
            try:
                port = int(data.get("port") or data.get("Port") or 9182)
            except Exception:
                port = 9182

            job = str(data.get("job") or data.get("Job") or "partum_windows_laptop")
            env = str(data.get("environment") or data.get("Environment") or "production")

            now = time.time()
            now_iso = datetime.now(timezone.utc).isoformat()

            key = f"{host}_{port}"
            with registry_lock:
                prev_ip = registry.get(key, {}).get("ip")
                registry[key] = {
                    "host": host,
                    "ip": ip,
                    "port": int(port),
                    "job": job,
                    "environment": env,
                    "last_seen_epoch": now,
                    "last_seen_iso": now_iso
                }
                save_registry()

            if prev_ip and prev_ip != ip:
                print(f"[DiscoveryHub] IP CHANGE: {host} migrated {prev_ip} -> {ip}:{port}", flush=True)
            else:
                print(f"[DiscoveryHub] Heartbeat: {host} @ {ip}:{port} (job: {job})", flush=True)

            self._send_json(200, {
                "status": "success",
                "message": f"Host '{host}' registered at {ip}:{port}",
                "target": f"{ip}:{port}",
                "client": lic.client_name
            })
            return
        else:
            self._send_json(404, {"error": "Not Found"})

    def do_GET(self):
        is_active, lic = self.check_license_active()
        if not is_active and self.path != "/":
            return

        if self.path in ("/api/targets", "/api/targets/"):
            # Prometheus HTTP_SD format
            now = time.time()
            targets_output = []

            with registry_lock:
                for key, item in registry.items():
                    age = now - item.get("last_seen_epoch", 0)
                    if age <= OFFLINE_THRESHOLD_SECONDS:
                        targets_output.append({
                            "targets": [f"{item['ip']}:{item['port']}"],
                            "labels": {
                                "host": item["host"],
                                "job": item["job"],
                                "environment": item["environment"],
                                "instance": f"{item['ip']}:{item['port']}"
                            }
                        })

            self._send_json(200, targets_output)

        elif self.path in ("/api/status", "/api/status/"):
            now = time.time()
            status_output = []
            with registry_lock:
                for key, item in registry.items():
                    age = round(now - item.get("last_seen_epoch", 0), 1)
                    status_output.append({
                        "host": item["host"],
                        "ip": item["ip"],
                        "port": item["port"],
                        "job": item["job"],
                        "environment": item["environment"],
                        "last_seen_iso": item["last_seen_iso"],
                        "age_seconds": age,
                        "status": "online" if age <= OFFLINE_THRESHOLD_SECONDS else "offline"
                    })
            self._send_json(200, {
                "license": {
                    "client": lic.client_name,
                    "client_id": lic.client_id,
                    "valid": lic.is_valid,
                    "days_remaining": lic.days_remaining
                },
                "hosts": status_output
            })

        elif self.path.startswith("/api/delete"):
            from urllib.parse import urlparse, parse_qs
            parsed = urlparse(self.path)
            params = parse_qs(parsed.query)
            target_key = params.get("key", [None])[0]
            if target_key:
                with registry_lock:
                    for k, v in list(registry.items()):
                        if k == target_key or v.get("host") == target_key:
                            registry.pop(k, None)
                            save_registry()
                            print(f"[DiscoveryHub] Deleted target: {k}", flush=True)
                            break
            self.send_response(303)
            self.send_header("Location", "/")
            self.end_headers()
            return

        elif self.path in ("/Partum-Agent-Installer.zip", "/download/installer", "/installer.zip"):
            # Serve the prepackaged client agent installer directly from port 8088
            candidates = [
                os.path.join(os.path.dirname(__file__), "Partum-Agent-Installer.zip"),
                "/opt/discovery-hub/Partum-Agent-Installer.zip",
                "/tmp/Partum-Agent-Installer.zip"
            ]
            zip_path = None
            for p in candidates:
                if os.path.exists(p):
                    zip_path = p
                    break

            if zip_path:
                try:
                    with open(zip_path, "rb") as f:
                        content = f.read()
                    self.send_response(200)
                    self.send_header("Content-Type", "application/zip")
                    self.send_header("Content-Disposition", 'attachment; filename="Partum-Agent-Installer.zip"')
                    self.send_header("Content-Length", str(len(content)))
                    self.end_headers()
                    self.wfile.write(content)
                    return
                except Exception as e:
                    self._send_json(500, {"error": str(e)})
                    return
            else:
                self._send_json(404, {"error": "Partum-Agent-Installer.zip not found on server"})
                return

        elif self.path == "/":
            now = time.time()
            rows_html = ""
            with registry_lock:
                for key, item in sorted(registry.items(), key=lambda x: x[1]["host"]):
                    age = round(now - item.get("last_seen_epoch", 0), 1)
                    is_online = age <= OFFLINE_THRESHOLD_SECONDS
                    status_badge = '<span style="color:#22c55e;font-weight:bold;">● ONLINE</span>' if is_online else '<span style="color:#ef4444;font-weight:bold;">● OFFLINE</span>'
                    rows_html += f"""
                    <tr>
                      <td style="padding:10px;border-bottom:1px solid #334155;"><b>{item['host']}</b></td>
                      <td style="padding:10px;border-bottom:1px solid #334155;color:#38bdf8;"><code>{item['ip']}:{item['port']}</code></td>
                      <td style="padding:10px;border-bottom:1px solid #334155;">{item['job']}</td>
                      <td style="padding:10px;border-bottom:1px solid #334155;">{item['environment']}</td>
                      <td style="padding:10px;border-bottom:1px solid #334155;">{status_badge}</td>
                      <td style="padding:10px;border-bottom:1px solid #334155;color:#94a3b8;">{age}s ago</td>
                      <td style="padding:10px;border-bottom:1px solid #334155;text-align:center;">
                        <button onclick="deleteHost('{key}', '{item['host']}')" style="background:#dc2626;color:white;border:none;padding:5px 10px;border-radius:4px;cursor:pointer;font-size:12px;font-weight:600;display:inline-flex;align-items:center;gap:4px;">
                          🗑️ Delete
                        </button>
                      </td>
                    </tr>
                    """

            if not rows_html:
                rows_html = "<tr><td colspan='7' style='padding:20px;text-align:center;color:#94a3b8;'>No client agents registered yet.</td></tr>"

            lic_badge = ""
            if lic.is_valid:
                lic_badge = f"""
                <div style="background:#064e3b;border:1px solid #059669;padding:12px 18px;border-radius:6px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;">
                  <div>
                    <span style="color:#34d399;font-weight:bold;font-size:15px;">🔒 Licensed to: {lic.client_name} ({lic.client_id})</span>
                    <span style="color:#a7f3d0;font-size:13px;margin-left:12px;">Valid until: {lic.expires_at.strftime('%Y-%m-%d')} ({lic.days_remaining} days remaining)</span>
                  </div>
                  <span style="background:#059669;color:white;padding:3px 10px;border-radius:12px;font-size:12px;font-weight:600;">ACTIVE (1-YEAR LICENSE)</span>
                </div>
                """
            else:
                lic_badge = f"""
                <div style="background:#7f1d1d;border:1px solid #dc2626;padding:12px 18px;border-radius:6px;margin-bottom:20px;">
                  <span style="color:#fca5a5;font-weight:bold;font-size:15px;">⚠️ LICENSE ALERT: {lic.error_msg}</span>
                  <div style="color:#fecaca;font-size:13px;margin-top:4px;">Please contact NitechSpark Technologies to renew your software license.</div>
                </div>
                """

            html = f"""<!DOCTYPE html>
<html>
<head>
  <title>Partum Softwares — Windows Discovery Hub</title>
  <meta http-equiv="refresh" content="10">
  <style>
    body {{ font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; padding: 30px; }}
    h1 {{ color: #38bdf8; margin-bottom: 5px; }}
    p {{ color: #94a3b8; font-size: 14px; margin-top: 0; }}
    table {{ width: 100%; border-collapse: collapse; background: #1e293b; border-radius: 8px; overflow: hidden; margin-top: 15px; }}
    th {{ background: #0284c7; color: white; text-align: left; padding: 12px 10px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.5px; }}
    .badge {{ background: #0369a1; padding: 4px 8px; border-radius: 4px; font-size: 12px; }}
    code {{ background: #0f172a; padding: 2px 6px; border-radius: 4px; }}
    .footer {{ margin-top:25px;font-size:12px;color:#64748b;display:flex;justify-content:space-between;border-top:1px solid #334155;padding-top:15px; }}
  </style>
  <script>
    function deleteHost(key, host) {{
      if (confirm("Remove '" + host + "' from monitoring registry?")) {{
        window.location.href = "/api/delete?key=" + encodeURIComponent(key);
      }}
    }}
  </script>
</head>
<body>
  <h1>Partum Softwares — Windows Discovery Hub</h1>
  <p>Dynamic HTTP Service Discovery for Prometheus Scrape Targets. Auto-refreshes every 10s.</p>
  
  {lic_badge}

  <div style="background:#1e293b;border:1px solid #334155;padding:16px 20px;border-radius:8px;margin-bottom:20px;display:flex;justify-content:space-between;align-items:center;">
    <div>
      <div style="color:#f8fafc;font-weight:600;font-size:15px;margin-bottom:4px;">📦 Standalone Client Agent Installer (33 Workstations)</div>
      <div style="color:#94a3b8;font-size:13px;">Self-contained zero-dependency package. Pre-configured for this server. Run install.bat as admin.</div>
    </div>
    <a href="/Partum-Agent-Installer.zip" style="display:inline-block;background:#0284c7;color:white;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:700;font-size:14px;box-shadow:0 2px 4px rgba(0,0,0,0.3);">
      ⬇ Download Installer (.ZIP)
    </a>
  </div>

  <p><span class="badge">Prometheus HTTP_SD endpoint:</span> <a href="/api/targets" style="color:#38bdf8;margin-left:8px;"><code>/api/targets</code></a></p>
  <table>
    <thead>
      <tr>
        <th>Host</th>
        <th>Target Address</th>
        <th>Prometheus Job</th>
        <th>Environment</th>
        <th>Status</th>
        <th>Last Heartbeat</th>
        <th style="text-align:center;">Action</th>
      </tr>
    </thead>
    <tbody>
      {rows_html}
    </tbody>
  </table>

  <div class="footer">
    <span>Vendor: <b>NitechSpark Technologies</b></span>
    <span>Software Version: 1.2.0-secure | RSA-4096 Signature Guard</span>
  </div>
</body>
</html>
"""
            self._send_html(200, html)
        else:
            self._send_json(404, {"error": "Not Found"})

def run_server():
    lic = get_current_license()
    if not lic.is_valid:
        print("=================================================================")
        print(" [!] CRITICAL SECURITY ERROR: LICENSE VERIFICATION FAILED")
        print("=================================================================")
        print(f" Error: {lic.error_msg}")
        print(" Software will NOT start without a valid NitechSpark signed license.")
        print("=================================================================")
        sys.exit(1)

    print("=================================================================")
    print(f" [+] License Verified: Licensed to '{lic.client_name}' ({lic.client_id})")
    print(f"     Valid until: {lic.expires_at.strftime('%Y-%m-%d')} ({lic.days_remaining} days remaining)")
    print(f"     Signature: RSA-4096 SHA-256 Validated (NitechSpark Technologies)")
    print("=================================================================")

    load_registry()
    server_address = ("0.0.0.0", PORT)
    httpd = HTTPServer(server_address, DiscoveryHandler)
    print(f"  Partum Discovery Hub running on http://0.0.0.0:{PORT}")
    print(f"  Prometheus HTTP_SD Endpoint: http://<SERVER_IP>:{PORT}/api/targets")
    print(f"=================================================================")
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down Discovery Hub...")
        save_registry()
        httpd.server_close()

if __name__ == "__main__":
    run_server()

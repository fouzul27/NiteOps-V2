# Partum Solutions: Automated Compliance & Activity Reporting (Option B)

This directory contains automated report generators that query Prometheus telemetry and produce executive compliance summaries across all monitored workstations (scalable to 33+ endpoints).

---

## 1. Generated Deliverables
* **CSV Report (`.csv`):** Structured table ready to open in Microsoft Excel, Google Sheets, or import into HR/compliance databases.
* **Executive HTML Report (`.html`):** Beautifully styled, color-coded executive dashboard showing fleet metrics, active sessions, and unattended remote access violations.

---

## 2. Running Reports On-Demand

### On Windows (PowerShell):
```powershell
powershell -ExecutionPolicy Bypass -File .\generate-report.ps1 -PrometheusUrl "http://10.109.2.189:9090"
```

### On Linux (Python 3):
```bash
python3 generate-report.py --prometheus-url http://localhost:9090 --output-dir /var/reports/partum
```

---

## 3. Scheduling Automated Daily or Weekly Reports

### A. On Linux (Prometheus / Grafana Server via Crontab):
To automatically generate a report every day at 6:00 PM (end of business day):
```bash
crontab -e
```
Add this entry:
```cron
0 18 * * 1-5 python3 /opt/partum/reporting/generate-report.py --prometheus-url http://localhost:9090 --output-dir /var/www/reports
```

### B. On Windows (via Windows Task Scheduler):
Run in Administrator PowerShell to create an automated daily 6:00 PM scheduled task:
```powershell
$action = New-ScheduledTaskAction -Execute "PowerShell.exe" -Argument "-ExecutionPolicy Bypass -File C:\Program Files\PartumSolutions\Reporting\generate-report.ps1 -PrometheusUrl http://10.109.2.189:9090"
$trigger = New-ScheduledTaskTrigger -Daily -At 6:00PM
Register-ScheduledTask -TaskName "Partum_Daily_Compliance_Report" -Action $action -Trigger $trigger -Description "Generates daily employee idle & UltraViewer compliance report"
```

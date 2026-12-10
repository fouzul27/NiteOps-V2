# Partum Solutions Monitoring Agent: Troubleshooting Guide

This guide provides diagnostic procedures and resolution steps for common issues encountered during agent operation.

---

## Diagnostic Checklist

| Symptom | Likely Cause | Verification Command | Resolution |
| :--- | :--- | :--- | :--- |
| **Service fails to start** | Missing .NET Framework 4.6.2+ / .NET 8 Runtime or corrupted `appsettings.json` | `Get-EventLog -LogName Application -Source "NitechSparkMonitoringAgent"` | Verify .NET Framework 4.6.2+ (on Win 7) or .NET runtime is installed. Validate JSON syntax in `appsettings.json`. |
| **Scrape returns HTTP 403** | Scraper IP not included in `AllowedSubnets` | Inspect Agent logs for `Blocked unauthorized metrics scrape attempt from <IP>` | Add monitoring server's IP/subnet to `AllowedSubnets` in `appsettings.json`. |
| **Port 9182 connection refused** | Service stopped or Windows Firewall blocking | `Test-NetConnection -ComputerName <host> -Port 9182` | Ensure firewall rule `Partum_MonitoringAgent_Prometheus_9182` is enabled. |
| **Session State reads 2 (Unknown)** | Antivirus/EDR blocking Win32 IP helper API | Review `nitechspark_session_detection_status` metric | Ensure EDR permits non-invasive `GetExtendedTcpTable` IP helper queries. |
| **False Idle Alerts during Remote Batch Tasks** | Remote admin performing task without typing | Check `nitechspark_endpoint_idle_seconds` vs `nitechspark_ultraviewer_session_duration_seconds` | Adjust `IdleThresholdSeconds` from 300s to 600s or verify planned maintenance window. |

---

## Detailed Troubleshooting Procedures

### 1. Inspect Local Event Logs
The monitoring agent logs operational events to the Windows Application Event Log:

```powershell
Get-WinEvent -FilterHashtable @{
    LogName = 'Application'
    ProviderName = 'NitechSparkMonitoringAgent'
} -MaxEvents 30 | Format-Table TimeCreated, LevelDisplayName, Message -Wrap
```

### 2. Verify Port & HTTP Listener
Check whether the agent is listening on port 9182:

```powershell
Get-NetTCPConnection -LocalPort 9182 -State Listen | Format-Table LocalAddress, LocalPort, OwningProcess
```

Test the health endpoint locally:
```powershell
Invoke-RestMethod -Uri "http://localhost:9182/health"
```

Expected response:
```json
{
  "status": "healthy",
  "service": "Partum Solutions Windows Monitoring Agent",
  "version": "1.0.0",
  "host": "DESKTOP-WIN01",
  "sessionActive": false,
  "idleAlertFiring": false
}
```

### 3. Diagnose IP Allowlist Rejections
If Prometheus reports `server returned HTTP status 403 Forbidden`:
1. Check the Prometheus server's source IP address seen by the Windows host.
2. Edit `C:\Program Files\PartumSolutions\MonitoringAgent\appsettings.json`:
   ```json
   "AllowedSubnets": [
     "10.0.0.0/8",
     "192.168.100.0/24"
   ]
   ```
3. Restart the service:
   ```powershell
   Restart-Service NitechSparkMonitoringAgent
   ```

### 4. Validate UltraViewer Process & Socket Detection Manually
To check what the agent sees regarding UltraViewer on the workstation:

```powershell
Get-Process | Where-Object { $_.Name -like "*ultra*" -or $_.Name -like "*uv_*" } | Select-Object Id, ProcessName, MainWindowTitle
```

To view TCP sockets owned by the desktop process:
```powershell
$uv = Get-Process -Name "UltraViewer_Desktop" -ErrorAction SilentlyContinue
if ($uv) {
    Get-NetTCPConnection -OwningProcess $uv.Id | Format-Table LocalAddress, LocalPort, RemoteAddress, RemotePort, State
} else {
    Write-Host "UltraViewer_Desktop is not running."
}
```

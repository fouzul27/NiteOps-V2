# Deployment, Upgrade, and Rollback Procedures

**Agent:** Partum Solutions Windows Monitoring Agent (`NitechSparkMonitoringAgent`)  
**Target Platform:** Windows 10/11 x64, Windows Server 2019/2022 domain-joined endpoints  

---

## 1. Pilot Deployment Phase

Before broad deployment across Partum Solutions endpoints:
1. **Target Group:** 10 to 20 representative workstations across IT and operations.
2. **Threshold Setting:** Configure a conservative pilot idle threshold of `300` seconds (5 minutes) in `appsettings.json`.
3. **Assessment Duration:** Run the pilot for 14 days to collect baseline idle metrics, session durations, and confirm zero false alarms.
4. **Approval Gate:** Present baseline metrics to client management before initiating fleet deployment.

---

## 2. Automated Enterprise Deployment

### Method A: Deployment via Microsoft Intune / SCCM
1. **Package Creation:**
   - Package the published agent binaries (`publish/` directory) and `deploy/service/install-service.ps1` into an `.intunewin` or SCCM application package.
2. **Install Command:**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File .\install-service.ps1 -InstallDir "C:\Program Files\PartumSolutions\MonitoringAgent"
   ```
3. **Uninstall Command:**
   ```powershell
   powershell.exe -ExecutionPolicy Bypass -File .\uninstall-service.ps1 -InstallDir "C:\Program Files\PartumSolutions\MonitoringAgent"
   ```
4. **Detection Rule:**
   - **Type:** Registry or File system check.
   - **Path:** `C:\Program Files\PartumSolutions\MonitoringAgent\NitechSpark.MonitoringAgent.exe`
   - **Service Check:** Service `NitechSparkMonitoringAgent` status equals `Running`.

### Method B: Deployment via Group Policy (GPO Startup Script)
1. Place the installation folder on a secure, read-only SYSVOL or DFS network share:
   `\\corp.partum.com\DFS\Deployment\MonitoringAgent\`
2. Configure a Computer Startup Script:
   ```powershell
   $installDir = "C:\Program Files\PartumSolutions\MonitoringAgent"
   if (-not (Test-Path "$installDir\NitechSpark.MonitoringAgent.exe")) {
       & "\\corp.partum.com\DFS\Deployment\MonitoringAgent\install-service.ps1"
   }
   ```

---

## 3. Upgrade Procedure (Zero Telemetry Interruption)

When deploying an updated version of the agent:
1. Stop the running service:
   ```powershell
   Stop-Service -Name NitechSparkMonitoringAgent -Force
   ```
2. Backup the existing `appsettings.json` configuration file:
   ```powershell
   Copy-Item "C:\Program Files\PartumSolutions\MonitoringAgent\appsettings.json" "C:\Program Files\PartumSolutions\MonitoringAgent\appsettings.json.bak"
   ```
3. Overwrite binaries with the new version (preserving `appsettings.json`).
4. Restore `appsettings.json` if necessary.
5. Start the service:
   ```powershell
   Start-Service -Name NitechSparkMonitoringAgent
   ```
6. Verify service health via `http://localhost:9182/health`.

---

## 4. Rollback Procedure

If an issue occurs following an upgrade:
1. Execute the rollback command in PowerShell (as Administrator):
   ```powershell
   Stop-Service -Name NitechSparkMonitoringAgent -Force
   Copy-Item -Path "C:\Program Files\PartumSolutions\MonitoringAgent\backup\*" -Destination "C:\Program Files\PartumSolutions\MonitoringAgent\" -Force
   Start-Service -Name NitechSparkMonitoringAgent
   ```
2. Verify rollback success:
   ```powershell
   (Invoke-RestMethod -Uri "http://localhost:9182/health").status
   ```
3. If complete agent removal is required:
   ```powershell
   & .\uninstall-service.ps1
   ```

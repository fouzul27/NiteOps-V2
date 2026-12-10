@echo off
setlocal
cd /d "%~dp0"
echo ========================================================
echo  Partum Solutions Windows Monitoring Agent Uninstaller
echo ========================================================
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "& { Stop-Service NitechSparkMonitoringAgent -Force -ErrorAction SilentlyContinue; sc.exe delete NitechSparkMonitoringAgent; Remove-Item -Path 'C:\Program Files\PartumSolutions\MonitoringAgent' -Recurse -Force -ErrorAction SilentlyContinue; if (Get-Command Remove-NetFirewallRule -ErrorAction SilentlyContinue) { Remove-NetFirewallRule -Name 'Partum_MonitoringAgent_9182' -ErrorAction SilentlyContinue } else { netsh advfirewall firewall delete rule name='Partum_MonitoringAgent_9182' | Out-Null }; Write-Host '[+] Partum Monitoring Agent successfully uninstalled.' -ForegroundColor Green; }"
pause

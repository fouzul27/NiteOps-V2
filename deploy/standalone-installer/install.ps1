# 1-Click Client Installer for Partum Solutions Windows Monitoring Agent
# Compatible with Windows 7, Windows 10, Windows 11, and Windows Server

param(
    [string]$InstallDir = "C:\Program Files\PartumSolutions\MonitoringAgent",
    [int]$Port = 9182,
    [string]$ServiceName = "NitechSparkMonitoringAgent",
    [string]$DisplayName = "Partum Solutions Windows Monitoring Agent"
)

# Resolve script directory and path reliably on PS 2.0 (Windows 7) and PS 3.0+ (Windows 10/11)
$scriptPath = if ($PSCommandPath) { $PSCommandPath } else { $MyInvocation.MyCommand.Definition }
if (-not $scriptPath) { $scriptPath = $MyInvocation.MyCommand.Path }
$scriptDir = Split-Path -Parent $scriptPath
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

# Auto-elevate to Administrator
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[*] Requesting Administrator privileges..." -ForegroundColor Yellow
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
    exit
}

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " Partum Solutions Windows Monitoring Agent Installer       " -ForegroundColor Cyan
Write-Host " Universal OS Support: Windows 7, 10, 11 (x86 & x64)       " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# 1. Locate Source Binaries
$sourceAgentDir = $scriptDir
if (-not (Test-Path "$sourceAgentDir\NitechSpark.MonitoringAgent.exe")) {
    $sub = Join-Path $scriptDir "agent"
    if (Test-Path "$sub\NitechSpark.MonitoringAgent.exe") {
        $sourceAgentDir = $sub
    }
}

if (-not (Test-Path "$sourceAgentDir\NitechSpark.MonitoringAgent.exe")) {
    Write-Host ""
    Write-Host "==========================================================" -ForegroundColor Red
    Write-Host " [ERROR] NitechSpark.MonitoringAgent.exe not found!" -ForegroundColor Red
    Write-Host "==========================================================" -ForegroundColor Red
    Write-Host " You are running install.ps1 directly from an unextracted ZIP!" -ForegroundColor Yellow
    Write-Host ""
    Write-Host " Please EXTRACT the ZIP archive before running the installer:" -ForegroundColor Yellow
    Write-Host "   1. Right-click 'Partum-Agent-Installer.zip'" -ForegroundColor White
    Write-Host "   2. Click 'Extract All...'" -ForegroundColor White
    Write-Host "   3. Open the newly extracted folder" -ForegroundColor White
    Write-Host "   4. Right-click 'install.bat' and select 'Run as administrator'" -ForegroundColor White
    Write-Host "==========================================================" -ForegroundColor Red
    Write-Host "`nPress Enter to exit..."
    try { $null = [Console]::ReadLine() } catch { }
    exit 1
}

# 2. Check for .NET Framework 4.5+ on Windows 7
$net4Key = "HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"
$hasNet4 = $false
if (Test-Path $net4Key) {
    $release = (Get-ItemProperty -Path $net4Key -ErrorAction SilentlyContinue).Release
    if ($release -ge 378389) { # 378389 = .NET 4.5
        $hasNet4 = $true
    }
}
if (-not $hasNet4) {
    Write-Host "[!] Warning: .NET Framework 4.5 or higher was not detected in the Windows registry." -ForegroundColor Yellow
    Write-Host "    If the service fails to start, install .NET Framework 4.8 (or 4.6.2) on this machine." -ForegroundColor Yellow
}

# 3. Stop service if already running
$existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingService) {
    Write-Host "[*] Stopping existing service to update files..." -ForegroundColor Yellow
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

# 4. Create Target Directory & Copy Files
Write-Host "[*] Installing to: $InstallDir" -ForegroundColor White
if (-not (Test-Path $InstallDir)) {
    New-Item -Path $InstallDir -ItemType Directory -Force | Out-Null
}

Write-Host "[*] Copying agent binaries from: $sourceAgentDir" -ForegroundColor Gray
Get-ChildItem -Path $sourceAgentDir -Exclude "install.bat", "install.ps1", "uninstall.bat", "agent" | ForEach-Object {
    Copy-Item -Path $_.FullName -Destination $InstallDir -Recurse -Force
}

# Verify binary was copied
$targetExe = Join-Path $InstallDir "NitechSpark.MonitoringAgent.exe"
if (-not (Test-Path $targetExe)) {
    Write-Host "[ERROR] Failed to copy NitechSpark.MonitoringAgent.exe to $InstallDir!" -ForegroundColor Red
    Write-Host "`nPress Enter to exit..."
    try { $null = [Console]::ReadLine() } catch { }
    exit 1
}
Write-Host "[+] Agent binaries copied successfully." -ForegroundColor Green

# 5. Configure Windows Firewall Inbound Rule (Native Win 10/11 & Win 7 netsh fallback)
$firewallRule = "Partum_MonitoringAgent_9182"
try {
    if (Get-Command New-NetFirewallRule -ErrorAction SilentlyContinue) {
        Get-NetFirewallRule -Name $firewallRule -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
        New-NetFirewallRule -Name $firewallRule `
            -DisplayName "Partum Monitoring Agent (Prometheus Scraping)" `
            -Direction Inbound `
            -Protocol TCP `
            -LocalPort $Port `
            -Action Allow `
            -Profile Any `
            -Description "Inbound scrape rule for Partum Solutions Prometheus monitoring server." | Out-Null
    } else {
        # Windows 7 Fallback using netsh advfirewall
        & netsh advfirewall firewall delete rule name="$firewallRule" | Out-Null
        & netsh advfirewall firewall add rule name="$firewallRule" dir=in action=allow protocol=TCP localport="$Port" | Out-Null
    }
    
    # Configure HTTP.sys URL reservation for wildcard port binding on all OS versions
    & netsh http add urlacl url="http://*:$Port/" user="NT AUTHORITY\SYSTEM" | Out-Null
    & netsh http add urlacl url="http://*:$Port/" user="Everyone" | Out-Null
    Write-Host "[+] Windows Firewall rule and HTTP URL ACL configured for Port $Port." -ForegroundColor Green
} catch {
    Write-Host "[!] Warning: Could not configure firewall automatically. Ensure Port $Port is open." -ForegroundColor Yellow
}

# 6. Register Windows Service
$binaryPath = "`"$InstallDir\NitechSpark.MonitoringAgent.exe`""
if ($existingService) {
    Write-Host "[*] Updating service configuration..." -ForegroundColor Yellow
    & sc.exe stop $ServiceName 2>$null | Out-Null
    Start-Sleep -Seconds 1
    & sc.exe delete $ServiceName 2>$null | Out-Null
    Start-Sleep -Seconds 1
}

Write-Host "[*] Registering Windows Service ($ServiceName)..." -ForegroundColor Yellow
& sc.exe create $ServiceName binPath= $binaryPath start= auto DisplayName= "`"$DisplayName`"" | Out-Null

# Explicitly ensure registry ImagePath is properly quoted with no argument parsing corruption
try {
    Set-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Services\$ServiceName" -Name "ImagePath" -Value "`"$InstallDir\NitechSpark.MonitoringAgent.exe`"" -ErrorAction SilentlyContinue
} catch { }

& sc.exe description $ServiceName "Partum Solutions Windows Monitoring Agent collecting endpoint idle and UltraViewer session metrics for Prometheus." | Out-Null

# Configure auto-restart on crash (5s, 10s, 30s)
& sc.exe failure $ServiceName reset= 0 actions= restart/5000/restart/10000/restart/30000 | Out-Null

# 7. Start Service
Write-Host "[*] Starting $DisplayName..." -ForegroundColor Yellow
try {
    Start-Service -Name $ServiceName -ErrorAction Stop
    Start-Sleep -Seconds 2
} catch {
    Write-Host "[!] Service start failed: $($_.Exception.Message)" -ForegroundColor Red
}

$svcCheck = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svcCheck -and $svcCheck.Status -eq 'Running') {
    Write-Host ""
    Write-Host "==========================================================" -ForegroundColor Green
    Write-Host " [SUCCESS] Agent is RUNNING as a background Windows Service!" -ForegroundColor Green
    Write-Host " - Hostname: $env:COMPUTERNAME" -ForegroundColor White
    Write-Host " - Prometheus Scrape Port: http://0.0.0.0:$Port/metrics" -ForegroundColor White
    Write-Host " - Health Check: http://127.0.0.1:$Port/health" -ForegroundColor White
    Write-Host "==========================================================" -ForegroundColor Green
} else {
    Write-Host ""
    Write-Host "==========================================================" -ForegroundColor Red
    Write-Host " [!] Warning: Service is stopped." -ForegroundColor Red
    Write-Host " Diagnostics:" -ForegroundColor Yellow
    
    # Check for crash log
    $crashLog = Join-Path $InstallDir "startup_error.log"
    if (Test-Path $crashLog) {
        Write-Host "   Crash Log Contents:" -ForegroundColor Red
        Get-Content $crashLog | ForEach-Object { Write-Host "     $_" -ForegroundColor Yellow }
    }

    # Check Windows Event Log for details
    try {
        $events = Get-EventLog -LogName Application -Newest 5 -ErrorAction SilentlyContinue | 
            Where-Object { $_.Source -match "NitechSpark|Service Control Manager|\.NET Runtime" }
        foreach ($ev in $events) {
            Write-Host "   Event [$($ev.TimeGenerated)]: $($ev.Message.Trim())" -ForegroundColor Gray
        }
    } catch { }

    Write-Host ""
    Write-Host " You can also test run the agent directly in console mode to see error details:" -ForegroundColor White
    Write-Host "   `"$InstallDir\NitechSpark.MonitoringAgent.exe`"" -ForegroundColor Cyan
    Write-Host "==========================================================" -ForegroundColor Red
}

Write-Host "`nPress Enter or close this window to finish..."
try {
    if ([Environment]::UserInteractive -and $Host.UI -and $Host.UI.RawUI) {
        $null = [Console]::ReadLine()
    }
} catch { }

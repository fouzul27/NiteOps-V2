<#
.SYNOPSIS
    Installs Partum Solutions Windows Monitoring Agent as an automated Windows Service.
.DESCRIPTION
    Creates the service binary folder, sets NTFS ACL permissions (least privilege),
    configures Windows Firewall for Prometheus scraping port, and registers the service using sc.exe.
    Compatible with Windows 7, Windows 10, Windows 11, and Windows Server.
#>
param(
    [string]$InstallDir = "C:\Program Files\PartumSolutions\MonitoringAgent",
    [int]$Port = 9182,
    [string]$ServiceName = "NitechSparkMonitoringAgent",
    [string]$DisplayName = "Partum Solutions Windows Monitoring Agent"
)

# Resolve script path and directory compatibly with PS 2.0 (Win 7) and PS 3.0+ (Win 10/11)
$scriptPath = if ($PSCommandPath) { $PSCommandPath } else { $MyInvocation.MyCommand.Definition }
if (-not $scriptPath) { $scriptPath = $MyInvocation.MyCommand.Path }
$scriptDir = Split-Path -Parent $scriptPath
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

# Enforce Administrator privileges
if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[*] Elevating to Administrator..." -ForegroundColor Yellow
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
    exit
}

Write-Host "=== Installing $DisplayName ===" -ForegroundColor Cyan
Write-Host "Target OS Support: Windows 7, 10, 11 (x86 & x64)" -ForegroundColor Cyan

# 1. Create directory structure
if (-not (Test-Path $InstallDir)) {
    New-Item -Path $InstallDir -ItemType Directory -Force | Out-Null
    Write-Host "[+] Created installation directory: $InstallDir" -ForegroundColor Green
}

# 2. Locate source binaries (prefers release net48/universal or net8.0)
$candidates = @(
    (Join-Path $scriptDir "..\..\deploy\standalone-installer\agent"),
    (Join-Path $scriptDir "..\..\deploy\publish"),
    (Join-Path $scriptDir "..\publish"),
    (Join-Path $scriptDir "..\..\src\NitechSpark.MonitoringAgent\bin\Release\net48"),
    (Join-Path $scriptDir "..\..\src\NitechSpark.MonitoringAgent\bin\Debug\net48"),
    (Join-Path $scriptDir "..\..\src\NitechSpark.MonitoringAgent\bin\Release\net8.0"),
    (Join-Path $scriptDir "..\..\src\NitechSpark.MonitoringAgent\bin\Debug\net8.0")
)

$sourceBinDir = $null
foreach ($c in $candidates) {
    if (Test-Path (Join-Path $c "NitechSpark.MonitoringAgent.exe")) {
        $sourceBinDir = (Resolve-Path $c).Path
        break
    }
}

if (-not $sourceBinDir) {
    Write-Error "Could not find built NitechSpark.MonitoringAgent.exe in any expected directory."
    exit 1
}

# 3. Stop existing service if running (to unlock files)
$existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingService) {
    Write-Host "[*] Stopping running service to update binaries..."
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

Write-Host "[*] Copying agent files from: $sourceBinDir"
Copy-Item -Path "$sourceBinDir\*" -Destination $InstallDir -Recurse -Force

# 4. Secure File Permissions (Least Privilege ACLs)
try {
    Write-Host "[*] Applying secure ACLs (Local Administrators and SYSTEM Full Control only)..."
    $acl = Get-Acl $InstallDir
    $acl.SetAccessRuleProtection($true, $false) # Disable inheritance, remove existing rules

    $adminRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        "BUILTIN\Administrators", "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")
    $systemRule = New-Object System.Security.AccessControl.FileSystemAccessRule(
        "NT AUTHORITY\SYSTEM", "FullControl", "ContainerInherit,ObjectInherit", "None", "Allow")

    $acl.AddAccessRule($adminRule)
    $acl.AddAccessRule($systemRule)
    Set-Acl -Path $InstallDir -AclObject $acl
    Write-Host "[+] File ACL permissions restricted securely." -ForegroundColor Green
} catch {
    Write-Host "[!] Notice: ACL customization skipped or inherited." -ForegroundColor Yellow
}

# 5. Configure Windows Firewall Rule (Supports Win 10/11 & Win 7)
$firewallRuleName = "Partum_MonitoringAgent_Prometheus_9182"
try {
    if (Get-Command New-NetFirewallRule -ErrorAction SilentlyContinue) {
        Get-NetFirewallRule -Name $firewallRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
        New-NetFirewallRule -Name $firewallRuleName `
            -DisplayName "Partum Monitoring Agent (Prometheus Scraping)" `
            -Direction Inbound `
            -Protocol TCP `
            -LocalPort $Port `
            -Action Allow `
            -Profile Any `
            -Description "Permits authorized monitoring servers to scrape Prometheus metrics from Partum Monitoring Agent." | Out-Null
    } else {
        # Windows 7 Fallback using netsh advfirewall
        & netsh advfirewall firewall delete rule name="$firewallRuleName" | Out-Null
        & netsh advfirewall firewall add rule name="$firewallRuleName" dir=in action=allow protocol=TCP localport="$Port" | Out-Null
    }

    # Reserve HTTP URL prefix for System service
    & netsh http add urlacl url="http://*:$Port/" user="NT AUTHORITY\SYSTEM" | Out-Null
    Write-Host "[+] Windows Firewall inbound rule configured for port $Port." -ForegroundColor Green
} catch {
    Write-Host "[!] Warning: Could not configure firewall automatically. Ensure Port $Port is open." -ForegroundColor Yellow
}

# 6. Register Windows Service
$binaryPath = "`"$InstallDir\NitechSpark.MonitoringAgent.exe`""
if (-not (Test-Path "$InstallDir\NitechSpark.MonitoringAgent.exe")) {
    Write-Error "Service executable not found at $binaryPath."
    exit 1
}

$existingService = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingService) {
    Write-Host "[*] Updating existing service registration..."
    & sc.exe config $ServiceName binPath= $binaryPath start= auto | Out-Null
} else {
    Write-Host "[*] Registering service with Service Control Manager (sc.exe)..."
    & sc.exe create $ServiceName binPath= $binaryPath start= auto DisplayName= "`"$DisplayName`"" | Out-Null
}

& sc.exe description $ServiceName "Partum Solutions Windows Monitoring Agent collecting endpoint idle and UltraViewer session metrics for Prometheus." | Out-Null

# Configure failure recovery: restart after 10s on failure
& sc.exe failure $ServiceName reset= 86400 actions= restart/10000/restart/30000/restart/60000 | Out-Null

# 7. Start Service
Write-Host "[*] Starting service: $ServiceName..."
Start-Service -Name $ServiceName
Start-Sleep -Seconds 2

$status = (Get-Service -Name $ServiceName).Status
if ($status -eq "Running") {
    Write-Host "[SUCCESS] $DisplayName is successfully installed and RUNNING!" -ForegroundColor Green
    Write-Host "Scrape endpoint: http://localhost:$Port/metrics" -ForegroundColor Cyan
    Write-Host "Health check:    http://localhost:$Port/health" -ForegroundColor Cyan
} else {
    Write-Host "[!] Warning: Service status is $status. Check Windows Application Event Logs for details." -ForegroundColor Yellow
}

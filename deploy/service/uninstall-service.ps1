<#
.SYNOPSIS
    Uninstalls Partum Solutions Windows Monitoring Agent, removes firewall rules, and cleans directory.
    Compatible with Windows 7, Windows 10, Windows 11, and Windows Server.
#>
param(
    [string]$InstallDir = "C:\Program Files\PartumSolutions\MonitoringAgent",
    [string]$ServiceName = "NitechSparkMonitoringAgent",
    [string]$FirewallRuleName = "Partum_MonitoringAgent_Prometheus_9182"
)

# Resolve script path compatibly with PS 2.0 (Win 7) and PS 3.0+ (Win 10/11)
$scriptPath = if ($PSCommandPath) { $PSCommandPath } else { $MyInvocation.MyCommand.Definition }
if (-not $scriptPath) { $scriptPath = $MyInvocation.MyCommand.Path }

if (-not ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    Write-Host "[*] Elevating to Administrator..." -ForegroundColor Yellow
    Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$scriptPath`""
    exit
}

Write-Host "=== Uninstalling Partum Solutions Monitoring Agent ===" -ForegroundColor Yellow

# 1. Stop and Delete Service
$service = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($service) {
    Write-Host "[*] Stopping service $ServiceName..."
    Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2

    Write-Host "[*] Deleting service registration..."
    & sc.exe delete $ServiceName | Out-Null
    Write-Host "[+] Service removed from Service Control Manager." -ForegroundColor Green
}

# 2. Remove Firewall Rule & HTTP reservation
Write-Host "[*] Removing Windows Firewall rule and HTTP URL reservations..."
try {
    if (Get-Command Remove-NetFirewallRule -ErrorAction SilentlyContinue) {
        Get-NetFirewallRule -Name $FirewallRuleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    } else {
        & netsh advfirewall firewall delete rule name="$FirewallRuleName" | Out-Null
    }
    & netsh http delete urlacl url="http://*:9182/" | Out-Null
    Write-Host "[+] Firewall rule and HTTP ACL removed." -ForegroundColor Green
} catch { }

# 3. Clean Files
if (Test-Path $InstallDir) {
    Write-Host "[*] Removing installation folder $InstallDir..."
    Remove-Item -Path $InstallDir -Recurse -Force -ErrorAction SilentlyContinue
    Write-Host "[+] Installation files removed." -ForegroundColor Green
}

Write-Host "[SUCCESS] Uninstallation complete." -ForegroundColor Green

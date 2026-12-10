<#
.SYNOPSIS
    Starts the Monitoring Agent interactively in the current console for rapid testing with VirtualBox.
    Compatible with Windows 7, Windows 10, Windows 11.
#>
param(
    [int]$IdleThresholdSeconds = 60 # Set to 60s for rapid testing during evaluation
)

$scriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
if (-not $scriptDir) { $scriptDir = (Get-Location).Path }

Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "  Partum Solutions - Monitoring Agent Interactive Test   " -ForegroundColor Cyan
Write-Host "  Compatible with Windows 7, Windows 10, and Windows 11   " -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan

# Detect Host IPs (Win 10/11 Get-NetIPAddress with Win 7 .NET DNS fallback)
Write-Host "`n[1] Detecting Laptop IP addresses for VirtualBox scraping:" -ForegroundColor Yellow
$ipList = @()
if (Get-Command Get-NetIPAddress -ErrorAction SilentlyContinue) {
    $ipList = Get-NetIPAddress -AddressFamily IPv4 | 
        Where-Object { $_.InterfaceAlias -notlike "*Loopback*" -and $_.IPAddress -notlike "169.254*" } | 
        ForEach-Object { [PSCustomObject]@{ Interface = $_.InterfaceAlias; IP = $_.IPAddress } }
} else {
    $ipList = [System.Net.Dns]::GetHostAddresses([System.Net.Dns]::GetHostName()) | 
        Where-Object { $_.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork -and -not [System.Net.IPAddress]::IsLoopback($_) -and $_.IPAddressToString -notlike "169.254*" } | 
        ForEach-Object { [PSCustomObject]@{ Interface = "NetworkAdapter"; IP = $_.IPAddressToString } }
}

foreach ($item in $ipList) {
    Write-Host "    -> $($item.Interface): $($item.IP):9182" -ForegroundColor Green
}

$primaryIp = if ($ipList.Count -gt 0) { $ipList[0].IP } else { "127.0.0.1" }

Write-Host "`n[2] In your VirtualBox VM, add this to /etc/prometheus/prometheus.yml:" -ForegroundColor Yellow
Write-Host @"
  - job_name: 'partum_windows_laptop'
    metrics_path: '/metrics'
    static_configs:
      - targets: ['$primaryIp:9182']
"@ -ForegroundColor Gray

Write-Host "`n[3] Testing Idle Threshold configured to: $IdleThresholdSeconds seconds (for fast verification)" -ForegroundColor Yellow
Write-Host "    Press Ctrl+C at any time to stop testing.`n" -ForegroundColor DarkGray

# Locate agent executable
$candidates = @(
    (Join-Path $scriptDir "deploy\standalone-installer\agent\NitechSpark.MonitoringAgent.exe"),
    (Join-Path $scriptDir "deploy\publish\NitechSpark.MonitoringAgent.exe"),
    (Join-Path $scriptDir "src\NitechSpark.MonitoringAgent\bin\Debug\net48\NitechSpark.MonitoringAgent.exe"),
    (Join-Path $scriptDir "src\NitechSpark.MonitoringAgent\bin\Release\net48\NitechSpark.MonitoringAgent.exe"),
    (Join-Path $scriptDir "src\NitechSpark.MonitoringAgent\bin\Debug\net8.0\NitechSpark.MonitoringAgent.exe")
)

$exePath = $null
foreach ($c in $candidates) {
    if (Test-Path $c) {
        $exePath = $c
        break
    }
}

if (-not $exePath) {
    Write-Error "No compiled NitechSpark.MonitoringAgent.exe found. Run 'dotnet build NitechSpark.Monitoring.sln' first."
    exit 1
}

# Update appsettings.json temporarily for fast testing if requested
$configDir = Split-Path -Parent $exePath
$configPath = Join-Path $configDir "appsettings.json"
if (Test-Path $configPath) {
    try {
        $json = Get-Content $configPath -Raw | ConvertFrom-Json
        $json.MonitoringAgent.IdleThresholdSeconds = $IdleThresholdSeconds
        $json | ConvertTo-Json -Depth 5 | Set-Content $configPath
    } catch { }
}

# Run the agent
Write-Host "[*] Launching: $exePath" -ForegroundColor Cyan
& $exePath

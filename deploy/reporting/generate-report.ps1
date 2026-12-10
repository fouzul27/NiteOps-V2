<#
.SYNOPSIS
    Partum Solutions - Remote Activity & UltraViewer Compliance Report Generator (PowerShell Edition)
    Queries Prometheus API and outputs CSV and HTML reports for management.

.PARAMETER PrometheusUrl
    Base URL of the Prometheus server (e.g. http://10.109.2.189:9090 or http://localhost:9090)

.PARAMETER OutputDir
    Directory where reports are stored (default: .\reports)
#>
[CmdletBinding()]
param(
    [string]$PrometheusUrl = "http://10.109.2.189:9090",
    [string]$OutputDir = "$PSScriptRoot\reports"
)

function Query-Prometheus {
    param([string]$Query)
    $encoded = [Uri]::EscapeDataString($Query)
    $uri = "$PrometheusUrl/api/v1/query?query=$encoded"
    try {
        $res = Invoke-RestMethod -Uri $uri -Method Get -TimeoutSec 10 -ErrorAction Stop
        if ($res.status -eq 'success') {
            return $res.data.result
        }
    }
    catch {
        Write-Warning "Query failed: $Query. Error: $_"
    }
    return @()
}

function Format-Sec {
    param([double]$Seconds)
    if ($Seconds -le 0) { return "0s" }
    $ts = [TimeSpan]::FromSeconds($Seconds)
    if ($ts.TotalHours -ge 1) {
        return "$([Math]::Floor($ts.TotalHours))h $($ts.Minutes)m"
    }
    if ($ts.TotalMinutes -ge 1) {
        return "$($ts.Minutes)m $($ts.Seconds)s"
    }
    return "$($ts.Seconds)s"
}

if (-not (Test-Path $OutputDir)) {
    New-Item -ItemType Directory -Path $OutputDir -Force | Out-Null
}

$nowStr = Get-Date -Format "yyyyMMdd_HHmmss"
Write-Host "[*] Connecting to Prometheus at: $PrometheusUrl"

$upResults = Query-Prometheus -Query "nitechspark_monitor_agent_up"
$procResults = Query-Prometheus -Query "nitechspark_ultraviewer_process_running"
$sessionResults = Query-Prometheus -Query "nitechspark_ultraviewer_session_active"
$idleResults = Query-Prometheus -Query "nitechspark_endpoint_idle_seconds"
$durationResults = Query-Prometheus -Query "nitechspark_ultraviewer_session_duration_seconds"
$alertResults = Query-Prometheus -Query "ALERTS{alertname='UltraViewerActiveSessionIdleExceeded', alertstate='firing'}"

$hosts = @{}

foreach ($item in $upResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    $hosts[$h] = [PSCustomObject]@{
        Host = $h
        AgentUp = ($item.value[1] -eq "1")
        UvRunning = $false
        SessionActive = $false
        IdleSeconds = 0.0
        SessionDurationSec = 0.0
        AlertFiring = $false
    }
}

foreach ($item in $procResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    if ($hosts.ContainsKey($h)) { $hosts[$h].UvRunning = ($item.value[1] -eq "1") }
}

foreach ($item in $sessionResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    if ($hosts.ContainsKey($h)) { $hosts[$h].SessionActive = ($item.value[1] -eq "1") }
}

foreach ($item in $idleResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    if ($hosts.ContainsKey($h)) { $hosts[$h].IdleSeconds = [double]$item.value[1] }
}

foreach ($item in $durationResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    if ($hosts.ContainsKey($h)) { $hosts[$h].SessionDurationSec = [double]$item.value[1] }
}

foreach ($item in $alertResults) {
    $h = if ($item.metric.host) { $item.metric.host } else { $item.metric.instance }
    if ($hosts.ContainsKey($h)) { $hosts[$h].AlertFiring = $true }
}

$reportRows = @()
foreach ($entry in $hosts.Values) {
    $risk = "NORMAL"
    $notes = "Compliant activity"

    if (-not $entry.AgentUp) {
        $risk = "OFFLINE"
        $notes = "Agent unreachable or computer offline"
    }
    elseif ($entry.AlertFiring -or ($entry.SessionActive -and $entry.IdleSeconds -gt 300)) {
        $risk = "CRITICAL VIOLATION"
        $notes = "Unattended session with idle duration $(Format-Sec $entry.IdleSeconds)"
    }
    elseif ($entry.SessionActive) {
        $risk = "ACTIVE SESSION"
        $notes = "Remote session active for $(Format-Sec $entry.SessionDurationSec)"
    }
    elseif ($entry.UvRunning) {
        $risk = "DORMANT APP"
        $notes = "UltraViewer application open without active remote session"
    }

    $reportRows += [PSCustomObject]@{
        Workstation         = $entry.Host
        AgentStatus         = if ($entry.AgentUp) { "ONLINE" } else { "OFFLINE" }
        UltraViewerProcess  = if ($entry.UvRunning) { "OPEN" } else { "CLOSED" }
        SessionState        = if ($entry.SessionActive) { "ACTIVE" } else { "INACTIVE" }
        CurrentIdleTime     = Format-Sec $entry.IdleSeconds
        SessionDuration     = Format-Sec $entry.SessionDurationSec
        RiskLevel           = $risk
        ComplianceNotes     = $notes
    }
}

$csvPath = Join-Path $OutputDir "Partum_Compliance_Report_$nowStr.csv"
$reportRows | Export-Csv -Path $csvPath -NoTypeInformation -Encoding UTF8
Write-Host "[+] CSV Report generated successfully: $csvPath" -ForegroundColor Green

# Quick Console Summary
Write-Host "`n=== PARTUM SOLUTIONS FLEET COMPLIANCE SUMMARY ===" -ForegroundColor Cyan
$reportRows | Format-Table -AutoSize

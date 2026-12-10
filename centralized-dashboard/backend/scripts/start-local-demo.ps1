[CmdletBinding()]
param(
    [int]$DbPort = 55440,
    [string]$DbName = 'niteops_demo_local',
    [string]$PgBin = 'C:\Program Files\PostgreSQL\18\bin',
    [string]$StateDir = $(Join-Path $env:LOCALAPPDATA 'NiteOps'),
    [string]$DataDir = '',
    [int]$BackendPort = 5000,
    [int]$FrontendPort = 3030,
    [switch]$ResetDatabase,
    [switch]$SmokeTestOnly,
    [switch]$NonInteractive
)

$ErrorActionPreference = 'Stop'

# Safety guard: never target the standard local development or default 5432 cluster.
if ($DbName -eq 'niteops_v2' -or $DbPort -eq 5432) {
    throw "Refusing to target default development database '$DbName' or port $DbPort. Use an isolated demo DB and unused port."
}

$backendDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$frontendDir = (Resolve-Path (Join-Path $backendDir '..')).Path
$demoStateDir = $StateDir
if (-not $DataDir) { $DataDir = Join-Path $demoStateDir 'demo_pg_data' }
$demoLogDir = Join-Path $demoStateDir 'logs'
$demoUploadsDir = Join-Path $demoStateDir 'demo_attachments'
$credentialsFile = Join-Path $demoStateDir 'demo-credentials.txt'
$clusterSecretFile = Join-Path $demoStateDir 'demo-cluster.sec.json'
$pgLogFile = Join-Path $demoLogDir 'demo-postgres.log'
$backendOutLog = Join-Path $demoLogDir 'demo-backend-out.log'
$backendErrLog = Join-Path $demoLogDir 'demo-backend-err.log'
$frontendOutLog = Join-Path $demoLogDir 'demo-frontend-out.log'
$frontendErrLog = Join-Path $demoLogDir 'demo-frontend-err.log'
$pwFile = Join-Path $demoStateDir "demo_pw_$([System.Guid]::NewGuid().ToString('N')).tmp"

if (-not (Test-Path (Join-Path $PgBin 'pg_ctl.exe'))) {
    throw "PostgreSQL binaries not found at '$PgBin'. Pass -PgBin to specify PostgreSQL bin directory."
}

New-Item -ItemType Directory -Force -Path $demoStateDir, $demoLogDir, $demoUploadsDir | Out-Null

function New-RandomHex([int]$bytes = 32) {
    $buffer = New-Object byte[] $bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buffer) } finally { $rng.Dispose() }
    return -join ($buffer | ForEach-Object { $_.ToString('x2') })
}

function New-RandomPassword {
    $upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
    $lower = 'abcdefghijkmnopqrstuvwxyz'
    $digits = '23456789'
    $special = '!@#$%^&*'
    $all = "$upper$lower$digits$special"
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $bytes = New-Object byte[] 16
        $rng.GetBytes($bytes)
        $chars = @(
            $upper[$bytes[0] % $upper.Length],
            $lower[$bytes[1] % $lower.Length],
            $digits[$bytes[2] % $digits.Length],
            $special[$bytes[3] % $special.Length]
        )
        for ($i = 4; $i -lt 16; $i++) {
            $chars += $all[$bytes[$i] % $all.Length]
        }
        return -join ($chars | Sort-Object { Get-Random })
    } finally {
        $rng.Dispose()
    }
}

$migUser = 'niteops_migrator'
$runUser = 'niteops_runtime'
$pgStarted = $false
$backendProc = $null
$frontendProc = $null

function Protect-DemoSecret([string]$plain) {
    $sec = ConvertTo-SecureString -String $plain -AsPlainText -Force
    return ConvertFrom-SecureString -SecureString $sec
}

function Unprotect-DemoSecret([string]$cipher) {
    $sec = ConvertTo-SecureString -String $cipher
    $ptr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
    try { return [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Normalize-FilesystemPath([string]$pathValue) {
    if ([string]::IsNullOrWhiteSpace($pathValue)) { return '' }
    try {
        return [System.IO.Path]::GetFullPath($pathValue.Trim()).TrimEnd('\', '/').ToLowerInvariant()
    } catch {
        return $pathValue.Trim().Replace('/', '\').TrimEnd('\').ToLowerInvariant()
    }
}

function Invoke-PgCtl {
    param(
        [string[]]$Arguments
    )

    $pgCtlPath = Join-Path $PgBin 'pg_ctl.exe'
    $prevPref = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    $outputLines = @()
    try {
        if ($Arguments -contains 'start') {
            # Avoid -Wait and pipeline capture on `pg_ctl start`: on Windows PowerShell 5.1,
            # Start-Process -Wait or pipeline capture waits on the detached postgres.exe handles.
            $quotedArgs = ($Arguments | ForEach-Object {
                if ($_ -match '\s') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ }
            }) -join ' '
            $proc = Start-Process -FilePath $pgCtlPath -ArgumentList $quotedArgs -PassThru -WindowStyle Hidden
            for ($w = 0; $w -lt 120 -and -not $proc.HasExited; $w++) {
                Start-Sleep -Milliseconds 250
            }
            if (-not $proc.HasExited) {
                throw "pg_ctl start timed out after 30 seconds while waiting for PostgreSQL startup."
            }
            $exitCode = $proc.ExitCode
        } else {
            $outputLines = & $pgCtlPath @Arguments 2>&1
            $exitCode = $LASTEXITCODE
        }
    } finally {
        $ErrorActionPreference = $prevPref
    }

    $stdoutLines = @()
    $stderrLines = @()
    foreach ($item in @($outputLines)) {
        if ($item -is [System.Management.Automation.ErrorRecord]) {
            $stderrLines += $item.ToString()
        } elseif ($null -ne $item) {
            $stdoutLines += $item.ToString()
        }
    }

    return [PSCustomObject]@{
        ExitCode = $exitCode
        StdOut = ($stdoutLines -join "`n").Trim()
        StdErr = ($stderrLines -join "`n").Trim()
    }
}

function Get-ProcessCommandLineSafe([int]$processId) {
    try {
        $cim = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
        if ($cim -and $cim.CommandLine) { return "$($cim.CommandLine)" }
    } catch {}
    return ''
}

function Get-PostgresProcessesForDataDir([string]$targetDataDir) {
    $normTarget = Normalize-FilesystemPath $targetDataDir
    $slashTarget = $normTarget.Replace('\', '/')
    try {
        $procs = Get-CimInstance Win32_Process -Filter "Name = 'postgres.exe'" -ErrorAction Stop
        if ($procs) {
            return @($procs | Where-Object {
                $cmd = "$($_.CommandLine)".ToLowerInvariant()
                $cmd.Contains($normTarget) -or $cmd.Contains($slashTarget)
            })
        }
    } catch {}
    return @()
}

function Test-LocalPortListening([int]$port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $port, $null, $null)
        if ($iar.AsyncWaitHandle.WaitOne(200, $false)) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

try {
    # Pre-flight: inspect postmaster.pid carefully before touching any lock file or process.
    $normalizedDataDir = Normalize-FilesystemPath $DataDir
    $postmasterPid = Join-Path $DataDir 'postmaster.pid'
    if (Test-Path $postmasterPid) {
        $pidLines = @(Get-Content -Path $postmasterPid -ErrorAction Stop)
        $rawPid = if ($pidLines.Count -ge 1) { "$($pidLines[0])".Trim() } else { '' }
        $pidDataDir = if ($pidLines.Count -ge 2) { Normalize-FilesystemPath "$($pidLines[1])" } else { '' }
        $pidPortText = if ($pidLines.Count -ge 4) { "$($pidLines[3])".Trim() } else { '' }

        if ($pidDataDir -and $pidDataDir -ne $normalizedDataDir) {
            throw "PostgreSQL lock file '$postmasterPid' references a different data directory ('$($pidLines[1])' != '$DataDir'). Refusing to modify or stop an unrelated cluster."
        }
        if ($pidPortText -and $pidPortText -match '^\d+$' -and ([int]$pidPortText -ne $DbPort)) {
            throw "PostgreSQL lock file '$postmasterPid' references port $pidPortText instead of configured demo port $DbPort. Refusing to modify or stop an unrelated cluster."
        }

        $matchedPostgresProc = $null
        if ($rawPid -match '^\d+$') {
            $parsedPid = [int]$rawPid
            $osProc = Get-Process -Id $parsedPid -ErrorAction SilentlyContinue
            if ($osProc -and $osProc.ProcessName -match '^postgres$') {
                $cmdLower = (Get-ProcessCommandLineSafe $parsedPid).ToLowerInvariant()
                $slashTarget = $normalizedDataDir.Replace('\', '/')
                if (-not $cmdLower -or $cmdLower.Contains($normalizedDataDir) -or $cmdLower.Contains($slashTarget)) {
                    $matchedPostgresProc = $osProc
                } else {
                    throw "PID $parsedPid in '$postmasterPid' belongs to an unrelated PostgreSQL process ($cmdLower). Refusing to stop it."
                }
            }
        }

        $pgCtlStatus = Invoke-PgCtl -Arguments @('-D', $DataDir, 'status')
        $activeDirProcs = Get-PostgresProcessesForDataDir $DataDir

        if ($matchedPostgresProc -or $pgCtlStatus.ExitCode -eq 0 -or $activeDirProcs.Count -gt 0) {
            Write-Host "Stopping existing active demo PostgreSQL instance for '$DataDir' (PID $rawPid)..."
            $stopRes = Invoke-PgCtl -Arguments @('-D', $DataDir, 'stop', '-m', 'fast')
            if ($stopRes.ExitCode -ne 0) {
                throw "Failed to stop active demo PostgreSQL instance (exit $($stopRes.ExitCode)): $($stopRes.StdErr). Lock file preserved. Recovery: inspect '$pgLogFile' or stop PID $rawPid safely before retrying."
            }
            for ($w = 0; $w -lt 20 -and (Test-Path $postmasterPid); $w++) {
                Start-Sleep -Milliseconds 200
            }
            if (Test-Path $postmasterPid) {
                throw "Active PostgreSQL stopped but '$postmasterPid' still exists. Check running postgres.exe processes before removing or backing up the lock file."
            }
        } else {
            $staleStamp = Get-Date -Format 'yyyyMMddHHmmss'
            $staleBackup = Join-Path $DataDir "postmaster.pid.stale-$staleStamp.bak"
            Write-Host "Confirmed stale PostgreSQL PID file ('$postmasterPid', PID '$rawPid' not active). Preserving backup at '$staleBackup'..."
            Move-Item -Path $postmasterPid -Destination $staleBackup -Force
        }
    }

    $occupied = $null
    $cimAvailable = $true
    try {
        $occupied = Get-NetTCPConnection -LocalPort $DbPort, $BackendPort, $FrontendPort -State Listen -ErrorAction Stop
    } catch {
        $cimAvailable = $false
    }

    if ($cimAvailable -and $occupied) {
        $ownPids = $occupied | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($procId in $ownPids) {
            $osProc = Get-Process -Id $procId -ErrorAction SilentlyContinue
            $procName = if ($osProc) { $osProc.ProcessName } else { 'unknown' }
            $cmdLine = Get-ProcessCommandLineSafe $procId
            $slashTarget = $normalizedDataDir.Replace('\', '/')
            $isDemoPostgres = $procName -match '^postgres$' -and (
                $cmdLine.ToLowerInvariant().Contains($normalizedDataDir) -or
                $cmdLine.ToLowerInvariant().Contains($slashTarget)
            )
            $isDemoNode = $procName -match '^node$' -and (
                $cmdLine -match 'src/server\.js|vite\.js'
            )
            if (-not ($isDemoPostgres -or $isDemoNode)) {
                throw "Port conflict: unrelated process PID $procId ($procName) is already listening on one of ports $DbPort, $BackendPort, $FrontendPort. Stop the conflicting process or choose unused -DbPort/-BackendPort/-FrontendPort values."
            }
            if ($isDemoPostgres) {
                throw "PostgreSQL process PID $procId for '$DataDir' is still listening on port $DbPort. Run 'pg_ctl -D `"$DataDir`" stop -m fast' and retry."
            }
            Write-Host "Stopping stale NiteOps demo process PID $procId ($procName)..."
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        }
        try {
            $selfProc = Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction Stop
            $selfParent = if ($selfProc) { $selfProc.ParentProcessId } else { 0 }
            Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction Stop |
                Where-Object {
                    $_.ProcessId -ne $PID -and
                    $_.ProcessId -ne $selfParent -and
                    $_.CommandLine -match 'start-local-demo\.ps1' -and
                    ($null -eq $selfProc -or $_.CreationDate -lt $selfProc.CreationDate)
                } |
                ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        } catch {}
        Start-Sleep -Milliseconds 500
    } elseif (-not $cimAvailable) {
        foreach ($p in @($DbPort, $BackendPort, $FrontendPort)) {
            if (Test-LocalPortListening $p) {
                throw "Port conflict: port $p is already in use on 127.0.0.1. Stop the existing listener or pass unused -DbPort/-BackendPort/-FrontendPort values."
            }
        }
    }

    if ($ResetDatabase -and (Test-Path $DataDir)) {
        Write-Host 'Resetting isolated demo PostgreSQL data directory...'
        Remove-Item -Recurse -Force $DataDir
        Remove-Item -Force $clusterSecretFile -ErrorAction SilentlyContinue
    }

    $needsInit = -not (Test-Path (Join-Path $DataDir 'PG_VERSION'))
    if ($needsInit) {
        $migPass = New-RandomPassword
        $runPass = New-RandomPassword
        $jwtSecret = New-RandomHex 32
        $mfaKey = New-RandomHex 32

        $clusterSecrets = @{
            migPass = Protect-DemoSecret $migPass
            runPass = Protect-DemoSecret $runPass
            jwtSecret = Protect-DemoSecret $jwtSecret
            mfaKey = Protect-DemoSecret $mfaKey
        } | ConvertTo-Json
        Set-Content -Path $clusterSecretFile -Value $clusterSecrets -Encoding UTF8

        Write-Host "Initializing isolated PostgreSQL demo cluster on 127.0.0.1:$DbPort..."
        Set-Content -Path $pwFile -Value $migPass -Encoding ASCII
        & (Join-Path $PgBin 'initdb.exe') -D $DataDir -U $migUser --auth=scram-sha-256 --pwfile=$pwFile -E UTF8 | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "initdb failed with exit code $LASTEXITCODE" }
        Remove-Item -Force $pwFile -ErrorAction SilentlyContinue
    } else {
        if (-not (Test-Path $clusterSecretFile)) {
            throw "Existing cluster at '$DataDir' lacks DPAPI cluster credential metadata ('$clusterSecretFile'). Re-run once with -ResetDatabase to initialize reusable local demo credentials."
        }
        $saved = Get-Content -Path $clusterSecretFile -Raw | ConvertFrom-Json
        $migPass = Unprotect-DemoSecret $saved.migPass
        $runPass = Unprotect-DemoSecret $saved.runPass
        $jwtSecret = Unprotect-DemoSecret $saved.jwtSecret
        $mfaKey = Unprotect-DemoSecret $saved.mfaKey
        Write-Host "Using existing isolated PostgreSQL demo data directory ($DataDir) and preserved demo credentials."
    }

    Write-Host "Starting isolated PostgreSQL cluster on 127.0.0.1:$DbPort..."
    $startRes = Invoke-PgCtl -Arguments @('-D', $DataDir, '-l', $pgLogFile, '-o', "-p $DbPort -h 127.0.0.1", 'start')
    if ($startRes.ExitCode -ne 0) {
        throw "PostgreSQL failed to start (exit code $($startRes.ExitCode)): $($startRes.StdErr). Recovery: inspect '$pgLogFile' and verify port $DbPort is free and '$DataDir' permissions are intact."
    }
    $pgStarted = $true

    $pgIsReadyExe = Join-Path $PgBin 'pg_isready.exe'
    if (Test-Path $pgIsReadyExe) {
        & $pgIsReadyExe -h 127.0.0.1 -p $DbPort -U $migUser -q
        if ($LASTEXITCODE -ne 0) {
            throw "PostgreSQL started but failed pg_isready on 127.0.0.1:$DbPort. Inspect '$pgLogFile'."
        }
    }

    $env:PGPASSWORD = $migPass
    $dbExists = & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p $DbPort -U $migUser -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$DbName';"
    if ($LASTEXITCODE -ne 0) { throw 'Failed to verify demo PostgreSQL database.' }

    & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p $DbPort -U $migUser -d postgres -v ON_ERROR_STOP=1 -c "DO `$`$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '$runUser') THEN CREATE ROLE $runUser LOGIN PASSWORD '$runPass' NOSUPERUSER NOCREATEDB NOCREATEROLE; ELSE ALTER ROLE $runUser WITH PASSWORD '$runPass' NOSUPERUSER NOCREATEDB NOCREATEROLE; END IF; END `$`$;" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Failed to configure niteops_runtime role.' }

    if ($dbExists -ne '1') {
        & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p $DbPort -U $migUser -d postgres -v ON_ERROR_STOP=1 -c "CREATE DATABASE $DbName OWNER $migUser;" | Out-Null
        if ($LASTEXITCODE -ne 0) { throw "Failed to create demo database $DbName" }
    }

    Push-Location $backendDir
    try {
        $env:NODE_ENV = 'development'
        $env:DB_HOST = '127.0.0.1'
        $env:DB_PORT = "$DbPort"
        $env:DB_NAME = $DbName
        $env:DB_SSL = 'false'
        $env:DB_MIGRATION_MODE = 'true'
        $env:DB_MIGRATION_USER = $migUser
        $env:DB_MIGRATION_PASSWORD = $migPass
        Remove-Item Env:DB_USER -ErrorAction SilentlyContinue
        Remove-Item Env:DB_PASSWORD -ErrorAction SilentlyContinue

        Write-Host 'Applying database migrations (001-023) with migration role...'
        node database/migrate.js
        if ($LASTEXITCODE -ne 0) { throw "Migrations failed with exit code $LASTEXITCODE" }

        Remove-Item Env:DB_MIGRATION_MODE, Env:DB_MIGRATION_USER, Env:DB_MIGRATION_PASSWORD, Env:PGPASSWORD -ErrorAction SilentlyContinue
        $env:DB_USER = $runUser
        $env:DB_PASSWORD = $runPass

        Write-Host 'Initializing idempotent synthetic demo data...'
        $env:DEMO_ENV_ENABLED = 'true'
        $env:DEMO_CREDENTIALS_FILE = $credentialsFile
        node scripts/initialize-demo.js
        if ($LASTEXITCODE -ne 0) { throw "Demo initialization failed ($LASTEXITCODE)" }
        Remove-Item Env:DEMO_ENV_ENABLED, Env:DEMO_CREDENTIALS_FILE -ErrorAction SilentlyContinue
        Write-Host "Synthetic demo data initialized. Credentials saved locally outside repository: $credentialsFile"

        $env:PORT = "$BackendPort"
        $env:FRONTEND_ORIGIN = "http://localhost:$FrontendPort"
        $env:JWT_SECRET = $jwtSecret
        $env:JWT_EXPIRES_IN = '1h'
        $env:MFA_ENCRYPTION_KEY = $mfaKey
        $env:ATTACHMENT_STORAGE_DRIVER = 'local'
        $env:ATTACHMENT_LOCAL_ROOT = $demoUploadsDir
        $env:ATTACHMENT_SCAN_DRIVER = 'disabled'

        Write-Host "Starting backend server on http://127.0.0.1:$BackendPort (role: $runUser)..."
        $env:NODE_ENV = 'development'
        $backendProc = Start-Process -FilePath 'node' -ArgumentList 'src/server.js' -WorkingDirectory $backendDir -RedirectStandardOutput $backendOutLog -RedirectStandardError $backendErrLog -PassThru -WindowStyle Hidden

        $healthy = $false
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 300
            if ($backendProc.HasExited) {
                throw "Backend process exited prematurely (exit code $($backendProc.ExitCode)). Inspect logs: $backendErrLog"
            }
            try {
                $h = Invoke-RestMethod -Uri "http://127.0.0.1:$BackendPort/api/health" -Method Get -TimeoutSec 2
                $r = Invoke-RestMethod -Uri "http://127.0.0.1:$BackendPort/api/ready" -Method Get -TimeoutSec 2
                if ($h.success -and $r.success) {
                    $healthy = $true
                    break
                }
            } catch {}
        }
        if (-not $healthy) {
            throw "Backend health/readiness check failed. Inspect logs: $backendErrLog"
        }
        Write-Host "Verified backend /api/health and /api/ready on http://127.0.0.1:$BackendPort"

        Write-Host "Starting Vite frontend server on http://localhost:$FrontendPort..."
        $viteBin = Join-Path $frontendDir 'node_modules\vite\bin\vite.js'
        $frontendProc = Start-Process -FilePath 'node' -ArgumentList "`"$viteBin`" --host localhost --port $FrontendPort --strictPort" -WorkingDirectory $frontendDir -RedirectStandardOutput $frontendOutLog -RedirectStandardError $frontendErrLog -PassThru -WindowStyle Hidden

        $feReady = $false
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 300
            if ($frontendProc.HasExited) {
                throw "Frontend Vite process exited prematurely (exit code $($frontendProc.ExitCode)). Inspect logs: $frontendErrLog"
            }
            try {
                $resp = Invoke-WebRequest -Uri "http://localhost:$FrontendPort/" -UseBasicParsing -TimeoutSec 2
                if ($resp.StatusCode -eq 200) {
                    $feReady = $true
                    break
                }
            } catch {}
        }
        if (-not $feReady) {
            throw "Frontend dev server failed to start on http://localhost:$FrontendPort. Inspect logs: $frontendErrLog"
        }

        Write-Host "`nNiteOps Demo Environment Running:"
        Write-Host "  Browser URL : http://localhost:$FrontendPort"
        Write-Host "  Backend API : http://127.0.0.1:$BackendPort (DB: 127.0.0.1:$DbPort/$DbName as $runUser)"
        Write-Host "  Credentials : $credentialsFile"

        if (-not $SmokeTestOnly) {
            if ($NonInteractive) {
                while ($true) {
                    if ($backendProc.HasExited -or $frontendProc.HasExited) {
                        throw 'Demo backend or frontend child process exited unexpectedly.'
                    }
                    Start-Sleep -Seconds 2
                }
            } else {
                Write-Host "`nPress Ctrl+C (or Enter) to shut down backend, frontend, and isolated PostgreSQL cleanly."
                Read-Host | Out-Null
            }
        }
    } finally {
        Pop-Location
    }
} finally {
    Write-Host "`nShutting down NiteOps demo services cleanly..."
    if ($frontendProc -and -not $frontendProc.HasExited) {
        Stop-Process -Id $frontendProc.Id -Force -ErrorAction SilentlyContinue
        try { $frontendProc.WaitForExit(3000) | Out-Null } catch {}
    }
    if ($backendProc -and -not $backendProc.HasExited) {
        Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
        try { $backendProc.WaitForExit(3000) | Out-Null } catch {}
    }
    if ($pgStarted) {
        $pgStatus = Invoke-PgCtl -Arguments @('-D', $DataDir, 'status')
        if ($pgStatus.ExitCode -eq 0) {
            $stopOut = Invoke-PgCtl -Arguments @('-D', $DataDir, 'stop', '-m', 'fast')
            if ($stopOut.ExitCode -ne 0) {
                Write-Warning "PostgreSQL clean shutdown returned exit $($stopOut.ExitCode): $($stopOut.StdErr)"
            }
        }
    }
}

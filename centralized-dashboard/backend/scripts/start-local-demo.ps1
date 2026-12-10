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

try {
    # Pre-flight: clear stale NiteOps demo listeners (or fail fast on unrelated port conflicts) BEFORE touching data.
    $postmasterPid = Join-Path $DataDir 'postmaster.pid'
    if (Test-Path $postmasterPid) {
        Write-Host "Stopping existing PostgreSQL instance for '$DataDir'..."
        & (Join-Path $PgBin 'pg_ctl.exe') -D $DataDir stop -m fast 2>$null | Out-Null
        Start-Sleep -Milliseconds 300
    }

    $occupied = Get-NetTCPConnection -LocalPort $DbPort, $BackendPort, $FrontendPort -State Listen -ErrorAction SilentlyContinue
    if ($occupied) {
        $ownPids = $occupied | Select-Object -ExpandProperty OwningProcess -Unique
        foreach ($procId in $ownPids) {
            $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
            $cmdLine = if ($procInfo) { "$($procInfo.CommandLine)" } else { '' }
            $isNiteOpsDemo = $cmdLine -match 'src/server\.js|vite\.js|demo_pg_data|start-local-demo\.ps1'
            if (-not $isNiteOpsDemo) {
                throw "Port conflict: non-NiteOps process PID $procId ($($procInfo.Name)) is already listening on one of ports $DbPort, $BackendPort, $FrontendPort."
            }
            Write-Host "Stopping stale NiteOps demo process PID $procId ($($procInfo.Name))..."
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
        }
        # Also stop older stale parent start-local-demo.ps1 wrappers if still waiting
        $selfProc = Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction SilentlyContinue
        $selfParent = if ($selfProc) { $selfProc.ParentProcessId } else { 0 }
        Get-CimInstance Win32_Process -Filter "Name = 'powershell.exe'" -ErrorAction SilentlyContinue |
            Where-Object {
                $_.ProcessId -ne $PID -and
                $_.ProcessId -ne $selfParent -and
                $_.CommandLine -match 'start-local-demo\.ps1' -and
                ($null -eq $selfProc -or $_.CreationDate -lt $selfProc.CreationDate)
            } |
            ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 500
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
    & (Join-Path $PgBin 'pg_ctl.exe') -D $DataDir -l $pgLogFile -o "-p $DbPort -h 127.0.0.1" start
    if ($LASTEXITCODE -ne 0) { throw "pg_ctl start failed with exit code $LASTEXITCODE" }
    $pgStarted = $true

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

        Write-Host 'Applying database migrations (001-022) with migration role...'
        node database/migrate.js
        if ($LASTEXITCODE -ne 0) { throw "Migrations failed with exit code $LASTEXITCODE" }

        $superCheck = & (Join-Path $PgBin 'psql.exe') -h 127.0.0.1 -p $DbPort -U $migUser -d $DbName -tAc "SELECT COUNT(*) FROM users WHERE role = 'super_admin';"
        if ($superCheck -eq '0') {
            Write-Host 'Seeding synthetic demo organization, two support teams, and demo users...'
            $superPass = New-RandomPassword
            $leadAPass = New-RandomPassword
            $leadBPass = New-RandomPassword
            $memberAPass = New-RandomPassword
            $clientAPass = New-RandomPassword

            $env:DEMO_SUPER_PASS = $superPass
            $env:DEMO_LEAD_A_PASS = $leadAPass
            $env:DEMO_LEAD_B_PASS = $leadBPass
            $env:DEMO_MEMBER_A_PASS = $memberAPass
            $env:DEMO_CLIENT_A_PASS = $clientAPass

            $dbUri = ([System.Uri](Join-Path $backendDir 'src\config\database.js')).AbsoluteUri
            $pwUri = ([System.Uri](Join-Path $backendDir 'src\utils\password.js')).AbsoluteUri
            $seedTemplate = @'
import { randomUUID } from 'node:crypto';
import pool from '__DB_URI__';
import { hashPassword } from '__PW_URI__';

const orgId = randomUUID();
const teamAId = randomUUID();
const teamBId = randomUUID();
const superId = randomUUID();
const leadAId = randomUUID();
const leadBId = randomUUID();
const memberAId = randomUUID();
const clientAId = randomUUID();
const licenseId = randomUUID();

const hashes = {
  super: await hashPassword(process.env.DEMO_SUPER_PASS),
  leadA: await hashPassword(process.env.DEMO_LEAD_A_PASS),
  leadB: await hashPassword(process.env.DEMO_LEAD_B_PASS),
  memberA: await hashPassword(process.env.DEMO_MEMBER_A_PASS),
  clientA: await hashPassword(process.env.DEMO_CLIENT_A_PASS)
};

const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query("INSERT INTO users (id, organization_id, team_id, name, username, email, password_hash, role, status, must_change_password) VALUES ($1, NULL, NULL, 'Demo Super Admin', 'demo.super', 'demo.super@niteops.local', $2, 'super_admin', 'active', TRUE)", [superId, hashes.super]);
  await client.query("INSERT INTO organizations (id, code, name, email, status) VALUES ($1, 'DEMO-NSK', 'NiteOps Demo Corp', 'ops@niteops-demo.local', 'active')", [orgId]);
  await client.query("INSERT INTO organization_licenses (id, organization_id, starts_at, expires_at, max_users, created_by) VALUES ($1, $2, NOW() - INTERVAL '1 day', NOW() + INTERVAL '365 days', 50, $3)", [licenseId, orgId, superId]);
  await client.query("INSERT INTO support_teams (id, organization_id, name, description, status) VALUES ($1, $3, 'Team Alpha', 'Primary support engineering team', 'active'), ($2, $3, 'Team Beta', 'Secondary isolated support team', 'active')", [teamAId, teamBId, orgId]);
  await client.query("INSERT INTO users (id, organization_id, team_id, name, username, email, password_hash, role, status, must_change_password) VALUES ($1, $5, $6, 'Alpha Team Lead', 'lead.alpha', 'lead.alpha@niteops.local', $8, 'administrator', 'active', TRUE), ($2, $5, $7, 'Beta Team Lead', 'lead.beta', 'lead.beta@niteops.local', $9, 'administrator', 'active', TRUE), ($3, $5, $6, 'Alpha Engineer', 'member.alpha', 'member.alpha@niteops.local', $10, 'team_member', 'active', TRUE), ($4, $5, $6, 'Alpha Client', 'client.alpha', 'client.alpha@niteops.local', $11, 'client', 'active', TRUE)", [leadAId, leadBId, memberAId, clientAId, orgId, teamAId, teamBId, hashes.leadA, hashes.leadB, hashes.memberA, hashes.clientA]);
  await client.query('COMMIT');
} catch (err) {
  await client.query('ROLLBACK');
  throw err;
} finally {
  client.release();
  await pool.end();
}
'@
            $seedScript = $seedTemplate.Replace('__DB_URI__', $dbUri).Replace('__PW_URI__', $pwUri)
            $tempSeed = Join-Path $demoStateDir 'seed-demo.mjs'
            Set-Content -Path $tempSeed -Value $seedScript -Encoding UTF8
            try {
                node $tempSeed
                if ($LASTEXITCODE -ne 0) { throw "Demo seed failed ($LASTEXITCODE)" }
            } finally {
                Remove-Item -Force $tempSeed -ErrorAction SilentlyContinue
                Remove-Item Env:DEMO_SUPER_PASS, Env:DEMO_LEAD_A_PASS, Env:DEMO_LEAD_B_PASS, Env:DEMO_MEMBER_A_PASS, Env:DEMO_CLIENT_A_PASS -ErrorAction SilentlyContinue
            }

            $credText = @"
NiteOps V2 Local Demo Temporary Accounts (Generated $(Get-Date -Format 'o'))
Target DB: 127.0.0.1:$DbPort / $DbName
Browser URL: http://127.0.0.1:$FrontendPort
Note: First-login mandatory password change and MFA policies remain enforced.

- Super Admin : demo.super@niteops.local   | Password: $superPass
- Team Lead A : lead.alpha@niteops.local   | Password: $leadAPass   (Team Alpha)
- Team Lead B : lead.beta@niteops.local    | Password: $leadBPass   (Team Beta)
- Team Member : member.alpha@niteops.local | Password: $memberAPass (Team Alpha)
- Client A    : client.alpha@niteops.local | Password: $clientAPass (Team Alpha)
"@
            Set-Content -Path $credentialsFile -Value $credText -Encoding UTF8
            Write-Host "Synthetic demo accounts created. Temporary credentials saved locally outside repository: $credentialsFile"
        }

        Remove-Item Env:DB_MIGRATION_MODE, Env:DB_MIGRATION_USER, Env:DB_MIGRATION_PASSWORD, Env:PGPASSWORD -ErrorAction SilentlyContinue
        $env:DB_USER = $runUser
        $env:DB_PASSWORD = $runPass
        $env:PORT = "$BackendPort"
        $env:FRONTEND_ORIGIN = "http://127.0.0.1:$FrontendPort"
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

        Write-Host "Starting Vite frontend server on http://127.0.0.1:$FrontendPort..."
        $viteBin = Join-Path $frontendDir 'node_modules\vite\bin\vite.js'
        $frontendProc = Start-Process -FilePath 'node' -ArgumentList "`"$viteBin`" --host 127.0.0.1 --port $FrontendPort --strictPort" -WorkingDirectory $frontendDir -RedirectStandardOutput $frontendOutLog -RedirectStandardError $frontendErrLog -PassThru -WindowStyle Hidden

        $feReady = $false
        for ($i = 0; $i -lt 30; $i++) {
            Start-Sleep -Milliseconds 300
            if ($frontendProc.HasExited) {
                throw "Frontend Vite process exited prematurely (exit code $($frontendProc.ExitCode)). Inspect logs: $frontendErrLog"
            }
            try {
                $resp = Invoke-WebRequest -Uri "http://127.0.0.1:$FrontendPort/" -UseBasicParsing -TimeoutSec 2
                if ($resp.StatusCode -eq 200) {
                    $feReady = $true
                    break
                }
            } catch {}
        }
        if (-not $feReady) {
            throw "Frontend dev server failed to start on port $FrontendPort. Inspect logs: $frontendErrLog"
        }

        Write-Host "`nNiteOps Demo Environment Running:"
        Write-Host "  Browser URL : http://127.0.0.1:$FrontendPort"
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
        & (Join-Path $PgBin 'pg_ctl.exe') -D $DataDir stop -m fast | Out-Null
    }
}

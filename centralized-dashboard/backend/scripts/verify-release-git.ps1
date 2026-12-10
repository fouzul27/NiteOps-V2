[CmdletBinding()]
param(
    [string]$BaseCommit = '366c769',
    [string]$ExpectedBranch = 'niteops-v2-integration',
    [switch]$StageApproved
)

$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
Push-Location $repoRoot
try {
    Write-Host "=== 1. Git Worktree & Branch Verification ==="
    $branch = (git branch --show-current).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'git branch check failed' }
    Write-Host "Current branch : $branch"
    if ($branch -ne $ExpectedBranch) {
        throw "Unexpected branch '$branch' (expected '$ExpectedBranch')"
    }

    git merge-base --is-ancestor $BaseCommit HEAD
    if ($LASTEXITCODE -ne 0) {
        throw "Expected checkpoint $BaseCommit is not an ancestor of HEAD"
    }
    $headHash = (git rev-parse --short HEAD).Trim()
    Write-Host "HEAD commit    : $headHash (includes checkpoint $BaseCommit)"

    Write-Host "`n=== 2. Worktree List ==="
    git worktree list

    Write-Host "`n=== 3. Historical Migrations (001-021) Preservation Check ==="
    $migDir = 'centralized-dashboard/backend/database/migrations'
    $historicalFiles = Get-ChildItem $migDir -Filter '*.sql' |
        Where-Object { $_.Name -match '^(00[1-9]|01[0-9]|02[01])_' } |
        Sort-Object Name

    if ($historicalFiles.Count -ne 21) {
        throw "Expected 21 historical migrations (001-021), found $($historicalFiles.Count)"
    }

    foreach ($file in $historicalFiles) {
        $rel = "$migDir/$($file.Name)"
        $diffOut = git diff $BaseCommit -- $rel
        if ($diffOut) {
            throw "FORBIDDEN MODIFICATION detected in historical migration: $rel"
        }
        $sha = (Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
        Write-Host ("  OK  {0}  sha256:{1}" -f $file.Name, $sha.Substring(0, 16))
    }

    Write-Host "`n=== 4. Working Tree Inventory & Sensitive File Scan ==="
    $statusLines = git status --porcelain
    if (-not $statusLines) {
        Write-Host 'Working tree is clean.'
    } else {
        $statusLines | ForEach-Object { Write-Host "  $_" }
    }

    $forbiddenPatterns = @(
        '(^|/)\.env$',
        '(^|/)\.env\.migration$',
        '\.pem$',
        '\.key$',
        '\.sec\.json$',
        '\.log$',
        '(^|/)scratch(/|$)',
        '(^|/)pg[a-z0-9_]*data(/|$)',
        '(^|/)node_modules(/|$)',
        '(^|/)dist(/|$)'
    )

    foreach ($line in $statusLines) {
        $pathPart = $line.Substring(3).Trim().Trim('"')
        foreach ($pattern in $forbiddenPatterns) {
            if ($pathPart -match $pattern) {
                throw "Sensitive or generated artifact found in Git working tree: $pathPart"
            }
        }
    }
    Write-Host 'Sensitive/generated file exclusion check: PASSED'

    Write-Host "`n=== 5. Git Diff Whitespace & Conflict Check ==="
    git diff --check
    if ($LASTEXITCODE -ne 0) { throw 'git diff --check failed' }
    Write-Host 'git diff --check: PASSED'

    Write-Host "`n=== 6. Diff Stat Against $BaseCommit ==="
    git diff --stat $BaseCommit

    if ($StageApproved) {
        Write-Host "`n=== 7. Staging Approved Project Paths ==="
        git add -A -- centralized-dashboard
        if ($LASTEXITCODE -ne 0) { throw 'git add failed' }

        Write-Host "`nStaged Summary:"
        git diff --cached --stat
        Write-Host "`nNext steps (manual user confirmation required — NOT executed automatically):"
        Write-Host '  git commit -m "Phase 45.3-45.6: Multi-team backend, portal integration, and release verification"'
        Write-Host "  git push -u origin $ExpectedBranch"
    } else {
        Write-Host "`nDry-run verification complete. Run with -StageApproved to stage changes cleanly without committing."
    }
} finally {
    Pop-Location
}


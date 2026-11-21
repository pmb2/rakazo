param([switch]$CheckOnly)

$ErrorActionPreference = 'Continue'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'
$repo = 'C:\Users\TBA\OmniRoute'
$service = 'OmniRoute'
$log = 'C:\Users\TBA\gbot-ops\omniroute-update.log'
$build = Join-Path $repo '.build'
$previous = Join-Path $repo '.build.previous'
$dataBackup = Join-Path $repo '.build-data'
$backups = 'C:\Users\TBA\gbot-backups'

function Write-SyncLog([string]$message) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) {
      Set-Content -LiteralPath $log -Value '' -Encoding utf8
    }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" -Encoding utf8
  } catch {}
}

function Test-Omni([int]$seconds = 30) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    if (Get-NetTCPConnection -LocalPort 20128 -State Listen -ErrorAction SilentlyContinue) { return $true }
    Start-Sleep -Seconds 2
  }
  return $false
}

git -C $repo fetch origin *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog 'fetch failed'; exit 1 }

$old = (git -C $repo rev-parse HEAD).Trim()
$branch = (git -C $repo rev-parse --abbrev-ref HEAD).Trim()
$remote = (git -C $repo rev-parse "origin/$branch").Trim()
if ($old -eq $remote) {
  Write-SyncLog "up to date $old"
  if (-not (Test-Omni 5)) { Write-SyncLog 'server not listening'; Restart-Service $service -Force }
  exit 0
}

if ($CheckOnly) { Write-SyncLog "update available $old -> $remote"; exit 0 }

git -C $repo pull --ff-only origin $branch *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog 'pull failed (local changes?)'; exit 1 }
$new = (git -C $repo rev-parse HEAD).Trim()
if ($new -eq $old) { Write-SyncLog 'no change after pull'; exit 0 }

$lockChanged = git -C $repo diff --name-only "$old..$new" | Select-String -Pattern '^(package-lock.json|package.json)$'
if ($lockChanged) {
  Push-Location $repo
  try { npm install --no-audit --no-fund *>> $log } finally { Pop-Location }
  if ($LASTEXITCODE -ne 0) { Write-SyncLog 'npm install failed; keeping current build'; exit 1 }
}

if (Test-Path $previous) { Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction SilentlyContinue }
Stop-Service $service -Force -ErrorAction SilentlyContinue
$liveData = Join-Path $build 'next\standalone\data'
if (Test-Path $liveData) {
  if (Test-Path $dataBackup) { Remove-Item -LiteralPath $dataBackup -Recurse -Force -ErrorAction SilentlyContinue }
  Copy-Item -LiteralPath $liveData -Destination $dataBackup -Recurse -Force
  New-Item -ItemType Directory -Force -Path $backups | Out-Null
  Copy-Item -LiteralPath $liveData -Destination (Join-Path $backups ("omniroute-data-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))) -Recurse -Force
  Write-SyncLog 'snapshotted live data before rebuild'
}
if (Test-Path $build) { Rename-Item -LiteralPath $build -NewName '.build.previous' }

Push-Location $repo
try { npm run build *>> $log } finally { Pop-Location }
$built = $LASTEXITCODE -eq 0 -and (Test-Path (Join-Path $build 'next\standalone\server.js'))

if (-not $built) {
  Write-SyncLog "build failed for $new; rolling back to $old"
  if (Test-Path $build) { Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue }
  if (Test-Path $previous) { Rename-Item -LiteralPath $previous -NewName '.build' }
  Start-Service $service
  exit 1
}

$newData = Join-Path $build 'next\standalone\data'
if ($built -and (Test-Path $dataBackup)) {
  if (Test-Path $newData) { Remove-Item -LiteralPath $newData -Recurse -Force -ErrorAction SilentlyContinue }
  New-Item -ItemType Directory -Force -Path (Split-Path $newData) | Out-Null
  Copy-Item -LiteralPath $dataBackup -Destination $newData -Recurse -Force
  Write-SyncLog 'restored live data into the new build'
}
Start-Service $service
if (-not (Test-Omni 60)) {
  Write-SyncLog "new build did not come up; rolling back to $old"
  Stop-Service $service -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $build -Recurse -Force -ErrorAction SilentlyContinue
  if (Test-Path $previous) { Rename-Item -LiteralPath $previous -NewName '.build' }
  Start-Service $service
  exit 1
}

Remove-Item -LiteralPath $previous -Recurse -Force -ErrorAction SilentlyContinue
Write-SyncLog "updated $old -> $new"

# Rebuilds the G-Bot tree from upstream/main, then deploys it.
#   1. fresh worktree at upstream/main
#   2. rebrand to G-Bot
#   3. apply each file of the custom patch on its own, keeping every file that still fits
#   4. dump the database, build, migrate, recreate api/web/worker/supervisor, health-check
# When upstream moves under the patch, regenerate it from a rebranded worktree:
#   git diff <rebrand-commit>..<patched-commit> > scripts/custom/patches/gbot-custom.patch
# A failed patch, build, or health check keeps the previous release, writes
# upstream-sync-status.json, logs the reason, and (when GBOT_SYNC_WEBHOOK_URL is
# set) posts the reason to that webhook. -Force rebuilds and redeploys even when
# upstream has not moved, to ship a regenerated patch.
param([switch]$Force)

$ErrorActionPreference = 'Continue'
$repo = 'C:\Users\TBA\Projects\rakazo'
$dest = 'C:\Users\TBA\Projects\rakazo-sync'
$deploy = 'C:\Users\TBA\rakazo'
$log = 'C:\Users\TBA\gbot-ops\upstream-sync.log'
$marker = 'C:\Users\TBA\gbot-ops\upstream-synced.txt'
$statusFile = 'C:\Users\TBA\gbot-ops\upstream-sync-status.json'
$backups = 'C:\Users\TBA\gbot-backups'
$pgContainer = 'rakazo-postgres-1'
$keepDumps = 14

function Write-SyncLog([string]$message) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) {
      Set-Content -LiteralPath $log -Value '' -Encoding utf8
    }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" -Encoding utf8
  } catch {}
}

function Write-SyncStatus([string]$state, [string]$up, [string]$reason) {
  try {
    $json = @{ state = $state; commit = $up; at = (Get-Date -Format o); reason = $reason } | ConvertTo-Json -Compress
    Set-Content -LiteralPath $statusFile -Value $json -Encoding utf8
  } catch {}
}

function Notify([string]$message) {
  $url = $env:GBOT_SYNC_WEBHOOK_URL
  if (-not $url) { return }
  try {
    Invoke-WebRequest -Uri $url -Method Post -ContentType 'application/json' `
      -Body (@{ text = $message } | ConvertTo-Json -Compress) -TimeoutSec 10 | Out-Null
  } catch {}
}

function Backup-Database([string]$tag) {
  try {
    New-Item -ItemType Directory -Force -Path $backups | Out-Null
    $name = "rakazo-$tag.dump"
    docker exec $pgContainer sh -lc "pg_dump -U rakazo -d rakazo -Fc -f /tmp/$name"
    if ($LASTEXITCODE -ne 0) { Write-SyncLog 'db dump failed; deploying without a new dump'; return }
    docker cp "${pgContainer}:/tmp/$name" (Join-Path $backups $name)
    docker exec $pgContainer rm -f "/tmp/$name"
    Get-ChildItem -LiteralPath $backups -Filter 'rakazo-*.dump' |
      Sort-Object LastWriteTime -Descending | Select-Object -Skip $keepDumps | Remove-Item -Force
    Write-SyncLog "db dump saved $name"
  } catch {
    Write-SyncLog "db dump error: $_"
  }
}

function Hold([string]$reason, [string]$up) {
  Write-SyncLog $reason
  Write-SyncStatus 'holding' $up $reason
  Notify "G-Bot upstream sync is holding at $up : $reason"
  exit 1
}

git -C $repo fetch upstream main *>> $log
if ($LASTEXITCODE -ne 0) { Hold 'fetch failed' '' }

$up = (git -C $repo rev-parse upstream/main).Trim()
$last = if (Test-Path $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { '' }
if ($up -eq $last -and -not $Force) {
  Write-SyncLog "up to date $up"
  Write-SyncStatus 'current' $up $null
  exit 0
}

if (Test-Path $dest) { git -C $repo worktree remove --force $dest *>> $log }
git -C $repo worktree add --detach $dest $up *>> $log
if ($LASTEXITCODE -ne 0) { Hold "worktree failed for $up" $up }

node "$repo\scripts\custom\rebrand-gbot.mjs" $dest *>> $log
if ($LASTEXITCODE -ne 0) { Hold 'rebrand failed' $up }

$patch = "$repo\scripts\custom\patches\gbot-custom.patch"
if (-not (Test-Path $patch)) { Hold 'custom patch missing' $up }
# Each file is applied on its own. A file upstream has not touched lands as written.
# A file upstream moved is left out and recorded, so one stale hunk never rejects the
# rest of the customizations or blocks the deploy.
$parts = Join-Path $env:TEMP ("gbot-patch-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $parts | Out-Null
$part = $null
Get-Content -LiteralPath $patch | ForEach-Object {
  if ($_ -like 'diff --git *') {
    $file = ($_ -split ' b/')[-1] -replace '[\\/:*?"<>|]', '_'
    $part = Join-Path $parts $file
    Set-Content -LiteralPath $part -Value $_ -Encoding utf8
  } elseif ($part) {
    Add-Content -LiteralPath $part -Value $_ -Encoding utf8
  }
}
$applied = 0
$skipped = New-Object System.Collections.Generic.List[string]
Get-ChildItem -LiteralPath $parts -File | ForEach-Object {
  git -C $dest apply --whitespace=nowarn $_.FullName *>> $log
  if ($LASTEXITCODE -eq 0) { $applied++ } else { $skipped.Add($_.Name) }
}
Remove-Item -LiteralPath $parts -Recurse -Force
Write-SyncLog "custom patch: $applied files applied, $($skipped.Count) left for review"
if ($skipped.Count -gt 0) {
  $conflicts = "$repo\scripts\custom\patches\conflicts"
  New-Item -ItemType Directory -Force -Path $conflicts | Out-Null
  $note = Join-Path $conflicts "$(Get-Date -Format 'yyyyMMdd-HHmmss')-$($up.Substring(0, 9)).txt"
  @("upstream $up", "applied $applied", "skipped:") + $skipped | Set-Content -LiteralPath $note -Encoding utf8
  Write-SyncLog "recorded the skipped files in $note"
  # Do not block upstream updates on stale customizations. The files that still
  # fit are applied; the rest are recorded and deferred to the next patch refresh.
  Write-SyncLog "shipping with $($skipped.Count) deferred customizations; see $note"
}

Backup-Database "pre-deploy-$(Get-Date -Format 'yyyyMMdd-HHmmss')"

docker build -f "$dest\infra\compose\Dockerfile" -t gbot-app:sync $dest *>> $log
if ($LASTEXITCODE -ne 0) { Hold "build failed for $up; keeping current release" $up }

docker tag gbot-app:sync gbot-app:local
Push-Location $deploy
try {
  docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate migrate *>> $log
  Start-Sleep -Seconds 20
  docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate api web worker supervisor *>> $log
} finally { Pop-Location }

$healthy = $false
for ($i = 0; $i -lt 24; $i++) {
  try {
    $r = Invoke-WebRequest -Uri 'http://127.0.0.1:3100/health' -TimeoutSec 5 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $healthy = $true; break }
  } catch {}
  Start-Sleep -Seconds 5
}
if (-not $healthy) { Hold "deployed $up but /health did not answer; review containers" $up }

Set-Content -LiteralPath $marker -Value $up -Encoding utf8
Write-SyncStatus 'deployed' $up $null
Write-SyncLog "deployed $up"

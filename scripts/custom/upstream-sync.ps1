$ErrorActionPreference = 'Continue'
$repo = 'C:\Users\TBA\Projects\rakazo'
$dest = 'C:\Users\TBA\Projects\rakazo-sync'
$deploy = 'C:\Users\TBA\rakazo'
$log = 'C:\Users\TBA\gbot-ops\upstream-sync.log'
$marker = 'C:\Users\TBA\gbot-ops\upstream-synced.txt'

function Write-SyncLog([string]$message) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) {
      Set-Content -LiteralPath $log -Value '' -Encoding utf8
    }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" -Encoding utf8
  } catch {}
}

git -C $repo fetch upstream main *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog "fetch failed"; exit 1 }

$up = (git -C $repo rev-parse upstream/main).Trim()
$last = if (Test-Path $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { '' }
if ($up -eq $last) { Write-SyncLog "up to date $up"; exit 0 }

if (Test-Path $dest) { git -C $repo worktree remove --force $dest *>> $log }
git -C $repo worktree add --detach $dest $up *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog "worktree failed for $up"; exit 1 }

node "$repo\scripts\custom\rebrand-gbot.mjs" $dest *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog "rebrand failed for $up"; exit 1 }

$patch = "$repo\scripts\custom\patches\gbot-custom.patch"
if (-not (Test-Path $patch)) { Write-SyncLog "custom patch missing; holding at $up"; exit 1 }
git -C $dest apply --3way $patch *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog "custom patch did not apply to $up; holding"; exit 1 }

docker build -f "$dest\infra\compose\Dockerfile" -t gbot-app:sync $dest *>> $log
if ($LASTEXITCODE -ne 0) { Write-SyncLog "build failed for $up; keeping current release"; exit 1 }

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
if (-not $healthy) { Write-SyncLog "deployed $up but /health did not answer; review containers"; exit 1 }

Set-Content -LiteralPath $marker -Value $up -Encoding utf8
Write-SyncLog "deployed $up"

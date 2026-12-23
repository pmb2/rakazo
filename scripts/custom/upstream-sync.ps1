# Rebuilds G-Bot from upstream/main and deploys it with versioned images.
#   1. fresh worktree at upstream/main
#   2. rebrand to G-Bot (guard: refuse if any RAKAZO_/@rakazo identifiers remain)
#   3. apply each file of the custom patch on its own; record deferred files
#   4. verify + back up the database
#   5. build app image gbot-app:<sha> and supervisor rakazo-supervisor:<sha>
#   6. migrate, recreate api/web/worker/supervisor, health + functional checks
#   7. on failure, roll back to the last good image tags
#
# Status states: current | deployed | degraded | failed | holding
#   degraded = deployed, but some custom patch files were deferred
# -Force rebuilds and redeploys even when upstream has not moved.
# -DryRun validates fetch/rebrand/patch/plan without building or deploying.
param([switch]$Force, [switch]$DryRun)

$ErrorActionPreference = 'Continue'
$repo = 'C:\Users\TBA\Projects\rakazo'
$dest = 'C:\Users\TBA\Projects\rakazo-sync'
$deploy = 'C:\Users\TBA\rakazo'
$log = 'C:\Users\TBA\gbot-ops\upstream-sync.log'
$marker = 'C:\Users\TBA\gbot-ops\upstream-synced.txt'
$statusFile = 'C:\Users\TBA\gbot-ops\upstream-sync-status.json'
$lastGoodFile = 'C:\Users\TBA\gbot-ops\last-good.json'
$backups = 'C:\Users\TBA\gbot-backups'
$pgContainer = 'rakazo-postgres-1'
$keepDumps = 14
$keepImages = 5
$ownerEmail = if ($env:GBOT_OWNER_EMAIL) { $env:GBOT_OWNER_EMAIL } else { 'justplainpaulie@gmail.com' }
$publicUrl = if ($env:GBOT_PUBLIC_URL) { $env:GBOT_PUBLIC_URL } else { 'https://gbot.backus.agency' }

function Write-SyncLog([string]$message) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 5MB) {
      Set-Content -LiteralPath $log -Value '' -Encoding utf8
    }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" -Encoding utf8
  } catch {}
}

function Write-SyncStatus([string]$state, [string]$up, [string]$reason, $extra) {
  try {
    $obj = @{ state = $state; commit = $up; at = (Get-Date -Format o); reason = $reason }
    if ($extra) { foreach ($k in $extra.Keys) { $obj[$k] = $extra[$k] } }
    Set-Content -LiteralPath $statusFile -Value ($obj | ConvertTo-Json -Compress) -Encoding utf8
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

function Set-EnvValue([string]$file, [string]$key, [string]$value) {
  try {
    $lines = Get-Content -LiteralPath $file
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
      if ($lines[$i] -match "^$([regex]::Escape($key))=") { $lines[$i] = "$key=$value"; $found = $true }
    }
    if (-not $found) { $lines += "$key=$value" }
    Set-Content -LiteralPath $file -Value $lines -Encoding utf8
  } catch { Write-SyncLog "could not update $key in ${file}: $_" }
}

function Get-LastGood {
  try { if (Test-Path $lastGoodFile) { return Get-Content -LiteralPath $lastGoodFile -Raw | ConvertFrom-Json } } catch {}
  return $null
}

function Backup-Database([string]$tag) {
  try {
    New-Item -ItemType Directory -Force -Path $backups | Out-Null
    $name = "rakazo-$tag.dump"
    docker exec $pgContainer sh -lc "pg_dump -U rakazo -d rakazo -Fc -f /tmp/$name" *>> $log
    if ($LASTEXITCODE -ne 0) { Write-SyncLog 'db dump failed'; return $false }
    docker exec $pgContainer sh -lc "pg_restore -l /tmp/$name > /dev/null" *>> $log
    if ($LASTEXITCODE -ne 0) { Write-SyncLog 'db dump verification failed'; return $false }
    docker cp "${pgContainer}:/tmp/$name" (Join-Path $backups $name) *>> $log
    docker exec $pgContainer rm -f "/tmp/$name" *>> $log
    if ($env:GBOT_BACKUP_OFFSITE) {
      try { robocopy $backups $env:GBOT_BACKUP_OFFSITE $name /NFL /NDL /NJH /NJS | Out-Null } catch {}
    }
    Get-ChildItem -LiteralPath $backups -Filter 'rakazo-*.dump' |
      Sort-Object LastWriteTime -Descending | Select-Object -Skip $keepDumps | Remove-Item -Force
    Write-SyncLog "db dump saved and verified $name"
    return $true
  } catch {
    Write-SyncLog "db dump error: $_"
    return $false
  }
}

function Hold([string]$reason, [string]$up) {
  Write-SyncLog $reason
  Write-SyncStatus 'holding' $up $reason $null
  Notify "G-Bot upstream sync is holding at $up : $reason"
  exit 1
}

function Rollback([string]$reason, [string]$up) {
  Write-SyncLog "ROLLBACK: $reason"
  $lg = Get-LastGood
  if ($lg -and $lg.appImage -and $lg.supervisorImage) {
    $env:GBOT_IMAGE = 'gbot-app'
    $env:GBOT_IMAGE_TAG = ($lg.appImage -split ':')[-1]
    $env:SUPERVISOR_IMAGE = $lg.supervisorImage
    Push-Location $deploy
    try {
      docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate api web worker supervisor *>> $log
    } finally { Pop-Location }
    Write-SyncLog "rolled back to $($lg.appImage) / $($lg.supervisorImage)"
  } else {
    Write-SyncLog 'no last-good release recorded; leaving current containers in place'
  }
  Write-SyncStatus 'failed' $up $reason $null
  Notify "G-Bot deploy FAILED at $up : $reason"
  exit 1
}

function Prune-Images([string]$name, [int]$keep) {
  try {
    $rows = docker image ls $name --format '{{.Tag}}|{{.CreatedAt}}' |
      Where-Object { $_ -match '^[0-9a-f]{12}\|' } |
      Sort-Object { ($_ -split '\|')[1] } -Descending
    $rows | Select-Object -Skip $keep | ForEach-Object {
      $t = ($_ -split '\|')[0]
      docker image rm "${name}:$t" *>> $log
    }
  } catch {}
}

git -C $repo fetch upstream main *>> $log
if ($LASTEXITCODE -ne 0) { Hold 'fetch failed' '' }

$up = (git -C $repo rev-parse upstream/main).Trim()
$last = if (Test-Path $marker) { (Get-Content -LiteralPath $marker -Raw).Trim() } else { '' }
if ($up -eq $last -and -not $Force) {
  Write-SyncLog "up to date $up"
  Write-SyncStatus 'current' $up $null $null
  exit 0
}
$sha = $up.Substring(0, 12)

if (Test-Path $dest) { git -C $repo worktree remove --force $dest *>> $log }
git -C $repo worktree add --detach $dest $up *>> $log
if ($LASTEXITCODE -ne 0) { Hold "worktree failed for $up" $up }

node "$repo\scripts\custom\rebrand-gbot.mjs" $dest *>> $log
if ($LASTEXITCODE -ne 0) { Hold 'rebrand failed' $up }

# Guard: a neutered rebrand once shipped rakazo-named images to a GBOT_ deploy.
$brandHits = node "$repo\scripts\custom\check-brand.mjs" $dest 2>&1
if ($LASTEXITCODE -ne 0) {
  Write-SyncLog $brandHits
  Hold "rebrand guard failed: brand identifiers remain in $dest" $up
}
Write-SyncLog 'rebrand guard passed'

$patch = "$repo\scripts\custom\patches\gbot-custom.patch"
if (-not (Test-Path $patch)) { Hold 'custom patch missing' $up }
$parts = Join-Path $env:TEMP ("gbot-patch-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $parts | Out-Null
$part = $null
$partText = $null
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$patchText = [IO.File]::ReadAllText($patch) -replace "`r`n", "`n"
foreach ($line in $patchText -split "`n") {
  if ($line -like 'diff --git *') {
    if ($part) { [IO.File]::WriteAllText($part, $partText, $utf8NoBom) }
    $file = ($line -split ' b/')[-1] -replace '[\\/:*?"<>|]', '_'
    $part = Join-Path $parts $file
    $partText = $line + "`n"
  } elseif ($part) {
    $partText += $line + "`n"
  }
}
if ($part) { [IO.File]::WriteAllText($part, $partText, $utf8NoBom) }
$applied = 0
$skipped = New-Object System.Collections.Generic.List[string]
Get-ChildItem -LiteralPath $parts -File | ForEach-Object {
  git -C $dest apply --whitespace=nowarn $_.FullName *>> $log
  if ($LASTEXITCODE -eq 0) { $applied++ } else { $skipped.Add($_.Name) }
}
Remove-Item -LiteralPath $parts -Recurse -Force
Write-SyncLog "custom patch: $applied applied, $($skipped.Count) deferred"

$deferredFile = "$repo\scripts\custom\patches\deferred.json"
try {
  $dj = @{ commit = $up; applied = $applied; deferred = @($skipped); at = (Get-Date -Format o) } | ConvertTo-Json -Depth 3
  Set-Content -LiteralPath $deferredFile -Value $dj -Encoding utf8
} catch {}

$appImage = "gbot-app:$sha"
$supImage = "rakazo-supervisor:$sha"

if ($DryRun) {
  Write-SyncLog "[dry-run] would build $appImage and $supImage (applied $applied, deferred $($skipped.Count))"
  Write-SyncStatus 'planned' $up 'dry run' @{ appImage = $appImage; supervisorImage = $supImage; deferred = @($skipped) }
  exit 0
}

if ($skipped.Count -gt 0) {
  Hold "custom patch: $($skipped.Count) files deferred ($($skipped -join ', ')); refusing to deploy a mixed build" $up
}

if (-not (Backup-Database "pre-deploy-$(Get-Date -Format 'yyyyMMdd-HHmmss')")) {
  Hold "database backup failed for $up; refusing to deploy without a verified dump" $up
}

docker build -f "$dest\infra\compose\Dockerfile" -t "gbot-app:sync" $dest *>> $log
if ($LASTEXITCODE -ne 0) { Hold "app build failed for $up" $up }
docker tag "gbot-app:sync" $appImage *>> $log

docker build -f "$dest\infra\sandboxes\supervisor\Dockerfile" -t $supImage $dest *>> $log
if ($LASTEXITCODE -ne 0) { Hold "supervisor build failed for $up" $up }

$env:GBOT_IMAGE = 'gbot-app'
$env:GBOT_IMAGE_TAG = $sha
$env:SUPERVISOR_IMAGE = $supImage

Push-Location $deploy
try {
  docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate migrate *>> $log
  Start-Sleep -Seconds 15
  docker compose --env-file .env -f docker-compose.images.yml up -d --no-deps --force-recreate api web worker supervisor *>> $log
} finally { Pop-Location }

# Mirror the closed-signup policy into deployment_settings for the admin UI.
$sql = @'
update deployment_settings set "signupsEnabled" = false, "signupAllowlist" = '__OWNER__' where id = 'default';
'@
$sql = $sql.Replace('__OWNER__', $ownerEmail)
$sqlTmp = Join-Path $env:TEMP ("close-signups-" + [guid]::NewGuid().ToString('N') + ".sql")
Set-Content -LiteralPath $sqlTmp -Value $sql -Encoding ascii
docker cp $sqlTmp "${pgContainer}:/tmp/close-signups.sql" *>> $log
docker exec $pgContainer psql -U rakazo -d rakazo -f /tmp/close-signups.sql *>> $log
docker exec $pgContainer rm -f /tmp/close-signups.sql *>> $log
Remove-Item -LiteralPath $sqlTmp -Force -ErrorAction SilentlyContinue

$healthy = $false
for ($i = 0; $i -lt 24; $i++) {
  $code = & curl.exe -s -o NUL -w "%{http_code}" --max-time 5 'http://127.0.0.1:3100/health' 2>$null
  if ($code -eq '200') { $healthy = $true; break }
  Start-Sleep -Seconds 5
}
if (-not $healthy) { Rollback "deployed $up but /health did not answer" $up }

$publicCode = ''
for ($i = 0; $i -lt 12; $i++) {
  $publicCode = & curl.exe -s -o NUL -w "%{http_code}" --max-time 10 -L $publicUrl 2>$null
  if ($publicCode -eq '200') { break }
  Start-Sleep -Seconds 5
}
if ($publicCode -ne '200') { Rollback "public URL returned $publicCode after deploying $up" $up }

$signupBody = ''
$signupCode = ''
for ($i = 0; $i -lt 4; $i++) {
  $probe = Join-Path $env:TEMP ("sync-probe-" + [guid]::NewGuid().ToString('N') + ".json")
  Set-Content -LiteralPath $probe -Value '{"email":"sync-probe@example.invalid","password":"Str0ngPassw0rd!x9","name":"probe"}' -Encoding ascii
  $signupBody = (& curl.exe -s --max-time 20 -w "`n%{http_code}" -X POST "$publicUrl/api/auth/sign-up/email" -H "Content-Type: application/json" --data-binary "@$probe" 2>$null) -join "`n"
  Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
  $signupCode = ($signupBody -split "`n")[-1]
  if ($signupBody -match 'REGISTRATION_CLOSED') { break }
  if ($signupCode -eq '429') { break }   # rate limited: cannot conclude it is open
  if ($signupCode -eq '200') { break }    # accepted: a real failure
  Start-Sleep -Seconds 5
}
if ($signupCode -eq '200' -or ($signupBody -notmatch 'REGISTRATION_CLOSED' -and $signupCode -ne '429')) {
  Rollback "registration appears OPEN after deploying $up (code=$signupCode body=$signupBody)" $up
}

Set-EnvValue "$deploy\.env" 'GBOT_IMAGE_TAG' $sha
Set-EnvValue "$deploy\.env" 'SUPERVISOR_IMAGE' $supImage
@{ commit = $up; appImage = $appImage; supervisorImage = $supImage; at = (Get-Date -Format o) } |
  ConvertTo-Json -Compress | Set-Content -LiteralPath $lastGoodFile -Encoding utf8

Prune-Images 'gbot-app' $keepImages
Prune-Images 'rakazo-supervisor' $keepImages

Set-Content -LiteralPath $marker -Value $up -Encoding utf8
$state = if ($skipped.Count -gt 0) { 'degraded' } else { 'deployed' }
Write-SyncStatus $state $up $null @{ appImage = $appImage; supervisorImage = $supImage; applied = $applied; deferred = @($skipped) }
if ($state -eq 'degraded') {
  Write-SyncLog "deployed $sha (degraded: $($skipped.Count) custom files deferred)"
  Notify "G-Bot deployed $up (degraded: $($skipped.Count) custom files deferred)"
} else {
  Write-SyncLog "deployed $sha"
  Notify "G-Bot deployed $up"
}

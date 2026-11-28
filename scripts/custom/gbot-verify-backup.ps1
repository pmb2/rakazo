# Restore drill: proves the newest dump can be restored and is not empty.
# Spins up a throwaway postgres container, restores the latest dump, counts rows,
# then removes the container. Writes gbot-restore-drill.log and exits 1 on failure.
$ErrorActionPreference = 'Continue'
$backups = 'C:\Users\TBA\gbot-backups'
$log = 'C:\Users\TBA\gbot-ops\gbot-restore-drill.log'
$container = 'gbot-restore-drill'

function Write-DrillLog([string]$m) {
  try { Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $m" -Encoding utf8 } catch {}
}

$dump = Get-ChildItem -LiteralPath $backups -Filter 'rakazo-*.dump' |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $dump) { Write-DrillLog 'no dump found'; exit 1 }

docker rm -f $container 2>&1 | Out-Null
docker run -d --name $container -e POSTGRES_PASSWORD=drill -e POSTGRES_USER=rakazo -e POSTGRES_DB=rakazo postgres:16 2>&1 | Out-Null
try {
  $ready = $false
  for ($i = 0; $i -lt 30; $i++) {
    docker exec $container pg_isready -U rakazo 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) { $ready = $true; break }
    Start-Sleep -Seconds 2
  }
  if (-not $ready) { Write-DrillLog 'temp postgres did not become ready'; exit 1 }

  docker cp $dump.FullName "${container}:/tmp/drill.dump" 2>&1 | Out-Null
  docker exec $container pg_restore -U rakazo -d rakazo --no-owner --no-privileges /tmp/drill.dump 2>&1 | Out-Null
  $users = (docker exec $container psql -U rakazo -d rakazo -t -A -c 'select count(*) from "user";' 2>$null | Out-String).Trim()
  $bots = (docker exec $container psql -U rakazo -d rakazo -t -A -c 'select count(*) from "bot";' 2>$null | Out-String).Trim()

  if (-not $users -or [int]$users -lt 1) {
    Write-DrillLog "RESTORE FAILED: $($dump.Name) restored with users=$users"
    exit 1
  }
  Write-DrillLog "restore ok: $($dump.Name) users=$users bots=$bots"
  exit 0
} finally {
  docker rm -f $container 2>&1 | Out-Null
}

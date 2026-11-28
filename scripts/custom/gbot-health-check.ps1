# Periodic health check for the G-Bot deployment.
# Verifies the API health endpoint, the public site, and that registration is closed.
# Writes gbot-health.log and posts to GBOT_SYNC_WEBHOOK_URL on failure.
$ErrorActionPreference = 'Continue'
$log = 'C:\Users\TBA\gbot-ops\gbot-health.log'
$statusFile = 'C:\Users\TBA\gbot-ops\gbot-health-status.json'
$publicUrl = if ($env:GBOT_PUBLIC_URL) { $env:GBOT_PUBLIC_URL } else { 'https://gbot.backus.agency' }

function Write-HealthLog([string]$m) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 2MB) { Set-Content -LiteralPath $log -Value '' -Encoding utf8 }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $m" -Encoding utf8
  } catch {}
}

function Notify([string]$m) {
  $u = $env:GBOT_SYNC_WEBHOOK_URL
  if (-not $u) { return }
  try {
    Invoke-WebRequest -Uri $u -Method Post -ContentType 'application/json' `
      -Body (@{ text = $m } | ConvertTo-Json -Compress) -TimeoutSec 10 | Out-Null
  } catch {}
}

$health = & curl.exe -s -o NUL -w "%{http_code}" --max-time 8 'http://127.0.0.1:3100/health' 2>$null
$public = & curl.exe -s -o NUL -w "%{http_code}" --max-time 20 -L $publicUrl 2>$null
# Deterministic and non-mutating: the running api must have signups disabled.
# (An HTTP signup probe is avoided here because the auth rate limiter returns 429.)
$signupEnv = (& docker exec rakazo-api-1 printenv SIGNUPS_ENABLED 2>$null) -join ''
if (-not $signupEnv) { $signupEnv = 'unknown' }

$problems = @()
if ($health -ne '200') { $problems += "api health $health" }
if ($public -ne '200') { $problems += "public $public" }
if ($signupEnv -ne 'false') { $problems += "SIGNUPS_ENABLED=$signupEnv" }

$state = if ($problems.Count -eq 0) { 'ok' } else { 'fail' }
@{ state = $state; at = (Get-Date -Format o); health = $health; public = $public; problems = $problems } |
  ConvertTo-Json -Compress | Set-Content -LiteralPath $statusFile -Encoding utf8

if ($problems.Count -gt 0) {
  $msg = "G-Bot health check FAILED: $($problems -join '; ')"
  Write-HealthLog $msg
  Notify $msg
  exit 1
}
Write-HealthLog "ok (health=$health public=$public signups=closed)"
exit 0

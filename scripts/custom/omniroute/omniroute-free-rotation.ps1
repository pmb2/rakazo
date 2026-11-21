$ErrorActionPreference = 'Continue'
$log = 'C:\Users\TBA\gbot-ops\omniroute-rotation.log'
$tokenFile = 'C:\Users\TBA\gbot-ops\omniroute-admin.token'
$api = 'http://127.0.0.1:20128'
$primary = 'opencode-zen/deepseek-v4.1-flash-free'
$resetFile = 'C:\Users\TBA\gbot-ops\omniroute-primary-reset.txt'
$stateFile = 'C:\Users\TBA\gbot-ops\omniroute-primary-state.txt'

function Write-RotationLog([string]$message) {
  try {
    if ((Test-Path $log) -and (Get-Item $log).Length -gt 2MB) {
      Set-Content -LiteralPath $log -Value '' -Encoding utf8
    }
    Add-Content -LiteralPath $log -Value "$(Get-Date -Format o) $message" -Encoding utf8
  } catch {}
}

$token = if (Test-Path $tokenFile) { (Get-Content -LiteralPath $tokenFile -Raw).Trim() } else { '' }
if (-not $token) {
  Write-RotationLog 'missing admin token; cannot inspect OmniRoute'
  exit 1
}
$headers = @{ cookie = "auth_token=$token"; 'content-type' = 'application/json' }

$firstId = 'unknown'
try {
  $combo = Invoke-RestMethod -Uri "$api/api/combos/hermes-primary-combo" -Headers $headers -TimeoutSec 15
  $first = $combo.models | Select-Object -First 1
  if ($first) {
    $provider = if ($first.providerId) { $first.providerId } else { $first.provider }
    $firstId = if ($first.model -match '/') { $first.model } else { "$provider/$($first.model)" }
  }
} catch {
  Write-RotationLog "combo read failed: $($_.Exception.Message)"
}

$resetAt = [datetime]::UtcNow
if (Test-Path $resetFile) {
  $raw = (Get-Content -LiteralPath $resetFile -Raw).Trim()
  if ($raw) {
    try { $resetAt = [datetime]::Parse($raw).ToUniversalTime() } catch {}
  }
}
$now = [datetime]::UtcNow
$state = if (Test-Path $stateFile) { (Get-Content -LiteralPath $stateFile -Raw).Trim() } else { '' }

if ($now -lt $resetAt) {
  $remaining = [int]([math]::Ceiling(($resetAt - $now).TotalMinutes))
  Write-RotationLog "primary=$primary reset=$($resetAt.ToString('o')) remaining=${remaining}m active=$firstId"
  exit 0
}

if ($state -eq 'healthy') {
  Write-RotationLog "primary=$primary state=healthy active=$firstId"
  exit 0
}

$body = @{
  model = $primary
  messages = @(@{ role = 'user'; content = 'Reply with exactly: ok' })
  max_tokens = 8
} | ConvertTo-Json -Depth 5

try {
  $response = Invoke-WebRequest -Uri "$api/v1/chat/completions" -Method Post -Headers $headers -Body $body -SkipHttpErrorCheck -TimeoutSec 45
  if ($response.StatusCode -eq 200) {
    Set-Content -LiteralPath $stateFile -Value 'healthy' -NoNewline -Encoding utf8
    Write-RotationLog "primary=$primary restored (200); combo active=$firstId"
    exit 0
  }
  $content = $response.Content
  $match = [regex]::Match($content, '"reset_at"\s*:\s*"([^"]+)"')
  if (-not $match.Success) { $match = [regex]::Match($content, '"reset_seconds"\s*:\s*(\d+)') }
  if ($match.Success) {
    if ($match.Groups[1].Value -match '^\d+$') {
      $resetAt = $now.AddSeconds([int]$match.Groups[1].Value)
    } else {
      $resetAt = [datetime]::Parse($match.Groups[1].Value).ToUniversalTime()
    }
    Set-Content -LiteralPath $resetFile -Value $resetAt.ToString('o') -NoNewline -Encoding utf8
    $remaining = [int]([math]::Ceiling(($resetAt - $now).TotalMinutes))
    Write-RotationLog "primary=$primary still limited ($($response.StatusCode)) reset=$($resetAt.ToString('o')) remaining=${remaining}m"
  } else {
    Write-RotationLog "primary=$primary limited ($($response.StatusCode)); no reset in body"
  }
} catch {
  Write-RotationLog "primary=$primary probe failed: $($_.Exception.Message)"
}

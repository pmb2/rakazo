<#
.SYNOPSIS
  Install/start G-Bot from the published GHCR images on Windows (Docker Desktop).

.DESCRIPTION
  Mirrors infra/compose/install-images.sh without requiring bash or openssl:
  copies the pinned Compose file + env template, generates the required secrets
  with the .NET CSPRNG when .env is absent, then pulls and starts the stack.
  Re-running is safe: an existing .env is preserved.

.PARAMETER InstallDir
  Directory that holds .env, the Compose file, and the Docker volumes. Default: $HOME\rakazo.

.PARAMETER ImageTag
  Published image tag. Default: edge (tracks upstream main). Pin a release tag for stability.

.EXAMPLE
  pwsh -File scripts/custom/install-gbot.ps1
#>
[CmdletBinding()]
param(
  [string]$InstallDir = (Join-Path $HOME 'gbot'),
  [string]$ImageTag = 'edge'
)

$ErrorActionPreference = 'Stop'
$composeSource = Join-Path $PSScriptRoot '..\..\infra\compose'
$composeFile = Join-Path $InstallDir 'docker-compose.images.yml'
$envExample = Join-Path $InstallDir '.env.images.example'
$envFile = Join-Path $InstallDir '.env'

function New-Hex([int]$bytes) {
  $buffer = New-Object byte[] $bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($buffer)
  return (($buffer | ForEach-Object { $_.ToString('x2') }) -join '')
}

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'Docker CLI not found. Install Docker Desktop and start it first.'
}

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Copy-Item (Join-Path $composeSource 'docker-compose.images.yml') $composeFile -Force
Copy-Item (Join-Path $composeSource '.env.images.example') $envExample -Force

if (-not (Test-Path -LiteralPath $envFile)) {
  $secrets = @{
    POSTGRES_PASSWORD          = (New-Hex 16)
    POSTGRES_APP_PASSWORD      = (New-Hex 16)
    BETTER_AUTH_SECRET         = (New-Hex 32)
    ENCRYPTION_KEY             = (New-Hex 32)
    SCREEN_PROXY_SECRET        = (New-Hex 32)
    SANDBOX_SUPERVISOR_TOKEN   = (New-Hex 32)
  }

  $lines = foreach ($line in (Get-Content -LiteralPath $envExample)) {
    if ($line -match '^([A-Z_]+)=\s*$' -and $secrets.ContainsKey($Matches[1])) {
      "$($Matches[1])=$($secrets[$Matches[1]])"
    }
    else {
      $line
    }
  }
  Set-Content -LiteralPath $envFile -Value $lines -Encoding utf8
  Add-Content -LiteralPath $envFile -Value 'SANDBOX_COMPUTER_EGRESS=open'
  Write-Host "Created $envFile with random secrets. Back up ENCRYPTION_KEY; encrypted content cannot be recovered without it."
}
else {
  Write-Host "Keeping existing $envFile."
}

# Keep the requested tag authoritative without rewriting unrelated settings.
$envLines = Get-Content -LiteralPath $envFile
$envLines = $envLines | ForEach-Object {
  if ($_ -match '^GBOT_IMAGE_TAG=') { "GBOT_IMAGE_TAG=$ImageTag" } else { $_ }
}
if (-not ($envLines -match '^GBOT_IMAGE_TAG=')) { $envLines += "GBOT_IMAGE_TAG=$ImageTag" }
Set-Content -LiteralPath $envFile -Value $envLines -Encoding utf8

Push-Location $InstallDir
try {
  docker compose --env-file .env -f docker-compose.images.yml config --quiet
  if ($LASTEXITCODE -ne 0) { throw 'docker compose config rejected .env; check required secrets.' }

  docker compose --env-file .env -f docker-compose.images.yml pull
  if ($LASTEXITCODE -ne 0) { throw 'Image pull failed. Check network access to ghcr.io.' }

  docker compose --env-file .env -f docker-compose.images.yml up -d --wait --wait-timeout 900
  if ($LASTEXITCODE -ne 0) { throw 'Compose reported an unhealthy service. Inspect: docker compose logs --tail=100' }

  Write-Host 'G-Bot is running at http://127.0.0.1:5173'
}
finally {
  Pop-Location
}

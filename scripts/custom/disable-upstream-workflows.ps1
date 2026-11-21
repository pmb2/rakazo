# Disable inherited upstream workflows in the private mirror, keeping the sync job.
# Requires gh auth with the `workflow` scope; the invalid GITHUB_TOKEN env var must be unset.
[CmdletBinding()]
param(
  [string]$Repo = 'pmb2/G-BOT',
  [string]$Keep = 'Sync upstream'
)

$ErrorActionPreference = 'Stop'
Remove-Item Env:GITHUB_TOKEN -ErrorAction SilentlyContinue

$workflows = (gh workflow list -R $Repo --json name,id,state | ConvertFrom-Json)
foreach ($w in $workflows) {
  if ($w.name -eq $Keep -or $w.state -ne 'active') { continue }
  gh workflow disable $w.id -R $Repo | Out-Null
  Write-Host "disabled: $($w.name)"
}

$active = (gh workflow list -R $Repo --json name,state -q '.[] | select(.state=="active") | .name')
Write-Host "active workflows: $($active -join ', ')"

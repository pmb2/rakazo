# Merge the latest elie222/gbot main into the current branch.
# Safe default: aborts the merge on conflict and leaves your branch untouched.
[CmdletBinding()]
param(
  [string]$Branch = 'main',
  [string]$UpstreamUrl = 'https://github.com/elie222/rakazo.git'
)

$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..\..')
try {
  if (-not (git remote | Select-String -SimpleMatch 'upstream')) {
    git remote add upstream $UpstreamUrl
  }
  git fetch --no-tags upstream main
  if ($LASTEXITCODE -ne 0) { throw 'git fetch failed' }

  git checkout $Branch
  if ($LASTEXITCODE -ne 0) { throw "could not check out $Branch" }

  if (git merge-base --is-ancestor upstream/main HEAD) {
    Write-Host "Already up to date with upstream/main."
    return
  }

  git merge --no-edit upstream/main
  if ($LASTEXITCODE -ne 0) {
    git merge --abort
    throw 'Merge conflicts. Resolve manually, then run: git push origin ' + $Branch
  }

  git push origin $Branch
  if ($LASTEXITCODE -ne 0) { throw 'push failed' }
  Write-Host "Synced upstream/main into $Branch."
}
finally {
  Pop-Location
}

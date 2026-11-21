# Export every local chat store we can read into data/normalized/*.jsonl.
# Read-only against the source databases. Safe to re-run; output is overwritten.
[CmdletBinding()]
param(
  [switch]$IncludeTools,
  [switch]$IncludeReasoning,
  [int]$Limit = 0
)

$ErrorActionPreference = 'Stop'
$repo = Resolve-Path (Join-Path $PSScriptRoot '..\..\..')
$out = Join-Path $repo 'data\normalized'
New-Item -ItemType Directory -Force -Path $out | Out-Null

$common = @()
if ($IncludeTools) { $common += '--include-tools' }
if ($IncludeReasoning) { $common += '--include-reasoning' }
if ($Limit -gt 0) { $common += @('--limit', "$Limit") }

Write-Host 'Exporting OpenCode...'
python (Join-Path $PSScriptRoot 'export_opencode.py') --out (Join-Path $out 'opencode.jsonl') @common
if ($LASTEXITCODE -ne 0) { throw 'OpenCode export failed' }

Write-Host 'Exporting Hermes...'
python (Join-Path $PSScriptRoot 'export_hermes.py') --out (Join-Path $out 'hermes.jsonl') @common
if ($LASTEXITCODE -ne 0) { throw 'Hermes export failed' }

Get-ChildItem $out | Select-Object Name, Length

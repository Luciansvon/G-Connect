$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host 'Node.js tidak ditemukan. Install dulu: https://nodejs.org' -ForegroundColor Red
  exit 1
}

$node = node -v
Write-Host "Gconnect — Node $node" -ForegroundColor DarkGray
node bridge\server.mjs

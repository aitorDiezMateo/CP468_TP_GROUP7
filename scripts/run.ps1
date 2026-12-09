# Sends a map instance to the n8n workflow and saves the returned HTML.
# Usage:  .\scripts\run.ps1                       (Australia -> output.html, opens the browser)
#         .\scripts\run.ps1 -MapFile data\instances\Europe_4colours.json -Output europe.html -NoOpen
# Paths are relative to the repository root.
param(
  [string]$MapFile = "data\instances\Australia_3colours.json",
  [string]$Output = "output.html",
  [string]$Url = "http://localhost:5678/webhook/map-colouring",
  [switch]$NoOpen
)

Set-Location (Split-Path $PSScriptRoot -Parent)

curl.exe -s -S -f -X POST -H "Content-Type: application/json" --data-binary "@$MapFile" $Url -o $Output
if ($LASTEXITCODE -ne 0) {
  Write-Error "Request failed. Is n8n running and the workflow published? ($Url)"
  exit 1
}

Write-Host "Saved $Output ($((Get-Item $Output).Length) bytes)"
if (-not $NoOpen) { Start-Process (Resolve-Path $Output) }

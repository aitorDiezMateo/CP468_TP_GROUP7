# Uploads "workflow/map-colouring-csp.json" to the n8n container, publishes it and restarts n8n.
# Usage: .\scripts\deploy.ps1
# Note: the container keeps its data inside itself (no volume), so never remove it, only restart.
param(
  [string]$WorkflowFile = "workflow\map-colouring-csp.json",
  [string]$WorkflowId = "n09x1NnlCndIgsKW"
)

$root = Split-Path $PSScriptRoot -Parent
$container = docker ps --filter "ancestor=n8nio/n8n" --format "{{.ID}}" | Select-Object -First 1
if (-not $container) { Write-Error "No running n8nio/n8n container found."; exit 1 }

docker cp (Join-Path $root $WorkflowFile) "${container}:/tmp/wf.json"
docker exec $container n8n import:workflow --input=/tmp/wf.json
docker exec $container n8n publish:workflow --id=$WorkflowId
docker restart $container | Out-Null

Write-Host "Waiting for n8n..."
$ready = $false
for ($i = 0; $i -lt 40 -and -not $ready; $i++) {
  Start-Sleep -Seconds 2
  try { $ready = (Invoke-WebRequest -Uri "http://localhost:5678/healthz" -UseBasicParsing -TimeoutSec 3).StatusCode -eq 200 } catch {}
}
if (-not $ready) { Write-Error "n8n did not come back up."; exit 1 }
Start-Sleep -Seconds 25   # the new version is activated a while after /healthz is up; earlier requests still get the old one
Write-Host "Deployed. Run .\scripts\run.ps1"

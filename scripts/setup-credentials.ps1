# Creates the "OpenRouter" credential inside n8n from the key in .env.
# The key goes from .env to the container through a temporary file that is deleted right after.
# Usage: .\scripts\setup-credentials.ps1      (run again whenever the key changes)
$root = Split-Path $PSScriptRoot -Parent

$line = Get-Content (Join-Path $root ".env") | Where-Object { $_ -match '^OPENROUTER_API_KEY=' } | Select-Object -First 1
$key = if ($line) { $line.Substring('OPENROUTER_API_KEY='.Length).Trim() } else { "" }
if (-not $key) { Write-Error "OPENROUTER_API_KEY is empty in .env"; exit 1 }

$container = docker ps --filter "ancestor=n8nio/n8n" --format "{{.ID}}" | Select-Object -First 1
if (-not $container) { Write-Error "No running n8nio/n8n container found."; exit 1 }

# Same id and name that the workflow's OpenRouter node references
$credential = @(@{
  id   = "openrouter-header-auth"
  name = "OpenRouter"
  type = "httpHeaderAuth"
  data = @{ name = "Authorization"; value = "Bearer $key" }
})

$tmp = [System.IO.Path]::GetTempFileName()
try {
  $json = ConvertTo-Json -InputObject $credential -Depth 5
  [System.IO.File]::WriteAllText($tmp, $json, (New-Object System.Text.UTF8Encoding $false))
  docker cp $tmp "${container}:/tmp/cred.json" | Out-Null
  docker exec $container n8n import:credentials --input=/tmp/cred.json
  docker exec -u root $container rm -f /tmp/cred.json   # docker cp leaves the file owned by root
} finally {
  Remove-Item $tmp -Force -ErrorAction SilentlyContinue
}
Write-Host "Done. Redeploy with .\scripts\deploy.ps1 so n8n picks the credential up."

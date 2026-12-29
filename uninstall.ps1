param(
  [switch]$PurgeData
)

$ErrorActionPreference = "Stop"
$PluginId = "agy-powertools-mods-hy-memory"
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginId"
$DataDir = Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\$PluginId"

if (Test-Path $TargetDir) {
  Remove-Item -Recurse -Force $TargetDir
  Write-Host "Removed plugin directory: $TargetDir"
} else {
  Write-Host "Plugin directory not found: $TargetDir"
}

if ($PurgeData) {
  if (Test-Path $DataDir) {
    Remove-Item -Recurse -Force $DataDir
    Write-Host "Purged plugin data directory: $DataDir"
  }
} else {
  Write-Host "Plugin data preserved at: $DataDir (pass -PurgeData to remove it)."
}

$ErrorActionPreference = "Stop"
$PluginId = "agy-powertools-mods-hy-memory"
$SrcDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$TargetDir = Join-Path $env:USERPROFILE ".gemini\config\plugins\$PluginId"

New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

$Items = @(
  "plugin.json", "package.json", "mcp_config.json", "hooks.json",
  "LICENSE", "README.md", "assets", "bridge", "lib", "rules",
  "scripts", "sidecars", "skills"
)

foreach ($Item in $Items) {
  $Src = Join-Path $SrcDir $Item
  $Dst = Join-Path $TargetDir $Item
  if (Test-Path $Src) {
    if (Test-Path $Dst) { Remove-Item -Recurse -Force $Dst }
    Copy-Item -Recurse -Force $Src $Dst
  }
}

Write-Host "Installed $PluginId to $TargetDir"
Write-Host "Open Antigravity -> Plugins -> Hy-Memory for Antigravity to enable it."

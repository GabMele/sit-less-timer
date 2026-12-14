# Renders the Microsoft Store screenshots (1920x1080) into store/screenshots/<lang>, one set per app language.
# Usage: powershell -ExecutionPolicy Bypass -File tools\store-screenshots\render.ps1 [-Lang en,it] [-Out <folder>] [-Port 8770]
# Needs Microsoft Edge and Python on the PATH. The screenshots use invented sample data (see shot.html).
param(
  [string[]]$Lang = @("en", "it", "fr", "es"),
  [string]$Out = "",
  [int]$Port = 8770
)
$ErrorActionPreference = "Stop"
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
if (-not $Out) { $Out = Join-Path $root "store\screenshots" }

$edge = @("${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe", "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe") |
  Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $edge) { throw "Microsoft Edge not found" }

# scene name (in shot.html) -> output file name; the number is the order in the Store listing
$scenes = [ordered]@{
  running = "1-running"; light = "2-light"; overtime = "3-overtime"; summary = "4-summary"; paused = "5-paused"
  idle = "6-idle-card"; settings = "7-settings"; customize = "8-customize"
}

$server = Start-Process python -ArgumentList "-m", "http.server", $Port -WorkingDirectory $root -WindowStyle Hidden -PassThru
try {
  Start-Sleep 2
  foreach ($l in $Lang) {
    $dir = Join-Path $Out $l
    New-Item -ItemType Directory -Force $dir | Out-Null
    foreach ($scene in $scenes.Keys) {
      $profile = Join-Path $env:TEMP "sitless-shot-$scene"
      Remove-Item $profile -Recurse -Force -ErrorAction SilentlyContinue
      $png = Join-Path $dir "$($scenes[$scene]).png"
      # Edge prints harmless warnings on stderr; do not let them stop the script
      $ErrorActionPreference = "Continue"
      & $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 --window-size=1920,1080 `
        --virtual-time-budget=40000 "--user-data-dir=$profile" "--screenshot=$png" `
        "http://localhost:$Port/tools/store-screenshots/shot.html?scene=$scene&lang=$l" 2>&1 | Out-Null
      $ErrorActionPreference = "Stop"
      Remove-Item $profile -Recurse -Force -ErrorAction SilentlyContinue
      if (-not (Test-Path $png)) { throw "No screenshot for scene '$scene' ($l)" }
      Write-Host "Created: $png"
    }
  }
} finally {
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
}

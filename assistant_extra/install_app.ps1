# Builds the web app, then adds an "Assistant" app to the Start menu (and optionally the desktop).
# Run once, and again after code changes to rebuild:  powershell -ExecutionPolicy Bypass -File install_app.ps1
# Then right-click Assistant in Start and choose Pin to Start / Pin to taskbar (Windows does not allow scripts to pin).
# Remove: powershell -ExecutionPolicy Bypass -File install_app.ps1 -Remove
param([switch]$Remove, [switch]$SkipBuild, [switch]$Desktop)

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$start_link = Join-Path ([Environment]::GetFolderPath("Programs")) "Assistant.lnk"
$desktop_link = Join-Path ([Environment]::GetFolderPath("Desktop")) "Assistant.lnk"

if ($Remove) {
  Remove-Item $start_link, $desktop_link -ErrorAction SilentlyContinue
  Write-Host "Removed the Assistant shortcuts. Unpin it from the taskbar yourself if you pinned it."
  exit
}

if (-not $SkipBuild) {
  Push-Location (Join-Path $root "assistant_web")
  if (-not (Test-Path node_modules)) { npm install }
  npm run build
  $build_failed = $LASTEXITCODE -ne 0
  Pop-Location
  if ($build_failed) { Write-Host "Build failed, shortcut not changed."; exit 1 }
}

# Icons: the brand mark with rounded corners (taskbar, Start menu, browser tab).
& "$here\make_icons.ps1"
$icon_path = Join-Path $root "assistant_app\assistant.ico"

function New-Shortcut($path) {
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $link.Arguments = "`"$here\launch_app.vbs`""
  $link.WorkingDirectory = $here
  $link.IconLocation = $icon_path
  $link.Description = "Assistant"
  $link.Save()
  Write-Host "Created $path"
}
New-Shortcut $start_link
if ($Desktop) { New-Shortcut $desktop_link }
Write-Host "Done. Open Start, find Assistant, right-click it and choose Pin to Start or Pin to taskbar."

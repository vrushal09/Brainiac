# Turns on the local CI: points git at the versioned hooks in .githooks, so every commit, merge (pull) and push
# checks, builds and installs the new version. Run once:  powershell -ExecutionPolicy Bypass -File install_ci.ps1
# Turn off: powershell -ExecutionPolicy Bypass -File install_ci.ps1 -Remove
param([switch]$Remove)

$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ($Remove) {
  git -C $root config --unset core.hooksPath
  Write-Host "Local CI off."
  exit
}
git -C $root config core.hooksPath .githooks
Write-Host "Local CI on. Commit, merge and push now build and install. Log: assistant_db\logs\local_ci.log"

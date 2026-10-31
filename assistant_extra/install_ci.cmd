@echo off
rem Turns on the local CI (build and install on every commit, merge and push). Use -Remove to turn it off.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_ci.ps1" %*
pause

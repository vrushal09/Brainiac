@echo off
rem Makes the Assistant server and web app start by themselves when you sign in to Windows. Run once.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_startup.ps1"
pause

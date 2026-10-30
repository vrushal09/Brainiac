@echo off
rem Stops the Assistant server and web app from starting when you sign in.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_startup.ps1" -Remove
pause

@echo off
rem Builds the web app and adds Assistant to the Start menu, ready to pin to Start or the taskbar. Run again after code changes.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install_app.ps1" %*
pause

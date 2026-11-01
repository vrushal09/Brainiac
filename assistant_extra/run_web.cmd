@echo off
rem Runs the Assistant web app in production mode, without opening a browser. Builds it first if needed.
wscript.exe "%~dp0tray.vbs"
cd /d "%~dp0..\assistant_web"
if not exist node_modules call npm install
if not exist .next\BUILD_ID call npm run build
call npm start

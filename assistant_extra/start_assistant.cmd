@echo off
rem Starts the Assistant server and the web app (dev mode), then opens the app in your browser.
cd /d "%~dp0..\assistant_web"
if not exist node_modules call npm install
if not exist ..\assistant_db\certs\localhost.pem call "%~dp0make_cert.cmd"
start "Assistant server" /min cmd /c "%~dp0run_server.cmd"
start "" https://localhost:3210
call npm run dev

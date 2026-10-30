@echo off
rem Runs the Assistant server (the queue that makes pull requests, analyses and sends updates to Plane).
cd /d "%~dp0..\assistant_server"
call npm start

@echo off
chcp 65001 >nul
cd /d "%~dp0"
title DART alert server
start "" cmd /c "timeout /t 2 /nobreak >nul & start http://localhost:3939"
node server.js
pause

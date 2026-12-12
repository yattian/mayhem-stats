@echo off
title Mayhem Stats - auto-import running
cd /d "%~dp0"
node main.js
echo.
echo Mayhem Stats stopped. Press any key to close.
pause >nul

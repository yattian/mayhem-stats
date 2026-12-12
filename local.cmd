@echo off
cd /d "%~dp0"
for /f "delims=" %%I in ('where node 2^>nul') do set "NODE_EXE=%%I" & goto :run
echo Node.js was not found in PATH.
pause
exit /b 1
:run
start "" "%SystemRoot%\System32\conhost.exe" --headless "%NODE_EXE%" "%~dp0main.js" --local %*

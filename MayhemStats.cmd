@echo off
setlocal
set "NODE_EXE=%~dp0node.exe"
if not exist "%NODE_EXE%" (
  for /f "delims=" %%I in ('where node 2^>nul') do (
    set "NODE_EXE=%%I"
    goto :launch
  )
  echo Could not find node.exe. Please re-extract the MayhemStats zip folder.
  pause
  exit /b 1
)
:launch
start "" "%SystemRoot%\System32\conhost.exe" --headless "%NODE_EXE%" "%~dp0main.js" --local %*

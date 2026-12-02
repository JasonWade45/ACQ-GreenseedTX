@echo off
setlocal
cd /d "%~dp0"
title Acquisitions Assistant - online

rem Runs the app on this computer and gives it a public https link through a free
rem Cloudflare quick tunnel. No account, no card, no router or firewall change.
rem Optional port:  START-ONLINE.cmd 8011

set "PORT=%~1"
if "%PORT%"=="" set "PORT=8010"

powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start_online.ps1" -Port %PORT%
set "CODE=%ERRORLEVEL%"
if not "%CODE%"=="0" (
  echo.
  echo Startup failed. Keep the message above.
  pause
)
endlocal

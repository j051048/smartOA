@echo off
setlocal
set "shell=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\powershell\pwsh.exe"
if not exist "%shell%" set "shell=pwsh.exe"
if /I "%~1"=="stop" goto stop
if /I "%~1"=="status" goto status
if /I "%~1"=="build" goto build
if /I "%~1"=="check" goto check
if not "%~1"=="" if /I not "%~1"=="start" goto usage
"%shell%" -NoProfile -File "%~dp0scripts\dev.ps1" start
if errorlevel 1 goto failed
echo Web admin: http://127.0.0.1:5173/
if exist "%~dp0apps\miniapp\dist\build\h5\index.html" echo Mobile preview: http://127.0.0.1:5174/
echo Initial pilot passwords: .local\campus-accounts.txt
if "%~1"=="" pause
exit /b 0
:stop
"%shell%" -NoProfile -File "%~dp0scripts\dev.ps1" stop
exit /b %errorlevel%
:status
"%shell%" -NoProfile -File "%~dp0scripts\dev.ps1" status
exit /b %errorlevel%
:build
"%shell%" -NoProfile -File "%~dp0scripts\build.ps1" -Offline
exit /b %errorlevel%
:check
"%shell%" -NoProfile -File "%~dp0scripts\smoke.ps1"
exit /b %errorlevel%
:usage
echo Usage: campus.cmd [start^|stop^|status^|check^|build]
exit /b 2
:failed
if "%~1"=="" pause
exit /b 1

@echo off
setlocal
cd /d "%~dp0"
set "PATH=%PATH%;%ProgramFiles%\Git\usr\bin"
pwsh.exe -NoProfile -File scripts\pilot-check.ps1 -Phase Build
if not errorlevel 1 node --test --test-concurrency=3 scripts/*.test.mjs
if not errorlevel 1 node scripts\release-lab.mjs --confirm schooltest --regional --workspace
set "exitCode=%ERRORLEVEL%"
echo.
if not "%exitCode%"=="0" echo Release gate failed. Keep the report and review the failing step.
pause
exit /b %exitCode%

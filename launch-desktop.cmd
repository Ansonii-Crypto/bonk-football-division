@echo off
setlocal
cd /d "%~dp0"
if errorlevel 1 goto failed

if exist "%~dp0.tools\node-v26.13.1-win-x64\node.exe" set "PATH=%~dp0.tools\node-v26.13.1-win-x64;%PATH%"
where node.exe >nul 2>&1
if errorlevel 1 goto missing_node
where npm.cmd >nul 2>&1
if errorlevel 1 goto missing_npm

if not exist "node_modules\electron\dist\electron.exe" (
    echo Installing Omexi desktop dependencies...
    call npm.cmd install
    if errorlevel 1 goto failed
)

if not exist "server\node_modules\dotenv\package.json" (
    echo Installing Omexi server dependencies...
    call npm.cmd install --prefix server
    if errorlevel 1 goto failed
)

node.exe desktop\dev.cjs
if errorlevel 1 goto failed
exit /b 0

:missing_node
echo Node.js is missing. Install a current Node.js LTS release, then try again.
goto failed

:missing_npm
echo npm is missing. Reinstall Node.js with npm enabled, then try again.
goto failed

:failed
echo.
echo Omexi could not start. See the message above.
pause
exit /b 1

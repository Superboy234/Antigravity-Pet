@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
"%~dp0runtime\node.exe" "%~dp0setup\install.cjs" %*
set "INSTALL_RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %INSTALL_RESULT%

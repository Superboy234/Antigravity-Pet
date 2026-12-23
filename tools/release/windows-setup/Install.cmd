@echo off
setlocal
chcp 65001 >nul
set "ROOT=%~dp0"
cd /d "%ROOT%"
"%ROOT%runtime\node.exe" "%ROOT%setup\install.cjs" %*
set "INSTALL_RESULT=%ERRORLEVEL%"
if "%~1"=="" pause
exit /b %INSTALL_RESULT%

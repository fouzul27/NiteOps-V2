@echo off
:: Partum Solutions Monitoring Agent - Service Uninstaller Batch Wrapper
net session >nul 2>&1
if %errorlevel% neq 0 (
    echo [!] Requesting Administrator privileges...
    powershell -Command "Start-Process cmd -ArgumentList '/c cd /d \"%~dp0\" && uninstall-service.bat' -Verb RunAs"
    exit /b
)

echo [*] Running PowerShell uninstallation script as Administrator...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0uninstall-service.ps1"
pause

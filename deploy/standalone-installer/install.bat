@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ========================================================
echo  SentriGrid Enterprise Monitoring Agent Installer
echo  Universal OS Support: Windows 7, 10, 11 (x86 and x64)
echo ========================================================

:: 1. Check Administrator Elevation (Safe for paths with parentheses like (2))
net session >nul 2>&1
if %errorlevel% equ 0 goto :elevated

echo [*] Requesting Administrator privileges...
set "SCRIPT_PATH=%~f0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process cmd -ArgumentList '/k \"\"\"%SCRIPT_PATH%\"\"\"' -Verb RunAs"
exit /b

:elevated

set "INSTALL_DIR=C:\Program Files\PartumSolutions\MonitoringAgent"
set "SERVICE_NAME=NitechSparkMonitoringAgent"
set "PORT=9182"

:: 2. Locate the binaries (checks current folder first, then agent subfolder)
set "SOURCE_DIR=%~dp0"
if not exist "!SOURCE_DIR!NitechSpark.MonitoringAgent.exe" (
    if exist "!SOURCE_DIR!agent\NitechSpark.MonitoringAgent.exe" (
        set "SOURCE_DIR=!SOURCE_DIR!agent\"
    )
)

if not exist "!SOURCE_DIR!NitechSpark.MonitoringAgent.exe" (
    echo.
    echo ========================================================
    echo  [ERROR] NitechSpark.MonitoringAgent.exe not found!
    echo ========================================================
    echo  Looked in: !SOURCE_DIR!
    echo.
    echo  Please ensure you have clicked "Extract All..." on
    echo  Partum-Agent-Installer.zip before running install.bat.
    echo ========================================================
    echo.
    pause
    exit /b 1
)

echo [*] Source directory: !SOURCE_DIR!
echo [*] Target directory: %INSTALL_DIR%

:: 2.1 Check for .NET Framework 4.5+ prerequisite
reg query "HKLM\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" /v Release >nul 2>&1
if %errorlevel% neq 0 (
    echo.
    echo ========================================================
    echo  [!] PREREQUISITE REQUIRED: Microsoft .NET Framework
    echo ========================================================
    echo  This Windows machine does not have .NET Framework 4.x
    echo  installed. Windows 7 requires .NET Framework 4.6.2 or 4.8.
    echo.
    echo  Download Microsoft .NET Framework 4.8:
    echo  https://go.microsoft.com/fwlink/?linkid=2088631
    echo ========================================================
    echo.
    choice /C YN /M "Do you want to continue installation anyway"
    if !errorlevel! equ 2 exit /b 1
)

:: 3. Stop existing service and processes if running
echo [*] Stopping previous service instance if running...
net stop %SERVICE_NAME% >nul 2>&1
taskkill /F /IM NitechSpark.MonitoringAgent.exe >nul 2>&1
timeout /t 1 /nobreak >nul

:: 4. Create target directory
if not exist "%INSTALL_DIR%" mkdir "%INSTALL_DIR%"

:: 5. Copy all files directly to target directory
echo [*] Copying all agent files to %INSTALL_DIR%...
xcopy "!SOURCE_DIR!*" "%INSTALL_DIR%\" /Y /E /Q /I >nul
if not exist "%INSTALL_DIR%\NitechSpark.MonitoringAgent.exe" (
    echo [ERROR] Copy failed! NitechSpark.MonitoringAgent.exe not found in %INSTALL_DIR%.
    pause
    exit /b 1
)
echo [+] Agent binaries successfully copied to %INSTALL_DIR%.

:: 6. Configure Windows Firewall and HTTP reservation
echo [*] Configuring Windows Firewall for Port %PORT%...
netsh advfirewall firewall delete rule name="Partum_MonitoringAgent_9182" >nul 2>&1
netsh advfirewall firewall add rule name="Partum_MonitoringAgent_9182" dir=in action=allow protocol=TCP localport=%PORT% >nul 2>&1
netsh http add urlacl url=http://*:%PORT%/ user="NT AUTHORITY\SYSTEM" >nul 2>&1
netsh http add urlacl url=http://*:%PORT%/ user="Everyone" >nul 2>&1
echo [+] Windows Firewall rule configured for Port %PORT%.

:: 7. Register Service
echo [*] Registering Windows Service (%SERVICE_NAME%)...
sc stop %SERVICE_NAME% >nul 2>&1
sc delete %SERVICE_NAME% >nul 2>&1
timeout /t 1 /nobreak >nul

sc create %SERVICE_NAME% binPath= "\"%INSTALL_DIR%\NitechSpark.MonitoringAgent.exe\"" start= auto DisplayName= "Partum Solutions Windows Monitoring Agent"
sc description %SERVICE_NAME% "Partum Solutions Windows Monitoring Agent collecting endpoint idle and UltraViewer session metrics for Prometheus." >nul 2>&1
sc failure %SERVICE_NAME% reset= 0 actions= restart/5000/restart/10000/restart/30000 >nul 2>&1

:: 8. Start Service
echo [*] Starting Service (%SERVICE_NAME%)...
net start %SERVICE_NAME%

if %errorlevel% neq 0 (
    echo.
    echo ========================================================
    echo  [!] Service start failed! Gathering diagnostics...
    echo ========================================================
    if exist "%INSTALL_DIR%\startup_error.log" (
        echo [!] Fatal error log:
        type "%INSTALL_DIR%\startup_error.log"
    ) else (
        echo [!] Testing direct console execution to inspect startup:
        "%INSTALL_DIR%\NitechSpark.MonitoringAgent.exe"
    )
    echo ========================================================
    pause
    exit /b 1
)

echo.
sc query %SERVICE_NAME% | findstr /i "STATE"
echo.

:: 8b. Register & Launch Interactive Session Guard (Session 1 Real-Time Clipboard & UI Lockdown)
echo [*] Configuring SentriGrid Interactive Session Guard...
reg add "HKLM\Software\Microsoft\Windows\CurrentVersion\Run" /v "SentriGridSessionGuard" /t REG_SZ /d "\"%INSTALL_DIR%\NitechSpark.MonitoringAgent.exe\" --session-guard" /f >nul 2>&1
start "" "%INSTALL_DIR%\NitechSpark.MonitoringAgent.exe" --session-guard
echo [+] Interactive Session Guard registered for real-time 24/7 clipboard and file protection.
echo.
echo ========================================================
echo  [SUCCESS] Agent is installed and running!
echo  Metrics URL: http://localhost:%PORT%/metrics
echo  Health URL:  http://localhost:%PORT%/health
echo ========================================================
pause

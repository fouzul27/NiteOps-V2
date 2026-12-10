@echo off
setlocal
cd /d "%~dp0"
echo [*] Requesting Administrator privileges to install Monitoring Agent...
powershell.exe -NoProfile -Command "Start-Process powershell.exe -Verb RunAs -ArgumentList '-NoExit', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', '""%~dp0install-service.ps1""'"

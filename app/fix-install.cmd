@echo off
rem Double-click this. It finishes installing Electron and SQLite and writes fix-install.log.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0fix-install.ps1"
echo.
echo Finished. Tell Claude it's done.
pause

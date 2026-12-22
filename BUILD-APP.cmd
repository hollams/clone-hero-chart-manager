@echo off
rem Builds Yarg Chart Manager into an installer and a portable .exe.
rem Output: app\dist\
cd /d "%~dp0app"
call npm run dist:yarg
if errorlevel 1 (echo. & echo Build failed - see the messages above. & pause & exit /b 1)
echo.
echo Done. Your installer and portable app are in %~dp0app\dist
explorer "%~dp0app\dist"
pause

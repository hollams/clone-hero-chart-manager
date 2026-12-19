@echo off
rem Connects this folder to your GitHub fork and puts the Song database
rem changes on their own branch, so you can still pull upstream updates.
rem Run once. Needs Git for Windows.
cd /d "%~dp0"
if exist .git (
  echo This folder is already a git repository. Nothing to do.
  pause
  exit /b
)
git init -b main || goto :err
git remote add origin https://github.com/hollams/clone-hero-chart-manager.git || goto :err
git remote add upstream https://github.com/xlzipx/clone-hero-chart-manager.git
git fetch origin || goto :err
git reset origin/main || goto :err
rem .github could not be copied here; restore it from your fork.
git checkout -- .github
git checkout -b yarg-song-database || goto :err
git add -A || goto :err
git commit -m "Add Song database tool: SQLite library index, YARG playlist export, CSV export, video delay launcher" || goto :err
echo.
echo Done. You're on branch yarg-song-database.
echo To publish it to GitHub:  git push -u origin yarg-song-database
pause
exit /b
:err
echo.
echo Something went wrong. Nothing on GitHub was changed.
pause

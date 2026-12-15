@echo off
cd /d "%~dp0"
set "P=%~dp0"
set "P=%P:~0,-1%"
set "P=%P:\=/%"
git config --global --get-all safe.directory | findstr /x /c:"%P%" >nul || git config --global --add safe.directory "%P%"
if exist ".git\index.lock" del /f /q ".git\index.lock"
echo Updating backup from GitHub...
git pull --ff-only
echo.
git log -1 --format="Latest: %%ci %%s"
echo.
echo Done. Press any key to close.
pause >nul

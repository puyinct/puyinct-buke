@echo off
cd /d "%~dp0grabber"
echo Removing old bookmarklet files...
for %%F in (bookmarklet.js bookmarklet_quick.js audit_bookmarklet.js bookmarklet_build.js bookmarklet.min.txt bookmarklet_quick.min.txt audit_bookmarklet.min.txt) do (
  if exist "%%F" ( del /f /q "%%F" & echo   deleted %%F ) else ( echo   not found %%F )
)
echo.
echo Done. Now run deploy.bat to upload. Press any key to close.
pause >nul

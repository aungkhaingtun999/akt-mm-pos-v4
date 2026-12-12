@echo off
setlocal
where node >nul 2>nul || (echo Node.js 20+ is required. Install the LTS version first.& pause & exit /b 1)
where npm >nul 2>nul || (echo npm was not found.& pause & exit /b 1)
echo Installing project dependencies...
npm install
if errorlevel 1 (echo Dependency installation failed.& pause & exit /b 1)
echo Installation complete. Run START_WINDOWS.bat to launch Kala POS.
pause

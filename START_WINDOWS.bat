@echo off
setlocal
if not exist node_modules (echo Dependencies missing. Run INSTALL_WINDOWS.bat first.& pause & exit /b 1)
if not exist .data mkdir .data
echo Starting Kala POS...
npm run dev
pause

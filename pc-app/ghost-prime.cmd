@echo off
rem Ghost-Prime launcher for Windows: double-click it, or run `ghost-prime` from this folder.
rem Builds once if out\ is missing (npx electron-vite build, never `npm run build`: its postbuild
rem hook commits and pushes), then starts the app. After pulling or editing code, rebuild with
rem `ghost-prime rebuild` or `npx electron-vite build`. For a Desktop / Start menu shortcut with
rem the gem icon, run scripts\windows-shortcut.ps1 once.
setlocal
cd /d "%~dp0"

if not exist "node_modules\electron" (
  echo Ghost-Prime: dependencies are missing. Run: npm install
  echo If that stops with an error, see "Installing" in README.md.
  pause
  exit /b 1
)

if /i "%~1"=="rebuild" goto build
if exist "out\main\index.js" goto run

:build
echo Ghost-Prime: building...
call npx electron-vite build
if errorlevel 1 (
  echo Ghost-Prime: the build failed, see above.
  pause
  exit /b 1
)

:run
call npx electron .
endlocal

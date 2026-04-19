@echo off
setlocal

cd /d "%~dp0"

echo [WordGPT] restarting local bridge on port 3000...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $conn = Get-NetTCPConnection -LocalPort 3000 -State Listen -ErrorAction Stop | Select-Object -First 1; if ($conn -and $conn.OwningProcess) { Stop-Process -Id $conn.OwningProcess -Force -ErrorAction SilentlyContinue; Start-Sleep -Milliseconds 500 } } catch {}"

if exist "WordGPT-Bridge.exe" (
  start "WordGPT Bridge" "%~dp0WordGPT-Bridge.exe"
  endlocal
  exit /b 0
)

where node >nul 2>nul
if errorlevel 1 (
  echo [WordGPT] Node.js not found in PATH.
  pause
  exit /b 1
)

start "WordGPT Bridge" powershell -NoProfile -NoExit -ExecutionPolicy Bypass -Command "Set-Location '%~dp0'; node .\app\server.js"
endlocal

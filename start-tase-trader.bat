@echo off
rem Double-click to launch TASE Trader (builds the UI on first run).
cd /d "%~dp0"
if not exist node_modules call npm install
if not exist dist\web\index.html call npm run build
start "" http://localhost:8787
node node_modules\tsx\dist\cli.mjs src\server\main.ts
pause

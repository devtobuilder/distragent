@echo off
title Distragent — Local 3-GPU Syndicate
set "NODE_EXE=%APPDATA%\fnm\aliases\default\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=%LOCALAPPDATA%\hermes\tools\node-26.15.1-win32-x64\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

set "VOICE_PS1=C:\Users\pickl\Documents\Codex\2026-12-25\so-here-s-what-i-ve-2\outputs\Start-Laptop-Voice.ps1"
if exist "%VOICE_PS1%" (
  powershell -NoProfile -ExecutionPolicy Bypass -File "%VOICE_PS1%" -Detached >nul 2>&1
)

powershell -NoProfile -Command "try { $r = Invoke-RestMethod http://127.0.0.1:18000/health -TimeoutSec 1; if ($r.app -eq 'Distragent') { exit 0 } else { exit 1 } } catch { exit 1 }" >nul 2>&1
if errorlevel 1 (
  start "" /B "%NODE_EXE%" "%~dp0server\index.cjs" 18000
  timeout /t 2 /nobreak >nul
)

set "EDGE=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if exist "%EDGE%" (
  start "" "%EDGE%" --app=http://127.0.0.1:18000 --window-size=1440,920
) else (
  start "" http://127.0.0.1:18000
)

@echo off
title Distragent — Remote HTTPS Tunnel (Cloudflare)
echo =================================================================
echo   Distragent Remote Web Access (Encrypted HTTPS via Cloudflare)
echo =================================================================
echo.
echo IMPORTANT: Make sure you set your Distragent password in the UI
echo            (Settings / Login) before sharing or using remotely!
echo.

where cloudflared >nul 2>&1
if errorlevel 1 (
  echo cloudflared not found in PATH. Installing via winget...
  winget install --id Cloudflare.cloudflared -e --accept-source-agreements --accept-package-agreements
  set "PATH=%ProgramFiles(x86)%\cloudflared;%ProgramFiles%\cloudflared;%PATH%"
)

if not "%~1"=="" (
  echo Starting named Cloudflare Tunnel with provided token...
  cloudflared tunnel run --token %~1
) else (
  echo Starting instant HTTPS Quick Tunnel to http://127.0.0.1:18000 ...
  echo Look for the https://*.trycloudflare.com URL below to open from any phone/PC!
  echo.
  cloudflared tunnel --url http://127.0.0.1:18000
)
pause

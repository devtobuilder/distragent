@echo off
title Distragent - Switch Back to 3-GPU Separate Daily Mode
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command ^
  "$ErrorActionPreference='Continue'; " ^
  "Get-NetTCPConnection -State Listen -LocalPort 18080,18083 -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; " ^
  "Get-CimInstance Win32_Process -Filter \"Name='powershell.exe' OR Name='ssh.exe'\" | Where-Object { $_.CommandLine -match '15052|25052|-Rpc' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }; " ^
  "& 'C:\Users\pickl\Documents\Codex\2026-12-25\so-here-s-what-i-ve-2\outputs\Start-Daily.ps1' -Restart"
pause

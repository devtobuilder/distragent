@echo off
title Distragent - Start 27B 2-GPU Pool (Option 1)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-27B-Pool.ps1" %*

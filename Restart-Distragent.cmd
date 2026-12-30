@echo off
setlocal
title Restart Distragent
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0server\Restart-Backend.ps1"
if errorlevel 1 pause

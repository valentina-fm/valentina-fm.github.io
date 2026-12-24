@echo off
title Conectar la radio a internet
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0herramientas\conectar.ps1"
echo.
pause

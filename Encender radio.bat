@echo off
title Radio - si cierras esta ventana, la radio se apaga
cd /d "%~dp0"
set "PATH=%~dp0programas;%PATH%;%ProgramFiles%\nodejs"
where node >nul 2>nul
if errorlevel 1 goto falta
set "OPCION=--abrir"
if "%~1"=="inicio" set "OPCION="
if "%~1"=="app" set "OPCION=--app"
:encender
node servidor.js %OPCION%
if errorlevel 9009 goto falta
if errorlevel 5 if not errorlevel 6 exit
if errorlevel 4 if not errorlevel 5 exit
if errorlevel 3 if not errorlevel 4 goto revisar
echo.
echo La radio se detuvo. Se enciende otra vez en 5 segundos...
if "%OPCION%"=="--abrir" set "OPCION="
ping -n 6 127.0.0.1 >nul
goto encender
:falta
echo Falta Node.js. Haz doble clic en "Instalar en Windows.bat".
:revisar
echo.
pause

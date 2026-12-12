@echo off
title Puente de impresion PayPos
cd /d "%~dp0"
set "NODE=node"
where node >nul 2>&1 || set "NODE=%ProgramFiles%\nodejs\node.exe"
:loop
"%NODE%" puente.js
echo El puente se detuvo. Reiniciando en 5 segundos...
timeout /t 5 /nobreak >nul
goto loop

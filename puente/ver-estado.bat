@echo off
chcp 65001 >nul
title Estado del puente PayPos
cd /d "%~dp0"
echo Ultimas lineas del puente (se actualiza cada 5 segundos, cierra la ventana para salir):
:loop
cls
echo ===== PUENTE PAYPOS - %date% %time% =====
powershell -NoProfile -Command "if (Test-Path 'puente.log') { Get-Content 'puente.log' -Tail 25 -Encoding UTF8 } else { 'Todavia no hay registro. Ejecuta INSTALAR.bat' }"
timeout /t 5 /nobreak >nul
goto loop

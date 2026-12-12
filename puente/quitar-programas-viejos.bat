@echo off
chcp 65001 >nul
title Quitar programas de impresion viejos del inicio
set "INICIO=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup"
set "RESPALDO=%USERPROFILE%\Desktop\Inicio-viejo-respaldo"
if not exist "%RESPALDO%" mkdir "%RESPALDO%"
echo.
for %%F in ("PayPOS-USB-Local.vbs" "iniciar-puente.vbs") do (
  if exist "%INICIO%\%%~F" (
    move /y "%INICIO%\%%~F" "%RESPALDO%\" >nul && echo   Quitado del inicio: %%~F
  ) else (
    echo   No estaba: %%~F
  )
)
rem Apaga el programa USB viejo si sigue abierto (no toca el Puente PayPos nuevo)
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*PayPOS-USB-Local*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
echo.
echo   Listo. El Puente PayPos nuevo sigue funcionando.
echo   (Una copia de lo quitado quedo en el Escritorio, carpeta "Inicio-viejo-respaldo".)
echo.
pause

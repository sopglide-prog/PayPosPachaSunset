@echo off
chcp 65001 >nul
title Instalar puente de impresion PayPos
cd /d "%~dp0"
echo.
echo  ==============================================
echo    PUENTE DE IMPRESION PAYPOS - PACHA SUNSET
echo  ==============================================
echo.
if not exist "config.json" (
  echo  Falta config.json en esta carpeta.
  echo  Usa la carpeta que corresponde a esta caja.
  pause & exit /b 1
)

rem 1. Node.js
set "NODE=node"
where node >nul 2>&1 && goto tieneNode
if exist "%ProgramFiles%\nodejs\node.exe" ( set "NODE=%ProgramFiles%\nodejs\node.exe" & goto tieneNode )
echo  [1/4] Instalando Node.js (solo la primera vez, espera unos minutos)...
winget install -e --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
if exist "%ProgramFiles%\nodejs\node.exe" ( set "NODE=%ProgramFiles%\nodejs\node.exe" & goto tieneNode )
echo.
echo  No se pudo instalar Node.js automaticamente.
echo  Descargalo de https://nodejs.org (boton LTS), instalalo con todo por defecto
echo  y vuelve a hacer doble clic en INSTALAR.bat
start https://nodejs.org
pause & exit /b 1
:tieneNode
echo  [1/4] Node.js listo.

rem 2. Que la laptop no se duerma enchufada
powercfg /change standby-timeout-ac 0 >nul 2>&1
powercfg /change hibernate-timeout-ac 0 >nul 2>&1
echo  [2/4] La laptop ya no se suspende cuando esta enchufada.

rem 3. Prueba de impresion
echo  [3/4] Imprimiendo ticket de prueba...
"%NODE%" puente.js --prueba
if errorlevel 1 (
  echo.
  echo  La prueba no imprimio. Revisa que la impresora USB este conectada, encendida,
  echo  con papel y que imprima una pagina de prueba desde Windows. Luego repite.
  echo  Impresoras que ve esta laptop:
  "%NODE%" puente.js --listar
  pause & exit /b 1
)

rem 4. Inicio automatico y en segundo plano
set "DEST=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Puente PayPos.vbs"
(
echo Set sh = CreateObject^("WScript.Shell"^)
echo sh.CurrentDirectory = "%~dp0"
echo sh.Run "cmd /c iniciar.bat", 0, False
) > "%DEST%"
call detener.bat silencioso
wscript "%DEST%"
echo  [4/4] Puente funcionando en segundo plano. Arranca solo al encender la laptop.
echo.
echo  Espera 10 segundos y abre ver-estado.bat para confirmar "Conectado a Supabase".
echo.
pause

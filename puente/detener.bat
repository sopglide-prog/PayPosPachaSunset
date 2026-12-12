@echo off
rem Detiene el puente (y su reinicio automatico) sin tocar otros programas de Node.
powershell -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { ($_.Name -eq 'node.exe' -and $_.CommandLine -like '*puente.js*') -or ($_.Name -eq 'cmd.exe' -and $_.CommandLine -like '*iniciar.bat*') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }"
if /i not "%~1"=="silencioso" (
  echo Puente detenido. Vuelve a encenderlo con INSTALAR.bat o reiniciando la laptop.
  pause
)

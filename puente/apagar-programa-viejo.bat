@echo off
chcp 65001 >nul
title Apagar programa de impresion viejo
echo.
echo  Buscando el programa de impresion viejo (puerto 17891)...
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$c = Get-NetTCPConnection -LocalPort 17891 -State Listen -ErrorAction SilentlyContinue;" ^
  "if (-not $c) { Write-Host '  No esta funcionando. No hay nada que apagar.'; exit 0 }" ^
  "foreach ($x in $c) { $p = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $x.OwningProcess);" ^
  "  Write-Host ('  Encontrado: ' + $p.Name + '  ->  ' + $p.ExecutablePath);" ^
  "  Write-Host ('  Comando: ' + $p.CommandLine);" ^
  "  Stop-Process -Id $x.OwningProcess -Force; Write-Host '  APAGADO.' }" ^
  "$s = [Environment]::GetFolderPath('Startup'); Write-Host ''; Write-Host '  Programas que arrancan solos (carpeta Inicio):';" ^
  "Get-ChildItem $s | ForEach-Object { Write-Host ('   - ' + $_.Name) }"
echo.
echo  Si en la lista de "arrancan solos" hay algo del programa viejo (NO "Puente PayPos"),
echo  mandale una foto de esta ventana a Claude para quitarlo del inicio.
echo.
pause

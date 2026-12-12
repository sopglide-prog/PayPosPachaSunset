@echo off
cd /d "%~dp0"
call detener.bat silencioso
del "%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Puente PayPos.vbs" 2>nul
echo Puente detenido y quitado del inicio automatico.
pause

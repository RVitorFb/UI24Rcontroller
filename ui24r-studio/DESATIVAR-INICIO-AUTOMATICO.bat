@echo off
chcp 65001 >nul
title Ui24R Studio - Desativar Inicio Automatico

set "STARTUP_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Ui24R-Studio.lnk"

echo =========================================================
echo   Ui24R Studio - Remover Inicio Automatico do Windows
echo =========================================================
echo.

if exist "%STARTUP_LNK%" (
  del /f /q "%STARTUP_LNK%"
  echo [OK] Inicio automatico REMOVIDO com sucesso!
) else (
  echo [INFO] O inicio automatico ja estava desativado.
)

echo.
pause

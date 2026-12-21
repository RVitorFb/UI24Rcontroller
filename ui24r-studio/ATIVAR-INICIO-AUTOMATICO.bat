@echo off
chcp 65001 >nul
title Ui24R Studio - Ativar Inicio Automatico

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
set "VBS_PATH=%ROOT_DIR%\scripts\iniciar-oculto.vbs"
set "STARTUP_LNK=%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Ui24R-Studio.lnk"

echo =========================================================
echo   Ui24R Studio - Configurar Inicio Automatico no Windows
echo =========================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado neste PC!
  echo Instale em: https://nodejs.org (versao LTS) e rode novamente.
  echo.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -Command "$ws = New-Object -ComObject WScript.Shell; $sc = $ws.CreateShortcut($env:STARTUP_LNK); $sc.TargetPath = 'wscript.exe'; $sc.Arguments = '\"' + $env:VBS_PATH + '\"'; $sc.WorkingDirectory = $env:ROOT_DIR; $sc.Description = 'Inicia o Ui24R Studio automaticamente em segundo plano'; $sc.Save()"

if exist "%STARTUP_LNK%" (
  echo [OK] Inicio automatico ATIVADO com sucesso!
  echo      Atalho criado em:
  echo      %STARTUP_LNK%
  echo.
  echo Quando o PC da igreja ligar, o Ui24R Studio vai abrir
  echo automaticamente em segundo plano (sem janela preta).
  echo Logs ficam salvos em: %ROOT_DIR%\data\server.log
) else (
  echo [ERRO] Nao foi possivel criar o atalho na pasta Inicializar.
)

echo.
echo Liberando porta 8080 no Firewall do Windows (se estiver como Administrador)...
netsh advfirewall firewall show rule name="Ui24R Studio 8080" >nul 2>&1
if errorlevel 1 (
  netsh advfirewall firewall add rule name="Ui24R Studio 8080" dir=in action=allow protocol=TCP localport=8080 >nul 2>&1
  if errorlevel 1 (
    echo [AVISO] Para liberar o Firewall automaticamente, execute este arquivo como Administrador.
  ) else (
    echo [OK] Porta 8080 liberada no Firewall!
  )
) else (
  echo [OK] Regra de Firewall da porta 8080 ja existe!
)

echo.
echo Para desativar no futuro, execute: DESATIVAR-INICIO-AUTOMATICO.bat
echo.
pause

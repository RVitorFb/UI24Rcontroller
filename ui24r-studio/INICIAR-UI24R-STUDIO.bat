@echo off
chcp 65001 >nul
title Ui24R Studio - Servidor Local
cd /d "%~dp0"
where node >nul 2>&1
if errorlevel 1 (
  echo [ERRO] Node.js nao encontrado neste PC! Instale em https://nodejs.org
  pause
  exit /b 1
)
echo Iniciando Ui24R Studio...
start "" /b cmd /c "ping -n 3 127.0.0.1 >nul && start "" http://localhost:8080/mixer.html"
node server.js
pause

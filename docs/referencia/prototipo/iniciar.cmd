@echo off
cd /d "%~dp0"
if not exist node_modules (
  echo Instalando dependencias...
  call npm install
)
start "" /b cmd /c "timeout /t 3 >nul & start http://localhost:4777"
call npm start

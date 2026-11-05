@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist node_modules (
  echo Instalando dependências...
  call npm install || goto erro
)
if not exist web\dist\index.html (
  echo Compilando o painel...
  call npm run build || goto erro
)
start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:4777"
call npm start
goto :eof
:erro
echo Falhou. Veja a mensagem acima.
pause

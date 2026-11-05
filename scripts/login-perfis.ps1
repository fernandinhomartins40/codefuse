# Faz o login OAuth em cada perfil listado em config\perfis.json (RF-03).
# Cada perfil fica numa pasta própria, então todas as contas ficam logadas ao mesmo tempo.
#
# Uso:
#   .\scripts\login-perfis.ps1                  -> faz login nos perfis que ainda não estão logados
#   .\scripts\login-perfis.ps1 -Perfil empresa  -> (re)faz login só nesse perfil
#   .\scripts\login-perfis.ps1 -Status          -> só mostra quem está logado

param(
  [string]$Perfil,
  [switch]$Status
)

$ErrorActionPreference = "Stop"
# config do app (RF-20) quando PAINEL_DADOS aponta para %APPDATA%\Painel Claude.
$raiz = if ($env:PAINEL_DADOS) { $env:PAINEL_DADOS } else { Split-Path -Parent $PSScriptRoot }
$perfis = Get-Content (Join-Path (Join-Path $raiz "config") "perfis.json") -Raw -Encoding UTF8 | ConvertFrom-Json

# Mesma ordem do servidor (src/gestao-login.ts): CLAUDE_EXECUTAVEL, `claude` no PATH, claude.exe do SDK.
$claude = $env:CLAUDE_EXECUTAVEL
if (-not ($claude -and (Test-Path $claude))) {
  $comando = Get-Command claude -ErrorAction SilentlyContinue
  $claude = if ($comando) { $comando.Source } else { Join-Path (Split-Path -Parent $PSScriptRoot) "node_modules\@anthropic-ai\claude-agent-sdk-win32-x64\claude.exe" }
}
if (-not (Test-Path $claude)) {
  Write-Host "Claude Code não encontrado. Rode 'npm install' na pasta do codefuse ou instale o Claude Code." -ForegroundColor Red
  exit 1
}

if ($Perfil -and -not ($perfis | Where-Object { $_.id -eq $Perfil })) {
  Write-Host "O perfil '$Perfil' não existe em config\perfis.json." -ForegroundColor Red
  exit 1
}

# Garante que nenhuma chave ou token interfira no login por assinatura.
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:CLAUDE_CODE_OAUTH_TOKEN -ErrorAction SilentlyContinue

foreach ($p in $perfis) {
  if ($Perfil -and $p.id -ne $Perfil) { continue }

  $pasta = [Environment]::ExpandEnvironmentVariables($p.pasta)
  New-Item -ItemType Directory -Force -Path $pasta | Out-Null
  $env:CLAUDE_CONFIG_DIR = $pasta
  $logado = Test-Path (Join-Path $pasta ".credentials.json")

  if ($Status) {
    Write-Host ""
    Write-Host "== $($p.nome) ($pasta)" -ForegroundColor Cyan
    & $claude auth status
    continue
  }

  if ($logado -and -not $Perfil) {
    Write-Host "$($p.nome): já logado, pulando." -ForegroundColor Green
    continue
  }

  Write-Host ""
  Write-Host "== Login do perfil '$($p.nome)'" -ForegroundColor Cyan
  Write-Host "   O navegador vai abrir. Entre com a conta deste perfil." -ForegroundColor Yellow
  Write-Host "   Dica: use uma janela anônima se o navegador já estiver logado em outra conta." -ForegroundColor Yellow
  & $claude auth login --claudeai
}

Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "Pronto. Rode '.\scripts\login-perfis.ps1 -Status' para conferir as contas." -ForegroundColor Green

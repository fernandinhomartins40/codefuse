# Faz o login OAuth em cada perfil listado em config\perfis.json.
# Cada perfil fica numa pasta propria, entao todas as contas ficam logadas ao mesmo tempo.
#
# Uso:
#   .\scripts\login-perfis.ps1            -> faz login nos perfis que ainda nao estao logados
#   .\scripts\login-perfis.ps1 -Perfil empresa   -> (re)faz login so nesse perfil
#   .\scripts\login-perfis.ps1 -Status    -> so mostra quem esta logado

param(
  [string]$Perfil,
  [switch]$Status
)

$ErrorActionPreference = "Stop"
$raiz = Split-Path -Parent $PSScriptRoot
$perfis = Get-Content (Join-Path $raiz "config\perfis.json") -Raw | ConvertFrom-Json

if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
  Write-Host "O comando 'claude' nao foi encontrado. Instale o Claude Code antes." -ForegroundColor Red
  exit 1
}

# Garante que nenhuma chave de API interfira no login por assinatura.
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue

foreach ($p in $perfis) {
  if ($Perfil -and $p.id -ne $Perfil) { continue }

  $pasta = [Environment]::ExpandEnvironmentVariables($p.pasta)
  New-Item -ItemType Directory -Force -Path $pasta | Out-Null
  $env:CLAUDE_CONFIG_DIR = $pasta
  $logado = Test-Path (Join-Path $pasta ".credentials.json")

  if ($Status) {
    Write-Host ""
    Write-Host "== $($p.nome) ($pasta)" -ForegroundColor Cyan
    claude auth status
    continue
  }

  if ($logado -and -not $Perfil) {
    Write-Host "$($p.nome): ja logado, pulando." -ForegroundColor Green
    continue
  }

  Write-Host ""
  Write-Host "== Login do perfil '$($p.nome)'" -ForegroundColor Cyan
  Write-Host "   O navegador vai abrir. Entre com a conta que deve ficar neste perfil." -ForegroundColor Yellow
  Write-Host "   Dica: use uma janela anonima se o navegador ja estiver logado em outra conta." -ForegroundColor Yellow
  claude auth login
}

Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue
Write-Host ""
Write-Host "Pronto. Rode '.\scripts\login-perfis.ps1 -Status' para conferir as contas." -ForegroundColor Green

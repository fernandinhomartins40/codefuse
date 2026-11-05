# Abre o VS Code com o plugin do Claude Code usando um perfil específico (RF-03).
# Uso: .\scripts\vscode-com-perfil.ps1 -Perfil empresa -Pasta C:\dev\financeiro
#
# Observação: se já houver uma janela do VS Code aberta, o VS Code reaproveita
# o processo existente e pode ignorar a variável. Feche todas as janelas antes,
# ou use perfis do VS Code diferentes (--profile) para isolar.

param(
  [Parameter(Mandatory = $true)][string]$Perfil,
  [string]$Pasta = "."
)

# config do app (RF-20) quando PAINEL_DADOS aponta para %APPDATA%\Painel Claude.
$raiz = if ($env:PAINEL_DADOS) { $env:PAINEL_DADOS } else { Split-Path -Parent $PSScriptRoot }
$perfis = Get-Content (Join-Path (Join-Path $raiz "config") "perfis.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$p = $perfis | Where-Object { $_.id -eq $Perfil }
if (-not $p) {
  Write-Host "O perfil '$Perfil' não existe em config\perfis.json." -ForegroundColor Red
  exit 1
}

$env:CLAUDE_CONFIG_DIR = [Environment]::ExpandEnvironmentVariables($p.pasta)
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
Remove-Item Env:ANTHROPIC_AUTH_TOKEN -ErrorAction SilentlyContinue
Remove-Item Env:CLAUDE_CODE_OAUTH_TOKEN -ErrorAction SilentlyContinue
code --new-window $Pasta

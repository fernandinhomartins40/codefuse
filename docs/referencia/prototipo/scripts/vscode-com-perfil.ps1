# Abre o VS Code com o plugin do Claude Code usando um perfil especifico.
# Uso: .\scripts\vscode-com-perfil.ps1 -Perfil empresa -Pasta C:\dev\financeiro
#
# Observacao: se ja houver uma janela do VS Code aberta, o VS Code reaproveita
# o processo existente e pode ignorar a variavel. Feche todas as janelas antes,
# ou use perfis do VS Code diferentes (--profile) para isolar.

param(
  [Parameter(Mandatory = $true)][string]$Perfil,
  [string]$Pasta = "."
)

$raiz = Split-Path -Parent $PSScriptRoot
$perfis = Get-Content (Join-Path $raiz "config\perfis.json") -Raw | ConvertFrom-Json
$p = $perfis | Where-Object { $_.id -eq $Perfil }
if (-not $p) {
  Write-Host "Perfil '$Perfil' nao existe em config\perfis.json" -ForegroundColor Red
  exit 1
}

$env:CLAUDE_CONFIG_DIR = [Environment]::ExpandEnvironmentVariables($p.pasta)
Remove-Item Env:ANTHROPIC_API_KEY -ErrorAction SilentlyContinue
code --new-window $Pasta

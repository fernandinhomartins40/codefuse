# Instala os hooks Stop e Notification que avisam o painel quando uma sessão aberta no VS Code
# termina ou pede atenção (RF-15). Mescla no settings.json sem apagar os hooks que já existem.
#
# Uso:
#   .\scripts\instalar-hooks.ps1                  -> instala em todos os perfis de config\perfis.json
#   .\scripts\instalar-hooks.ps1 -Perfil empresa  -> só nesse perfil
#   .\scripts\instalar-hooks.ps1 -Padrao          -> também em %USERPROFILE%\.claude (Claude Code sem perfil)
#   .\scripts\instalar-hooks.ps1 -Remover         -> desfaz (aceita -Perfil e -Padrao)

param(
  [string]$Perfil,
  [switch]$Padrao,
  [switch]$Remover
)

$ErrorActionPreference = "Stop"
# PowerShell 5.1 serializa alguns arrays como { value, Count } sem isto.
Remove-TypeData System.Array -ErrorAction SilentlyContinue
# config do app (RF-20) quando PAINEL_DADOS aponta para %APPDATA%\Painel Claude.
$raiz = if ($env:PAINEL_DADOS) { $env:PAINEL_DADOS } else { Split-Path -Parent $PSScriptRoot }
$perfis = Get-Content (Join-Path (Join-Path $raiz "config") "perfis.json") -Raw -Encoding UTF8 | ConvertFrom-Json
$marca = "enviar-hook.ps1"
# Barras normais: o comando funciona tanto no Git Bash quanto no PowerShell.
$script = (Join-Path $PSScriptRoot $marca) -replace "\\", "/"
$comando = "powershell.exe -NoProfile -ExecutionPolicy Bypass -File `"$script`""
$eventos = @("Stop", "Notification")

if ($Perfil -and -not ($perfis | Where-Object { $_.id -eq $Perfil })) {
  Write-Host "O perfil '$Perfil' não existe em config\perfis.json." -ForegroundColor Red
  exit 1
}

function Nosso($hook) { return ($hook.command -is [string]) -and $hook.command.Contains($marca) }

function Atualizar([string]$pasta, [string]$nome) {
  $arquivo = Join-Path $pasta "settings.json"
  if (-not (Test-Path $pasta)) {
    Write-Host "${nome}: pasta não existe ($pasta). Faça o login do perfil antes." -ForegroundColor Yellow
    return
  }
  $cfg = $null
  if (Test-Path $arquivo) { $cfg = Get-Content $arquivo -Raw -Encoding UTF8 | ConvertFrom-Json }
  if (-not $cfg) { $cfg = New-Object PSObject }
  if (-not $cfg.hooks) { $cfg | Add-Member -NotePropertyName hooks -NotePropertyValue (New-Object PSObject) -Force }

  # Já instalado com o mesmo comando (ou nada a remover): não mexe no arquivo.
  $temNosso = $false
  $completo = $true
  foreach ($evento in $eventos) {
    $hooks = @(@($cfg.hooks.$evento) | Where-Object { $_ } | ForEach-Object { @($_.hooks) } | Where-Object { Nosso $_ })
    if ($hooks.Count -gt 0) { $temNosso = $true }
    if (-not ($hooks | Where-Object { $_.command -eq $comando })) { $completo = $false }
  }
  if ($Remover -and -not $temNosso) { Write-Host "${nome}: nada a remover." -ForegroundColor Green; return }
  if (-not $Remover -and $completo) { Write-Host "${nome}: hooks já instalados." -ForegroundColor Green; return }

  if (Test-Path $arquivo) {
    $backup = "$arquivo.bak-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    Copy-Item $arquivo $backup
    Write-Host "${nome}: backup em $backup"
  }

  foreach ($evento in $eventos) {
    # Tira os nossos (versão antiga ou caminho velho) e preserva o resto.
    $lista = @()
    foreach ($m in @(@($cfg.hooks.$evento) | Where-Object { $_ })) {
      $outros = @(@($m.hooks) | Where-Object { $_ -and -not (Nosso $_) })
      if ($outros.Count -eq 0) { continue }
      $m.hooks = $outros
      $lista += $m
    }
    if (-not $Remover) {
      $lista += [pscustomobject]@{ hooks = @([pscustomobject]@{ type = "command"; command = $comando; timeout = 10; async = $true }) }
    }
    if ($lista.Count -gt 0) { $cfg.hooks | Add-Member -NotePropertyName $evento -NotePropertyValue $lista -Force }
    else { $cfg.hooks.PSObject.Properties.Remove($evento) }
  }
  if (@($cfg.hooks.PSObject.Properties).Count -eq 0) { $cfg.PSObject.Properties.Remove("hooks") }

  # JSON sem BOM: o Claude Code não aceita BOM no settings.json.
  $json = $cfg | ConvertTo-Json -Depth 50
  [IO.File]::WriteAllText($arquivo, $json, (New-Object Text.UTF8Encoding $false))
  if ($Remover) { Write-Host "${nome}: hooks removidos." -ForegroundColor Green }
  else { Write-Host "${nome}: hooks instalados em $arquivo" -ForegroundColor Green }
}

foreach ($p in $perfis) {
  if ($Perfil -and $p.id -ne $Perfil) { continue }
  Atualizar ([Environment]::ExpandEnvironmentVariables($p.pasta)) $p.nome
}
if ($Padrao) { Atualizar (Join-Path $env:USERPROFILE ".claude") "Padrão" }

Write-Host ""
Write-Host "Sessões novas do Claude Code já carregam a mudança. Reabra as que estiverem abertas." -ForegroundColor Cyan

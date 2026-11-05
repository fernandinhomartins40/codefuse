# Repassa ao painel o JSON que o Claude Code manda no stdin dos hooks Stop e Notification (RF-15).
# Instalado por instalar-hooks.ps1. Nunca falha nem trava: painel fechado = sai em silêncio.

param([int]$Porta = 4777)

try { [Console]::InputEncoding = [Text.Encoding]::UTF8 } catch {}
try {
  $json = [Console]::In.ReadToEnd()
  if ($json.Trim()) {
    Invoke-RestMethod -Uri "http://127.0.0.1:$Porta/api/hooks" -Method Post -TimeoutSec 2 `
      -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($json)) | Out-Null
  }
} catch {}
exit 0

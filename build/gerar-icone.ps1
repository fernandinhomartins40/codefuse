# Gera o ícone do app (RF-20) a partir da marca do design (.brand-mark em docs/design/proposta-visual.html):
# quadrado de cantos arredondados com contorno claro e miolo azul, sobre o fundo escuro do painel.
#   powershell -ExecutionPolicy Bypass -File build\gerar-icone.ps1
# Saída: build\icon.png (256) e build\icon.ico (16 a 256, usado no exe, na janela e na bandeja).
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = "Stop"

function Cor([string]$hex) { [System.Drawing.ColorTranslator]::FromHtml($hex) }

function Retangulo([float]$x, [float]$y, [float]$l, [float]$r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = 2 * $r
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $l - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $l - $d, $y + $l - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $l - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  $p
}

function Desenhar([int]$t) {
  $bmp = New-Object System.Drawing.Bitmap $t, $t, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = "AntiAlias"
  $g.PixelOffsetMode = "HighQuality"
  $g.Clear([System.Drawing.Color]::Transparent)
  # Fundo: azulejo #0E1013 do tamanho do ícone.
  $g.FillPath((New-Object System.Drawing.SolidBrush (Cor "#0E1013")), (Retangulo 0 0 $t ($t * 0.22)))
  # Marca: 18 px no design, contorno 1.5, raio 5, miolo com inset 4 e raio 2. Aqui ocupa 62% do ícone.
  $m = $t * 0.62
  $u = $m / 18
  $o = ($t - $m) / 2
  $traco = [Math]::Max(1.5 * $u, 1.25)
  $meio = $traco / 2
  $caneta = New-Object System.Drawing.Pen (Cor "#E8EAED"), $traco
  $g.DrawPath($caneta, (Retangulo ($o + $meio) ($o + $meio) ($m - $traco) (5 * $u - $meio)))
  $g.FillPath((New-Object System.Drawing.SolidBrush (Cor "#8EA2FF")), (Retangulo ($o + 4 * $u) ($o + 4 * $u) ($m - 8 * $u) (2 * $u)))
  $g.Dispose()
  $bmp
}

function Png([System.Drawing.Bitmap]$bmp) {
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  , $ms.ToArray()
}

$pasta = $PSScriptRoot
$tamanhos = 16, 24, 32, 48, 64, 128, 256
$imagens = @{}
foreach ($t in $tamanhos) { $imagens[$t] = Png (Desenhar $t) }
[IO.File]::WriteAllBytes((Join-Path $pasta "icon.png"), $imagens[256])

# ICO com entradas PNG (aceito pelo Windows Vista em diante).
$saida = New-Object System.IO.MemoryStream
$w = New-Object System.IO.BinaryWriter $saida
$w.Write([UInt16]0); $w.Write([UInt16]1); $w.Write([UInt16]$tamanhos.Count)
$deslocamento = 6 + 16 * $tamanhos.Count
foreach ($t in $tamanhos) {
  $lado = if ($t -ge 256) { 0 } else { $t }
  $w.Write([Byte]$lado); $w.Write([Byte]$lado); $w.Write([Byte]0); $w.Write([Byte]0)
  $w.Write([UInt16]1); $w.Write([UInt16]32)
  $w.Write([UInt32]$imagens[$t].Length); $w.Write([UInt32]$deslocamento)
  $deslocamento += $imagens[$t].Length
}
foreach ($t in $tamanhos) { $w.Write($imagens[$t]) }
$w.Flush()
[IO.File]::WriteAllBytes((Join-Path $pasta "icon.ico"), $saida.ToArray())
Write-Host "Ícones gerados em $pasta"

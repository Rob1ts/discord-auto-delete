# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Rob1ts
# Part of Discord Auto-Delete, licensed under the GPL-3.0-only; see LICENSE.

# Regenera los assets visuales del README: docs/banner.png y docs/screenshot.png.
# Uso: pwsh -NoProfile -File tools/make-readme-assets.ps1
# Fuentes: docs/screenshot-source.png (captura del popup) e icons/icon-256.png.
# Después de regenerar, sube el número de la query en el README (?v=2 -> ?v=3): los PNG se sirven
# desde raw.githubusercontent.com con caché larga y GitHub/navegadores muestran la versión vieja.
# Solo usa System.Drawing, sin dependencias externas.

Add-Type -AssemblyName System.Drawing

$repo = Split-Path -Parent $PSScriptRoot
$srcPath = Join-Path $repo "docs\screenshot-source.png"
$iconPath = Join-Path $repo "icons\icon-256.png"
$outShot = Join-Path $repo "docs\screenshot.png"
$outBanner = Join-Path $repo "docs\banner.png"

if (-not (Test-Path $srcPath)) { Write-Error "falta $srcPath"; exit 1 }
if (-not (Test-Path $iconPath)) { Write-Error "falta $iconPath"; exit 1 }

$BG_TOP = [System.Drawing.Color]::FromArgb(255, 35, 37, 41)
$BG_BOT = [System.Drawing.Color]::FromArgb(255, 22, 23, 26)
$CARD = [System.Drawing.Color]::FromArgb(255, 25, 27, 31)
$BORDER = [System.Drawing.Color]::FromArgb(255, 62, 67, 76)
$ACCENT = [System.Drawing.Color]::FromArgb(255, 88, 101, 242)
$ACCENT_L = [System.Drawing.Color]::FromArgb(255, 138, 148, 255)
$INK = [System.Drawing.Color]::FromArgb(255, 236, 239, 244)
$MUTED = [System.Drawing.Color]::FromArgb(255, 168, 176, 186)

function Rounded-Path($x, $y, $w, $h, $r) {
  $p = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $p.AddArc($x, $y, $d, $d, 180, 90)
  $p.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $p.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $p.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $p.CloseFigure()
  return $p
}

function Fill-Rounded($g, $x, $y, $w, $h, $r, $color) {
  $p = Rounded-Path $x $y $w $h $r
  $brush = New-Object System.Drawing.SolidBrush($color)
  $g.FillPath($brush, $p)
  $brush.Dispose(); $p.Dispose()
}

function Stroke-Rounded($g, $x, $y, $w, $h, $r, $color, $penW) {
  $p = Rounded-Path $x $y $w $h $r
  $pen = New-Object System.Drawing.Pen($color, $penW)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPath($pen, $p)
  $pen.Dispose(); $p.Dispose()
}

function Fill-Background($g, $w, $h) {
  $full = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $w, $h
  $gb = New-Object System.Drawing.Drawing2D.LinearGradientBrush -ArgumentList $full, $BG_TOP, $BG_BOT, ([System.Drawing.Drawing2D.LinearGradientMode]::DiagonalDown)
  $g.FillRectangle($gb, $full)
  $gb.Dispose()
}

# ---------- 1. captura del popup montada en una tarjeta ----------
$src = [System.Drawing.Bitmap]::FromFile($srcPath)
# la última línea del pie queda cortada a media altura en la captura: se descarta
$cropH = $src.Height - 80
if ($cropH -le 100) { Write-Error "la captura es demasiado corta"; exit 1 }
$cropRect = New-Object System.Drawing.Rectangle -ArgumentList 0, 0, $src.Width, $cropH

$scale = 560 / $src.Width
$outW = [int]($src.Width * $scale)
$outH = [int]($cropH * $scale)

$pad = 34
$cardW = $outW + 2 * $pad
$cardH = $outH + 2 * $pad
$margin = 24
$canvasW = $cardW + 2 * $margin
$canvasH = $cardH + 2 * $margin

$bmp = New-Object System.Drawing.Bitmap $canvasW, $canvasH, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
$g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality

Fill-Background $g $canvasW $canvasH

# halo de color detrás de la tarjeta
for ($i = 26; $i -ge 1; $i--) {
  $alpha = 3 + [int]((26 - $i) * 0.7)
  Fill-Rounded $g ($margin - $i) ($margin - $i) ($cardW + 2 * $i) ($cardH + 2 * $i) (28 + $i) ([System.Drawing.Color]::FromArgb($alpha, 88, 101, 242))
}
# sombra oscura
for ($i = 10; $i -ge 1; $i--) {
  $alpha = 8 + (10 - $i) * 3
  Fill-Rounded $g ($margin - $i) ($margin - $i + 6) ($cardW + 2 * $i) ($cardH + 2 * $i) (28 + $i) ([System.Drawing.Color]::FromArgb($alpha, 0, 0, 0))
}

Fill-Rounded $g $margin $margin $cardW $cardH 28 $CARD
$clip = Rounded-Path $margin $margin $cardW $cardH 28
$g.SetClip($clip)
$dstRect = New-Object System.Drawing.Rectangle -ArgumentList ($margin + $pad), ($margin + $pad), $outW, $outH
$g.DrawImage($src, $dstRect, $cropRect, [System.Drawing.GraphicsUnit]::Pixel)
$clip.Dispose()
$g.ResetClip()
Stroke-Rounded $g $margin $margin $cardW $cardH 28 $BORDER 2
$g.Dispose(); $src.Dispose()

$bmp.Save($outShot, [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Write-Output "creado $outShot (${canvasW}x${canvasH})"

# ---------- 2. banner del README ----------
$BW = 1280; $BH = 400
$b = New-Object System.Drawing.Bitmap $BW, $BH, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
$g = [System.Drawing.Graphics]::FromImage($b)
$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic

Fill-Background $g $BW $BH

# arco de cuenta atrás (motivo del icono) a la derecha
$penWide = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(45, 88, 101, 242)), 26
$g.DrawArc($penWide, 1010, 50, 280, 280, 130, 268)
$penWide.Dispose()

$pen = New-Object System.Drawing.Pen $ACCENT, 12
$pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
$pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
$g.DrawArc($pen, 1050, 90, 200, 200, 130, 268)
$pen.Dispose()

$endAngle = [Math]::Deg2Rad * 398
$dotX = 1150 + [Math]::Cos($endAngle) * 100 - 9
$dotY = 190 + [Math]::Sin($endAngle) * 100 - 9
$br = New-Object System.Drawing.SolidBrush $ACCENT_L
$g.FillEllipse($br, $dotX, $dotY, 18, 18)
$br.Dispose()

$icon = [System.Drawing.Image]::FromFile($iconPath)
$g.DrawImage($icon, 70, 120, 160, 160)
$icon.Dispose()

$fTitle = New-Object System.Drawing.Font "Segoe UI Semibold", 54, ([System.Drawing.FontStyle]::Bold)
$fSub = New-Object System.Drawing.Font "Segoe UI", 22
$fPill = New-Object System.Drawing.Font "Segoe UI Semibold", 15

$brInk = New-Object System.Drawing.SolidBrush $INK
$g.DrawString("Discord Auto-Delete", $fTitle, $brInk, 260, 128)
$brInk.Dispose()
$brMuted = New-Object System.Drawing.SolidBrush $MUTED
$g.DrawString("Your messages disappear on schedule. You set the timer.", $fSub, $brMuted, 262, 204)
$brMuted.Dispose()

$pills = @("Firefox 140+", "English & Español", "Local-only data", "GPL-3.0 licensed")
$x = 262
foreach ($text in $pills) {
  $sz = $g.MeasureString($text, $fPill)
  $pw = [int]($sz.Width) + 26
  Fill-Rounded $g $x 272 $pw 34 17 ([System.Drawing.Color]::FromArgb(40, 88, 101, 242))
  Stroke-Rounded $g $x 272 $pw 34 17 ([System.Drawing.Color]::FromArgb(130, 88, 101, 242)) 1.5
  $brPill = New-Object System.Drawing.SolidBrush $ACCENT_L
  $g.DrawString($text, $fPill, $brPill, ($x + 13), 279)
  $brPill.Dispose()
  $x += $pw + 12
}

$fTitle.Dispose(); $fSub.Dispose(); $fPill.Dispose()
$b.Save($outBanner, [System.Drawing.Imaging.ImageFormat]::Png)
$b.Dispose()
Write-Output "creado $outBanner (${BW}x${BH})"

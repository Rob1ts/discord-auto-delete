# SPDX-License-Identifier: GPL-3.0-only
# SPDX-FileCopyrightText: 2026 Rob1ts
# Part of Discord Auto-Delete, licensed under the GPL-3.0-only; see LICENSE.

# Genera los iconos de la extensión con GDI+ (System.Drawing), sin dependencias externas.
# Diseña a mano el vector por tamaños: burbuja de chat + arco de cuenta atrás + cubito de basura.
# Ejecución: pwsh -NoProfile -File tools/make-icons.ps1
# Salida: icons/icon-16/32/48/64/96/128/256.png

Add-Type -AssemblyName System.Drawing

$OUT = Join-Path (Split-Path -Parent $PSScriptRoot) "icons"
New-Item -ItemType Directory -Force -Path $OUT | Out-Null

$ACCENT = [System.Drawing.Color]::FromArgb(255, 88, 101, 242)   # violeta
$GLOW   = [System.Drawing.Color]::FromArgb(255, 138, 148, 255)  # violeta claro
$INK    = [System.Drawing.Color]::FromArgb(255, 236, 239, 244)  # blanco roto
$BG     = [System.Drawing.Color]::FromArgb(255, 43, 45, 49)     # carbón
$EDGE   = [System.Drawing.Color]::FromArgb(255, 72, 76, 84)     # borde del tile

function Rounded-Path($x, $y, $w, $h, $r) {
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $d = $r * 2
  $path.AddArc($x, $y, $d, $d, 180, 90)
  $path.AddArc($x + $w - $d, $y, $d, $d, 270, 90)
  $path.AddArc($x + $w - $d, $y + $h - $d, $d, $d, 0, 90)
  $path.AddArc($x, $y + $h - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  return $path
}

function Draw-RoundRect($g, $x, $y, $w, $h, $r, $color) {
  $p = Rounded-Path $x $y $w $h $r
  $b = New-Object System.Drawing.SolidBrush($color)
  $g.FillPath($b, $p)
  $b.Dispose(); $p.Dispose()
}

function Draw-RoundRectStroke($g, $x, $y, $w, $h, $r, $color, $penW) {
  $p = Rounded-Path $x $y $w $h $r
  $pen = New-Object System.Drawing.Pen($color, $penW)
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $g.DrawPath($pen, $p)
  $pen.Dispose(); $p.Dispose()
}

function Draw-ArcRing($g, $cx, $cy, $radius, $thickness, $start, $sweep, $color) {
  $pen = New-Object System.Drawing.Pen($color, $thickness)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawArc($pen, ($cx - $radius), ($cy - $radius), ($radius * 2), ($radius * 2), $start, $sweep)
  $pen.Dispose()
}

function Pt($x, $y) { New-Object System.Drawing.PointF([float]$x, [float]$y) }

function Draw-Polygon($g, $points, $color) {
  $b = New-Object System.Drawing.SolidBrush($color)
  $g.FillPolygon($b, [System.Drawing.PointF[]] $points)
  $b.Dispose()
}

function Draw-Circle($g, $cx, $cy, $r, $color) {
  $b = New-Object System.Drawing.SolidBrush($color)
  $g.FillEllipse($b, ($cx - $r), ($cy - $r), ($r * 2), ($r * 2))
  $b.Dispose()
}

function Draw-Line($g, $x1, $y1, $x2, $y2, $color, $w) {
  $pen = New-Object System.Drawing.Pen($color, $w)
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $g.DrawLine($pen, $x1, $y1, $x2, $y2)
  $pen.Dispose()
}

# diseño vectorial sobre retícula de 128; $detail 2 = con cubito, 1 = líneas de mensaje
function Render-Icon($g, $S, $detail) {
  $k = $S / 128.0
  $g.Clear([System.Drawing.Color]::Transparent)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic

  Draw-RoundRect $g (4 * $k) (4 * $k) (120 * $k) (120 * $k) (26 * $k) $BG
  Draw-RoundRectStroke $g (4 * $k) (4 * $k) (120 * $k) (120 * $k) (26 * $k) $EDGE (2 * $k)

  # arco de cuenta atrás y marca luminosa en el extremo
  Draw-ArcRing $g (64 * $k) (64 * $k) (43 * $k) (9 * $k) 130 268 $ACCENT
  $endRad = [Math]::Deg2Rad * (130 + 268)
  Draw-Circle $g (64 * $k + [Math]::Cos($endRad) * 43 * $k) (64 * $k + [Math]::Sin($endRad) * 43 * $k) (6.5 * $k) $GLOW

  # burbuja de chat con cola
  Draw-RoundRect $g (38 * $k) (40 * $k) (52 * $k) (36 * $k) (12 * $k) $INK
  Draw-Polygon $g @(
    (Pt (50 * $k) (74 * $k)),
    (Pt (57 * $k) (90 * $k)),
    (Pt (66 * $k) (74 * $k))
  ) $INK

  if ($detail -ge 2) {
    Draw-RoundRect $g (52.5 * $k) (50 * $k) (23 * $k) (5.5 * $k) (2.7 * $k) $ACCENT   # tapa
    Draw-Circle $g (64 * $k) (47.5 * $k) (3 * $k) $ACCENT                              # manija
    Draw-RoundRect $g (55 * $k) (57 * $k) (18 * $k) (18 * $k) (4 * $k) $ACCENT        # cuerpo
    Draw-Line $g (61 * $k) (62 * $k) (61 * $k) (71 * $k) $INK (2.2 * $k)
    Draw-Line $g (67 * $k) (62 * $k) (67 * $k) (71 * $k) $INK (2.2 * $k)
  } else {
    # 16 y 32 px: burbuja con tres líneas de mensaje (la última, desvanecida = a punto de irse)
    Draw-Line $g (46 * $k) (50 * $k) (82 * $k) (50 * $k) $ACCENT (5 * $k)
    Draw-Line $g (46 * $k) (58 * $k) (76 * $k) (58 * $k) $ACCENT (5 * $k)
    Draw-Line $g (46 * $k) (66 * $k) (66 * $k) (66 * $k) ([System.Drawing.Color]::FromArgb(150, 88, 101, 242)) (5 * $k)
  }
}

foreach ($size in @(16, 32, 48, 64, 96, 128, 256)) {
  $detail = 1
  if ($size -ge 48) { $detail = 2 }

  $bmp = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  Render-Icon $g $size $detail
  $g.Dispose()

  $path = Join-Path $OUT "icon-$size.png"
  $bmp.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  Write-Output "creado $path"
}

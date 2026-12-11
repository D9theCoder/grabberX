# Draws the app icon, a dark rounded square with a white "g", for the PC (build/icon.png, build/icon.ico and
# electron/icon.png), the phone app (mobile/assets) and the phone web app (public/m-icons). Run it again only if the
# design changes; the outputs are committed.
Add-Type -AssemblyName System.Drawing

$root = Split-Path -Parent $PSScriptRoot
$dark = [System.Drawing.ColorTranslator]::FromHtml('#161616')

# `rounded` draws the square's corners; a phone's launcher cuts its own, so its icons fill the whole canvas.
# `glyph` shrinks the letter into the part of the canvas every launcher shape keeps.
function Save-Icon([string]$file, [int]$size, [bool]$rounded, [double]$glyph, [bool]$background = $true) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = 'AntiAlias'
  $graphics.TextRenderingHint = 'AntiAliasGridFit'
  $graphics.Clear([System.Drawing.Color]::Transparent)
  $scale = $size / 256.0

  if ($rounded) {
    $radius = 56 * $scale
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $path.AddArc(0, 0, $radius, $radius, 180, 90)
    $path.AddArc($size - $radius, 0, $radius, $radius, 270, 90)
    $path.AddArc($size - $radius, $size - $radius, $radius, $radius, 0, 90)
    $path.AddArc(0, $size - $radius, $radius, $radius, 90, 90)
    $path.CloseFigure()
    $graphics.FillPath((New-Object System.Drawing.SolidBrush $dark), $path)
  }
  elseif ($background) {
    $graphics.Clear($dark)
  }

  $font = New-Object System.Drawing.Font 'Consolas', ([single](150 * $scale * $glyph)), ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
  $format = New-Object System.Drawing.StringFormat
  $format.Alignment = 'Center'
  $format.LineAlignment = 'Center'
  $graphics.DrawString('g', $font, [System.Drawing.Brushes]::White, (New-Object System.Drawing.RectangleF 0, ([single](-8 * $scale * $glyph)), $size, $size), $format)
  $graphics.Dispose()
  New-Item -ItemType Directory -Force (Split-Path -Parent $file) | Out-Null
  $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
}

$png = Join-Path $root 'build\icon.png'
Save-Icon $png 256 $true 1
Copy-Item $png (Join-Path $root 'electron\icon.png') -Force

Save-Icon (Join-Path $root 'mobile\assets\icon.png') 1024 $false 1
Save-Icon (Join-Path $root 'mobile\assets\icon-foreground.png') 1024 $false 0.75 $false
Save-Icon (Join-Path $root 'public\m-icons\icon-192.png') 192 $false 0.85
Save-Icon (Join-Path $root 'public\m-icons\icon-512.png') 512 $false 0.85

# An .ico can hold a PNG image directly (Windows Vista and later).
$bytes = [System.IO.File]::ReadAllBytes($png)
$stream = New-Object System.IO.MemoryStream
$writer = New-Object System.IO.BinaryWriter $stream
$writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]1)
$writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0); $writer.Write([byte]0)
$writer.Write([uint16]1); $writer.Write([uint16]32)
$writer.Write([uint32]$bytes.Length); $writer.Write([uint32]22)
$writer.Write($bytes)
[System.IO.File]::WriteAllBytes((Join-Path $root 'build\icon.ico'), $stream.ToArray())
Write-Output 'icons written'

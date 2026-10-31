# Makes the app icons from the brand mark, with rounded corners like other Windows apps:
#   assistant_app\assistant.ico       taskbar / Start menu shortcut
#   assistant_web\public\favicon.ico + icon-192.png + icon-512.png   browser tab and app window
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$source = [System.Drawing.Image]::FromFile((Join-Path $root "assistant_assets\brand\icon_1024.png"))
$radius_ratio = 0.22

function New-RoundedPng($size) {
  $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.SmoothingMode = "AntiAlias"
  $graphics.InterpolationMode = "HighQualityBicubic"
  $graphics.PixelOffsetMode = "HighQuality"
  $d = [single]($size * $radius_ratio * 2)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $d, $d, 180, 90)
  $path.AddArc($size - $d, 0, $d, $d, 270, 90)
  $path.AddArc($size - $d, $size - $d, $d, $d, 0, 90)
  $path.AddArc(0, $size - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $graphics.SetClip($path)
  $graphics.DrawImage($source, 0, 0, $size, $size)
  $graphics.Dispose()
  $stream = New-Object System.IO.MemoryStream
  $bitmap.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  $bitmap.Dispose()
  , $stream.ToArray()
}

function Save-Ico($path, $sizes) {
  $images = foreach ($size in $sizes) { New-RoundedPng $size }
  New-Item -ItemType Directory -Force (Split-Path $path) | Out-Null
  $file = [System.IO.File]::Create($path)
  $writer = New-Object System.IO.BinaryWriter $file
  $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$sizes.Count)
  $offset = 6 + 16 * $sizes.Count
  for ($i = 0; $i -lt $sizes.Count; $i++) {
    $dim = if ($sizes[$i] -ge 256) { 0 } else { $sizes[$i] }
    $writer.Write([byte]$dim); $writer.Write([byte]$dim); $writer.Write([byte]0); $writer.Write([byte]0)
    $writer.Write([uint16]1); $writer.Write([uint16]32)
    $writer.Write([uint32]$images[$i].Length); $writer.Write([uint32]$offset)
    $offset += $images[$i].Length
  }
  foreach ($bytes in $images) { $writer.Write($bytes) }
  $writer.Close()
}

$public = Join-Path $root "assistant_web\public"
Save-Ico (Join-Path $root "assistant_app\assistant.ico") (16, 24, 32, 48, 64, 128, 256)
Save-Ico (Join-Path $public "favicon.ico") (16, 32, 48)
[System.IO.File]::WriteAllBytes((Join-Path $public "icon-192.png"), (New-RoundedPng 192))
[System.IO.File]::WriteAllBytes((Join-Path $public "icon-512.png"), (New-RoundedPng 512))
$source.Dispose()
Write-Host "Icons written."

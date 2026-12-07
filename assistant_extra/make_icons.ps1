# Makes the app icons from the brand mark, with smooth anti-aliased rounded corners:
#   assistant_app\assistant_cloud.ico + assistant.ico              taskbar / Start menu shortcut
#   assistant_web\public\favicon.ico + icon-192.png + icon-512.png browser tab and app window
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$source = [System.Drawing.Image]::FromFile((Join-Path $root "assistant_assets\brand\icon_1024.png"))
$radius_ratio = 0.22

function New-RoundedPng($size) {
  $scaled = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $sg = [System.Drawing.Graphics]::FromImage($scaled)
  $sg.CompositingQuality = "HighQuality"
  $sg.InterpolationMode = "HighQualityBicubic"
  $sg.PixelOffsetMode = "HighQuality"
  $attrs = New-Object System.Drawing.Imaging.ImageAttributes
  $attrs.SetWrapMode([System.Drawing.Drawing2D.WrapMode]::TileFlipXY)
  $dest = New-Object System.Drawing.Rectangle 0, 0, $size, $size
  $sg.DrawImage($source, $dest, 0, 0, $source.Width, $source.Height, [System.Drawing.GraphicsUnit]::Pixel, $attrs)
  $attrs.Dispose()
  $sg.Dispose()

  $bitmap = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.Clear([System.Drawing.Color]::Transparent)
  $graphics.SmoothingMode = "AntiAlias"
  $graphics.CompositingQuality = "HighQuality"
  $graphics.PixelOffsetMode = "HighQuality"
  $d = [single]($size * $radius_ratio * 2)
  $inset = 0.0
  $w = [single]$size
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc($inset, $inset, $d, $d, 180, 90)
  $path.AddArc($w - $d, $inset, $d, $d, 270, 90)
  $path.AddArc($w - $d, $w - $d, $d, $d, 0, 90)
  $path.AddArc($inset, $w - $d, $d, $d, 90, 90)
  $path.CloseFigure()
  $brush = New-Object System.Drawing.TextureBrush $scaled
  $graphics.FillPath($brush, $path)
  $brush.Dispose()
  $path.Dispose()
  $scaled.Dispose()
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
$ico_sizes = @(16, 24, 32, 48, 64, 128, 256)
Save-Ico (Join-Path $root "assistant_app\assistant_cloud.ico") $ico_sizes
Save-Ico (Join-Path $root "assistant_app\assistant.ico") $ico_sizes
Save-Ico (Join-Path $public "favicon.ico") $ico_sizes
[System.IO.File]::WriteAllBytes((Join-Path $public "icon-192.png"), (New-RoundedPng 192))
[System.IO.File]::WriteAllBytes((Join-Path $public "icon-512.png"), (New-RoundedPng 512))
$source.Dispose()
Write-Host "Icons written."

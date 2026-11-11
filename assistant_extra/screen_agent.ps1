# The PC side of "PC screen" in the phone app. One process does both jobs so they share one set of pixel coordinates:
#   - prints the primary screen as JPEG frames, one line each:  F <cursor_x 0..65535> <cursor_y 0..65535> <base64 jpeg>
#   - reads commands from stdin, one per line (only when the web app started it with -Control):
#       q <width> <quality 10-90> <fps 1-12>     picture size and speed
#       m <x> <y>            move the mouse        (x, y: 0..1 of the screen)
#       c <x> <y> <l|r>      click
#       d <x> <y>            double click
#       s <steps>            scroll (positive scrolls up)
#       t <text>             type text
#       k <key>              a key: enter esc tab backspace delete up down left right home end pageup pagedown
# It never opens a network connection. The web app starts it only for a session the phone asked for, and ends it when that
# session ends. Without -Control it only watches.
param([switch]$Control)
$ErrorActionPreference = "SilentlyContinue"
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class Native {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
}
"@
[void][Native]::SetProcessDPIAware()

$bounds = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds
$width = 1000; $quality = 55; $fps = 6
$codec = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq "image/jpeg" }
$keys = @{ enter = 0x0D; esc = 0x1B; tab = 0x09; backspace = 0x08; delete = 0x2E; up = 0x26; down = 0x28; left = 0x25; right = 0x27; home = 0x24; end = 0x23; pageup = 0x21; pagedown = 0x22 }

function Get-Point([double]$x, [double]$y) {
  @([int]($bounds.X + [Math]::Min([Math]::Max($x, 0), 1) * ($bounds.Width - 1)), [int]($bounds.Y + [Math]::Min([Math]::Max($y, 0), 1) * ($bounds.Height - 1)))
}
function Click([string]$button) {
  if ($button -eq "r") { [Native]::mouse_event(0x08, 0, 0, 0, [UIntPtr]::Zero); [Native]::mouse_event(0x10, 0, 0, 0, [UIntPtr]::Zero) }
  else { [Native]::mouse_event(0x02, 0, 0, 0, [UIntPtr]::Zero); [Native]::mouse_event(0x04, 0, 0, 0, [UIntPtr]::Zero) }
}
function Handle([string]$line) {
  $part = $line.Split(" ", 2)
  $args_ = if ($part.Length -gt 1) { $part[1] } else { "" }
  $v = $args_.Split(" ")
  switch ($part[0]) {
    "q" { $script:width = [Math]::Min([Math]::Max([int]$v[0], 320), 1920); $script:quality = [Math]::Min([Math]::Max([int]$v[1], 10), 90); $script:fps = [Math]::Min([Math]::Max([int]$v[2], 1), 12) }
  }
  if (-not $Control) { return }
  switch ($part[0]) {
    "m" { $p = Get-Point ([double]$v[0]) ([double]$v[1]); [void][Native]::SetCursorPos($p[0], $p[1]) }
    "c" { $p = Get-Point ([double]$v[0]) ([double]$v[1]); [void][Native]::SetCursorPos($p[0], $p[1]); Click $v[2] }
    "d" { $p = Get-Point ([double]$v[0]) ([double]$v[1]); [void][Native]::SetCursorPos($p[0], $p[1]); Click "l"; Start-Sleep -Milliseconds 60; Click "l" }
    "s" { [Native]::mouse_event(0x0800, 0, 0, [int]([int]$v[0] * 120), [UIntPtr]::Zero) }
    "t" { if ($args_.Length -gt 0) { [System.Windows.Forms.SendKeys]::SendWait(($args_ -replace "([+^%~(){}\[\]])", "{`$1}")) } }
    "k" { $code = $keys[$v[0]]; if ($code) { [Native]::keybd_event([byte]$code, 0, 0, [UIntPtr]::Zero); [Native]::keybd_event([byte]$code, 0, 2, [UIntPtr]::Zero) } }
  }
}

# Commands are read on a second thread, because Console.In waits for a line and would stop the pictures. When the web app
# goes away, stdin ends, and so does this process.
$queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
$reader = [runspacefactory]::CreateRunspace()
$reader.Open()
$reader.SessionStateProxy.SetVariable("queue", $queue)
$shell = [powershell]::Create()
$shell.Runspace = $reader
[void]$shell.AddScript({
  while ($true) {
    $text = [Console]::In.ReadLine()
    if ($null -eq $text) { $queue.Enqueue("__end__"); break }
    $queue.Enqueue($text)
  }
})
[void]$shell.BeginInvoke()

$last = ""
$last_cursor = ""
while ($true) {
  $started = Get-Date
  $line = $null
  while ($queue.TryDequeue([ref]$line)) {
    if ($line -eq "__end__") { exit }
    if ($line.Length -gt 0) { Handle $line }
  }

  $height = [int]($width * $bounds.Height / $bounds.Width)
  $full = New-Object System.Drawing.Bitmap $bounds.Width, $bounds.Height
  $g = [System.Drawing.Graphics]::FromImage($full)
  $g.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $full.Size)
  $g.Dispose()
  $small = New-Object System.Drawing.Bitmap $full, $width, $height
  $full.Dispose()
  $params = New-Object System.Drawing.Imaging.EncoderParameters 1
  $params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter ([System.Drawing.Imaging.Encoder]::Quality), ([long]$quality)
  $stream = New-Object System.IO.MemoryStream
  $small.Save($stream, $codec, $params)
  $small.Dispose()
  $text = [Convert]::ToBase64String($stream.ToArray())
  $stream.Dispose()

  # A screen that did not change is not sent again, unless the mouse moved: the phone draws the cursor itself.
  $pt = New-Object Native+POINT
  [void][Native]::GetCursorPos([ref]$pt)
  $cx = [int](65535 * [Math]::Min([Math]::Max(($pt.X - $bounds.X) / $bounds.Width, 0), 1))
  $cy = [int](65535 * [Math]::Min([Math]::Max(($pt.Y - $bounds.Y) / $bounds.Height, 0), 1))
  $cursor = "$cx $cy"
  if ($text -ne $last -or $cursor -ne $last_cursor) {
    $last = $text
    $last_cursor = $cursor
    [Console]::Out.WriteLine("F $cx $cy $text")
    [Console]::Out.Flush()
  }
  $wait = [int](1000 / $fps - ((Get-Date) - $started).TotalMilliseconds)
  if ($wait -gt 5) { Start-Sleep -Milliseconds $wait }
}

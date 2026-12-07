# Opens the Assistant as its own app window (own taskbar icon, no tabs or address bar).
# Starts the server and the web app first if they are not already running.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$port = 3210
$has_cert = (Test-Path (Join-Path $root "assistant_db\certs\localhost.pem")) -and (Test-Path (Join-Path $root "assistant_db\certs\localhost-key.pem"))
$url = if ($has_cert) { "https://localhost:$port" } else { "http://localhost:$port" }

function Test-Port($p) {
  $client = New-Object Net.Sockets.TcpClient
  try { $client.Connect("127.0.0.1", $p); return $true } catch { return $false } finally { $client.Close() }
}

if (-not (Test-Port $port)) {
  if (-not (Test-Port 3211)) {
    Start-Process cmd.exe -ArgumentList "/c `"$here\run_server.cmd`"" -WindowStyle Hidden
  }
  Start-Process cmd.exe -ArgumentList "/c `"$here\run_web.cmd`"" -WindowStyle Hidden
  for ($i = 0; $i -lt 90 -and -not (Test-Port $port); $i++) { Start-Sleep -Seconds 1 }
}

# Already open: bring that window forward instead of starting the browser again.
$profile_dir = Join-Path $root "assistant_db\app_profile"
$open_window = Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like "*--app=*" -and $_.CommandLine -like "*$profile_dir*" -and $_.CommandLine -notlike "*--type=*" } |
  ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
  Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($open_window) {
  Add-Type -Namespace Native -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
'@
  if ([Native.Window]::IsIconic($open_window.MainWindowHandle)) { [void][Native.Window]::ShowWindowAsync($open_window.MainWindowHandle, 9) }
  [void][Native.Window]::SetForegroundWindow($open_window.MainWindowHandle)
  exit
}

$candidates = @(
  "$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $browser) { Start-Process $url; exit }

# Own profile: the window gets its own taskbar identity, and --allow-insecure-localhost
# (only honoured when the browser process starts) skips the warning for the local certificate.
Start-Process $browser -ArgumentList "--app=$url", "--user-data-dir=`"$profile_dir`"", "--allow-insecure-localhost", "--no-first-run", "--no-default-browser-check"

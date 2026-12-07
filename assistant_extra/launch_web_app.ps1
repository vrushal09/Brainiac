# Opens Assistant Web in standalone app-window mode (no browser tabs/address bar).
# If Assistant Web is not already running on port 3210, starts `npm run dev` hidden first.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$web = Join-Path $root "assistant_web"
$port = 3210
$has_cert = (Test-Path (Join-Path $root "assistant_db\certs\localhost.pem")) -and (Test-Path (Join-Path $root "assistant_db\certs\localhost-key.pem"))
$url = if ($has_cert) { "https://localhost:$port" } else { "http://localhost:$port" }
$aumid = "Assistant.WebApp"
$vbs = Join-Path $here "launch_web_app.vbs"
$relaunch = "$env:SystemRoot\System32\wscript.exe `"$vbs`""
$icon = Join-Path $root "assistant_app\assistant_cloud.ico"
if (-not (Test-Path $icon)) { $icon = Join-Path $root "assistant_app\assistant.ico" }

. (Join-Path $here "windows_shortcut.ps1")

function Test-Port($p) {
  $client = New-Object Net.Sockets.TcpClient
  try { $client.Connect("127.0.0.1", $p); return $true } catch { return $false } finally { $client.Close() }
}

$profile_dir = Join-Path $root "assistant_db\app_profile"

function Find-AppWindow {
  Get-CimInstance Win32_Process |
    Where-Object { $_.CommandLine -like "*--app=*" -and $_.CommandLine -like "*$profile_dir*" -and $_.CommandLine -notlike "*--type=*" } |
    ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
    Where-Object { $_.MainWindowHandle -ne 0 } |
    Select-Object -First 1
}

function Apply-WindowBranding($hwnd) {
  if ($hwnd -eq [IntPtr]::Zero) { return }
  [AssistantShell.Branding]::ApplyWindowIdentity($hwnd, $aumid, $relaunch, "$icon,0", "Assistant")
  [AssistantShell.Branding]::ApplyWindowIcon($hwnd, $icon)
}

if (-not (Test-Port $port)) {
  Start-Process cmd.exe -ArgumentList "/c cd /d `"$web`" && npm run dev" -WindowStyle Hidden
  for ($i = 0; $i -lt 60 -and -not (Test-Port $port); $i++) { Start-Sleep -Milliseconds 500 }
}

$open_window = Find-AppWindow
if ($open_window) {
  Apply-WindowBranding $open_window.MainWindowHandle
  Add-Type -Namespace NativeWebApp -Name Window -MemberDefinition @'
[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
[DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr window, int command);
[DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr window);
'@
  if ([NativeWebApp.Window]::IsIconic($open_window.MainWindowHandle)) { [void][NativeWebApp.Window]::ShowWindowAsync($open_window.MainWindowHandle, 9) }
  [void][NativeWebApp.Window]::SetForegroundWindow($open_window.MainWindowHandle)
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

Start-Process $browser -ArgumentList "--app=$url", "--user-data-dir=`"$profile_dir`"", "--allow-insecure-localhost", "--no-first-run", "--no-default-browser-check"

# Wait for the browser app window to appear, then unify its AppUserModelID and crisp high-res icon
# so it groups into the pinned Assistant shortcut instead of spawning a separate taskbar button.
$win = $null
for ($i = 0; $i -lt 60 -and -not $win; $i++) {
  Start-Sleep -Milliseconds 150
  $win = Find-AppWindow
}
if ($win) {
  Apply-WindowBranding $win.MainWindowHandle
  foreach ($delay in @(500, 1200, 2000)) {
    Start-Sleep -Milliseconds $delay
    $cur = Find-AppWindow
    if (-not $cur) { break }
    Apply-WindowBranding $cur.MainWindowHandle
  }
}

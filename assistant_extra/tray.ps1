# Shows an Assistant icon in the Windows notification area while the server or the web app runs in the background.
# Started by run_server.cmd and run_web.cmd through tray.vbs. Only reports on them and never starts them on its own.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$poll_ms = 5000
# The web app can spend minutes on npm install and a build before node shows up, so stay around that long before leaving.
$idle_limit_polls = 60

# One icon, however many times the run scripts start this.
$mutex = New-Object System.Threading.Mutex($false, "Local\AssistantTray")
if (-not $mutex.WaitOne(0)) { exit }

Add-Type -AssemblyName System.Windows.Forms, System.Drawing

function Get-Processes {
  $all = Get-CimInstance Win32_Process -Filter "Name='node.exe'"
  $web_proc = $all | Where-Object { $_.CommandLine -match "start_server\.mjs" -and $_.CommandLine -notmatch "transform-types" }
  $server_proc = $all | Where-Object { $_.CommandLine -match "start_server\.mjs" -and $_.CommandLine -match "transform-types" }
  [pscustomobject]@{ Web = $web_proc; Server = $server_proc }
}

function Test-Jobs-Active {
  $jobs = Join-Path $root "assistant_db\queue\jobs"
  if (-not (Test-Path $jobs)) { return $false }
  foreach ($file in Get-ChildItem $jobs -Filter *.json) {
    $status = try { (Get-Content $file.FullName -Raw | ConvertFrom-Json).status } catch { $null }
    if ($status -eq "running") { return $true }
  }
  return $false
}

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-Object System.Drawing.Icon (Join-Path $root "assistant_app\assistant.ico")
$tray.Text = "Assistant"

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$status_item = $menu.Items.Add("Assistant")
$status_item.Enabled = $false
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$open_item = $menu.Items.Add("Open Assistant")
$stop_item = $menu.Items.Add("Stop Assistant")
$tray.ContextMenuStrip = $menu

$script:idle_polls = 0

function Update-Tray {
  $running = Get-Processes
  $server_text = if ($running.Server) { "running" } else { "stopped" }
  $web_text = if ($running.Web) { "running" } else { "stopped" }
  $status_item.Text = "Server: $server_text, web app: $web_text"
  $tray.Text = "Assistant: server $server_text, web app $web_text"
  $tray.Visible = [bool]($running.Server -or $running.Web)
  $script:idle_polls = if ($tray.Visible) { 0 } else { $script:idle_polls + 1 }
  if ($script:idle_polls -ge $idle_limit_polls) { [System.Windows.Forms.Application]::Exit() }
}

$open_app = { Start-Process wscript.exe -ArgumentList "`"$here\launch_app.vbs`"" }
$open_item.add_Click($open_app)
$tray.add_DoubleClick($open_app)

$stop_item.add_Click({
  # The server runs the pull requests, so stopping it kills one in progress.
  if (Test-Jobs-Active) {
    $answer = [System.Windows.Forms.MessageBox]::Show("A job is still running and stopping now will kill it. Stop anyway?", "Assistant", "YesNo", "Warning")
    if ($answer -ne "Yes") { return }
  }
  $running = Get-Processes
  foreach ($proc in @($running.Web) + @($running.Server)) {
    if ($proc) { taskkill /PID $proc.ProcessId /T /F | Out-Null }
  }
  Update-Tray
})

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = $poll_ms
$timer.add_Tick({ Update-Tray })
$timer.Start()
Update-Tray

try {
  [System.Windows.Forms.Application]::Run()
} finally {
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
  $mutex.ReleaseMutex()
}

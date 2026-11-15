# Local CI: after a commit, merge or push, check and build the Assistant, then restart whatever was running.
# Started (detached) by the git hooks in .githooks. Log: assistant_db\logs\local_ci.log
# Steps: typecheck + tests (web, server) -> version -> build web -> restart the web app / server only if they were running.
# A failed step keeps the old build and the running processes untouched.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here

# Started from a git hook, this process inherits GIT_DIR, GIT_INDEX_FILE and friends. They would be passed on to the
# restarted server, and every `git worktree add` it runs for other projects would then fail with
# "Unable to create '<worktree>/.git/index.lock'". Start from a clean git environment.
foreach ($name in @([Environment]::GetEnvironmentVariables().Keys | Where-Object { $_ -like "GIT_*" })) {
  [Environment]::SetEnvironmentVariable($name, $null, "Process")
}

$web =Join-Path $root "assistant_web"
$server = Join-Path $root "assistant_server"
$ci_dir = Join-Path $root "assistant_db\ci"
$log_file = Join-Path $root "assistant_db\logs\local_ci.log"
$pending_file = Join-Path $ci_dir "pending"
New-Item -ItemType Directory -Force $ci_dir, (Split-Path $log_file) | Out-Null

function Log($message) { Add-Content $log_file "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $message" }

# One run at a time. A trigger that arrives mid-run leaves a flag, and the running one goes around again.
$mutex = New-Object System.Threading.Mutex($false, "Global\AssistantLocalCI")
if (-not $mutex.WaitOne(0)) { New-Item -ItemType File -Force $pending_file | Out-Null; exit }

function Invoke-Step($name, $dir, $command) {
  Push-Location $dir
  $output = cmd.exe /c "$command 2>&1" | Out-String
  $code = $LASTEXITCODE
  Pop-Location
  if ($code -ne 0) { Log "FAILED $name (exit $code)"; Add-Content $log_file ($output.TrimEnd()); return $false }
  Log "ok     $name"
  return $true
}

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

function Next-Version {
  $package = Get-Content (Join-Path $web "package.json") -Raw | ConvertFrom-Json
  $major_minor = ($package.version -split "\.")[0..1] -join "."
  $counter_file = Join-Path $ci_dir "build_counter.json"
  $count = 0
  if (Test-Path $counter_file) { $count = [int](Get-Content $counter_file -Raw | ConvertFrom-Json).count }
  $count++
  @{ count = $count } | ConvertTo-Json | Set-Content $counter_file
  $commit = (git -C $root rev-parse --short HEAD).Trim()
  $dirty = if (git -C $root status --porcelain) { "+local" } else { "" }
  [pscustomobject]@{ version = "$major_minor.$count"; commit = "$commit$dirty"; built_at = (Get-Date).ToString("s") }
}

try {
  do {
    Remove-Item $pending_file -ErrorAction SilentlyContinue
    Log "---- run started (git variables left in environment: $(@(Get-ChildItem Env: | Where-Object { $_.Name -like 'GIT_*' }).Count))"
    $running = Get-Processes

    if ($running.Web -and ($running.Web.CommandLine -match "--dev")) {
      Log "web app is in dev mode (hot reload): build skipped"
      continue
    }

    # A commit and the push after it fire this twice for the same code. Building and restarting twice only
    # takes the app offline twice, so a run that would build what is already installed stops here.
    $fingerprint_file = Join-Path $ci_dir "installed_fingerprint"
    $state = "$(git -C $root rev-parse HEAD)`n$(git -C $root status --porcelain)`n$(git -C $root diff HEAD)"
    $sha = [Security.Cryptography.SHA256]::Create()
    $fingerprint = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($state)))
    if ((Test-Path $fingerprint_file) -and ((Get-Content $fingerprint_file -Raw).Trim() -eq $fingerprint) -and (Test-Path (Join-Path $web ".next\BUILD_ID"))) {
      Log "nothing changed since the installed build: skipped"
      continue
    }

    $ok = (Invoke-Step "typecheck web" $web "npm run typecheck") -and
          (Invoke-Step "tests web" $web "npm test") -and
          (Invoke-Step "typecheck server" $server "npm run typecheck") -and
          (Invoke-Step "tests server" $server "npm test")
    if (-not $ok) { continue }

    $version = Next-Version
    $version | ConvertTo-Json | Set-Content (Join-Path $web "public\version.json")
    $version | ConvertTo-Json | Set-Content (Join-Path $ci_dir "current_version.json")

    if (-not (Invoke-Step "build web $($version.version)" $web "npm run build")) { continue }

    # Re-read: things may have been started or stopped while the checks ran.
    $running = Get-Processes
    if ($running.Web) {
      foreach ($proc in $running.Web) { taskkill /PID $proc.ProcessId /T /F | Out-Null }
      Start-Process cmd.exe -ArgumentList "/c `"$here\run_web.cmd`"" -WindowStyle Hidden
      Log "restarted web app"
    }
    if ($running.Server) {
      # The server runs the pull requests: restarting it kills one in progress. Wait (up to 30 minutes) until it is idle.
      for ($waited = 0; $waited -lt 360 -and (Test-Jobs-Active); $waited++) {
        if ($waited -eq 0) { Log "waiting for running jobs to finish before restarting the assistant server" }
        Start-Sleep -Seconds 5
      }
      $running = Get-Processes
      foreach ($proc in $running.Server) { taskkill /PID $proc.ProcessId /T /F | Out-Null }
      if ($running.Server) {
        Start-Process cmd.exe -ArgumentList "/c `"$here\run_server.cmd`"" -WindowStyle Hidden
        Log "restarted assistant server"
      }
    }
    Set-Content $fingerprint_file $fingerprint
    Log "installed version $($version.version) ($($version.commit))"

    # New phone build: when the app's own code changed since the last app build, build the APK and publish it. The phone
    # finds it by itself and updates, so the cable is not needed. A failure here never affects the dashboard.
    try {
      $app_state = "$(git -C $root rev-parse HEAD:assistant_mobile 2>$null)`n$(git -C $root status --porcelain -- assistant_mobile)"
      $app_fingerprint = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($app_state)))
      $app_file = Join-Path $ci_dir "app_fingerprint"
      $unchanged = (Test-Path $app_file) -and ((Get-Content $app_file -Raw).Trim() -eq $app_fingerprint)
      if (-not $unchanged -and (Get-Command flutter -ErrorAction SilentlyContinue)) {
        Log "phone app changed: building a new APK"
        $app_log = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here "build_phone_app.ps1") -NoInstall 2>&1 | Out-String
        if ($LASTEXITCODE -eq 0) { Set-Content $app_file $app_fingerprint; Log "ok     phone app published" }
        else { Log "FAILED phone app build"; Add-Content $log_file ($app_log.TrimEnd() | Select-Object -Last 1) }
      }
    } catch { Log "phone app build error: $($_.Exception.Message)" }
  } while (Test-Path $pending_file)
} finally {
  $mutex.ReleaseMutex()
}

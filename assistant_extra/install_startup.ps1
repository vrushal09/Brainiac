# Registers two Windows scheduled tasks that start the Assistant server and the web app, hidden, every time you sign in.
# Run once:  powershell -ExecutionPolicy Bypass -File install_startup.ps1
# Remove:    powershell -ExecutionPolicy Bypass -File install_startup.ps1 -Remove
param([switch]$Remove)

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$tasks = @(
  @{ Name = "Assistant Server"; Script = "run_server.cmd" },
  @{ Name = "Assistant Web"; Script = "run_web.cmd" }
)

foreach ($task in $tasks) {
  if ($Remove) {
    Unregister-ScheduledTask -TaskName $task.Name -Confirm:$false -ErrorAction SilentlyContinue
    Write-Host "Removed $($task.Name)"
    continue
  }
  $script = Join-Path $here $task.Script
  $action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$script`"" -WorkingDirectory $here
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
  $settings = New-ScheduledTaskSettingsSet -Hidden -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName $task.Name -Action $action -Trigger $trigger -Settings $settings -Description "Starts $($task.Name) when you sign in" -Force | Out-Null
  Write-Host "Registered $($task.Name)"
}
if (-not $Remove) { Write-Host "Done. Both start the next time you sign in. To start them now: Start-ScheduledTask -TaskName 'Assistant Server'; Start-ScheduledTask -TaskName 'Assistant Web'" }

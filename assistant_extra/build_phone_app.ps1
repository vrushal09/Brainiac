# Builds the Assistant phone app with this computer's address and token baked in, and installs it on a USB-connected phone.
#   The phone finds this computer by itself (the Assistant server runs a free tunnel and publishes its address), so only the token is baked in.
#   build_phone_app.ps1 -Url https://...                           optional fixed address, used only if the automatic lookup finds nothing
#   build_phone_app.ps1 -NewToken                                  make a fresh secret (the old app stops working)
#   build_phone_app.ps1 -NoInstall                                 only build the APK
# The secret lives in assistant_web\.env.local (ASSISTANT_PHONE_TOKEN) and the address in ASSISTANT_PHONE_URL.
param([string]$Url = "", [switch]$NewToken, [switch]$NoInstall)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$env_file = Join-Path $root "assistant_web\.env.local"
if (-not (Test-Path $env_file)) { New-Item -ItemType File $env_file | Out-Null }

function Get-Setting($name) {
  $line = Get-Content $env_file | Where-Object { $_ -match "^$name=" } | Select-Object -First 1
  if ($line) { return ($line -split "=", 2)[1].Trim() } else { return "" }
}
function Set-Setting($name, $value) {
  $lines = @(Get-Content $env_file | Where-Object { $_ -notmatch "^$name=" })
  $lines += "$name=$value"
  Set-Content $env_file $lines
}

$token = Get-Setting "ASSISTANT_PHONE_TOKEN"
if ($NewToken -or $token.Length -lt 24) {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $token = [Convert]::ToBase64String($bytes).Replace("+", "-").Replace("/", "_").TrimEnd("=")
  Set-Setting "ASSISTANT_PHONE_TOKEN" $token
  Write-Host "New phone token saved in assistant_web\.env.local. Restart the Assistant web app so it takes effect."
}
if ($Url) { Set-Setting "ASSISTANT_PHONE_URL" $Url.TrimEnd("/") }
$address = Get-Setting "ASSISTANT_PHONE_URL"

# Gradle keeps gigabytes of downloads. Keep them next to the project, so the system drive stays free and the build is repeatable.
if ($true) {
  $cache = Join-Path $root "assistant_mobile\.build_cache"
  New-Item -ItemType Directory -Force (Join-Path $cache "gradle"), (Join-Path $cache "temp") | Out-Null
  $env:GRADLE_USER_HOME = Join-Path $cache "gradle"
  $env:TEMP = Join-Path $cache "temp"; $env:TMP = $env:TEMP
  Write-Host "Gradle cache and temp files go to $cache"
}

# The app's own build number: 0.1.N, counted per app build (the dashboard counts its own). Shown in the app's menu.
$ci_dir = Join-Path $root "assistant_db\ci"
New-Item -ItemType Directory -Force $ci_dir | Out-Null
$counter_file = Join-Path $ci_dir "app_build_counter.json"
$count = 0
if (Test-Path $counter_file) { $count = [int](Get-Content $counter_file -Raw | ConvertFrom-Json).count }
$count++
@{ count = $count } | ConvertTo-Json | Set-Content $counter_file
$build_commit = (git -C $root rev-parse --short HEAD).Trim()
if (git -C $root status --porcelain) { $build_commit += "+local" }
$build_version = "0.1.$count"
Write-Host "App build $build_version ($build_commit)"

Push-Location (Join-Path $root "assistant_mobile")
try {
  flutter pub get
  flutter build apk --release --target-platform android-arm64 --build-name=$build_version --build-number=$count "--dart-define=BUILD_VERSION=$build_version" "--dart-define=BUILD_NUMBER=$count" "--dart-define=BUILD_COMMIT=$build_commit" $(if ($address) { "--dart-define=ASSISTANT_URL=$address" }) "--dart-define=ASSISTANT_TOKEN=$token"
  if ($LASTEXITCODE -ne 0) { throw "flutter build failed" }
  $apk = Join-Path (Get-Location) "build\app\outputs\flutter-apk\app-release.apk"
  Write-Host "APK: $apk"

  # Publish it for the phones: the app finds the new build by itself, downloads it and offers to install it (no cable needed).
  $updates = Join-Path $root "assistant_db\app_updates"
  New-Item -ItemType Directory -Force $updates | Out-Null
  $releases_file = Join-Path $updates "releases.json"
  $releases = @()
  # ForEach-Object spreads the list: Windows PowerShell 5.1 would otherwise hand it back as one item.
  if (Test-Path $releases_file) { $releases = @(Get-Content $releases_file -Raw | ConvertFrom-Json | ForEach-Object { $_ }) }
  $head = (git -C $root rev-parse HEAD).Trim()
  $previous = if ($releases.Count -gt 0) { $releases[0].head } else { $null }
  $range = if ($previous -and (git -C $root cat-file -t $previous 2>$null)) { "$previous..HEAD" } else { "-8" }
  $notes = @(git -C $root log $range --no-merges --format=%s | Where-Object { $_ } | Select-Object -First 10)
  if ($notes.Count -eq 0) { $notes = @("Rebuilt the app") }
  Copy-Item $apk (Join-Path $updates "assistant.apk") -Force
  $entry = [ordered]@{
    build = $count; version = $build_version; commit = $build_commit; head = $head; built_at = (Get-Date).ToUniversalTime().ToString("o")
    notes = $notes; size = (Get-Item $apk).Length; sha256 = (Get-FileHash $apk -Algorithm SHA256).Hash.ToLower()
  }
  $json = ConvertTo-Json -InputObject @((@($entry) + $releases) | Select-Object -First 15) -Depth 5
  [IO.File]::WriteAllText($releases_file, $json, (New-Object Text.UTF8Encoding($false))) # no byte-order mark: the server reads it as JSON
  Write-Host "Published build $count for automatic updates"
  if (-not $NoInstall) { flutter install --release }
} finally { Pop-Location }

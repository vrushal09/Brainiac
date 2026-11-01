# Builds the web app, then adds an "Assistant" app to the Start menu (and optionally the desktop).
# Run once, and again after code changes to rebuild:  powershell -ExecutionPolicy Bypass -File install_app.ps1
# Then right-click Assistant in Start and choose Pin to Start / Pin to taskbar (Windows does not allow scripts to pin).
# Remove: powershell -ExecutionPolicy Bypass -File install_app.ps1 -Remove
param([switch]$Remove, [switch]$SkipBuild, [switch]$Desktop)

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$start_link = Join-Path ([Environment]::GetFolderPath("Programs")) "Assistant.lnk"
$desktop_link = Join-Path ([Environment]::GetFolderPath("Desktop")) "Assistant.lnk"

if ($Remove) {
  Remove-Item $start_link, $desktop_link -ErrorAction SilentlyContinue
  Write-Host "Removed the Assistant shortcuts. Unpin it from the taskbar yourself if you pinned it."
  exit
}

if (-not $SkipBuild) {
  Push-Location (Join-Path $root "assistant_web")
  if (-not (Test-Path node_modules)) { npm install }
  npm run build
  $build_failed = $LASTEXITCODE -ne 0
  Pop-Location
  if ($build_failed) { Write-Host "Build failed, shortcut not changed."; exit 1 }
}

# Icons: the brand mark with rounded corners (taskbar, Start menu, browser tab).
& "$here\make_icons.ps1"
$icon_path = Join-Path $root "assistant_app\assistant.ico"

function New-Shortcut($path) {
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = "$env:SystemRoot\System32\wscript.exe"
  $link.Arguments = "`"$here\launch_app.vbs`""
  $link.WorkingDirectory = $here
  $link.IconLocation = $icon_path
  $link.Description = "Assistant"
  $link.Save()
  Write-Host "Created $path"
}
New-Shortcut $start_link
if ($Desktop) { New-Shortcut $desktop_link }

# Taskbar identity: a shortcut only groups with the app window when both carry the same AppUserModelID.
# Without it the pin and the window show as two icons, and clicking the pin starts the launcher instead of switching.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AppIdentity {
  [StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropertyKey { public Guid Format; public uint Id; }
  [StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVariant { [FieldOffset(0)] public ushort Type; [FieldOffset(8)] public IntPtr Text; }
  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IPropertyStore {
    int GetCount(out uint count);
    int GetAt(uint index, out PropertyKey key);
    int GetValue(ref PropertyKey key, out PropVariant value);
    int SetValue(ref PropertyKey key, ref PropVariant value);
    int Commit();
  }
  [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHGetPropertyStoreFromParsingName(string path, IntPtr context, int flags, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
  static Guid StoreId = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
  static PropertyKey AppIdKey = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
  public static string Read(IntPtr window) {
    IPropertyStore store;
    if (SHGetPropertyStoreForWindow(window, ref StoreId, out store) != 0) return null;
    PropVariant value;
    store.GetValue(ref AppIdKey, out value);
    return value.Type == 31 ? Marshal.PtrToStringUni(value.Text) : null;
  }
  public static void Write(string path, string id) {
    IPropertyStore store;
    Marshal.ThrowExceptionForHR(SHGetPropertyStoreFromParsingName(path, IntPtr.Zero, 2, ref StoreId, out store));
    PropVariant value = new PropVariant { Type = 31, Text = Marshal.StringToCoTaskMemUni(id) };
    Marshal.ThrowExceptionForHR(store.SetValue(ref AppIdKey, ref value));
    Marshal.ThrowExceptionForHR(store.Commit());
    Marshal.FreeCoTaskMem(value.Text);
  }
}
'@

# Read the identity from the open window when there is one. Otherwise use the value Edge gives this app.
$profile_dir = Join-Path $root "assistant_db\app_profile"
$app_id = "MSEdge.localhost_/.appprofile.Default"
$window = Get-CimInstance Win32_Process |
  Where-Object { $_.CommandLine -like "*--app=*" -and $_.CommandLine -like "*$profile_dir*" -and $_.CommandLine -notlike "*--type=*" } |
  ForEach-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue } |
  Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if ($window) {
  $window_id = [AppIdentity]::Read($window.MainWindowHandle)
  if ($window_id) { $app_id = $window_id }
}

$pinned_link = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\Assistant.lnk"
foreach ($path in @($start_link, $desktop_link, $pinned_link)) {
  if (Test-Path $path) {
    [AppIdentity]::Write($path, $app_id)
    Write-Host "Set taskbar identity $app_id on $path"
  }
}
Write-Host "Done. Open Start, find Assistant, right-click it and choose Pin to Start or Pin to taskbar."

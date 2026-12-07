# Shared Windows shortcut & window AppUserModelID helpers.
# Ensures Desktop / Start Menu / Taskbar shortcuts and the running browser --app window
# share one AppUserModelID ("Assistant.WebApp") and one crisp high-res icon.

if (-not ("AssistantShell.Branding" -as [type])) {
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

namespace AssistantShell {
  [StructLayout(LayoutKind.Sequential, Pack = 4)]
  public struct PROPERTYKEY {
    public Guid fmtid;
    public uint pid;
    public PROPERTYKEY(Guid fmtid, uint pid) { this.fmtid = fmtid; this.pid = pid; }
  }

  [StructLayout(LayoutKind.Sequential)]
  public struct PROPVARIANT {
    public ushort vt;
    public ushort wReserved1;
    public ushort wReserved2;
    public ushort wReserved3;
    public IntPtr ptr;
    public IntPtr ptr2;
  }

  [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    int GetCount(out uint cProps);
    int GetAt(uint iProp, out PROPERTYKEY pkey);
    int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
    int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
    int Commit();
  }

  public static class Branding {
    private static readonly Guid IID_IPropertyStore = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
    private static readonly Guid FMTID_AppUserModel = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
    private static readonly PROPERTYKEY PKEY_RelaunchCommand = new PROPERTYKEY(FMTID_AppUserModel, 2);
    private static readonly PROPERTYKEY PKEY_RelaunchIcon = new PROPERTYKEY(FMTID_AppUserModel, 3);
    private static readonly PROPERTYKEY PKEY_RelaunchName = new PROPERTYKEY(FMTID_AppUserModel, 4);
    private static readonly PROPERTYKEY PKEY_AppUserModel_ID = new PROPERTYKEY(FMTID_AppUserModel, 5);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHGetPropertyStoreFromParsingName(
      string pszPath, IntPtr pbc, uint flags, ref Guid riid, out IPropertyStore ppv);

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(
      IntPtr hwnd, ref Guid riid, out IPropertyStore ppv);

    [DllImport("shell32.dll")]
    private static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);

    [DllImport("ole32.dll")]
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadImage(IntPtr hInst, string lpszName, uint uType, int cxDesired, int cyDesired, uint fuLoad);

    [DllImport("user32.dll")]
    private static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

    private static void SetStringProp(IPropertyStore store, PROPERTYKEY key, string value) {
      PROPVARIANT pv = new PROPVARIANT();
      pv.vt = 31; // VT_LPWSTR
      pv.ptr = Marshal.StringToCoTaskMemUni(value);
      try {
        Marshal.ThrowExceptionForHR(store.SetValue(ref key, ref pv));
      } finally {
        PropVariantClear(ref pv);
      }
    }

    public static void SetShortcutAumid(string shortcutPath, string aumid) {
      Guid iid = IID_IPropertyStore;
      IPropertyStore store;
      int hr = SHGetPropertyStoreFromParsingName(shortcutPath, IntPtr.Zero, 2 /* GPS_READWRITE */, ref iid, out store);
      if (hr != 0 || store == null) Marshal.ThrowExceptionForHR(hr);
      try {
        SetStringProp(store, PKEY_AppUserModel_ID, aumid);
        Marshal.ThrowExceptionForHR(store.Commit());
      } finally {
        Marshal.ReleaseComObject(store);
      }
    }

    public static void ApplyWindowIdentity(IntPtr hwnd, string aumid, string relaunchCommand, string iconResource, string displayName) {
      Guid iid = IID_IPropertyStore;
      IPropertyStore store;
      int hr = SHGetPropertyStoreForWindow(hwnd, ref iid, out store);
      if (hr == 0 && store != null) {
        try {
          SetStringProp(store, PKEY_AppUserModel_ID, aumid);
          if (!string.IsNullOrEmpty(relaunchCommand)) SetStringProp(store, PKEY_RelaunchCommand, relaunchCommand);
          if (!string.IsNullOrEmpty(iconResource)) SetStringProp(store, PKEY_RelaunchIcon, iconResource);
          if (!string.IsNullOrEmpty(displayName)) SetStringProp(store, PKEY_RelaunchName, displayName);
        } finally {
          Marshal.ReleaseComObject(store);
        }
      }
    }

    public static void ApplyWindowIcon(IntPtr hwnd, string iconPath) {
      if (string.IsNullOrEmpty(iconPath)) return;
      const uint IMAGE_ICON = 1;
      const uint LR_LOADFROMFILE = 0x0010;
      const uint WM_SETICON = 0x0080;
      IntPtr hBig = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, 128, 128, LR_LOADFROMFILE);
      IntPtr hSmall = LoadImage(IntPtr.Zero, iconPath, IMAGE_ICON, 32, 32, LR_LOADFROMFILE);
      if (hBig != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, (IntPtr)1, hBig);
      if (hSmall != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, (IntPtr)0, hSmall);
    }

    public static void NotifyIconRefresh() {
      SHChangeNotify(0x08000000 /* SHCNE_ASSOCCHANGED */, 0x0000, IntPtr.Zero, IntPtr.Zero);
    }
  }
}
'@
}

function Set-AssistantShortcut {
  param(
    [Parameter(Mandatory=$true)][string]$ShortcutPath,
    [Parameter(Mandatory=$true)][string]$TargetPath,
    [Parameter(Mandatory=$true)][string]$Arguments,
    [Parameter(Mandatory=$true)][string]$WorkingDirectory,
    [Parameter(Mandatory=$true)][string]$IconPath,
    [string]$Description = "Assistant (Web App)",
    [string]$Aumid = "Assistant.WebApp"
  )
  $shell = New-Object -ComObject WScript.Shell
  $link = $shell.CreateShortcut($ShortcutPath)
  $link.TargetPath = $TargetPath
  $link.Arguments = $Arguments
  $link.WorkingDirectory = $WorkingDirectory
  if (Test-Path $IconPath) { $link.IconLocation = "$IconPath,0" }
  $link.Description = $Description
  $link.Save()
  [AssistantShell.Branding]::SetShortcutAumid($ShortcutPath, $Aumid)
}

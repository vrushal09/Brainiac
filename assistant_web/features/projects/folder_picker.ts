import { execFile } from "node:child_process";
import { FOLDER_DIALOG_TIMEOUT_MS } from "@/config/constants";

// The owner form must really be shown (invisible, top-most, focused). A never-shown owner lets
// Windows open the dialog behind the browser, which looks exactly like "the button does nothing".
const WINDOWS_SCRIPT = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "$owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; StartPosition = 'CenterScreen'; Size = New-Object System.Drawing.Size(1, 1) }",
  "$owner.Show()",
  "$owner.Activate()",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$dialog.Description = 'Choose the project folder'",
  "if ($dialog.ShowDialog($owner) -eq 'OK') { [Console]::Out.Write($dialog.SelectedPath) }",
  "$owner.Close()",
].join("; ");

const MAC_SCRIPT = 'POSIX path of (choose folder with prompt "Choose the project folder")';

function picker_command(): [string, string[]] {
  if (process.platform === "win32") return ["powershell.exe", ["-NoProfile", "-STA", "-Command", WINDOWS_SCRIPT]];
  if (process.platform === "darwin") return ["osascript", ["-e", MAC_SCRIPT]];
  return ["zenity", ["--file-selection", "--directory"]];
}

function open_dialog(): Promise<string | null> {
  const [command, args] = picker_command();
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: FOLDER_DIALOG_TIMEOUT_MS, windowsHide: false }, (error, stdout) => {
      if (error && !stdout) return error.killed ? reject(new Error("folder dialog timed out")) : resolve(null);
      resolve(stdout.trim() || null);
    });
  });
}

// One dialog at a time: a second click joins the open one instead of stacking another window.
let open_request: Promise<string | null> | null = null;

// Resolves to null when the user cancels the dialog.
export function pick_folder(): Promise<string | null> {
  open_request ??= open_dialog().finally(() => (open_request = null));
  return open_request;
}

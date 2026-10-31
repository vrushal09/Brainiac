import { spawn } from "node:child_process";
import { WEB_URL } from "@/config/constants";

const TITLE_MAX = 80;
const BODY_MAX = 220;

// A Windows toast through PowerShell. Text travels in environment variables, never in the script,
// so a task title can never become a command. Clicking the toast opens the given page.
const SCRIPT = `
$ErrorActionPreference = 'Stop'
[void][Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime]
[void][Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime]
function esc($s) { [System.Security.SecurityElement]::Escape($s) }
$launch = ''
if ($env:AS_URL) { $launch = " activationType='protocol' launch='" + (esc $env:AS_URL) + "'" }
$xml = New-Object Windows.Data.Xml.Dom.XmlDocument
$xml.LoadXml("<toast$launch><visual><binding template='ToastGeneric'><text>" + (esc $env:AS_TITLE) + "</text><text>" + (esc $env:AS_BODY) + "</text></binding></visual></toast>")
$id = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($id).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`;
const ENCODED = Buffer.from(SCRIPT, "utf16le").toString("base64");

// Best effort: a missing notification must never fail a pull request.
export function notify(title: string, body: string, path = ""): void {
  if (process.platform !== "win32") return;
  try {
    const env = { ...process.env, AS_TITLE: title.slice(0, TITLE_MAX), AS_BODY: body.slice(0, BODY_MAX), AS_URL: path ? `${WEB_URL}${path}` : "" };
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", ENCODED], { env, windowsHide: true, stdio: "ignore" });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // ignored on purpose
  }
}

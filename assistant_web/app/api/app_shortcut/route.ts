import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handle_route, http_error } from "@/shared/route_helpers";

export const dynamic = "force-dynamic";

function repo_root(): string {
  return path.resolve(process.cwd(), "..");
}

function windows_paths() {
  const appdata = process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming");
  const start_menu = path.join(appdata, "Microsoft", "Windows", "Start Menu", "Programs", "Assistant.lnk");
  const desktop = path.join(os.homedir(), "Desktop", "Assistant.lnk");
  const taskbar = path.join(appdata, "Microsoft", "Internet Explorer", "Quick Launch", "User Pinned", "TaskBar", "Assistant.lnk");
  const extra = path.join(repo_root(), "assistant_extra");
  const vbs = path.join(extra, "launch_web_app.vbs");
  const helper = path.join(extra, "windows_shortcut.ps1");
  const cloud_icon = path.join(repo_root(), "assistant_app", "assistant_cloud.ico");
  const fallback_icon = path.join(repo_root(), "assistant_app", "assistant.ico");
  const icon = existsSync(cloud_icon) ? cloud_icon : fallback_icon;
  return { start_menu, desktop, taskbar, extra, vbs, helper, icon };
}

function mac_app_path(): string {
  return path.join(os.homedir(), "Applications", "Assistant.app");
}

function run_ps(script: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(script, "utf16le").toString("base64");
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 15_000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error((stderr || error.message).trim()));
        else resolve(stdout.trim());
      },
    );
  });
}

function current_status() {
  if (process.platform === "win32") {
    const { desktop, start_menu } = windows_paths();
    const has_desktop = existsSync(desktop);
    const has_start = existsSync(start_menu);
    return { installed: has_desktop || has_start, desktop: has_desktop, start_menu: has_start, platform: "windows" };
  }
  if (process.platform === "darwin") {
    const has_app = existsSync(mac_app_path());
    return { installed: has_app, desktop: false, start_menu: has_app, platform: "macos" };
  }
  const linux_desktop = path.join(os.homedir(), ".local", "share", "applications", "assistant-web.desktop");
  const has_linux = existsSync(linux_desktop);
  return { installed: has_linux, desktop: has_linux, start_menu: has_linux, platform: process.platform };
}

async function install_windows_shortcut(): Promise<void> {
  const { start_menu, desktop, taskbar, extra, vbs, helper, icon } = windows_paths();
  if (!existsSync(vbs)) throw new http_error("Launcher script assistant_extra\\launch_web_app.vbs is missing.", 500);
  if (!existsSync(helper)) throw new http_error("Shortcut helper assistant_extra\\windows_shortcut.ps1 is missing.", 500);
  const esc = (s: string) => s.replace(/'/g, "''");
  const script = `
$ErrorActionPreference = 'Stop'
. '${esc(helper)}'
$targets = @('${esc(desktop)}', '${esc(start_menu)}')
if (Test-Path '${esc(taskbar)}') { $targets += '${esc(taskbar)}' }
foreach ($target in $targets) {
  Set-AssistantShortcut -ShortcutPath $target -TargetPath "$env:SystemRoot\\System32\\wscript.exe" -Arguments '"${esc(vbs)}"' -WorkingDirectory '${esc(extra)}' -IconPath '${esc(icon)}' -Description 'Assistant (Web App)' -Aumid 'Assistant.WebApp'
}
[AssistantShell.Branding]::NotifyIconRefresh()
`;
  await run_ps(script);
}

async function install_mac_shortcut(origin: string): Promise<void> {
  const app_dir = mac_app_path();
  const macos_dir = path.join(app_dir, "Contents", "MacOS");
  await mkdir(macos_dir, { recursive: true });
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Assistant</string>
  <key>CFBundleIdentifier</key><string>dev.assistant.web</string>
  <key>CFBundleExecutable</key><string>launch</string>
  <key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`;
  const web_dir = path.join(repo_root(), "assistant_web");
  const launcher = `#!/bin/sh
URL="${origin}"
if ! nc -z 127.0.0.1 3210 2>/dev/null; then
  (cd "${web_dir}" && nohup npm run dev >/dev/null 2>&1 &)
  for i in 1 2 3 4 5 6 7 8 9 10; do
    sleep 0.5
    nc -z 127.0.0.1 3210 2>/dev/null && break
  done
fi
if [ -d "/Applications/Google Chrome.app" ]; then
  open -na "Google Chrome" --args --app="$URL"
elif [ -d "/Applications/Microsoft Edge.app" ]; then
  open -na "Microsoft Edge" --args --app="$URL"
else
  open "$URL"
fi
`;
  await writeFile(path.join(app_dir, "Contents", "Info.plist"), plist, "utf8");
  const bin = path.join(macos_dir, "launch");
  await writeFile(bin, launcher, "utf8");
  await chmod(bin, 0o755);
}

async function remove_shortcuts(): Promise<void> {
  if (process.platform === "win32") {
    const { desktop, start_menu } = windows_paths();
    await Promise.all([rm(desktop, { force: true }), rm(start_menu, { force: true })]);
    return;
  }
  if (process.platform === "darwin") {
    await rm(mac_app_path(), { recursive: true, force: true });
    return;
  }
  await rm(path.join(os.homedir(), ".local", "share", "applications", "assistant-web.desktop"), { force: true });
}

export const GET = (request: Request) => handle_route(request, async () => current_status());

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const origin = new URL(request.url).origin;
    if (process.platform === "win32") {
      await install_windows_shortcut();
      return { ...current_status(), ok: true, message: "Added Assistant shortcut to Desktop and Start Menu." };
    }
    if (process.platform === "darwin") {
      await install_mac_shortcut(origin);
      return { ...current_status(), ok: true, message: "Added Assistant.app to ~/Applications." };
    }
    throw new http_error("Shortcut installation is supported on Windows and macOS.", 400);
  });

export const DELETE = (request: Request) =>
  handle_route(request, async () => {
    await remove_shortcuts();
    return { ...current_status(), ok: true, message: "Removed Assistant shortcut." };
  });

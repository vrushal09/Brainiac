import { app, BrowserWindow, clipboard, ipcMain, Menu, nativeImage, shell, Tray } from "electron";
import { fork, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const app_root = path.resolve(here, "..");
const repo_root = path.resolve(app_root, "..");

// Single instance: launching again brings the existing window to front.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

let main_window = null;
let tray = null;
let engine_proc = null;
let is_quitting = false;
let latest_pairing_key = "";
const pending_rpc = new Map();

function resolve_data_dir() {
  if (process.env.ASSISTANT_DATA_DIR) return process.env.ASSISTANT_DATA_DIR;
  const repo_db = path.join(repo_root, "assistant_db");
  if (!app.isPackaged && existsSync(repo_db)) return repo_db;
  return path.join(app.getPath("userData"), "assistant_db");
}

function enriched_env() {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1", ASSISTANT_DATA_DIR: resolve_data_dir() };
  if (process.platform === "darwin") {
    const extra = ["/opt/homebrew/bin", "/usr/local/bin", path.join(os.homedir(), ".local", "bin"), "/Applications/Tailscale.app/Contents/MacOS"];
    env.PATH = [...extra, env.PATH || ""].filter(Boolean).join(":");
  }
  return env;
}

function send_rpc(cmd, payload = {}) {
  return new Promise((resolve, reject) => {
    if (!engine_proc || !engine_proc.connected) {
      reject(new Error("Engine is not running"));
      return;
    }
    const id = randomBytes(6).toString("hex");
    const timer = setTimeout(() => {
      pending_rpc.delete(id);
      reject(new Error(`Engine command timed out: ${cmd}`));
    }, 20_000);
    pending_rpc.set(id, {
      resolve: (data) => {
        clearTimeout(timer);
        resolve(data);
      },
      reject: (error) => {
        clearTimeout(timer);
        reject(error);
      },
    });
    engine_proc.send({ id, cmd, payload });
  });
}

function start_engine() {
  if (engine_proc) return;
  const data_dir = resolve_data_dir();
  mkdirSync(data_dir, { recursive: true });
  const unpacked = path.join(app_root.replace(/app\.asar$/i, "app.asar.unpacked"), "dist", "engine.mjs");
  const engine_path = existsSync(unpacked) ? unpacked : path.join(app_root, "dist", "engine.mjs");
  engine_proc = fork(engine_path, [], {
    cwd: data_dir,
    env: enriched_env(),
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });

  engine_proc.on("message", (msg) => {
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "reply" && msg.id) {
      const waiter = pending_rpc.get(msg.id);
      if (waiter) {
        pending_rpc.delete(msg.id);
        if (msg.ok) waiter.resolve(msg.data);
        else waiter.reject(new Error(msg.error || "Engine error"));
      }
      return;
    }
    if (msg.type === "log") {
      main_window?.webContents.send("build:log", msg.entry);
      return;
    }
    if (msg.type === "ready") {
      main_window?.webContents.send("build:ready", msg);
      void refresh_tray_pairing_key();
    }
  });

  engine_proc.stderr?.on("data", (chunk) => {
    const line = String(chunk).trim();
    if (line) main_window?.webContents.send("build:log", { at: new Date().toISOString(), line: `[stderr] ${line}` });
  });

  engine_proc.on("exit", (code) => {
    engine_proc = null;
    for (const [, waiter] of pending_rpc) waiter.reject(new Error("Engine exited"));
    pending_rpc.clear();
    if (!is_quitting) {
      main_window?.webContents.send("build:log", { at: new Date().toISOString(), line: `Engine exited (code ${code ?? 0}), restarting in 3s...` });
      setTimeout(start_engine, 3_000);
    }
  });
}

async function refresh_tray_pairing_key() {
  try {
    const status = await send_rpc("status");
    latest_pairing_key = status.pairing_key || "";
  } catch {
    // ignore until engine responds
  }
}

function stop_engine() {
  if (!engine_proc) return;
  try {
    engine_proc.kill("SIGTERM");
  } catch {
    // ignore
  }
  engine_proc = null;
}

function get_icon_path() {
  const ico = path.join(app_root, "assets", "assistant.ico");
  const png = path.join(app_root, "assets", "icon_1024.png");
  if (process.platform === "win32" && existsSync(ico)) return ico;
  if (existsSync(png)) return png;
  return ico;
}

function create_tray() {
  const icon_path = get_icon_path();
  let image = existsSync(icon_path) ? nativeImage.createFromPath(icon_path) : nativeImage.createEmpty();
  if (process.platform === "darwin" && !image.isEmpty()) {
    image = image.resize({ width: 18, height: 18 });
  }
  tray = new Tray(image);
  tray.setToolTip("Assistant Build — running");

  const menu = Menu.buildFromTemplate([
    { label: "Open Assistant Build", click: () => show_window() },
    {
      label: "Copy Pairing Key",
      click: async () => {
        await refresh_tray_pairing_key();
        if (latest_pairing_key) clipboard.writeText(latest_pairing_key);
      },
    },
    { label: "Sync Plane Now", click: () => void send_rpc("sync_plane").catch(() => undefined) },
    { type: "separator" },
    {
      label: "Open Data Folder",
      click: () => void shell.openPath(resolve_data_dir()),
    },
    { type: "separator" },
    {
      label: "Quit Assistant Build",
      click: () => {
        is_quitting = true;
        stop_engine();
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.on("click", () => show_window());
  tray.on("double-click", () => show_window());
}

function show_window() {
  if (!main_window) {
    create_window();
    return;
  }
  if (main_window.isMinimized()) main_window.restore();
  main_window.show();
  main_window.focus();
}

function create_window() {
  main_window = new BrowserWindow({
    width: 680,
    height: 760,
    minWidth: 520,
    minHeight: 560,
    title: "Assistant Build",
    icon: get_icon_path(),
    backgroundColor: "#0e0f12",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  main_window.loadFile(path.join(here, "renderer", "index.html"));

  // Minimize to tray instead of quitting so Tailscale API & Plane automation stay online.
  main_window.on("close", (event) => {
    if (!is_quitting) {
      event.preventDefault();
      main_window.hide();
    }
  });
}

// IPC handlers for renderer UI
ipcMain.handle("build:status", async () => {
  const data = await send_rpc("status");
  latest_pairing_key = data.pairing_key || "";
  return data;
});
ipcMain.handle("build:rotate_token", async () => {
  const data = await send_rpc("rotate_token");
  latest_pairing_key = data.pairing_key || "";
  return data;
});
ipcMain.handle("build:rename", async (_event, name) => send_rpc("rename", { name }));
ipcMain.handle("build:check_claude", async () => send_rpc("check_claude"));
ipcMain.handle("build:sync_plane", async () => send_rpc("sync_plane"));
ipcMain.handle("build:save_plane_env", async (_event, payload) => send_rpc("save_plane_env", payload));
ipcMain.handle("build:copy", (_event, text) => {
  clipboard.writeText(String(text || ""));
  return true;
});
ipcMain.handle("build:open_data_dir", async () => {
  await shell.openPath(resolve_data_dir());
  return true;
});
ipcMain.handle("build:claude_login", async () => {
  const cmd = process.platform === "win32" ? "claude.exe" : "claude";
  const child = spawn(cmd, ["auth", "login"], { detached: true, stdio: "ignore", env: enriched_env(), windowsHide: true });
  child.on("error", () => undefined);
  child.unref();
  return true;
});

app.on("second-instance", () => show_window());

app.whenReady().then(() => {
  start_engine();
  create_tray();
  create_window();
});

app.on("before-quit", () => {
  is_quitting = true;
  stop_engine();
});

app.on("window-all-closed", () => {
  // Stay running in tray on both Windows and macOS
});

app.on("activate", () => show_window());

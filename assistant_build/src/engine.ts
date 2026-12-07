import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { list_projects } from "@/features/projects/project_store";
import { check_claude, read_claude_state } from "@/shared/claude_health";
import { read_pause } from "@/shared/claude_pause";
import { get_data_dir } from "@/shared/data_store";
import { encode_pairing_key, ensure_build_config, rename_build_device, rotate_build_token } from "@/shared/build_auth";
import { get_tailscale_status } from "@/shared/tailscale";
import { start_api_server } from "./api_server.ts";
import { get_recent_logs, log, on_log } from "./log_bus.ts";
import { start_worker } from "./worker.ts";

// Load .env.local from data dir first, then repo assistant_web/.env.local as fallback (real env vars always win).
function load_env_files(): void {
  const candidates = [
    path.join(get_data_dir(), ".env.local"),
    path.resolve(process.cwd(), "..", "assistant_web", ".env.local"),
    path.resolve(process.cwd(), "assistant_web", ".env.local"),
  ];
  for (const file of candidates) {
    if (!existsSync(file)) continue;
    try {
      process.loadEnvFile(file);
    } catch {
      // ignore malformed env lines
    }
  }
}

function update_local_env(updates: Record<string, string>): void {
  const dir = get_data_dir();
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, ".env.local");
  const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
  const next_lines: string[] = [];
  const handled = new Set<string>();
  for (const line of lines) {
    const match = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
    if (match && Object.prototype.hasOwnProperty.call(updates, match[1])) {
      const key = match[1];
      handled.add(key);
      if (updates[key].trim()) {
        next_lines.push(`${key}=${updates[key].trim()}`);
        process.env[key] = updates[key].trim();
      } else {
        delete process.env[key];
      }
    } else {
      next_lines.push(line);
    }
  }
  for (const [key, value] of Object.entries(updates)) {
    if (handled.has(key)) continue;
    if (value.trim()) {
      next_lines.push(`${key}=${value.trim()}`);
      process.env[key] = value.trim();
    }
  }
  writeFileSync(file, next_lines.filter((l, i, arr) => i < arr.length - 1 || l !== "").join("\n") + "\n", "utf8");
}

load_env_files();

const config = await ensure_build_config();
const worker = await start_worker();
const api = await start_api_server(worker);

async function build_snapshot() {
  const [cfg, ts, claude, pause, projects] = await Promise.all([
    ensure_build_config(),
    get_tailscale_status(),
    read_claude_state().catch(() => null),
    read_pause().catch(() => null),
    list_projects().catch(() => []),
  ]);
  const primary_url = ts.self?.ip ? `http://${ts.self.ip}:${cfg.port}` : `http://127.0.0.1:${cfg.port}`;
  const fallback_url = ts.self?.dns_name ? `http://${ts.self.dns_name}:${cfg.port}` : undefined;
  const pairing_key = encode_pairing_key({
    url: primary_url,
    fallback_url,
    token: cfg.token,
    name: cfg.device_name,
    device_id: cfg.device_id,
    os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform,
  });
  return {
    running: true,
    device_id: cfg.device_id,
    device_name: cfg.device_name,
    hostname: os.hostname(),
    os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform,
    port: cfg.port,
    data_dir: get_data_dir(),
    pairing_key,
    primary_url,
    tailscale: ts,
    claude,
    claude_paused: Boolean(pause),
    workers: worker.get_workers(),
    projects: projects.map((p) => ({
      id: p.id,
      name: p.name,
      plane: Boolean(p.plane),
      auto_pr: p.auto_pr?.enabled === true,
    })),
    env: {
      plane_configured: Boolean(process.env.PLANE_API_KEY),
      plane_workspace_slug: process.env.PLANE_WORKSPACE_SLUG ?? "",
    },
    logs: get_recent_logs(),
  };
}

// Forward live log lines to Electron parent process when running under Electron.
on_log((entry) => {
  if (typeof process.send === "function") {
    process.send({ type: "log", entry });
  }
});

if (typeof process.send === "function") {
  process.send({ type: "ready", port: api.port, device_name: config.device_name });
  process.on("message", async (msg: { id?: string; cmd?: string; payload?: Record<string, unknown> }) => {
    if (!msg || typeof msg.cmd !== "string") return;
    const reply = (ok: boolean, data?: unknown, error?: string) => {
      process.send?.({ type: "reply", id: msg.id, ok, data, error });
    };
    try {
      if (msg.cmd === "status") {
        reply(true, await build_snapshot());
      } else if (msg.cmd === "rotate_token") {
        await rotate_build_token();
        await log("Rotated Build access token.");
        reply(true, await build_snapshot());
      } else if (msg.cmd === "rename") {
        await rename_build_device(String(msg.payload?.name ?? ""));
        reply(true, await build_snapshot());
      } else if (msg.cmd === "check_claude") {
        await check_claude();
        reply(true, await build_snapshot());
      } else if (msg.cmd === "sync_plane") {
        await worker.trigger_plane_sync();
        reply(true, await build_snapshot());
      } else if (msg.cmd === "save_plane_env") {
        const api_key = typeof msg.payload?.plane_api_key === "string" ? msg.payload.plane_api_key : "";
        const slug = typeof msg.payload?.plane_workspace_slug === "string" ? msg.payload.plane_workspace_slug : "";
        const updates: Record<string, string> = {};
        if (api_key) updates.PLANE_API_KEY = api_key;
        if (msg.payload?.plane_workspace_slug !== undefined) updates.PLANE_WORKSPACE_SLUG = slug;
        update_local_env(updates);
        await log("Updated Plane credentials in .env.local");
        reply(true, await build_snapshot());
      } else {
        reply(false, undefined, `Unknown command: ${msg.cmd}`);
      }
    } catch (error) {
      reply(false, undefined, (error as Error).message);
    }
  });
}

async function shutdown(signal: string): Promise<void> {
  await log(`Assistant Build stopping (${signal})...`);
  await api.close();
  await worker.stop();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

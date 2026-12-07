import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { list_projects, read_task_cache } from "@/features/projects/project_store";
import { check_claude, read_claude_state } from "@/shared/claude_health";
import { read_pause } from "@/shared/claude_pause";
import { get_data_dir, write_json } from "@/shared/data_store";
import { ensure_build_config, verify_build_token } from "@/shared/build_auth";
import { get_tailscale_status, is_tailscale_or_loopback } from "@/shared/tailscale";
import type { project } from "@/shared/types";
import * as chat_route from "@/app/api/chat/route";
import * as claude_status_route from "@/app/api/claude_status/route";
import * as claude_usage_route from "@/app/api/claude_usage/route";
import * as connections_route from "@/app/api/connections/route";
import * as github_repos_route from "@/app/api/github_repos/route";
import * as mobile_route from "@/app/api/mobile/[action]/route";
import * as model_route from "@/app/api/model/route";
import * as oauth_callback_route from "@/app/api/oauth_callback/route";
import * as oauth_start_route from "@/app/api/oauth_start/route";
import * as pick_folder_route from "@/app/api/pick_folder/route";
import * as plane_projects_route from "@/app/api/plane_projects/route";
import * as pr_route from "@/app/api/pr/route";
import * as pr_merge_route from "@/app/api/pr/merge/route";
import * as pr_preview_route from "@/app/api/pr/preview/route";
import * as pr_report_route from "@/app/api/pr/report/route";
import * as pr_report_export_route from "@/app/api/pr/report/export/route";
import * as pr_report_slack_route from "@/app/api/pr/report/slack/route";
import * as projects_route from "@/app/api/projects/route";
import * as projects_build_suggestion_route from "@/app/api/projects/build_suggestion/route";
import * as projects_secrets_route from "@/app/api/projects/secrets/route";
import * as queue_route from "@/app/api/queue/route";
import * as repo_prs_route from "@/app/api/repo_prs/route";
import * as tasks_route from "@/app/api/tasks/route";
import * as tasks_code_check_route from "@/app/api/tasks/code_check/route";
import * as tasks_history_route from "@/app/api/tasks/history/route";
import * as today_route from "@/app/api/today/route";
import { get_recent_logs, log } from "./log_bus.ts";
import type { worker_handle } from "./worker.ts";

type route_handler = (request: Request) => Promise<Response> | Response;
type route_module = Partial<Record<"GET" | "POST" | "PATCH" | "PUT" | "DELETE", route_handler>>;

const ROUTES: Record<string, route_module> = {
  "/api/chat": chat_route,
  "/api/claude_status": claude_status_route,
  "/api/claude_usage": claude_usage_route,
  "/api/connections": connections_route,
  "/api/github_repos": github_repos_route,
  "/api/model": model_route,
  "/api/oauth_callback": oauth_callback_route,
  "/api/oauth_start": oauth_start_route,
  "/api/pick_folder": pick_folder_route,
  "/api/plane_projects": plane_projects_route,
  "/api/pr": pr_route,
  "/api/pr/merge": pr_merge_route,
  "/api/pr/preview": pr_preview_route,
  "/api/pr/report": pr_report_route,
  "/api/pr/report/export": pr_report_export_route,
  "/api/pr/report/slack": pr_report_slack_route,
  "/api/projects": projects_route,
  "/api/projects/build_suggestion": projects_build_suggestion_route,
  "/api/projects/secrets": projects_secrets_route,
  "/api/queue": queue_route,
  "/api/repo_prs": repo_prs_route,
  "/api/tasks": tasks_route,
  "/api/tasks/code_check": tasks_code_check_route,
  "/api/tasks/history": tasks_history_route,
  "/api/today": today_route,
};

const BUILD_VERSION = "0.1.0";
const STARTED_AT = Date.now();

function current_engine_hash(): string | null {
  try {
    const entry = process.argv[1];
    if (!entry || !existsSync(entry)) return null;
    return createHash("sha256").update(readFileSync(entry)).digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}
const ENGINE_HASH = current_engine_hash();

function cors_headers(request: IncomingMessage): Record<string, string> {
  const origin = request.headers.origin;
  return {
    "access-control-allow-origin": origin || "*",
    "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
    "access-control-allow-headers": "authorization, content-type, x-assistant-token",
    "access-control-max-age": "86400",
    vary: "Origin",
  };
}

async function read_raw_body(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === "GET" || req.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return chunks.length ? Buffer.concat(chunks) : undefined;
}

function to_web_request(req: IncomingMessage, body: Buffer | undefined): Request {
  const host = req.headers.host || "127.0.0.1";
  const url = `http://${host}${req.url || "/"}`;
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const item of value) headers.append(key, item);
    else headers.set(key, value);
  }
  return new Request(url, {
    method: req.method || "GET",
    headers,
    body: body ? new Uint8Array(body) : undefined,
  });
}

async function send_web_response(req: IncomingMessage, res: ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string | string[]> = { ...cors_headers(req) };
  response.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "transfer-encoding" || lower === "content-length") return;
    headers[key] = value;
  });
  res.writeHead(response.status, headers);
  if (!response.body) {
    res.end();
    return;
  }
  const readable = Readable.fromWeb(response.body as import("node:stream/web").ReadableStream);
  await new Promise<void>((resolve, reject) => {
    readable.on("error", reject);
    res.on("close", resolve);
    readable.pipe(res).on("finish", resolve);
  }).catch(() => undefined);
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

async function build_summary(worker: worker_handle) {
  const config = await ensure_build_config();
  const [ts, claude, pause, projects] = await Promise.all([
    get_tailscale_status().catch(() => ({ installed: false, running: false, self: null, devices: [], error: null })),
    read_claude_state().catch(() => null),
    read_pause().catch(() => null),
    list_projects().catch(() => []),
  ]);
  return {
    ok: true,
    app: "assistant_build",
    version: BUILD_VERSION,
    engine_hash: ENGINE_HASH,
    device_id: config.device_id,
    device_name: config.device_name,
    hostname: os.hostname(),
    os: process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : process.platform,
    port: config.port,
    tailscale_ip: ts.self?.ip ?? null,
    dns_name: ts.self?.dns_name ?? null,
    tailscale_running: ts.running,
    claude: claude ? { status: claude.status, account: claude.account, reason: claude.reason, fix: claude.fix } : null,
    claude_paused: Boolean(pause),
    workers: worker.get_workers(),
    projects_count: projects.length,
    uptime_s: Math.floor((Date.now() - STARTED_AT) / 1000),
  };
}

async function handle_build_route(req: IncomingMessage, request: Request, pathname: string, worker: worker_handle): Promise<Response | null> {
  const remote = req.socket.remoteAddress;

  // Tailscale-private discovery: tells any device on your tailnet that Assistant Build is running here.
  if (pathname === "/api/build/discover" && request.method === "GET") {
    if (!is_tailscale_or_loopback(remote) && !verify_build_token(request)) {
      return json({ error: "Discovery is only available over Tailscale or localhost." }, 403);
    }
    return json(await build_summary(worker));
  }

  // One-time auto-setup over Tailscale: grants this Build node's API token to another device on your own tailnet
  // and automatically checks/connects Claude on this device.
  if (pathname === "/api/build/auto_pair" && request.method === "POST") {
    if (!is_tailscale_or_loopback(remote)) {
      return json({ error: "Auto-pairing is only allowed over Tailscale or localhost." }, 403);
    }
    const config = await ensure_build_config();
    await check_claude().catch(() => undefined);
    const summary = await build_summary(worker);
    await log(`Auto-paired web client from ${remote || "unknown"} (Claude: ${summary.claude?.status ?? "unknown"})`);
    return json({
      ...summary,
      token: config.token,
      url: summary.tailscale_ip ? `http://${summary.tailscale_ip}:${config.port}` : `http://127.0.0.1:${config.port}`,
    });
  }

  // Upserts a project record onto this Build device so per-project settings, Plane automation, and Claude runs stay synced.
  if (pathname === "/api/build/sync_project" && request.method === "POST") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    const incoming = (await request.json().catch(() => null)) as Partial<project> | null;
    if (!incoming?.id || !incoming?.name) return json({ error: "Project id and name are required." }, 400);
    const all = await list_projects();
    const index = all.findIndex((p) => p.id === incoming.id);
    const synced: project =
      index >= 0
        ? {
            ...all[index],
            ...incoming,
            // Preserve device-local OAuth connections if incoming didn't overwrite them.
            plane: incoming.plane ?? all[index].plane,
            slack: incoming.slack ?? all[index].slack,
            github: incoming.github !== undefined ? incoming.github : all[index].github,
          }
        : {
            id: incoming.id,
            name: incoming.name,
            description: incoming.description ?? "",
            folder_path: incoming.folder_path ?? "",
            created_at: incoming.created_at ?? new Date().toISOString(),
            setup_done: incoming.setup_done ?? true,
            logo: incoming.logo ?? null,
            slack: incoming.slack ?? null,
            plane: incoming.plane ?? null,
            github: incoming.github ?? null,
            build: incoming.build ?? null,
            tests: incoming.tests ?? null,
            auto_pr: incoming.auto_pr ?? null,
          };
    const next = index >= 0 ? all.map((p, i) => (i === index ? synced : p)) : [...all, synced];
    await write_json("projects.json", next);
    void read_task_cache(synced.id).catch(() => undefined);
    await log(`Synced project "${synced.name}" (${synced.id}) to this Build node.`);
    return json(synced);
  }

  // Syncs Plane credentials into this Build node's .env.local & runtime env so Plane polling works on remote devices.
  if (pathname === "/api/build/sync_env" && request.method === "POST") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const allowed = ["PLANE_API_KEY", "PLANE_WORKSPACE_SLUG"] as const;
    const updates: Record<string, string> = {};
    for (const key of allowed) {
      if (typeof body?.[key] === "string" && body[key].trim()) updates[key] = (body[key] as string).trim();
    }
    if (Object.keys(updates).length) {
      const dir = get_data_dir();
      mkdirSync(dir, { recursive: true });
      const file = path.join(dir, ".env.local");
      const lines = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/) : [];
      const out: string[] = [];
      const handled = new Set<string>();
      for (const line of lines) {
        const m = /^\s*([A-Z0-9_]+)\s*=/.exec(line);
        if (m && Object.prototype.hasOwnProperty.call(updates, m[1])) {
          handled.add(m[1]);
          out.push(`${m[1]}=${updates[m[1]]}`);
          process.env[m[1]] = updates[m[1]];
        } else if (line.trim()) {
          out.push(line);
        }
      }
      for (const [k, v] of Object.entries(updates)) {
        if (!handled.has(k)) {
          out.push(`${k}=${v}`);
          process.env[k] = v;
        }
      }
      writeFileSync(file, out.join("\n") + "\n", "utf8");
      await log(`Synced Plane credentials (${Object.keys(updates).join(", ")}) to this Build node.`);
    }
    return json({ ok: true });
  }

  if (pathname === "/api/build/verify" && request.method === "GET") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    return json(await build_summary(worker));
  }

  if (pathname === "/api/build/logs" && request.method === "GET") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    return json({ logs: get_recent_logs() });
  }

  if (pathname === "/api/build/sync_plane" && request.method === "POST") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    await worker.trigger_plane_sync();
    return json({ ok: true });
  }

  // Zero-password self-update: replaces the running engine.mjs and exits so launchd/Electron restarts on the new build.
  if (pathname === "/api/build/update_engine" && request.method === "POST") {
    if (!verify_build_token(request)) return json({ error: "Invalid or missing Build token." }, 401);
    const entry = process.argv[1];
    if (!entry || !entry.endsWith("engine.mjs")) {
      return json({ error: "Self-update is only supported for bundled engine.mjs nodes." }, 400);
    }
    const bytes = Buffer.from(await request.arrayBuffer());
    if (bytes.length < 10_000) return json({ error: "Engine bundle payload is too small." }, 400);
    const tmp = `${entry}.next`;
    writeFileSync(tmp, bytes);
    renameSync(tmp, entry);
    await log(`Updated engine.mjs (${bytes.length} bytes); restarting...`);
    setTimeout(() => process.exit(0), 250).unref();
    return json({ ok: true, restarting: true });
  }

  return null;
}

export type api_server_handle = {
  port: number;
  close: () => Promise<void>;
};

export async function start_api_server(worker: worker_handle): Promise<api_server_handle> {
  const config = await ensure_build_config();
  const port = config.port;

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "OPTIONS") {
        res.writeHead(204, cors_headers(req));
        res.end();
        return;
      }

      const raw_url = req.url || "/";
      const pathname = new URL(raw_url, "http://127.0.0.1").pathname;
      const body = await read_raw_body(req);
      const request = to_web_request(req, body);

      // Build management / Tailscale discovery endpoints
      if (pathname.startsWith("/api/build/")) {
        const build_res = await handle_build_route(req, request, pathname, worker);
        if (build_res) {
          await send_web_response(req, res, build_res);
          return;
        }
      }

      // Mobile API routes (/api/mobile/:action)
      const mobile_match = /^\/api\/mobile\/([^/]+)$/.exec(pathname);
      if (mobile_match) {
        const method = (req.method || "GET").toUpperCase();
        const handler = method === "POST" ? mobile_route.POST : method === "GET" ? mobile_route.GET : null;
        if (!handler) {
          await send_web_response(req, res, json({ error: "method not allowed" }, 405));
          return;
        }
        const response = await handler(request, { params: Promise.resolve({ action: decodeURIComponent(mobile_match[1]) }) });
        await send_web_response(req, res, response);
        return;
      }

      // Standard Assistant API routes
      const mod = ROUTES[pathname];
      if (!mod) {
        await send_web_response(req, res, json({ error: `not found: ${pathname}` }, 404));
        return;
      }
      const method = (req.method || "GET").toUpperCase() as keyof route_module;
      const handler = mod[method];
      if (!handler) {
        await send_web_response(req, res, json({ error: `method ${method} not allowed` }, 405));
        return;
      }

      const response = await handler(request);
      await send_web_response(req, res, response);
    } catch (error) {
      await log(`API error on ${req.method} ${req.url}: ${(error as Error).message}`);
      await send_web_response(req, res, json({ error: (error as Error).message || "internal error" }, 500));
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "0.0.0.0", () => resolve());
  });

  await log(`Assistant Build API listening on http://0.0.0.0:${port}`);

  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

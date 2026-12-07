import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { get_project } from "@/features/projects/project_store";
import { build_port_from_env, decode_pairing_key } from "@/shared/build_auth";
import { forget_device, read_devices_state, save_paired_device, set_active_device, type paired_device } from "@/shared/device_store";
import { deploy_remote_build, find_engine_bundle, start_local_build, suggest_ssh_username } from "@/shared/remote_setup";
import { handle_route, http_error, read_body, require_text } from "@/shared/route_helpers";
import { get_tailscale_status } from "@/shared/tailscale";

export const dynamic = "force-dynamic";

const PROBE_TIMEOUT_MS = 2_500;
const PAIR_TIMEOUT_MS = 6_000;

function local_engine_hash(): string | null {
  try {
    const file = find_engine_bundle();
    if (!file) return null;
    return createHash("sha256").update(readFileSync(file)).digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}

type discover_reply = {
  ok?: boolean;
  app?: string;
  version?: string;
  engine_hash?: string | null;
  device_id?: string;
  device_name?: string;
  hostname?: string;
  os?: string;
  port?: number;
  tailscale_ip?: string | null;
  dns_name?: string | null;
  claude?: { status: "ok" | "down"; account: string | null; reason: string | null; fix: string | null } | null;
  claude_paused?: boolean;
  workers?: { heavy: number; light: number; active_jobs: number } | null;
  projects_count?: number;
};

type auto_pair_reply = discover_reply & { token?: string; url?: string };

export type device_view = {
  id: string;
  hostname: string;
  device_name: string;
  dns_name: string;
  ip: string;
  os: string;
  online: boolean;
  is_self: boolean;
  paired: boolean;
  active: boolean;
  build_online: boolean;
  update_available: boolean;
  build_url: string;
  claude: discover_reply["claude"];
  claude_paused: boolean;
  workers: discover_reply["workers"];
  projects_count: number | null;
  paired_at: string | null;
};

async function probe_build(url: string): Promise<discover_reply | null> {
  try {
    const res = await fetch(`${url}/api/build/discover`, {
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as discover_reply;
    return data?.app === "assistant_build" ? data : null;
  } catch {
    return null;
  }
}

async function verify_with_token(url: string, token: string): Promise<discover_reply | null> {
  try {
    const res = await fetch(`${url}/api/build/verify`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as discover_reply;
    return data?.app === "assistant_build" ? data : null;
  } catch {
    return null;
  }
}

async function auto_pair(url: string): Promise<auto_pair_reply> {
  let res: Response;
  try {
    res = await fetch(`${url}/api/build/auto_pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(PAIR_TIMEOUT_MS),
    });
  } catch {
    throw new http_error(`Could not reach Assistant Build at ${url}. Start the Assistant Build app on that device first.`, 502);
  }
  const data = (await res.json().catch(() => ({}))) as auto_pair_reply & { error?: string };
  if (!res.ok || !data.token) {
    throw new http_error(data.error || `Auto-setup failed (${res.status}). Make sure both devices are on the same Tailscale network.`, res.status >= 400 ? res.status : 502);
  }
  return data;
}

async function sync_project_to_device(url: string, token: string, project_id: string | null): Promise<void> {
  if (process.env.PLANE_API_KEY || process.env.PLANE_WORKSPACE_SLUG) {
    await fetch(`${url}/api/build/sync_env`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        PLANE_API_KEY: process.env.PLANE_API_KEY ?? "",
        PLANE_WORKSPACE_SLUG: process.env.PLANE_WORKSPACE_SLUG ?? "",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(4_000),
    }).catch(() => undefined);
  }
  if (!project_id) return;
  try {
    const item = await get_project(project_id);
    await fetch(`${url}/api/build/sync_project`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(item),
      cache: "no-store",
      signal: AbortSignal.timeout(5_000),
    });
  } catch {
    // non-fatal: local project still stays usable
  }
}

const public_paired = (device: paired_device) => ({
  id: device.id,
  name: device.name,
  os: device.os,
  url: device.url,
  tailscale_ip: device.tailscale_ip,
  dns_name: device.dns_name,
  paired_at: device.paired_at,
  is_self: Boolean(device.is_self),
});

export const GET = (request: Request) =>
  handle_route(request, async () => {
    const port = build_port_from_env();
    const expected_hash = local_engine_hash();
    const project_id = new URL(request.url).searchParams.get("project_id") || null;
    const [ts, state] = await Promise.all([get_tailscale_status(), read_devices_state()]);
    const current_active_id = project_id ? (state.project_devices[project_id] ?? null) : state.active_id;
    const seen_ids = new Set<string>();

    const probed_ts = await Promise.all(
      ts.devices.map(async (peer): Promise<device_view> => {
        seen_ids.add(peer.id);
        const paired = state.paired[peer.id] ?? Object.values(state.paired).find((item) => item.tailscale_ip === peer.ip);
        const id = paired?.id ?? peer.id;
        seen_ids.add(id);
        const build_url = paired?.url ?? (peer.is_self ? `http://127.0.0.1:${port}` : `http://${peer.ip}:${port}`);
        const probe = peer.online ? await probe_build(build_url) : null;
        return {
          id,
          hostname: peer.hostname,
          device_name: probe?.device_name || paired?.name || peer.hostname,
          dns_name: peer.dns_name,
          ip: peer.ip,
          os: probe?.os || peer.os,
          online: peer.online,
          is_self: peer.is_self,
          paired: Boolean(paired),
          active: current_active_id === id,
          build_online: Boolean(probe),
          update_available: Boolean(probe && expected_hash && probe.engine_hash !== expected_hash),
          build_url,
          claude: probe?.claude ?? null,
          claude_paused: Boolean(probe?.claude_paused),
          workers: probe?.workers ?? null,
          projects_count: typeof probe?.projects_count === "number" ? probe.projects_count : null,
          paired_at: paired?.paired_at ?? null,
        };
      }),
    );

    const extra_paired = await Promise.all(
      Object.values(state.paired)
        .filter((item) => !seen_ids.has(item.id) && !probed_ts.some((d) => d.ip && d.ip === item.tailscale_ip))
        .map(async (item): Promise<device_view> => {
          const probe = await verify_with_token(item.url, item.token);
          return {
            id: item.id,
            hostname: item.name,
            device_name: probe?.device_name || item.name,
            dns_name: item.dns_name,
            ip: item.tailscale_ip,
            os: probe?.os || item.os,
            online: Boolean(probe),
            is_self: Boolean(item.is_self),
            paired: true,
            active: current_active_id === item.id,
            build_online: Boolean(probe),
            update_available: Boolean(probe && expected_hash && probe.engine_hash !== expected_hash),
            build_url: item.url,
            claude: probe?.claude ?? null,
            claude_paused: Boolean(probe?.claude_paused),
            workers: probe?.workers ?? null,
            projects_count: typeof probe?.projects_count === "number" ? probe.projects_count : null,
            paired_at: item.paired_at,
          };
        }),
    );

    const all = [...probed_ts, ...extra_paired];
    if (!all.some((d) => d.is_self)) {
      const local_url = `http://127.0.0.1:${port}`;
      const probe = await probe_build(local_url);
      if (probe) {
        const local_id = probe.device_id || "local_self";
        const paired = state.paired[local_id];
        all.unshift({
          id: local_id,
          hostname: probe.hostname || "This computer",
          device_name: probe.device_name || probe.hostname || "This computer",
          dns_name: probe.dns_name || "",
          ip: probe.tailscale_ip || "127.0.0.1",
          os: probe.os || process.platform,
          online: true,
          is_self: true,
          paired: Boolean(paired),
          active: current_active_id === local_id,
          build_online: true,
          update_available: Boolean(expected_hash && probe.engine_hash !== expected_hash),
          build_url: local_url,
          claude: probe.claude ?? null,
          claude_paused: Boolean(probe.claude_paused),
          workers: probe.workers ?? null,
          projects_count: typeof probe.projects_count === "number" ? probe.projects_count : null,
          paired_at: paired?.paired_at ?? null,
        });
      }
    }

    const project_devices: Record<string, ReturnType<typeof public_paired>> = {};
    for (const [pid, did] of Object.entries(state.project_devices)) {
      const found = state.paired[did];
      if (found) project_devices[pid] = public_paired(found);
    }

    const active_paired = current_active_id ? state.paired[current_active_id] ?? null : null;
    return {
      tailscale: { installed: ts.installed, running: ts.running, error: ts.error },
      active_id: current_active_id,
      active_device: active_paired ? public_paired(active_paired) : null,
      project_devices,
      devices: all,
    };
  });

export const POST = (request: Request) =>
  handle_route(request, async () => {
    const body = await read_body<Record<string, unknown>>(request);
    const action = require_text(body.action, "action", 40);
    const project_id = typeof body.project_id === "string" && body.project_id.trim() ? body.project_id.trim() : null;
    const port = build_port_from_env();

    if (action === "select") {
      const id = require_text(body.id, "id", 200);
      const ip = typeof body.ip === "string" ? body.ip.trim() : "";
      const dns_name = typeof body.dns_name === "string" ? body.dns_name.trim() : "";
      const hostname = typeof body.hostname === "string" ? body.hostname.trim() : "";
      const os_name = typeof body.os === "string" ? body.os.trim() : "unknown";
      const is_self = body.is_self === true;
      const ssh_username = typeof body.ssh_username === "string" ? body.ssh_username.trim() : "";
      const ssh_password = typeof body.ssh_password === "string" ? body.ssh_password : "";
      const explicit_url = typeof body.build_url === "string" && /^https?:\/\//.test(body.build_url) ? body.build_url.replace(/\/+$/, "") : "";

      const state = await read_devices_state();
      const existing = state.paired[id];
      const target_url = explicit_url || existing?.url || (is_self ? `http://127.0.0.1:${port}` : ip ? `http://${ip}:${port}` : "");
      if (!target_url) throw new http_error("Device address is missing.", 400);

      // If Build is not yet reachable on target_url, bootstrap it automatically from Web!
      const already_up = Boolean(await probe_build(target_url));
      if (!already_up) {
        if (is_self) {
          const started = await start_local_build(port);
          if (!started) throw new http_error("Could not start Assistant Build on this device.", 502);
        } else {
          const remote_host = ip || dns_name;
          const deployed = await deploy_remote_build({
            host: remote_host,
            os_name,
            port,
            username: ssh_username || suggest_ssh_username(hostname),
            password: ssh_password || undefined,
          });
          if (!deployed.ok) {
            if (deployed.needs_credentials) {
              return {
                ok: false,
                needs_remote_setup: true,
                suggested_user: ssh_username || suggest_ssh_username(hostname),
                message: deployed.reason,
              };
            }
            throw new http_error(deployed.reason, 502);
          }
        }
      }

      if (existing) {
        const verified = await verify_with_token(target_url, existing.token);
        if (verified) {
          await set_active_device(existing.id, project_id);
          await sync_project_to_device(target_url, existing.token, project_id);
          return { ok: true, newly_paired: false, device: public_paired(existing) };
        }
      }

      const paired_reply = await auto_pair(target_url);
      const saved: paired_device = {
        id,
        name: paired_reply.device_name || hostname || paired_reply.hostname || "Assistant Build",
        os: paired_reply.os || os_name,
        url: target_url,
        tailscale_ip: ip || paired_reply.tailscale_ip || "",
        dns_name: dns_name || paired_reply.dns_name || "",
        token: paired_reply.token as string,
        paired_at: new Date().toISOString(),
        is_self,
      };
      await save_paired_device(saved, { activate: !project_id, project_id });
      await sync_project_to_device(target_url, saved.token, project_id);
      return { ok: true, newly_paired: true, device: public_paired(saved) };
    }

    if (action === "pair_key") {
      const raw = require_text(body.pairing_key, "pairing_key", 2000);
      const decoded = decode_pairing_key(raw);
      let active_url = decoded.url;
      let verified = await verify_with_token(decoded.url, decoded.token);
      if (!verified && decoded.fallback_url) {
        verified = await verify_with_token(decoded.fallback_url, decoded.token);
        if (verified) active_url = decoded.fallback_url;
      }
      if (!verified) {
        throw new http_error(`Could not connect to Assistant Build at ${decoded.url}. Make sure Tailscale and Assistant Build are running.`, 502);
      }
      const saved: paired_device = {
        id: decoded.device_id,
        name: verified.device_name || decoded.name,
        os: verified.os || decoded.os || "unknown",
        url: active_url,
        tailscale_ip: verified.tailscale_ip || "",
        dns_name: verified.dns_name || "",
        token: decoded.token,
        paired_at: new Date().toISOString(),
      };
      await save_paired_device(saved, { activate: !project_id, project_id });
      return { ok: true, newly_paired: true, device: public_paired(saved) };
    }

    if (action === "update") {
      const id = require_text(body.id, "id", 200);
      const ip = typeof body.ip === "string" ? body.ip.trim() : "";
      const dns_name = typeof body.dns_name === "string" ? body.dns_name.trim() : "";
      const hostname = typeof body.hostname === "string" ? body.hostname.trim() : "";
      const os_name = typeof body.os === "string" ? body.os.trim() : "unknown";
      const is_self = body.is_self === true;
      const ssh_username = typeof body.ssh_username === "string" ? body.ssh_username.trim() : "";
      const ssh_password = typeof body.ssh_password === "string" ? body.ssh_password : "";

      const bundle = find_engine_bundle();
      if (!bundle) throw new http_error("Engine bundle not found on this machine. Run npm run build:engine in assistant_build.", 500);

      const state = await read_devices_state();
      const existing = state.paired[id];
      const target_url = existing?.url || (is_self ? `http://127.0.0.1:${port}` : ip ? `http://${ip}:${port}` : "");
      if (!target_url) throw new http_error("Device address is missing.", 400);

      // 1. Try zero-password self-update endpoint first if paired.
      let updated_in_place = false;
      if (existing) {
        try {
          const res = await fetch(`${target_url}/api/build/update_engine`, {
            method: "POST",
            headers: { authorization: `Bearer ${existing.token}`, "content-type": "application/octet-stream" },
            body: new Uint8Array(readFileSync(bundle)),
            cache: "no-store",
            signal: AbortSignal.timeout(15_000),
          });
          if (res.ok) updated_in_place = true;
        } catch {
          // fall through to SSH deploy
        }
      }

      if (updated_in_place) {
        // Wait for the node to restart on the new engine.
        for (let i = 0; i < 15; i++) {
          await new Promise((r) => setTimeout(r, 700));
          const probe = await probe_build(target_url);
          if (probe) break;
        }
      } else if (is_self) {
        throw new http_error("Restart Assistant Build on this PC to load the latest engine.", 400);
      } else {
        const deployed = await deploy_remote_build({
          host: ip || dns_name,
          os_name,
          port,
          username: ssh_username || suggest_ssh_username(hostname),
          password: ssh_password || undefined,
        });
        if (!deployed.ok) {
          if (deployed.needs_credentials) {
            return {
              ok: false,
              needs_remote_setup: true,
              suggested_user: ssh_username || suggest_ssh_username(hostname),
              message: "Enter this computer's login once to push the latest Build update (future updates will be 1-click).",
            };
          }
          throw new http_error(deployed.reason, 502);
        }
      }

      if (existing) await sync_project_to_device(target_url, existing.token, project_id);
      return { ok: true, updated: true };
    }

    if (action === "disconnect") {
      await set_active_device(null, project_id);
      return { ok: true };
    }

    if (action === "forget") {
      const id = require_text(body.id, "id", 200);
      await forget_device(id);
      return { ok: true };
    }

    throw new http_error("unknown action", 400);
  });

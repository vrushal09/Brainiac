"use client";

import { usePathname } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { set_api_device_context } from "@/shared/api_client";

export type device_claude_info = {
  status: "ok" | "down";
  account: string | null;
  reason: string | null;
  fix: string | null;
};

export type device_entry = {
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
  update_available?: boolean;
  build_url: string;
  claude: device_claude_info | null;
  claude_paused: boolean;
  workers: { heavy: number; light: number; active_jobs: number } | null;
  projects_count: number | null;
  paired_at: string | null;
};

export type active_device_summary = {
  id: string;
  name: string;
  os: string;
  url: string;
  tailscale_ip: string;
  dns_name: string;
  paired_at: string;
  is_self: boolean;
};

export type tailscale_state = {
  installed: boolean;
  running: boolean;
  error: string | null;
};

type devices_api_reply = {
  tailscale: tailscale_state;
  active_id: string | null;
  active_device: active_device_summary | null;
  project_devices: Record<string, active_device_summary>;
  devices: device_entry[];
};

export type select_device_result =
  | { ok: true }
  | { ok: false; needs_remote_setup?: boolean; suggested_user?: string; message?: string };

type devices_context_value = {
  devices: device_entry[];
  active_device: active_device_summary | null;
  project_devices: Record<string, active_device_summary>;
  device_for: (project_id: string | null | undefined) => active_device_summary | null;
  tailscale: tailscale_state;
  loaded: boolean;
  refreshing: boolean;
  switching_id: string | null;
  error: string;
  notice: string;
  device_epoch: number;
  refresh: (project_id?: string | null) => Promise<void>;
  select_device: (
    device: device_entry,
    project_id?: string | null,
    credentials?: { ssh_username?: string; ssh_password?: string },
  ) => Promise<select_device_result>;
  update_device: (
    device: device_entry,
    project_id?: string | null,
    credentials?: { ssh_username?: string; ssh_password?: string },
  ) => Promise<select_device_result>;
  pair_with_key: (pairing_key: string, project_id?: string | null) => Promise<void>;
  disconnect: (project_id?: string | null) => Promise<void>;
  forget: (id: string) => Promise<void>;
  clear_feedback: () => void;
};

const PROJECT_PATH = /^\/projects\/([^/]+)/;
const Devices_context = createContext<devices_context_value | null>(null);

function project_id_of(pathname: string): string | null {
  const id = PROJECT_PATH.exec(pathname)?.[1] ?? null;
  return id === "new" ? null : id;
}

async function local_devices_api<T>(method = "GET", body?: object, project_id?: string | null): Promise<T> {
  const qs = method === "GET" && project_id ? `?project_id=${encodeURIComponent(project_id)}` : "";
  const res = await fetch(`/api/devices${qs}`, {
    method,
    cache: "no-store",
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`);
  return data as T;
}

export function Devices_provider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const route_project_id = project_id_of(pathname);

  const [devices, set_devices] = useState<device_entry[]>([]);
  const [active_device, set_active_device] = useState<active_device_summary | null>(null);
  const [project_devices, set_project_devices] = useState<Record<string, active_device_summary>>({});
  const [tailscale, set_tailscale] = useState<tailscale_state>({ installed: false, running: false, error: null });
  const [loaded, set_loaded] = useState(false);
  const [refreshing, set_refreshing] = useState(false);
  const [switching_id, set_switching_id] = useState<string | null>(null);
  const [error, set_error] = useState("");
  const [notice, set_notice] = useState("");
  const [device_epoch, set_device_epoch] = useState(0);

  const bound_signature = useMemo(
    () =>
      Object.entries(project_devices)
        .map(([pid, dev]) => `${pid}:${dev.id}`)
        .sort()
        .join("|"),
    [project_devices],
  );

  // Sync API routing whenever the user enters a different project or binds/unbinds a device.
  useEffect(() => {
    set_api_device_context(route_project_id, Object.keys(project_devices));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route_project_id, bound_signature]);

  const load = useCallback(async (project_id: string | null = null, quiet = false) => {
    if (!quiet) set_refreshing(true);
    try {
      const data = await local_devices_api<devices_api_reply>("GET", undefined, project_id);
      const map = data.project_devices ?? {};
      set_api_device_context(project_id ?? route_project_id, Object.keys(map));
      set_devices(data.devices ?? []);
      set_active_device(data.active_device ?? null);
      set_project_devices((prev) => {
        const prev_sig = Object.entries(prev).map(([k, v]) => `${k}:${v.id}`).sort().join("|");
        const next_sig = Object.entries(map).map(([k, v]) => `${k}:${v.id}`).sort().join("|");
        return prev_sig === next_sig ? prev : map;
      });
      set_tailscale(data.tailscale ?? { installed: false, running: false, error: null });
      if (!quiet) set_error("");
    } catch (failure) {
      if (!quiet) set_error((failure as Error).message);
    } finally {
      set_loaded(true);
      set_refreshing(false);
    }
  }, [route_project_id]);

  useEffect(() => {
    void load(route_project_id, true);
  }, [load, route_project_id]);

  const select_device = useCallback(
    async (
      device: device_entry,
      project_id: string | null = route_project_id,
      credentials?: { ssh_username?: string; ssh_password?: string },
    ): Promise<select_device_result> => {
      set_switching_id(device.id);
      set_error("");
      set_notice("");
      try {
        const res = await local_devices_api<{
          ok: boolean;
          newly_paired?: boolean;
          device?: active_device_summary;
          needs_remote_setup?: boolean;
          suggested_user?: string;
          message?: string;
        }>("POST", {
          action: "select",
          project_id,
          id: device.id,
          ip: device.ip,
          dns_name: device.dns_name,
          hostname: device.hostname,
          os: device.os,
          is_self: device.is_self,
          build_url: device.build_url,
          ssh_username: credentials?.ssh_username,
          ssh_password: credentials?.ssh_password,
        });
        if (!res.ok && res.needs_remote_setup) {
          return {
            ok: false,
            needs_remote_setup: true,
            suggested_user: res.suggested_user,
            message: res.message,
          };
        }
        if (res.device) {
          if (project_id) {
            set_project_devices((prev) => {
              const next = { ...prev, [project_id]: res.device as active_device_summary };
              set_api_device_context(project_id, Object.keys(next));
              return next;
            });
          } else {
            set_active_device(res.device);
          }
          set_device_epoch((n) => n + 1);
          set_notice(
            res.newly_paired
              ? `One-time setup complete. Connected to ${res.device.name} — this project now uses its Build & Claude.`
              : `Connected to ${res.device.name} — this project now uses its Build & Claude.`,
          );
        }
        await load(project_id, true);
        return { ok: true };
      } catch (failure) {
        const msg = (failure as Error).message;
        set_error(msg);
        return { ok: false, message: msg };
      } finally {
        set_switching_id(null);
      }
    },
    [load, route_project_id],
  );

  const update_device = useCallback(
    async (
      device: device_entry,
      project_id: string | null = route_project_id,
      credentials?: { ssh_username?: string; ssh_password?: string },
    ): Promise<select_device_result> => {
      set_switching_id(device.id);
      set_error("");
      set_notice("");
      try {
        const res = await local_devices_api<{
          ok: boolean;
          needs_remote_setup?: boolean;
          suggested_user?: string;
          message?: string;
        }>("POST", {
          action: "update",
          project_id,
          id: device.id,
          ip: device.ip,
          dns_name: device.dns_name,
          hostname: device.hostname,
          os: device.os,
          is_self: device.is_self,
          ssh_username: credentials?.ssh_username,
          ssh_password: credentials?.ssh_password,
        });
        if (!res.ok && res.needs_remote_setup) {
          return {
            ok: false,
            needs_remote_setup: true,
            suggested_user: res.suggested_user,
            message: res.message,
          };
        }
        set_device_epoch((n) => n + 1);
        set_notice(`Updated Assistant Build on ${device.device_name} to the latest version.`);
        await load(project_id, true);
        return { ok: true };
      } catch (failure) {
        const msg = (failure as Error).message;
        set_error(msg);
        return { ok: false, message: msg };
      } finally {
        set_switching_id(null);
      }
    },
    [load, route_project_id],
  );

  const pair_with_key = useCallback(
    async (pairing_key: string, project_id: string | null = route_project_id) => {
      set_switching_id("__pair_key__");
      set_error("");
      set_notice("");
      try {
        const res = await local_devices_api<{ ok: boolean; device: active_device_summary }>("POST", {
          action: "pair_key",
          project_id,
          pairing_key,
        });
        if (project_id) {
          set_project_devices((prev) => {
            const next = { ...prev, [project_id]: res.device };
            set_api_device_context(project_id, Object.keys(next));
            return next;
          });
        } else {
          set_active_device(res.device);
        }
        set_device_epoch((n) => n + 1);
        set_notice(`Connected to ${res.device.name}. Now using its Build engine and Claude.`);
        await load(project_id, true);
      } catch (failure) {
        set_error((failure as Error).message);
        throw failure;
      } finally {
        set_switching_id(null);
      }
    },
    [load, route_project_id],
  );

  const disconnect = useCallback(
    async (project_id: string | null = route_project_id) => {
      set_error("");
      set_notice("");
      await local_devices_api("POST", { action: "disconnect", project_id });
      if (project_id) {
        set_project_devices((prev) => {
          const next = { ...prev };
          delete next[project_id];
          set_api_device_context(project_id, Object.keys(next));
          return next;
        });
      } else {
        set_active_device(null);
      }
      set_device_epoch((n) => n + 1);
      set_notice("Disconnected from Build device. This project is now using local mode.");
      await load(project_id, true);
    },
    [load, route_project_id],
  );

  const forget = useCallback(
    async (id: string) => {
      set_error("");
      set_notice("");
      await local_devices_api("POST", { action: "forget", id });
      set_device_epoch((n) => n + 1);
      await load(route_project_id, true);
    },
    [load, route_project_id],
  );

  const device_for = useCallback(
    (project_id: string | null | undefined) => (project_id ? project_devices[project_id] ?? null : active_device),
    [project_devices, active_device],
  );

  const clear_feedback = useCallback(() => {
    set_error("");
    set_notice("");
  }, []);

  const value = useMemo(
    () => ({
      devices,
      active_device: device_for(route_project_id),
      project_devices,
      device_for,
      tailscale,
      loaded,
      refreshing,
      switching_id,
      error,
      notice,
      device_epoch,
      refresh: (pid?: string | null) => load(pid ?? route_project_id, false),
      select_device,
      update_device,
      pair_with_key,
      disconnect,
      forget,
      clear_feedback,
    }),
    [devices, device_for, route_project_id, project_devices, tailscale, loaded, refreshing, switching_id, error, notice, device_epoch, load, select_device, update_device, pair_with_key, disconnect, forget, clear_feedback],
  );

  if (!loaded) return <div className="bare" aria-busy="true" />;
  return <Devices_context.Provider value={value}>{children}</Devices_context.Provider>;
}

export function use_devices(): devices_context_value {
  const ctx = useContext(Devices_context);
  if (!ctx) throw new Error("use_devices needs Devices_provider");
  return ctx;
}

import { read_json, update_json } from "./data_store";

const DEVICES_FILE = "web_devices.json";

export type paired_device = {
  id: string;
  name: string;
  os: string;
  url: string;
  tailscale_ip: string;
  dns_name: string;
  token: string;
  paired_at: string;
  is_self?: boolean;
};

export type web_devices_state = {
  active_id: string | null;
  paired: Record<string, paired_device>;
  project_devices?: Record<string, string>; // project_id -> paired device id
};

const EMPTY: web_devices_state = { active_id: null, paired: {}, project_devices: {} };

export async function read_devices_state(): Promise<Required<web_devices_state>> {
  const raw = await read_json<web_devices_state>(DEVICES_FILE, EMPTY);
  return {
    active_id: raw.active_id ?? null,
    paired: raw.paired ?? {},
    project_devices: raw.project_devices ?? {},
  };
}

export async function get_active_device(project_id?: string | null): Promise<paired_device | null> {
  const state = await read_devices_state();
  if (project_id) {
    const bound_id = state.project_devices[project_id];
    if (bound_id && state.paired[bound_id]) return state.paired[bound_id];
    return null;
  }
  if (!state.active_id) return null;
  return state.paired[state.active_id] ?? null;
}

export async function save_paired_device(device: paired_device, options: { activate?: boolean; project_id?: string | null } = {}): Promise<Required<web_devices_state>> {
  const result = await update_json<web_devices_state>(DEVICES_FILE, EMPTY, (raw) => {
    const project_devices = { ...(raw.project_devices ?? {}) };
    if (options.project_id) project_devices[options.project_id] = device.id;
    return {
      active_id: options.activate && !options.project_id ? device.id : raw.active_id ?? null,
      paired: { ...(raw.paired ?? {}), [device.id]: device },
      project_devices,
    };
  });
  return {
    active_id: result.active_id ?? null,
    paired: result.paired ?? {},
    project_devices: result.project_devices ?? {},
  };
}

export async function set_active_device(id: string | null, project_id?: string | null): Promise<Required<web_devices_state>> {
  const result = await update_json<web_devices_state>(DEVICES_FILE, EMPTY, (raw) => {
    const paired = raw.paired ?? {};
    const project_devices = { ...(raw.project_devices ?? {}) };
    if (project_id) {
      if (id && paired[id]) project_devices[project_id] = id;
      else delete project_devices[project_id];
      return { active_id: raw.active_id ?? null, paired, project_devices };
    }
    return {
      active_id: id && paired[id] ? id : null,
      paired,
      project_devices,
    };
  });
  return {
    active_id: result.active_id ?? null,
    paired: result.paired ?? {},
    project_devices: result.project_devices ?? {},
  };
}

export async function forget_device(id: string): Promise<Required<web_devices_state>> {
  const result = await update_json<web_devices_state>(DEVICES_FILE, EMPTY, (raw) => {
    const paired = { ...(raw.paired ?? {}) };
    delete paired[id];
    const project_devices: Record<string, string> = {};
    for (const [pid, did] of Object.entries(raw.project_devices ?? {})) {
      if (did !== id) project_devices[pid] = did;
    }
    return {
      active_id: raw.active_id === id ? null : raw.active_id ?? null,
      paired,
      project_devices,
    };
  });
  return {
    active_id: result.active_id ?? null,
    paired: result.paired ?? {},
    project_devices: result.project_devices ?? {},
  };
}

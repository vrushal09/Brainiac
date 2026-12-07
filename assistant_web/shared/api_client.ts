let active_project_id: string | null = null;
let bound_project_ids = new Set<string>();

export function set_api_device_context(project_id: string | null, project_ids_with_device: string[]): void {
  active_project_id = project_id;
  bound_project_ids = new Set(project_ids_with_device);
}

function target_project_for(url: string): string | null {
  try {
    const parsed = new URL(url, "http://localhost");
    const explicit = parsed.searchParams.get("project_id");
    if (explicit) return explicit;
  } catch {
    // ignore
  }
  return active_project_id;
}

// Routes API requests through /api/build_proxy/... when the active project has a connected Assistant Build device.
// /api/projects (list/create/delete), /api/plane_projects, /api/app_shortcut, and /api/devices stay local to the Web app.
export function api_href(url: string): string {
  if (!url.startsWith("/api/")) return url;
  if (
    url.startsWith("/api/devices") ||
    url.startsWith("/api/build_proxy/") ||
    url.startsWith("/api/plane_projects") ||
    url.startsWith("/api/app_shortcut")
  ) {
    return url;
  }
  if (url === "/api/projects" || url.startsWith("/api/projects?")) return url;
  const pid = target_project_for(url);
  if (!pid || !bound_project_ids.has(pid)) return url;
  return `/api/build_proxy/${url.slice(5)}`;
}

export async function call_api<T>(url: string, method = "GET", body?: object): Promise<T> {
  const resolved = api_href(url);
  const headers: Record<string, string> = {};
  if (body) headers["content-type"] = "application/json";
  const pid = target_project_for(url);
  if (resolved.startsWith("/api/build_proxy/") && pid) headers["x-project-id"] = pid;
  const response = await fetch(resolved, {
    method,
    headers: Object.keys(headers).length ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `request failed (${response.status})`);
  return data as T;
}

export const store_get = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

export const store_set = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage blocked: the preference is simply not remembered
  }
};

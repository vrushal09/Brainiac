import { PLANE_API_URL, PLANE_AUTH_URL } from "@/config/constants";

export class plane_http_error extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

type app_installation = { workspace_detail?: { slug?: string } };

const PERSONAL_KEY_PREFIX = "plane_api_";

// Personal access tokens use the X-API-Key header; OAuth tokens are Bearer.
// The token goes in a header, never in the URL, so it cannot end up in logs.
export async function plane_request<T>(access_token: string, url: string, method = "GET", body?: object): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (access_token.startsWith(PERSONAL_KEY_PREFIX)) headers["x-api-key"] = access_token;
  else headers.authorization = `Bearer ${access_token}`;
  if (body) headers["content-type"] = "application/json";
  const response = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (response.status === 401 || response.status === 403) {
    throw new plane_http_error("Plane did not accept the key or sign-in. Check PLANE_API_KEY, or connect Plane again.", response.status);
  }
  if (response.status === 404) throw new plane_http_error("Plane could not find that workspace or project.", 404);
  if (!response.ok) throw new plane_http_error(`Plane error: HTTP ${response.status}`, response.status);
  return (await response.json()) as T;
}

export const plane_send = <T>(access_token: string, method: "PATCH", route: string, body: object) =>
  plane_request<T>(access_token, `${PLANE_API_URL}${route}`, method, body);

export const plane_get = <T>(access_token: string, route: string) => plane_request<T>(access_token, `${PLANE_API_URL}${route}`);

// Plane's docs show this lookup for installs; if it is not available to a user token, the caller falls back to config.
export async function find_workspace_slug(access_token: string): Promise<string | null> {
  try {
    const installs = await plane_request<app_installation[]>(access_token, `${PLANE_AUTH_URL}/app-installation/`);
    return installs[0]?.workspace_detail?.slug ?? null;
  } catch {
    return null;
  }
}

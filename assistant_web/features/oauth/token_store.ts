import { TOKEN_REFRESH_MARGIN_MS } from "@/config/constants";
import { http_error } from "@/shared/route_helpers";
import { load_secret, save_secret } from "@/shared/secret_store";
import type { oauth_source, oauth_tokens } from "@/shared/types";
import { refresh_plane_tokens } from "./oauth_providers";

const secret_name = (project_id: string, source: oauth_source) => `${project_id}:${source}`;

export const save_tokens = (project_id: string, source: oauth_source, tokens: oauth_tokens) =>
  save_secret(secret_name(project_id, source), JSON.stringify(tokens));

const is_expiring = (tokens: oauth_tokens) =>
  Boolean(tokens.refresh_token && tokens.expires_at && tokens.expires_at - TOKEN_REFRESH_MARGIN_MS < Date.now());

// Plane tokens expire; renew them quietly so a sign-in lasts until you disconnect.
export async function get_access_token(project_id: string, source: oauth_source): Promise<string> {
  if (source === "plane" && process.env.PLANE_API_KEY) return process.env.PLANE_API_KEY; // key mode: the key lives in .env.local only
  const raw = await load_secret(secret_name(project_id, source));
  if (!raw) throw new http_error(`${source} is not connected for this project`, 400);

  let tokens = JSON.parse(raw) as oauth_tokens;
  if (source === "plane" && is_expiring(tokens)) {
    tokens = await refresh_plane_tokens(tokens.refresh_token as string);
    await save_tokens(project_id, source, tokens);
  }
  return tokens.access_token;
}

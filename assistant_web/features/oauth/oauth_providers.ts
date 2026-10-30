import {
  MS_PER_SECOND,
  PLANE_AUTH_URL,
  SLACK_API_URL,
  SLACK_AUTHORIZE_URL,
  SLACK_USER_SCOPE,
} from "@/config/constants";
import { http_error } from "@/shared/route_helpers";
import type { oauth_source, oauth_tokens } from "@/shared/types";

type client = { client_id: string; client_secret: string };
type token_json = Record<string, any>;

export function as_oauth_source(value: unknown): oauth_source {
  if (value === "slack" || value === "plane") return value;
  throw new http_error("source must be slack or plane", 400);
}

// Client id and secret belong to the app you register once with Slack and Plane. They live in .env.local.
export function read_client(source: oauth_source): client {
  const prefix = source.toUpperCase();
  const client_id = process.env[`${prefix}_CLIENT_ID`];
  const client_secret = process.env[`${prefix}_CLIENT_SECRET`];
  if (!client_id || !client_secret) {
    throw new http_error(`${source} sign-in is not set up. Add ${prefix}_CLIENT_ID and ${prefix}_CLIENT_SECRET to .env.local`, 400);
  }
  return { client_id, client_secret };
}

export function build_authorize_url(source: oauth_source, redirect_uri: string, state: string): string {
  const { client_id } = read_client(source);
  if (source === "slack") {
    const query = new URLSearchParams({ client_id, user_scope: SLACK_USER_SCOPE, redirect_uri, state });
    return `${SLACK_AUTHORIZE_URL}?${query}`;
  }
  const query = new URLSearchParams({ client_id, response_type: "code", redirect_uri, state });
  if (process.env.PLANE_OAUTH_SCOPE) query.set("scope", process.env.PLANE_OAUTH_SCOPE);
  return `${PLANE_AUTH_URL}/authorize-app/?${query}`;
}

async function post_form(url: string, fields: Record<string, string>): Promise<token_json> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(fields),
  });
  return (await response.json().catch(() => ({}))) as token_json;
}

const fail = (source: oauth_source, data: token_json): never => {
  throw new Error(`${source} sign-in failed: ${data.error_description ?? data.error ?? "no token returned"}`);
};

function plane_tokens(data: token_json, old_refresh_token?: string): oauth_tokens {
  if (!data.access_token) fail("plane", data);
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token ?? old_refresh_token,
    expires_at: data.expires_in ? Date.now() + Number(data.expires_in) * MS_PER_SECOND : undefined,
  };
}

export async function exchange_code(source: oauth_source, code: string, redirect_uri: string): Promise<oauth_tokens> {
  const { client_id, client_secret } = read_client(source);
  if (source === "slack") {
    const data = await post_form(`${SLACK_API_URL}/oauth.v2.access`, { code, client_id, client_secret, redirect_uri });
    if (!data.ok || !data.authed_user?.access_token) return fail("slack", data);
    return { access_token: data.authed_user.access_token };
  }
  const data = await post_form(`${PLANE_AUTH_URL}/token/`, { grant_type: "authorization_code", code, client_id, client_secret, redirect_uri });
  return plane_tokens(data);
}

export async function refresh_plane_tokens(refresh_token: string): Promise<oauth_tokens> {
  const { client_id, client_secret } = read_client("plane");
  const data = await post_form(`${PLANE_AUTH_URL}/token/`, { grant_type: "refresh_token", refresh_token, client_id, client_secret });
  return plane_tokens(data, refresh_token);
}

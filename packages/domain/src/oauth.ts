import { z } from 'zod';
import { TOKEN_SCOPES, type TokenScope } from './model.js';

/**
 * OAuth 2.1 authorization server helpers for remote MCP (docs/OAUTH.md).
 * Clients identify themselves with Client ID Metadata Documents (an https URL that serves their metadata);
 * dynamic client registration is deprecated in MCP 2026-07-28 and not offered.
 */

/** Scopes a third-party client may request. `admin` is only available on personal access tokens. */
export const OAUTH_SCOPES = TOKEN_SCOPES.filter((s): s is Exclude<TokenScope, 'admin'> => s !== 'admin');
export type OAuthScope = (typeof OAUTH_SCOPES)[number];

export const OAUTH_ACCESS_TTL_MS = 60 * 60_000;
export const OAUTH_REFRESH_TTL_MS = 30 * 86_400_000;
export const OAUTH_CODE_TTL_MS = 60_000;
export const OAUTH_REQUEST_TTL_MS = 10 * 60_000;

/** Parses a space-separated scope string. Empty means `read`. Returns null when any scope is not allowed. */
export function parseOAuthScopes(raw: string | undefined | null, allowed: readonly string[]): OAuthScope[] | null {
  const parts = (raw ?? '').split(' ').filter(Boolean);
  if (parts.length > 20) return null;
  const unique = [...new Set(parts.length ? parts : ['read'])];
  return unique.every((s) => allowed.includes(s) && (OAUTH_SCOPES as readonly string[]).includes(s)) ? unique as OAuthScope[] : null;
}

const hasControl = (s: string) => Array.from(s).some((c) => c.charCodeAt(0) <= 32 || c.charCodeAt(0) === 127);

/** A client_id must be an https URL with a path, no credentials, fragment, dot segments or control characters. */
export function validClientIdUrl(input: string): boolean {
  if (input.length > 512 || hasControl(input) || input.includes('\\')) return false;
  const url = URL.parse(input);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash || input.includes('#')) return false;
  if (url.pathname === '/' || url.pathname === '') return false;
  if (url.pathname.split('/').some((seg) => seg === '.' || seg === '..' || /%2e/i.test(seg))) return false;
  return url.href === input;
}

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const isLoopbackHttp = (u: URL) => u.protocol === 'http:' && LOOPBACK.has(u.hostname);

/** Redirect URIs must be https, or http on a loopback host (native apps, RFC 8252). No fragments. */
export function validRedirectUri(input: string): boolean {
  if (input.length > 1024 || hasControl(input) || input.includes('#')) return false;
  const url = URL.parse(input);
  if (!url || url.username || url.password) return false;
  return url.protocol === 'https:' || isLoopbackHttp(url);
}

export const isLoopbackRedirect = (input: string) => { const u = URL.parse(input); return !!u && isLoopbackHttp(u); };

/**
 * Exact string match against the registered URIs; for loopback http URIs only the port may differ,
 * because native apps listen on an ephemeral port (RFC 8252 §7.3).
 */
export function redirectUriMatches(registered: readonly string[], requested: string): boolean {
  if (!validRedirectUri(requested)) return false;
  if (registered.includes(requested)) return true;
  const req = URL.parse(requested);
  if (!req || !isLoopbackHttp(req)) return false;
  return registered.some((r) => {
    const reg = URL.parse(r);
    return !!reg && isLoopbackHttp(reg) && reg.hostname === req.hostname && reg.pathname === req.pathname && reg.search === req.search;
  });
}

/** Canonical form of a resource indicator (RFC 8707): lowercase scheme/host, no trailing slash, no fragment. */
export function canonicalResource(input: string): string | null {
  if (input.includes('#') || hasControl(input)) return null;
  const url = URL.parse(input);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
  const path = url.pathname.replace(/\/+$/, '');
  return `${url.protocol}//${url.host}${path}${url.search}`;
}

export const clientMetadataSchema = z.looseObject({
  client_id: z.string().max(512),
  client_name: z.string().trim().min(1).max(100),
  redirect_uris: z.array(z.string().max(1024)).min(1).max(20),
  client_uri: z.string().max(512).optional(),
  logo_uri: z.string().max(512).optional(),
  token_endpoint_auth_method: z.literal('none').optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});
export type ClientMetadata = z.infer<typeof clientMetadataSchema>;

/** Validates a fetched Client ID Metadata Document against the URL it came from. */
export function checkClientMetadata(clientId: string, doc: unknown): { ok: true; client: ClientMetadata } | { ok: false; error: string } {
  const parsed = clientMetadataSchema.safeParse(doc);
  if (!parsed.success) return { ok: false, error: 'Client metadata is missing required fields' };
  const client = parsed.data;
  if (client.client_id !== clientId) return { ok: false, error: 'Client metadata client_id does not match its URL' };
  if (!client.redirect_uris.every(validRedirectUri)) return { ok: false, error: 'Client metadata has an invalid redirect URI' };
  if (client.grant_types && !client.grant_types.includes('authorization_code')) return { ok: false, error: 'Client does not use the authorization code grant' };
  if (client.response_types && !client.response_types.includes('code')) return { ok: false, error: 'Client does not use response type code' };
  return { ok: true, client };
}

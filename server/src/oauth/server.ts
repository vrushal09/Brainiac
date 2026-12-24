/**
 * OAuth 2.1 authorization server for remote MCP (docs/OAUTH.md, MCP authorization spec 2026-07-28).
 *
 * - Clients: Client ID Metadata Documents only (https client_id URL, fetched with the SSRF-safe fetcher).
 * - Authorization code + PKCE S256 only; public clients (token_endpoint_auth_method "none").
 * - Consent happens in the web app (/connect) with a signed-in Brainiac user who picks one workspace.
 * - Tokens are opaque and stored hashed. Access tokens are bound to one resource (RFC 8707 audience):
 *   /mcp or /mcp/readonly. The REST API never accepts them (no token passthrough).
 * - Refresh tokens rotate on every use; presenting an old one revokes the whole grant.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Request, Response } from '../platform/https.js';
import { z } from 'zod';
import {
  canonicalResource, checkClientMetadata, idSchema, isLoopbackRedirect, OAUTH_ACCESS_TTL_MS, OAUTH_CODE_TTL_MS,
  OAUTH_REFRESH_TTL_MS, OAUTH_REQUEST_TTL_MS, OAUTH_SCOPES, parseOAuthScopes, redirectUriMatches, validClientIdUrl,
  type OAuthScope,
} from '@brainiac/domain';
import { auth, db, now, collectionRef } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { rateLimitClient, recordAuthFailure } from '../core/ratelimit.js';
import { fetchPublicJson, type FetchJson } from '../core/safefetch.js';

/** Public origin of the app; the issuer and the base of resource URIs. Overridden only in development. */
export const ISSUER = process.env.BRAINIAC_PUBLIC_ORIGIN ?? `http://localhost:${Number(process.env.BRAINIAC_PORT) || 47100}`;
export const MCP_RESOURCES = { full: `${ISSUER}/mcp`, readonly: `${ISSUER}/mcp/readonly` } as const;
const scopesFor = (resource: string): readonly string[] => (resource === MCP_RESOURCES.readonly ? ['read'] : OAUTH_SCOPES);

const store = {
  clients: collectionRef('_server/oauth/clients'),
  requests: collectionRef('_server/oauth/requests'),
  codes: collectionRef('_server/oauth/codes'),
  grants: collectionRef('_server/oauth/grants'),
};
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const sameHash = (a: string, b: unknown) => {
  if (typeof b !== 'string') return false;
  const x = Buffer.from(a, 'hex'); const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
};
const expireAt = (ms: number) => new Date(ms + 86_400_000); // expiry field, a day after logical expiry

export function authorizationServerMetadata() {
  return {
    issuer: ISSUER,
    authorization_endpoint: `${ISSUER}/oauth/authorize`,
    token_endpoint: `${ISSUER}/oauth/token`,
    revocation_endpoint: `${ISSUER}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: OAUTH_SCOPES,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    service_documentation: `${ISSUER}/docs/oauth`,
  };
}

/* ───────────── Client metadata ───────────── */

const CLIENT_CACHE_MS = 60 * 60_000;

export async function loadClient(clientId: string, fetchJson: FetchJson = (u) => fetchPublicJson(u)) {
  if (!validClientIdUrl(clientId)) throw new AppError('invalid-argument', 'client_id must be an https URL of a client metadata document');
  const ref = store.clients.doc(sha256(clientId));
  const cached = await ref.get();
  if (cached.exists && (cached.get('fetchedAt') as number) > now() - CLIENT_CACHE_MS && cached.get('clientId') === clientId) {
    return { clientId, name: cached.get('name') as string, redirectUris: cached.get('redirectUris') as string[] };
  }
  let doc: unknown;
  try { doc = await fetchJson(clientId); } catch { throw new AppError('invalid-argument', 'Could not fetch the client metadata document'); }
  const checked = checkClientMetadata(clientId, doc);
  if (!checked.ok) throw new AppError('invalid-argument', checked.error);
  const client = { clientId, name: checked.client.client_name, redirectUris: checked.client.redirect_uris };
  const t = now();
  await ref.set({ ...client, fetchedAt: t, oauthExpireAt: expireAt(t + CLIENT_CACHE_MS) });
  return client;
}

/* ───────────── /oauth/authorize ───────────── */

function errorPage(res: Response, status: number, message: string) {
  res.status(status).set('Content-Type', 'text/html; charset=utf-8')
    .set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    .send(`<!doctype html><meta charset="utf-8"><title>Authorization error</title><body style="font:15px system-ui;margin:3rem auto;max-width:32rem"><h1 style="font-size:1.2rem">This app can’t connect to Brainiac</h1><p>${message.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)}</p></body>`);
}

function redirectWith(res: Response, redirectUri: string, params: Record<string, string | undefined>) {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries({ ...params, iss: ISSUER })) if (v !== undefined) url.searchParams.set(k, v);
  res.redirect(302, url.toString());
}

export async function authorizeEndpoint(req: Request, res: Response, fetchJson?: FetchJson) {
  const q = req.query as Record<string, unknown>;
  const str = (k: string) => (typeof q[k] === 'string' ? (q[k] as string) : undefined);
  const clientId = str('client_id');
  let client: Awaited<ReturnType<typeof loadClient>>;
  try {
    if (!clientId) throw new AppError('invalid-argument', 'client_id is required');
    client = await loadClient(clientId, fetchJson);
  } catch (e) {
    errorPage(res, 400, e instanceof AppError ? e.message : 'Invalid client');
    return;
  }
  // Never redirect until the redirect URI is proven to belong to the client (no open redirect).
  const requested = str('redirect_uri') ?? (client.redirectUris.length === 1 ? client.redirectUris[0]! : undefined);
  if (!requested || !redirectUriMatches(client.redirectUris, requested)) {
    errorPage(res, 400, 'The redirect URI is not registered for this client.');
    return;
  }
  const state = str('state');
  const fail = (error: string, description: string) => redirectWith(res, requested, { error, error_description: description, state });
  if (str('response_type') !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
  const challenge = str('code_challenge');
  if (str('code_challenge_method') !== 'S256' || !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) {
    return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
  }
  const resource = canonicalResource(str('resource') ?? '');
  if (resource !== MCP_RESOURCES.full && resource !== MCP_RESOURCES.readonly) {
    return fail('invalid_target', 'resource must be this server’s /mcp or /mcp/readonly URI');
  }
  const scopes = parseOAuthScopes(str('scope'), scopesFor(resource));
  if (!scopes) return fail('invalid_scope', `Allowed scopes: ${scopesFor(resource).join(' ')}`);
  if (state !== undefined && state.length > 512) return fail('invalid_request', 'state is too long');

  const ref = store.requests.doc(secret());
  const t = now();
  await ref.set({
    clientId: client.clientId, clientName: client.name, redirectUri: requested, state: state ?? null,
    codeChallenge: challenge, resource, scopes, createdAt: t, expiresAt: t + OAUTH_REQUEST_TTL_MS,
    status: 'pending', oauthExpireAt: expireAt(t + OAUTH_REQUEST_TTL_MS),
  });
  res.redirect(302, `${ISSUER}/connect?request=${ref.id}`);
}

/* ───────────── Consent (callables, web sessions only) ───────────── */

const requestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const webOnly = (actor: Actor) => {
  if (actor.token || actor.via !== 'web') throw new AppError('permission-denied', 'Sign in to Brainiac in the browser to approve apps');
};

async function pendingRequest(requestId: string) {
  const snap = await store.requests.doc(requestId).get();
  if (!snap.exists || snap.get('status') !== 'pending' || (snap.get('expiresAt') as number) < now()) {
    throw new AppError('not-found', 'This authorization request has expired. Start again from the app.');
  }
  return snap;
}

export async function oauthRequestInfo(actor: Actor, raw: unknown) {
  webOnly(actor);
  const { requestId } = parse(z.strictObject({ requestId: requestIdSchema }), raw);
  const snap = await pendingRequest(requestId);
  const redirectUri = snap.get('redirectUri') as string;
  return {
    clientName: snap.get('clientName') as string,
    clientId: snap.get('clientId') as string,
    clientHost: new URL(snap.get('clientId') as string).host,
    redirectUri,
    redirectHost: new URL(redirectUri).host,
    loopback: isLoopbackRedirect(redirectUri),
    scopes: snap.get('scopes') as OAuthScope[],
    readOnly: snap.get('resource') === MCP_RESOURCES.readonly,
    expiresAt: snap.get('expiresAt') as number,
  };
}

const decideSchema = z.strictObject({ requestId: requestIdSchema, approve: z.boolean(), workspaceId: idSchema.optional() });

/** Returns the URL the browser should navigate to (the client's redirect URI with a code or an error). */
export async function oauthDecide(actor: Actor, raw: unknown): Promise<{ redirectTo: string }> {
  webOnly(actor);
  const input = parse(decideSchema, raw);
  const ref = store.requests.doc(input.requestId);
  let workspace: { id: string; membershipGeneration: number } | null = null;
  if (input.approve) {
    if (!input.workspaceId) throw new AppError('invalid-argument', 'Choose a workspace');
    // Same bar as creating a personal access token for these scopes (never admin).
    const ctx = await authorize(actor, input.workspaceId, 'tokens.create');
    workspace = { id: input.workspaceId, membershipGeneration: ctx.member.membershipGeneration ?? 0 };
  }
  const code = secret();
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.get('status') !== 'pending' || (snap.get('expiresAt') as number) < now()) {
      throw new AppError('not-found', 'This authorization request has expired. Start again from the app.');
    }
    const redirectUri = snap.get('redirectUri') as string;
    const state = (snap.get('state') as string | null) ?? undefined;
    tx.update(ref, { status: input.approve ? 'approved' : 'denied', uid: actor.uid, decidedAt: now() });
    const client = { id: snap.get('clientId') as string, name: snap.get('clientName') as string };
    if (!workspace) return { redirectUri, client, params: { error: 'access_denied', error_description: 'The user declined', state } };
    const t = now();
    tx.create(store.codes.doc(sha256(code)), {
      clientId: snap.get('clientId'), clientName: snap.get('clientName'), redirectUri, codeChallenge: snap.get('codeChallenge'),
      resource: snap.get('resource'), scopes: snap.get('scopes'), uid: actor.uid, workspaceId: workspace.id,
      membershipGeneration: workspace.membershipGeneration, createdAt: t, expiresAt: t + OAUTH_CODE_TTL_MS, usedAt: null, grantId: null,
      oauthExpireAt: expireAt(t + OAUTH_CODE_TTL_MS),
    });
    return { redirectUri, client, params: { code, state } };
  });
  const url = new URL(result.redirectUri);
  for (const [k, v] of Object.entries({ ...result.params, iss: ISSUER })) if (v !== undefined) url.searchParams.set(k, v);
  if (workspace) await audit(workspace.id, actor, 'oauth.approved', 'oauthClient', sha256(result.client.id).slice(0, 40), { client: result.client.name, clientId: result.client.id });
  return { redirectTo: url.toString() };
}

/* ───────────── /oauth/token ───────────── */

class OAuthError extends Error {
  constructor(readonly error: string, readonly description: string, readonly status = 400) { super(description); }
}

function pkceMatches(verifier: string, challenge: string) {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return createHash('sha256').update(verifier).digest('base64url') === challenge;
}

interface Grant {
  uid: string; workspaceId: string; clientId: string; clientName: string; resource: string; scopes: OAuthScope[];
  membershipGeneration: number; createdAt: number; revokedAt: number | null;
  accessHash: string; accessExpiresAt: number; refreshHash: string; refreshExpiresAt: number; lastUsedAt: number | null;
}

function issueTokens(grantId: string) {
  const access = secret(); const refresh = secret(); const t = now();
  return {
    accessToken: `bro_${grantId}.${access}`,
    refreshToken: `brr_${grantId}.${refresh}`,
    fields: {
      accessHash: sha256(access), accessExpiresAt: t + OAUTH_ACCESS_TTL_MS,
      refreshHash: sha256(refresh), refreshExpiresAt: t + OAUTH_REFRESH_TTL_MS,
      oauthExpireAt: expireAt(t + OAUTH_REFRESH_TTL_MS),
    },
  };
}
const tokenResponse = (t: ReturnType<typeof issueTokens>, scopes: string[]) => ({
  access_token: t.accessToken, token_type: 'Bearer', expires_in: OAUTH_ACCESS_TTL_MS / 1000, refresh_token: t.refreshToken, scope: scopes.join(' '),
});
// Also the prefixes issued before the rename; the kind is the last letter (o access, r refresh).
const TOKEN_RE = /^(?:br|yg)(o|r)_([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/;

async function activeMembership(uid: string, workspaceId: string, generation: number) {
  const [member, user] = await Promise.all([
    db.doc(`workspaces/${workspaceId}/members/${uid}`).get(),
    auth.getUser(uid).catch(() => null),
  ]);
  return member.exists && !member.get('deactivated') && (member.get('membershipGeneration') ?? 0) === generation && !!user && !user.disabled;
}

async function exchangeCode(body: Record<string, string | undefined>) {
  const { code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier } = body;
  if (!code || !redirectUri || !clientId || !verifier) throw new OAuthError('invalid_request', 'code, redirect_uri, client_id and code_verifier are required');
  const codeRef = store.codes.doc(sha256(code));
  const grantId = secret();
  const tokens = issueTokens(grantId);
  const out = await db.runTransaction(async (tx) => {
    const snap = await tx.get(codeRef);
    if (!snap.exists) throw new OAuthError('invalid_grant', 'Unknown authorization code');
    if (snap.get('usedAt') != null) {
      // Code replay: revoke whatever the first exchange produced (OAuth 2.1 §4.1.3).
      const prior = snap.get('grantId') as string | null;
      if (prior) tx.update(store.grants.doc(prior), { revokedAt: now() });
      return { replay: true as const };
    }
    if ((snap.get('expiresAt') as number) < now()) throw new OAuthError('invalid_grant', 'Authorization code expired');
    if (snap.get('clientId') !== clientId || snap.get('redirectUri') !== redirectUri) throw new OAuthError('invalid_grant', 'Code was issued to another client or redirect URI');
    if (!pkceMatches(verifier, snap.get('codeChallenge') as string)) throw new OAuthError('invalid_grant', 'PKCE verification failed');
    if (body.resource !== undefined && canonicalResource(body.resource) !== snap.get('resource')) throw new OAuthError('invalid_target', 'resource does not match the authorization request');
    const t = now();
    const grant: Grant & Record<string, unknown> = {
      uid: snap.get('uid'), workspaceId: snap.get('workspaceId'), clientId, clientName: snap.get('clientName'),
      resource: snap.get('resource'), scopes: snap.get('scopes'), membershipGeneration: snap.get('membershipGeneration'),
      createdAt: t, revokedAt: null, lastUsedAt: null, ...tokens.fields,
    };
    tx.update(codeRef, { usedAt: t, grantId });
    tx.create(store.grants.doc(grantId), grant);
    return { replay: false as const, grant };
  });
  if (out.replay) throw new OAuthError('invalid_grant', 'Authorization code was already used');
  if (!(await activeMembership(out.grant.uid, out.grant.workspaceId, out.grant.membershipGeneration))) {
    await store.grants.doc(grantId).update({ revokedAt: now() });
    throw new OAuthError('invalid_grant', 'Workspace access changed');
  }
  return tokenResponse(tokens, out.grant.scopes);
}

async function refresh(body: Record<string, string | undefined>) {
  const m = TOKEN_RE.exec(body.refresh_token ?? '');
  if (!m || m[1] !== 'r' || !body.client_id) throw new OAuthError('invalid_request', 'refresh_token and client_id are required');
  const [, , grantId, presented] = m as unknown as [string, string, string, string];
  const ref = store.grants.doc(grantId);
  const tokens = issueTokens(grantId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const grant = snap.data() as Grant | undefined;
    if (!grant || grant.revokedAt != null) throw new OAuthError('invalid_grant', 'Refresh token is invalid');
    if (grant.clientId !== body.client_id) throw new OAuthError('invalid_grant', 'Refresh token was issued to another client');
    if (!sameHash(sha256(presented), grant.refreshHash)) {
      tx.update(ref, { revokedAt: now(), revokedReason: 'refresh_reuse' }); // rotated token replayed: assume theft
      return { reused: true as const };
    }
    if (grant.refreshExpiresAt < now()) throw new OAuthError('invalid_grant', 'Refresh token expired');
    if (body.resource !== undefined && canonicalResource(body.resource) !== grant.resource) throw new OAuthError('invalid_target', 'resource does not match the grant');
    let scopes = grant.scopes;
    if (body.scope) {
      const narrowed = parseOAuthScopes(body.scope, grant.scopes);
      if (!narrowed) throw new OAuthError('invalid_scope', 'Refresh can only narrow scopes');
      scopes = narrowed;
    }
    tx.update(ref, { ...tokens.fields, scopes, lastUsedAt: now() });
    return { reused: false as const, grant: { ...grant, scopes } };
  });
  if (result.reused) throw new OAuthError('invalid_grant', 'Refresh token was already used; the grant is revoked');
  if (!(await activeMembership(result.grant.uid, result.grant.workspaceId, result.grant.membershipGeneration))) {
    await ref.update({ revokedAt: now(), revokedReason: 'membership_changed' });
    throw new OAuthError('invalid_grant', 'Workspace access changed');
  }
  return tokenResponse(tokens, result.grant.scopes);
}

function formBody(req: Request): Record<string, string | undefined> {
  const raw = (req.body ?? {}) as Record<string, unknown>;
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(raw)) if (typeof v === 'string' && v.length <= 2048) out[k] = v;
  return out;
}

export async function tokenEndpoint(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store').set('Pragma', 'no-cache');
  try {
    if (req.method !== 'POST') throw new OAuthError('invalid_request', 'Use POST', 405);
    if (!req.is('application/x-www-form-urlencoded')) throw new OAuthError('invalid_request', 'Use application/x-www-form-urlencoded');
    const body = formBody(req);
    if (body.grant_type === 'authorization_code') res.json(await exchangeCode(body));
    else if (body.grant_type === 'refresh_token') res.json(await refresh(body));
    else throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
  } catch (e) {
    if (e instanceof OAuthError) {
      if (e.error === 'invalid_grant') await recordAuthFailure(req);
      res.status(e.status).json({ error: e.error, error_description: e.description });
      return;
    }
    console.error('OAuth token endpoint failed', e instanceof Error ? e.name : 'UnknownError');
    res.status(500).json({ error: 'server_error', error_description: 'Internal error' });
  }
}

/** RFC 7009. Always 200 for well-formed requests, whether or not the token was valid. */
export async function revokeEndpoint(req: Request, res: Response) {
  res.set('Cache-Control', 'no-store');
  if (req.method !== 'POST') { res.status(405).json({ error: 'invalid_request' }); return; }
  const m = TOKEN_RE.exec(formBody(req).token ?? '');
  if (m) {
    const [, kind, grantId, presented] = m as unknown as [string, string, string, string];
    const snap = await store.grants.doc(grantId).get();
    if (snap.exists && sameHash(sha256(presented), snap.get(kind === 'o' ? 'accessHash' : 'refreshHash'))) {
      await snap.ref.update({ revokedAt: now(), revokedReason: 'client_revoked' });
    }
  }
  res.status(200).json({});
}

/* ───────────── Resource server: verify access tokens ───────────── */

export const isOAuthAccessToken = (bearer: string | undefined) => /^Bearer (?:bro|ygo)_/i.test(bearer ?? '');

/** Verifies an OAuth access token for exactly this resource; returns an actor shaped like PAT auth. */
export async function verifyOAuthAccessToken(authorization: string | undefined, resource: string): Promise<Actor> {
  const bearer = /^Bearer (\S+)$/i.exec(authorization ?? '')?.[1] ?? '';
  const m = TOKEN_RE.exec(bearer);
  const fail = () => new AppError('unauthenticated', 'Invalid or expired token');
  if (!m || m[1] !== 'o') throw fail();
  const [, , grantId, presented] = m as unknown as [string, string, string, string];
  const snap = await store.grants.doc(grantId).get();
  const grant = snap.data() as Grant | undefined;
  if (!grant || grant.revokedAt != null || !sameHash(sha256(presented), grant.accessHash) || grant.accessExpiresAt < now()) throw fail();
  if (grant.resource !== resource) throw fail(); // audience binding (RFC 8707)
  if (!(await activeMembership(grant.uid, grant.workspaceId, grant.membershipGeneration))) throw fail();
  const user = await auth.getUser(grant.uid);
  if (!grant.lastUsedAt || now() - grant.lastUsedAt > 300_000) await snap.ref.update({ lastUsedAt: now() }).catch(() => undefined);
  return {
    uid: grant.uid, email: user.email ?? null, via: 'mcp',
    token: { id: `oauth:${grantId}`, workspaceId: grant.workspaceId, scopes: grant.scopes, membershipGeneration: grant.membershipGeneration },
  };
}

/* ───────────── Connected apps (callables) ───────────── */

export async function listOAuthGrants(actor: Actor, raw: unknown) {
  webOnly(actor);
  const { workspaceId } = parse(z.strictObject({ workspaceId: idSchema }), raw);
  await authorize(actor, workspaceId, 'workspace.read');
  const snap = await store.grants.where('uid', '==', actor.uid).where('workspaceId', '==', workspaceId).limit(50).get();
  return snap.docs.filter((d) => d.get('revokedAt') == null && (d.get('refreshExpiresAt') as number) > now()).map((d) => ({
    id: d.id, clientName: d.get('clientName') as string, clientHost: new URL(d.get('clientId') as string).host,
    scopes: d.get('scopes') as string[], readOnly: d.get('resource') === MCP_RESOURCES.readonly,
    createdAt: d.get('createdAt') as number, lastUsedAt: (d.get('lastUsedAt') as number | null) ?? null,
  }));
}

export async function revokeOAuthGrant(actor: Actor, raw: unknown) {
  webOnly(actor);
  const { workspaceId, grantId } = parse(z.strictObject({ workspaceId: idSchema, grantId: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }), raw);
  await authorize(actor, workspaceId, 'workspace.read');
  const ref = store.grants.doc(grantId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('uid') !== actor.uid || snap.get('workspaceId') !== workspaceId) throw new AppError('not-found', 'Connection not found');
  await ref.update({ revokedAt: now(), revokedReason: 'user_revoked' });
  await audit(workspaceId, actor, 'oauth.revoked', 'oauthGrant', grantId.slice(0, 12), { client: snap.get('clientName') });
  return { ok: true as const };
}

/* ───────────── HTTP routing (called from the mcp function) ───────────── */

export async function oauthHttp(req: Request, res: Response, fetchJson?: FetchJson): Promise<boolean> {
  const publicCors = req.path === '/.well-known/oauth-authorization-server' || req.path === '/oauth/token' || req.path === '/oauth/revoke';
  if (publicCors) {
    // Cookie-less public-client endpoints: browser-based MCP clients may call them cross-origin.
    res.set('Access-Control-Allow-Origin', '*').set('Access-Control-Allow-Headers', 'Content-Type').set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.status(204).end(); return true; }
  }
  if (req.path === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
    res.set('Cache-Control', 'public, max-age=300').json(authorizationServerMetadata());
    return true;
  }
  if (!req.path.startsWith('/oauth/')) return false;
  await rateLimitClient(req);
  if (req.path === '/oauth/authorize' && req.method === 'GET') await authorizeEndpoint(req, res, fetchJson);
  else if (req.path === '/oauth/token') await tokenEndpoint(req, res);
  else if (req.path === '/oauth/revoke') await revokeEndpoint(req, res);
  else res.status(404).json({ error: 'not_found' });
  return true;
}

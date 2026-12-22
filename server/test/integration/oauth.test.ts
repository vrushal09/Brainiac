/** T-OAUTH: OAuth 2.1 authorization server for remote MCP (CIMD clients, PKCE, audience-bound rotating tokens). */
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { Request, Response } from '../../src/platform/https.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION_META_KEY, CLIENT_INFO_META_KEY, CLIENT_CAPABILITIES_META_KEY } from '@modelcontextprotocol/server';
import { authenticate } from '../../src/api/auth.js';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { mcpHandler } from '../../src/mcp/index.js';
import {
  authorizationServerMetadata, authorizeEndpoint, ISSUER, MCP_RESOURCES, oauthDecide, oauthRequestInfo, verifyOAuthAccessToken,
  listOAuthGrants, revokeOAuthGrant,
} from '../../src/oauth/server.js';
import { createWorkspace, createApiToken } from '../../src/services/workspaces.js';

const run = randomBytes(4).toString('hex');
const clientId = `https://client-${run}.example.com/oauth/client.json`;
const redirectUri = 'http://127.0.0.1/callback';
const metadataDoc = { client_id: clientId, client_name: 'Test MCP Client', redirect_uris: [redirectUri, 'https://client.example.com/cb'] };
const fetchJson = async (url: string) => { if (url !== clientId) throw new Error('unexpected fetch'); return metadataDoc; };

let owner: Actor; let viewer: Actor; let ws: string; let server: Server; let base = '';

/** Minimal parsed request/response pair for in-process handlers. */
function fake(query: Record<string, string>, path = '/oauth/authorize') {
  const out: { status: number; location?: string; body?: string; json?: unknown; headers: Record<string, string> } = { status: 200, headers: {} };
  const req = { method: 'GET', path, query, get: () => undefined, socket: { remoteAddress: '127.0.0.1' }, headers: {} } as unknown as Request;
  const res = {
    status(c: number) { out.status = c; return res; }, set(k: string, v: string) { out.headers[k.toLowerCase()] = v; return res; },
    redirect(c: number, l: string) { out.status = c; out.location = l; return res; }, send(b: string) { out.body = b; return res; },
    json(j: unknown) { out.json = j; return res; }, end() { return res; },
  } as unknown as Response;
  return { req, res, out };
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

async function authorizeRequest(over: Record<string, string> = {}) {
  const { challenge, verifier } = pkce();
  const f = fake({
    response_type: 'code', client_id: clientId, redirect_uri: 'http://127.0.0.1:53999/callback', code_challenge: challenge,
    code_challenge_method: 'S256', state: 'st-1', scope: 'read issues:write', resource: MCP_RESOURCES.full, ...over,
  });
  await authorizeEndpoint(f.req, f.res, fetchJson);
  return { ...f.out, verifier };
}

async function approve(over: Record<string, string> = {}, actor = owner) {
  const started = await authorizeRequest(over);
  expect(started.status).toBe(302);
  const requestId = new URL(started.location!).searchParams.get('request')!;
  const { redirectTo } = await oauthDecide(actor, { requestId, approve: true, workspaceId: ws });
  return { url: new URL(redirectTo), verifier: started.verifier };
}

async function token(form: Record<string, string>) {
  const r = await fetch(`${base}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form) });
  return { status: r.status, body: await r.json() as Record<string, string> };
}

async function codeExchange() {
  const { url, verifier } = await approve();
  const r = await token({ grant_type: 'authorization_code', code: url.searchParams.get('code')!, redirect_uri: 'http://127.0.0.1:53999/callback', client_id: clientId, code_verifier: verifier, resource: MCP_RESOURCES.full });
  expect(r.status).toBe(200);
  return r.body;
}

async function rpc(path: string, bearer: string, method: string) {
  const r = await fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${bearer}`,
      'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': method,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: { _meta: {
      [PROTOCOL_VERSION_META_KEY]: '2026-07-28', [CLIENT_INFO_META_KEY]: { name: 'oauth-test', version: '1' }, [CLIENT_CAPABILITIES_META_KEY]: {},
    } } }),
  });
  return r.status;
}

beforeAll(async () => {
  const mk = async (n: string) => { const u = await auth.createUser({ email: `${n}-${run}@example.test`, emailVerified: true }); return { uid: u.uid, email: u.email!, via: 'web' as const }; };
  owner = await mk('oauth-owner'); viewer = await mk('oauth-viewer');
  ws = (await createWorkspace(owner, { name: 'OAuth', slug: `oauth-${run}`, kind: 'organization' })).workspaceId;
  await db.doc(`workspaces/${ws}/members/${viewer.uid}`).set({ userId: viewer.uid, role: 'viewer', teamIds: [], deactivated: false, displayName: 'V', email: viewer.email });
  server = createServer((req, res) => {
    void (async () => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const url = new URL(req.url!, 'http://localhost');
      const raw = Buffer.concat(chunks).toString();
      const type = req.headers['content-type'] ?? '';
      const body = !raw ? undefined : type.includes('urlencoded') ? Object.fromEntries(new URLSearchParams(raw)) : JSON.parse(raw) as unknown;
      const request = Object.assign(req, {
        path: url.pathname, query: Object.fromEntries(url.searchParams), body,
        get: (h: string) => req.headers[h.toLowerCase()] as string | undefined,
        is: (t: string) => type.includes(t.replace('application/', '')),
      }) as unknown as Request;
      const response = Object.assign(res, {
        set(k: string, v: string) { res.setHeader(k, v); return response; }, vary() { return response; },
        status(c: number) { res.statusCode = c; return response; },
        json(d: unknown) { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(d)); return response; },
        redirect(c: number, l: string) { res.statusCode = c; res.setHeader('Location', l); res.end(); return response; },
      }) as unknown as Response;
      await mcpHandler(request, response);
    })();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => { server?.close(); });

describe('T-OAUTH authorization server', () => {
  it('publishes metadata the MCP spec requires', async () => {
    expect(authorizationServerMetadata()).toMatchObject({
      issuer: ISSUER, code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
      authorization_response_iss_parameter_supported: true, token_endpoint_auth_methods_supported: ['none'],
    });
    expect(authorizationServerMetadata().scopes_supported).not.toContain('admin');
    const prm = await (await fetch(`${base}/.well-known/oauth-protected-resource/mcp`)).json() as Record<string, unknown>;
    expect(prm).toMatchObject({ resource: MCP_RESOURCES.full, authorization_servers: [ISSUER] });
  });

  it('never redirects to an unregistered redirect URI or for an invalid client', async () => {
    const evil = await authorizeRequest({ redirect_uri: 'https://evil.example.com/cb' });
    expect(evil.status).toBe(400); expect(evil.location).toBeUndefined();
    const f = fake({ client_id: 'http://insecure.example.com/c.json', redirect_uri: redirectUri });
    await authorizeEndpoint(f.req, f.res, fetchJson);
    expect(f.out.status).toBe(400); expect(f.out.location).toBeUndefined();
    expect(f.out.headers['content-security-policy']).toContain("default-src 'none'");
  });

  it('redirects protocol errors back with state and iss', async () => {
    for (const [over, error] of [
      [{ code_challenge_method: 'plain' }, 'invalid_request'],
      [{ resource: 'https://other.example.com/mcp' }, 'invalid_target'],
      [{ scope: 'admin' }, 'invalid_scope'],
      [{ resource: MCP_RESOURCES.readonly, scope: 'issues:write' }, 'invalid_scope'],
      [{ response_type: 'token' }, 'unsupported_response_type'],
    ] as const) {
      const r = await authorizeRequest(over);
      const loc = new URL(r.location!);
      expect(loc.searchParams.get('error'), JSON.stringify(over)).toBe(error);
      expect(loc.searchParams.get('state')).toBe('st-1');
      expect(loc.searchParams.get('iss')).toBe(ISSUER);
    }
  });

  it('consent needs a web session and tokens.create; deny returns access_denied', async () => {
    const r = await authorizeRequest();
    const requestId = new URL(r.location!).searchParams.get('request')!;
    expect(r.location!.startsWith(`${ISSUER}/connect?request=`)).toBe(true);
    const tokenActor: Actor = { ...owner, via: 'api', token: { id: 't', workspaceId: ws, scopes: ['read'], membershipGeneration: 0 } };
    await expect(oauthRequestInfo(tokenActor, { requestId })).rejects.toMatchObject({ code: 'permission-denied' });
    await expect(oauthRequestInfo(owner, { requestId })).resolves.toMatchObject({ clientName: 'Test MCP Client', loopback: true, redirectHost: '127.0.0.1:53999' });
    await expect(oauthDecide(viewer, { requestId, approve: true, workspaceId: ws })).rejects.toMatchObject({ code: 'permission-denied' });
    const denied = new URL((await oauthDecide(owner, { requestId, approve: false })).redirectTo);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    await expect(oauthDecide(owner, { requestId, approve: true, workspaceId: ws })).rejects.toMatchObject({ code: 'not-found' });
  });

  it('exchanges a code once with PKCE; replay revokes the grant', async () => {
    const { url, verifier } = await approve();
    const code = url.searchParams.get('code')!;
    expect(url.searchParams.get('iss')).toBe(ISSUER);
    const form = { grant_type: 'authorization_code', code, redirect_uri: 'http://127.0.0.1:53999/callback', client_id: clientId, code_verifier: verifier };
    expect((await token({ ...form, code_verifier: pkce().verifier })).body.error).toBe('invalid_grant');
    expect((await token({ ...form, redirect_uri: 'http://127.0.0.1:1/callback' })).body.error).toBe('invalid_grant');
    // The failed attempts above did not consume the code.
    const ok = await token(form);
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, scope: 'read issues:write' });
    expect(await rpc('/mcp', ok.body.access_token!, 'tools/list')).toBe(200);
    expect((await token(form)).body.error).toBe('invalid_grant');
    expect(await rpc('/mcp', ok.body.access_token!, 'tools/list')).toBe(401);
  });

  it('binds tokens to their resource and never accepts them on the REST API', async () => {
    const t = await codeExchange();
    const actor = await verifyOAuthAccessToken(`Bearer ${t.access_token}`, MCP_RESOURCES.full);
    expect(actor.token).toMatchObject({ workspaceId: ws, scopes: ['read', 'issues:write'] });
    expect(await rpc('/mcp/readonly', t.access_token!, 'tools/list')).toBe(401);
    await expect(authenticate(`Bearer ${t.access_token}`, 'api')).rejects.toMatchObject({ code: 'unauthenticated' });
    const pat = (await createApiToken(owner, { workspaceId: ws, name: 'pat', scopes: ['read'] })).token;
    expect(await rpc('/mcp', pat, 'tools/list')).toBe(200); // PATs keep working
  });

  it('rotates refresh tokens and revokes the grant when an old one is replayed', async () => {
    const first = await codeExchange();
    const second = await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token!, client_id: clientId });
    expect(second.status).toBe(200);
    expect(second.body.refresh_token).not.toBe(first.refresh_token);
    expect(await rpc('/mcp', first.access_token!, 'tools/list')).toBe(401); // rotated out
    expect(await rpc('/mcp', second.body.access_token!, 'tools/list')).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token!, client_id: 'https://other.example.com/c' })).body.error).toBe('invalid_grant');
    expect((await token({ grant_type: 'refresh_token', refresh_token: first.refresh_token!, client_id: clientId })).body.error).toBe('invalid_grant');
    expect(await rpc('/mcp', second.body.access_token!, 'tools/list')).toBe(401); // whole grant revoked
  });

  it('stops working when membership changes; users can list and revoke connections', async () => {
    const t = await codeExchange();
    const grants = await listOAuthGrants(owner, { workspaceId: ws });
    expect(grants.length).toBeGreaterThan(0);
    const grantId = t.access_token!.slice(4, 47);
    expect(grants.map((g) => g.id)).toContain(grantId);
    await revokeOAuthGrant(owner, { workspaceId: ws, grantId });
    expect(await rpc('/mcp', t.access_token!, 'tools/list')).toBe(401);

    const t2 = await codeExchange();
    const member = db.doc(`workspaces/${ws}/members/${owner.uid}`);
    const generation = ((await member.get()).get('membershipGeneration') as number | undefined) ?? 0;
    await member.update({ membershipGeneration: generation + 1 });
    try {
      expect(await rpc('/mcp', t2.access_token!, 'tools/list')).toBe(401);
      expect((await token({ grant_type: 'refresh_token', refresh_token: t2.refresh_token!, client_id: clientId })).body.error).toBe('invalid_grant');
    } finally {
      await member.update({ membershipGeneration: generation });
    }
  });

  it('revocation endpoint (RFC 7009) answers 200 and revokes valid tokens', async () => {
    const t = await codeExchange();
    const r = await fetch(`${base}/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t.refresh_token! }) });
    expect(r.status).toBe(200);
    expect(await rpc('/mcp', t.access_token!, 'tools/list')).toBe(401);
    const junk = await fetch(`${base}/oauth/revoke`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: 'nonsense' }) });
    expect(junk.status).toBe(200);
  });
});

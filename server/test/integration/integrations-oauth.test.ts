/**
 * "Connect with Linear / Plane" (OAuth) against the local database. The provider's token endpoint and API
 * are faked in-process; runs in its own project namespace with the other integration tests.
 */
import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Integration } from '@yg/domain';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { open } from '../../src/integrations/crypto.js';
import { loadIntegration } from '../../src/integrations/engine.js';
import type { HttpRequest, HttpResponse } from '../../src/integrations/http.js';
import { oauthCallback, sealTokens, setOAuthHttpForTests } from '../../src/integrations/oauth.js';
import { setGithubHttpForTests } from '../../src/integrations/github.js';
import { registerProviderForTests } from '../../src/integrations/providers/index.js';
import type { Provider, ProviderAuth } from '../../src/integrations/providers/types.js';
import { integrationAction } from '../../src/integrations/service.js';
import { createWorkspace } from '../../src/services/workspaces.js';

const BASE = 'https://yg.example.test';
process.env.YG_PUBLIC_URL = BASE;
process.env.INTEGRATION_OAUTH = JSON.stringify({
  linear: { clientId: 'lin-client', clientSecret: 'lin-secret' },
  plane: { clientId: 'pln-client', clientSecret: 'pln-secret' },
  github: { clientId: 'gh-client', clientSecret: 'gh-secret', appSlug: 'yg-test' },
});

// Token endpoint fake: records requests and answers with scripted responses.
const tokenCalls: { url: string; form: URLSearchParams }[] = [];
let tokenReply: (form: URLSearchParams) => HttpResponse = () => ({ status: 200, headers: {}, text: '{}' });
let viewer = { id: 'lin-member', name: 'Member Elsewhere', email: 'member@other-email.test' };
const revoked: string[] = [];
setOAuthHttpForTests(async (req: HttpRequest) => {
  if (req.url === 'https://api.linear.app/graphql') {
    return { status: 200, headers: {}, text: JSON.stringify({ data: { viewer, organization: { id: 'org-acme' } } }) };
  }
  if (req.url.startsWith('https://api.plane.so/auth/o/app-installation/')) {
    const id = new URL(req.url).searchParams.get('id')!;
    return { status: 200, headers: {}, text: JSON.stringify([{ id, workspace_detail: { slug: 'acme-plane' } }]) };
  }
  const form = new URLSearchParams(req.body ?? '');
  if (req.url === 'https://api.linear.app/oauth/revoke') { revoked.push(form.get('token')!); return { status: 200, headers: {}, text: '' }; }
  tokenCalls.push({ url: req.url, form });
  return tokenReply(form);
});

// Provider fake: remembers which credential it was built with.
const usedAuth: ProviderAuth[] = [];
const fake = (a: ProviderAuth): Provider => {
  usedAuth.push(a);
  return {
    kind: 'linear', fields: ['title'], webhookScope: 'link', nativeAttribution: a.oauth,
    toMarkdown: (s) => s, fromMarkdown: (s) => s, newRemoteId: () => null,
    whoami: async () => ({ id: 'app-user', name: 'vBot', email: null, orgName: 'Acme', orgId: 'org-acme' }),
    listTeams: async () => [], createTeam: async () => { throw new Error('unused'); }, teamMeta: async () => ({ states: [], labels: [] }),
    listUsers: async () => [{ id: 'lin-member', name: 'Member Elsewhere', email: 'member@other-email.test' }],
    listIssues: async () => ({ issues: [], next: null }), getIssue: async () => null,
    createIssue: async () => { throw new Error('unused'); }, updateIssue: async () => { throw new Error('unused'); },
    listComments: async () => ({ comments: [], complete: true }),
    createComment: async () => { throw new Error('unused'); }, updateComment: async () => { throw new Error('unused'); }, deleteComment: async () => undefined,
    createWebhook: async () => null, deleteWebhook: async () => undefined,
  };
};
registerProviderForTests('linear', (_i, a) => fake(a));
registerProviderForTests('plane', (i, a) => ({ ...fake(a), kind: 'plane', whoami: async () => ({ id: 'bot', name: 'vBot', email: null, orgName: i.workspaceSlug! }) }));
setGithubHttpForTests(async (req: HttpRequest) => ({
  status: 200, headers: {},
  text: req.url.includes('/repositories')
    ? JSON.stringify({ repositories: [{ full_name: 'acme/web', html_url: 'https://github.com/acme/web', default_branch: 'trunk', private: true }] })
    : JSON.stringify({ installations: [{ id: 7 }] }),
}));

let owner: Actor;
let admin2: Actor;
let member: Actor;
let ws: string;

/** Plays the browser: provider redirects to the callback, which redirects back to vBot. */
async function callback(query: Record<string, string>): Promise<URL> {
  let location = '';
  const res = { redirect: (_s: number, url: string) => { location = url; }, set: () => undefined } as never;
  await oauthCallback({ method: 'GET', query, path: '/hooks/integrations/oauth/callback' } as never, res, BASE);
  return new URL(location);
}

async function consent(actor: Actor, extra: Record<string, string> = {}) {
  const { url } = await integrationAction(actor, { action: 'oauthStart', workspaceId: ws, provider: 'linear', ...extra }) as { url: string };
  const u = new URL(url);
  return { authorize: u, back: await callback({ state: u.searchParams.get('state')!, code: `code-${randomUUID()}` }) };
}

beforeAll(async () => {
  const s = randomUUID().slice(0, 8);
  const mk = async (n: string) => {
    const u = await auth.createUser({ email: `${n}-${s}@example.test`, emailVerified: true, displayName: n });
    return { uid: u.uid, email: u.email!, via: 'web' as const };
  };
  owner = await mk('oa-owner');
  admin2 = await mk('oa-admin');
  member = await mk('oa-member');
  ws = (await createWorkspace(owner, { name: 'OAuth', slug: `oa-${s}`, kind: 'organization' })).workspaceId;
  for (const [a, role] of [[admin2, 'admin'], [member, 'member']] as const) {
    await db.doc(`workspaces/${ws}/members/${a.uid}`).set({
      userId: a.uid, role, customRoleId: null, displayName: role, email: a.email, photoURL: null, joinedAt: Date.now(), teamIds: [], deactivated: false,
    });
  }
});

beforeEach(() => {
  tokenCalls.length = 0;
  usedAuth.length = 0;
  tokenReply = () => ({ status: 200, headers: {}, text: JSON.stringify({ access_token: 'acc-1', refresh_token: 'ref-1', expires_in: 86400 }) });
});

describe('one-click connect (OAuth)', () => {
  it('offers one-click connect only to admins, with a PKCE app-actor consent URL', async () => {
    expect(await integrationAction(owner, { action: 'oauthOptions', workspaceId: ws })).toEqual({ linear: true, plane: true, github: 'https://github.com/apps/yg-test/installations/new' });
    await expect(integrationAction(member, { action: 'oauthStart', workspaceId: ws, provider: 'linear' })).rejects.toMatchObject({ code: 'permission-denied' });
    const { url } = await integrationAction(owner, { action: 'oauthStart', workspaceId: ws, provider: 'linear' }) as { url: string };
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://linear.app/oauth/authorize');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: 'lin-client', redirect_uri: `${BASE}/hooks/integrations/oauth/callback`, response_type: 'code',
      scope: 'read,write', actor: 'app', code_challenge_method: 'S256',
    });
    expect(u.searchParams.get('state')!.length).toBeGreaterThanOrEqual(40);
    const plane = new URL((await integrationAction(owner, { action: 'oauthStart', workspaceId: ws, provider: 'plane' }) as { url: string }).url);
    expect(plane.origin + plane.pathname).toBe('https://api.plane.so/auth/o/authorize-app/');
    expect(plane.searchParams.get('scope')).toBeNull(); // the app's saved permissions apply
  });

  it('connects after consent: exchanges the code with the PKCE verifier and stores tokens sealed', async () => {
    const { authorize, back } = await consent(owner);
    expect(back.pathname).toBe(`/${ws}/settings/integrations`);
    const finishId = back.searchParams.get('oauth')!;
    const i = await integrationAction(owner, { action: 'oauthFinish', workspaceId: ws, finishId }) as Integration;
    expect(i).toMatchObject({ provider: 'linear', name: 'Acme', auth: 'oauth', status: 'active' });

    const form = tokenCalls[0]!.form;
    expect(tokenCalls[0]!.url).toBe('https://api.linear.app/oauth/token');
    expect(Object.fromEntries(form)).toMatchObject({ grant_type: 'authorization_code', client_id: 'lin-client', client_secret: 'lin-secret', redirect_uri: `${BASE}/hooks/integrations/oauth/callback` });
    const challenge = createHash('sha256').update(form.get('code_verifier')!).digest('base64url');
    expect(challenge).toBe(authorize.searchParams.get('code_challenge'));
    expect(usedAuth.at(-1)).toEqual({ token: 'acc-1', oauth: true });

    const secret = (await db.doc(`_server/integrationSecrets/items/${i.id}`).get()).data()!;
    expect(secret.apiKey).toBeUndefined();
    expect(JSON.stringify(secret)).not.toContain('acc-1');
    expect(JSON.parse(open(secret.oauth, `${ws}/${i.id}/oauth`))).toMatchObject({ access: 'acc-1', refresh: 'ref-1' });
    expect((await db.doc(`_server/integrationRegistry/items/${i.id}`).get()).get('linearOrgId')).toBe('org-acme');

    // A finish id is single-use.
    await expect(integrationAction(owner, { action: 'oauthFinish', workspaceId: ws, finishId })).rejects.toMatchObject({ code: 'not-found' });
    await db.doc(`workspaces/${ws}/integrations/${i.id}`).delete();
  });

  it('refuses a consent finished by a different vBot user (login CSRF)', async () => {
    const { back } = await consent(owner);
    await expect(integrationAction(admin2, { action: 'oauthFinish', workspaceId: ws, finishId: back.searchParams.get('oauth')! }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    expect(tokenCalls).toHaveLength(0); // the code was never exchanged
  });

  it('sends the browser back with a readable error for unknown, reused or cancelled consents', async () => {
    expect((await callback({ state: 'x'.repeat(43), code: 'c' })).searchParams.get('oauthError')).toMatch(/expired/);
    const { url } = await integrationAction(owner, { action: 'oauthStart', workspaceId: ws, provider: 'linear' }) as { url: string };
    const state = new URL(url).searchParams.get('state')!;
    const cancelled = await callback({ state, error: 'access_denied' });
    expect(cancelled.searchParams.get('oauthError')).toMatch(/cancelled/);
    expect(cancelled.pathname).toBe(`/${ws}/settings/integrations`);
    expect((await callback({ state, code: 'late' })).searchParams.get('oauthError')).toMatch(/expired/); // single-use
  });

  it('refreshes expiring tokens before use and pauses the integration when access was revoked', async () => {
    const { back } = await consent(owner);
    const i = await integrationAction(owner, { action: 'oauthFinish', workspaceId: ws, finishId: back.searchParams.get('oauth')! }) as Integration;
    await db.doc(`_server/integrationSecrets/items/${i.id}`).update({ oauth: sealTokens(ws, i.id, { access: 'old', refresh: 'ref-1', expiresAt: Date.now() + 60_000 }) });
    tokenCalls.length = 0;
    tokenReply = () => ({ status: 200, headers: {}, text: JSON.stringify({ access_token: 'acc-2', refresh_token: 'ref-2', expires_in: 86400 }) });
    await loadIntegration(ws, i.id);
    expect(Object.fromEntries(tokenCalls[0]!.form)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-1' });
    expect(usedAuth.at(-1)).toEqual({ token: 'acc-2', oauth: true });
    await loadIntegration(ws, i.id); // still fresh: no second refresh
    expect(tokenCalls).toHaveLength(1);

    await db.doc(`_server/integrationSecrets/items/${i.id}`).update({ oauth: sealTokens(ws, i.id, { access: 'old', refresh: 'ref-2', expiresAt: 0 }) });
    tokenReply = () => ({ status: 400, headers: {}, text: JSON.stringify({ error: 'invalid_grant' }) });
    await expect(loadIntegration(ws, i.id)).rejects.toMatchObject({ status: 401 });
    expect((await db.doc(`workspaces/${ws}/integrations/${i.id}`).get()).data()).toMatchObject({ status: 'error', lastError: expect.stringMatching(/reconnect/) });

    // Reconnect restores it in place.
    tokenReply = () => ({ status: 200, headers: {}, text: JSON.stringify({ access_token: 'acc-3', refresh_token: 'ref-3', expires_in: 86400 }) });
    const again = await consent(owner, { integrationId: i.id });
    const fixed = await integrationAction(owner, { action: 'oauthFinish', workspaceId: ws, finishId: again.back.searchParams.get('oauth')! }) as Integration;
    expect(fixed).toMatchObject({ id: i.id, status: 'active', lastError: null, auth: 'oauth' });
  });

  it('lets any member link their own account (any email) by signing in, and refuses accounts outside the workspace', async () => {
    const { back } = await consent(owner);
    const i = await integrationAction(owner, { action: 'oauthFinish', workspaceId: ws, finishId: back.searchParams.get('oauth')! }) as Integration;

    const { url } = await integrationAction(member, { action: 'linkMeStart', workspaceId: ws, integrationId: i.id }) as { url: string };
    const u = new URL(url);
    expect(u.searchParams.get('scope')).toBe('read'); // read-only, as the person themselves
    expect(u.searchParams.get('actor')).toBeNull();
    tokenReply = () => ({ status: 200, headers: {}, text: JSON.stringify({ access_token: 'person-tok', expires_in: 86400 }) });
    const ret = await callback({ state: u.searchParams.get('state')!, code: 'person-code' });
    expect(ret.pathname).toBe(`/${ws}/settings/linked-accounts`);
    const r = await integrationAction(member, { action: 'oauthFinish', workspaceId: ws, finishId: ret.searchParams.get('oauth')! }) as { linked: { email: string } };
    expect(r.linked.email).toBe('member@other-email.test');
    expect(revoked).toContain('person-tok'); // the sign-in is not kept
    const sec = await db.doc(`_server/integrationSecrets/items/${i.id}`).get();
    expect(JSON.stringify(sec.data())).not.toContain('person-tok');

    const mine = await integrationAction(member, { action: 'myAccounts', workspaceId: ws }) as { integrationId: string; canSelfLink: boolean; accounts: { remoteUserId: string; match: string }[] }[];
    expect(mine.find((m) => m.integrationId === i.id)).toMatchObject({ canSelfLink: true, accounts: [{ remoteUserId: 'lin-member', match: 'self' }] });

    // An account that isn't in the connected Linear workspace can't be linked.
    viewer = { id: 'lin-stranger', name: 'Stranger', email: 'x@else.test' };
    const again = await integrationAction(member, { action: 'linkMeStart', workspaceId: ws, integrationId: i.id }) as { url: string };
    const ret2 = await callback({ state: new URL(again.url).searchParams.get('state')!, code: 'c2' });
    await expect(integrationAction(member, { action: 'oauthFinish', workspaceId: ws, finishId: ret2.searchParams.get('oauth')! }))
      .rejects.toMatchObject({ code: 'permission-denied' });
    // A member can't finish an admin "connect" consent.
    const { back: b3 } = await consent(owner);
    await expect(integrationAction(member, { action: 'oauthFinish', workspaceId: ws, finishId: b3.searchParams.get('oauth')! }))
      .rejects.toMatchObject({ code: 'permission-denied' });
  });
});

describe('one-click Plane and GitHub', () => {
  const planeConsent = async (actor: Actor, workspaceId: string, installation: string) => {
    const { url } = await integrationAction(actor, { action: 'oauthStart', workspaceId, provider: 'plane' }) as { url: string };
    const back = await callback({ state: new URL(url).searchParams.get('state')!, app_installation_id: installation });
    return integrationAction(actor, { action: 'oauthFinish', workspaceId, finishId: back.searchParams.get('oauth')! }) as Promise<Integration>;
  };

  it('connects the Plane workspace chosen on the consent screen, with a bot token', async () => {
    const installation = randomUUID();
    const i = await planeConsent(owner, ws, installation);
    expect(i).toMatchObject({ provider: 'plane', workspaceSlug: 'acme-plane', auth: 'oauth', status: 'active' });
    expect(Object.fromEntries(tokenCalls[0]!.form)).toEqual({ grant_type: 'client_credentials', app_installation_id: installation });
    const secret = (await db.doc(`_server/integrationSecrets/items/${i.id}`).get()).data()!;
    expect(JSON.parse(open(secret.oauth, `${ws}/${i.id}/oauth`))).toMatchObject({ access: 'acc-1', installationId: installation });

    // Someone with no rights in this workspace can't attach the same installation to their own.
    const other = (await createWorkspace(member, { name: 'Other', slug: `ot-${randomUUID().slice(0, 8)}`, kind: 'organization' })).workspaceId;
    await expect(planeConsent(member, other, installation)).rejects.toMatchObject({ code: 'permission-denied' });
  });

  it('lists GitHub repositories after sign-in without storing the token', async () => {
    const { url } = await integrationAction(owner, { action: 'githubStart', workspaceId: ws }) as { url: string };
    expect(new URL(url).origin).toBe('https://github.com');
    await expect(integrationAction(member, { action: 'githubStart', workspaceId: ws })).rejects.toMatchObject({ code: 'permission-denied' });
    const back = await callback({ state: new URL(url).searchParams.get('state')!, code: 'gh-code' });
    const finishId = back.searchParams.get('github')!;
    expect(await integrationAction(owner, { action: 'githubRepos', workspaceId: ws, finishId }))
      .toEqual([{ fullName: 'acme/web', url: 'https://github.com/acme/web', defaultBranch: 'trunk', private: true }]);
    await expect(integrationAction(owner, { action: 'githubRepos', workspaceId: ws, finishId })).rejects.toMatchObject({ code: 'not-found' });
  });
});

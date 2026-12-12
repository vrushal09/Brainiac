/**
 * "Connect with Linear / Plane" (OAuth 2.0 authorization code). docs/INTEGRATIONS.md § One-click connect.
 *
 * Flow (login-CSRF safe):
 *  1. `oauthStart` (callable, admin): stores a single-use state bound to the vBot user + workspace and returns
 *     the provider's consent URL (Linear: PKCE S256, actor=app).
 *  2. The provider redirects the browser to `/hooks/integrations/oauth/callback` (Hosting → integrationHook).
 *     The callback only records the authorization code and sends the browser back to vBot with a one-time id.
 *  3. The signed-in vBot page calls `oauthFinish`; the server checks it is the same vBot user who started, then
 *     exchanges the code and stores the tokens sealed (crypto.ts). A consent completed in someone else's
 *     browser therefore can't attach their Linear/Plane account to the attacker's workspace.
 *
 * Plane is an app install: the person picks the workspace on Plane's consent screen, the callback carries
 * `app_installation_id`, and vBot gets a bot token for it (no refresh token; the same grant is repeated).
 * GitHub (repository picker, github.ts) reuses the same state/finish steps.
 *
 * App credentials come from the `INTEGRATION_OAUTH` secret: JSON
 * `{"linear":{"clientId","clientSecret","webhookSecret"?},"plane":{"clientId","clientSecret"},
 *   "github":{"clientId","clientSecret","appSlug"}}`.
 * Access tokens last ~24 h; credentialFor() refreshes them (the 5-minute scheduler keeps refresh tokens alive).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Request, Response } from '../platform/https.js';
import { PLANE_CLOUD_API, type Integration, type IntegrationProvider } from '@yg/domain';
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { open, seal, sha256 } from './crypto.js';
import { publicHttps, type Http } from './http.js';
import type { ProviderAuth } from './providers/types.js';
import { ProviderError } from './providers/types.js';
import { integrationRef, oauthStates, secretRef, type StoredSecret, type TokenSet } from './store.js';

export const OAUTH_CALLBACK_PATH = '/hooks/integrations/oauth/callback';
const STATE_TTL_MS = 10 * 60_000;
const ID = /^[A-Za-z0-9_-]{1,128}$/;

interface AppCredentials { clientId: string; clientSecret: string; webhookSecret?: string; appSlug?: string; /** GitHub only: needed to raise and merge pull requests. */ appId?: string; privateKey?: string }
type OAuthConfig = Partial<Record<IntegrationProvider | 'github', AppCredentials>>;

let httpImpl: Http = publicHttps;
/** Test hook. */
export function setOAuthHttpForTests(h: Http) { httpImpl = h; }

export function oauthConfig(env: NodeJS.ProcessEnv = process.env): OAuthConfig {
  const raw = env.INTEGRATION_OAUTH?.trim();
  if (!raw) return {};
  try {
    const j = JSON.parse(raw) as Record<string, Partial<AppCredentials>>;
    const out: OAuthConfig = {};
    for (const p of ['linear', 'plane', 'github'] as const) {
      const c = j[p];
      if (c && typeof c.clientId === 'string' && c.clientId && typeof c.clientSecret === 'string' && c.clientSecret) {
        // GitHub also needs the app's slug: it is where people choose which repositories vBot can see.
        if (p === 'github' && !(typeof c.appSlug === 'string' && /^[a-z0-9-]{1,100}$/i.test(c.appSlug))) continue;
        out[p] = {
          clientId: c.clientId, clientSecret: c.clientSecret,
          ...(typeof c.webhookSecret === 'string' && c.webhookSecret ? { webhookSecret: c.webhookSecret } : {}),
          ...(p === 'github' ? { appSlug: c.appSlug } : {}),
          ...(p === 'github' && /^\d{1,12}$/.test(String(c.appId ?? '')) && typeof c.privateKey === 'string' ? { appId: String(c.appId), privateKey: c.privateKey } : {}),
        };
      }
    }
    return out;
  } catch {
    console.error('INTEGRATION_OAUTH is not valid JSON');
    return {};
  }
}

const ENDPOINTS: Record<IntegrationProvider, { authorize: string; token: string }> = {
  linear: { authorize: 'https://linear.app/oauth/authorize', token: 'https://api.linear.app/oauth/token' },
  plane: { authorize: `${PLANE_CLOUD_API}/auth/o/authorize-app/`, token: `${PLANE_CLOUD_API}/auth/o/token/` },
};

const b64url = (b: Buffer) => b.toString('base64url');

/** connect = create/reconnect an integration; identity = a member proves which remote account is theirs (token discarded). */
export interface StartInput { provider: IntegrationProvider; integrationId?: string; purpose?: 'connect' | 'identity' }

/** Stores the single-use state bound to this vBot user and workspace. */
async function createState(uid: string, ws: string, fields: { provider: IntegrationProvider | 'github'; integrationId: string | null; purpose: 'connect' | 'identity' | 'repos' }) {
  const state = b64url(randomBytes(32));
  const verifier = b64url(randomBytes(48));
  const t = now();
  await oauthStates.doc(sha256(`state:${state}`)).create({
    kind: 'state', uid, workspaceId: ws, ...fields, verifier: seal(verifier, `oauth/${ws}/${uid}`),
    createdAt: t, expireAt: new Date(t + STATE_TTL_MS),
  });
  return { state, verifier };
}

/** Returns the consent URL. The caller has already checked `integrations.manage`. */
export async function startOAuth(uid: string, ws: string, input: StartInput, base: string): Promise<{ url: string }> {
  const app = oauthConfig()[input.provider];
  if (!app) throw new AppError('failed-precondition', 'One-click connect is not set up on this server; use an API key');
  const { state, verifier } = await createState(uid, ws, { provider: input.provider, integrationId: input.integrationId ?? null, purpose: input.purpose ?? 'connect' });
  const redirectUri = base + OAUTH_CALLBACK_PATH;
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: 'code', state });
  const identity = input.purpose === 'identity';
  if (input.provider === 'linear') {
    // Connect: app actor (vBot acts as its own app user, so comments show "Name (via vBot)"); read+write covers
    // issues/comments. Identity: the person's own read-only sign-in, used once to learn who they are.
    q.set('scope', identity ? 'read' : 'read,write');
    if (!identity) q.set('actor', 'app');
    q.set('prompt', 'consent');
    q.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()));
    q.set('code_challenge_method', 'S256');
  } else {
    // An app install takes the permissions saved on the app: naming scopes here got `invalid_scope` from Plane.
    if (identity) q.set('scope', 'profile:read');
  }
  return { url: `${ENDPOINTS[input.provider].authorize}?${q.toString()}` };
}

/** "Connect with Git": GitHub's sign-in page, where the person chooses the account. */
export async function startGithub(uid: string, ws: string, base: string): Promise<{ url: string }> {
  const app = oauthConfig().github;
  if (!app) throw new AppError('failed-precondition', 'One-click GitHub connect is not set up on this server');
  const { state } = await createState(uid, ws, { provider: 'github', integrationId: null, purpose: 'repos' });
  const q = new URLSearchParams({ client_id: app.clientId, redirect_uri: base + OAUTH_CALLBACK_PATH, state });
  return { url: `https://github.com/login/oauth/authorize?${q.toString()}` };
}

/** GET /hooks/integrations/oauth/callback — records the code and returns the browser to vBot. */
export async function oauthCallback(req: Request, res: Response, base: string): Promise<void> {
  const q = req.query as Record<string, unknown>;
  const state = typeof q.state === 'string' && q.state.length <= 128 ? q.state : '';
  const code = typeof q.code === 'string' && q.code.length <= 1024 ? q.code : '';
  const installationId = typeof q.app_installation_id === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(q.app_installation_id) ? q.app_installation_id : null;
  const back = (ws: string | null, params: Record<string, string>, page = 'integrations') =>
    res.redirect(302, `${base}/${ws && ID.test(ws) ? `${ws}/settings/${page}` : ''}?${new URLSearchParams(params).toString()}`);
  if (!state) { back(null, { oauthError: 'The sign-in link was incomplete. Try connecting again.' }); return; }
  const stateRef = oauthStates.doc(sha256(`state:${state}`));
  const finishId = b64url(randomBytes(32));
  const expired = 'This sign-in link has expired. Try connecting again.';
  let outcome: { ws: string | null; error: string | null; page?: string; param?: 'oauth' | 'github' };
  try {
    // Every outcome consumes the state (no throw inside, so the delete always commits).
    outcome = await db.runTransaction(async (tx) => {
      const s = await tx.get(stateRef);
      if (!s.exists || s.get('kind') !== 'state') return { ws: null, error: expired };
      tx.delete(stateRef);
      const w = s.get('workspaceId') as string;
      const page = s.get('purpose') === 'identity' ? 'linked-accounts' : 'integrations';
      if ((s.get('expireAt') as { toMillis(): number }).toMillis() < Date.now()) return { ws: w, error: expired, page };
      const install = s.get('provider') === 'plane' ? installationId : null;
      // Only a declined consent is a cancellation; anything else names the provider's error code.
      const refused = typeof q.error === 'string' && /^[a-z_]{1,40}$/.test(q.error) && q.error !== 'access_denied' ? q.error : null;
      if (!code && !install) return { ws: w, error: refused ? `The sign-in was refused (${refused}).${refused === 'invalid_scope' ? " Check that vBot's app has all the required permissions." : ''}` : 'Connection was cancelled.', page };
      const t = now();
      tx.create(oauthStates.doc(sha256(`finish:${finishId}`)), {
        ...s.data(), kind: 'finish', code: seal(code, `oauth/${w}/${s.get('uid') as string}`), installationId: install, createdAt: t, expireAt: new Date(t + STATE_TTL_MS),
      });
      return { ws: w, error: null, page, param: s.get('purpose') === 'repos' ? 'github' : 'oauth' };
    });
  } catch (e) {
    console.error('Integration OAuth callback failed', e instanceof Error ? e.message : e);
    outcome = { ws: null, error: 'Connection failed. Try again.' };
  }
  back(outcome.ws, outcome.error ? { oauthError: outcome.error } : { [outcome.param ?? 'oauth']: finishId }, outcome.page);
}

/** Consumes a finished consent. Must be called by the same vBot user, for the same workspace. */
async function consumeFinish(uid: string, ws: string, finishId: string) {
  const ref = oauthStates.doc(sha256(`finish:${finishId}`));
  const d = await db.runTransaction(async (tx) => {
    const s = await tx.get(ref);
    if (!s.exists || s.get('kind') !== 'finish') throw new AppError('not-found', 'This connection attempt has expired. Try connecting again.');
    tx.delete(ref);
    return s.data()!;
  });
  if (d.uid !== uid || d.workspaceId !== ws) throw new AppError('permission-denied', 'This connection was started by someone else. Start it again yourself.');
  if ((d.expireAt as { toMillis(): number }).toMillis() < Date.now()) throw new AppError('failed-precondition', 'This connection attempt has expired. Try connecting again.');
  return d;
}

export async function takeFinished(uid: string, ws: string, finishId: string, base: string) {
  const d = await consumeFinish(uid, ws, finishId);
  if (d.purpose === 'repos') throw new AppError('invalid-argument', 'This sign-in was for choosing a repository');
  const provider = d.provider as IntegrationProvider;
  const purpose = (d.purpose === 'identity' ? 'identity' : 'connect') as 'connect' | 'identity';
  let tokens: TokenSet;
  let workspaceSlug: string | null = null;
  if (provider === 'plane' && purpose === 'connect') {
    if (!d.installationId) throw new AppError('failed-precondition', 'Plane did not say which workspace you chose. Try connecting again.');
    tokens = await planeBotToken(d.installationId as string);
    workspaceSlug = await planeWorkspaceSlug(d.installationId as string, tokens.access);
  } else {
    tokens = await exchange(provider, {
      grant_type: 'authorization_code', code: open(d.code, `oauth/${ws}/${uid}`), redirect_uri: base + OAUTH_CALLBACK_PATH,
      ...(provider === 'linear' ? { code_verifier: open(d.verifier, `oauth/${ws}/${uid}`) } : {}),
    });
  }
  return { provider, tokens, workspaceSlug, integrationId: d.integrationId as string | null, purpose };
}

/** Finishes "Connect with Git": a short-lived user token, used once to list repositories and never stored. */
export async function takeGithubToken(uid: string, ws: string, finishId: string, base: string): Promise<string> {
  const d = await consumeFinish(uid, ws, finishId);
  const app = oauthConfig().github;
  if (d.provider !== 'github' || !app) throw new AppError('failed-precondition', 'One-click GitHub connect is not set up on this server');
  const res = await httpImpl({
    url: 'https://github.com/login/oauth/access_token', method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'vBot' },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, code: open(d.code, `oauth/${ws}/${uid}`), redirect_uri: base + OAUTH_CALLBACK_PATH }).toString(),
  });
  let token: unknown;
  try { token = (JSON.parse(res.text) as { access_token?: unknown }).access_token; } catch { /* handled below */ }
  if (res.status >= 400 || typeof token !== 'string' || !token) throw new AppError('failed-precondition', 'GitHub sign-in failed. Try connecting again.');
  return token;
}

const planeBotToken = async (installationId: string): Promise<TokenSet> => ({
  ...await exchange('plane', { grant_type: 'client_credentials', app_installation_id: installationId }),
  installationId,
});

async function planeWorkspaceSlug(installationId: string, token: string): Promise<string> {
  const res = await httpImpl({
    url: `${PLANE_CLOUD_API}/auth/o/app-installation/?id=${encodeURIComponent(installationId)}`, method: 'GET',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
  });
  let slug: unknown;
  try {
    const list = JSON.parse(res.text) as { id?: string; workspace_detail?: { slug?: string } }[];
    slug = list.find((x) => x.id === installationId)?.workspace_detail?.slug;
  } catch { /* handled below */ }
  if (res.status >= 400 || typeof slug !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(slug)) throw new ProviderError(`Plane didn't say which workspace you chose (${res.status})`, 502);
  return slug;
}

async function exchange(provider: IntegrationProvider, params: Record<string, string>): Promise<TokenSet> {
  const app = oauthConfig()[provider];
  if (!app) throw new AppError('failed-precondition', 'One-click connect is not set up on this server');
  // The client-credentials grant (Plane bot) authenticates with a Basic header instead of body fields.
  const basic = params.grant_type === 'client_credentials';
  const body = new URLSearchParams(basic ? params : { ...params, client_id: app.clientId, client_secret: app.clientSecret });
  const res = await httpImpl({
    url: ENDPOINTS[provider].token, method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json',
      ...(basic ? { Authorization: `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString('base64')}` } : {}),
    },
    body: body.toString(),
  });
  let j: { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string } = {};
  try { j = JSON.parse(res.text) as typeof j; } catch { /* handled below */ }
  if (res.status >= 400 || !j.access_token) {
    const label = provider === 'linear' ? 'Linear' : 'Plane';
    if (res.status === 400 || res.status === 401) throw new ProviderError(`${label} access was revoked or expired — reconnect`, 401);
    throw new ProviderError(`${label} sign-in failed (${res.status})`, res.status >= 500 ? 503 : 502);
  }
  return {
    access: j.access_token, refresh: j.refresh_token ?? params.refresh_token ?? null,
    expiresAt: Date.now() + Math.max(60, Number(j.expires_in) || 86_400) * 1000,
  };
}

/** Who signed in, from an identity-purpose token. The token is then revoked (Linear) and never stored. */
export async function fetchIdentity(provider: IntegrationProvider, token: string): Promise<{ id: string; name: string; email: string | null; orgId: string | null }> {
  const label = provider === 'linear' ? 'Linear' : 'Plane';
  const res = provider === 'linear'
    ? await httpImpl({
      url: 'https://api.linear.app/graphql', method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'query { viewer { id name email } organization { id } }' }),
    })
    : await httpImpl({ url: `${PLANE_CLOUD_API}/api/v1/users/me/`, method: 'GET', headers: { Authorization: `Bearer ${token}` } });
  if (res.status >= 400) throw new ProviderError(`${label} didn't share who you are (${res.status})`, 502);
  let out: { id: string; name: string; email: string | null; orgId: string | null } | null = null;
  try {
    if (provider === 'linear') {
      const j = JSON.parse(res.text) as { data?: { viewer?: { id: string; name: string; email?: string | null }; organization?: { id: string } } };
      const v = j.data?.viewer;
      if (v?.id) out = { id: v.id, name: v.name, email: v.email?.toLowerCase() ?? null, orgId: j.data?.organization?.id ?? null };
    } else {
      const j = JSON.parse(res.text) as { id?: string; display_name?: string; first_name?: string; last_name?: string; email?: string };
      if (j.id) out = { id: j.id, name: j.display_name || [j.first_name, j.last_name].filter(Boolean).join(' ') || 'Plane user', email: j.email?.toLowerCase() ?? null, orgId: null };
    }
  } catch { /* handled below */ }
  if (provider === 'linear') {
    await httpImpl({ url: 'https://api.linear.app/oauth/revoke', method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: `Bearer ${token}` }, body: new URLSearchParams({ token }).toString() })
      .catch(() => undefined);
  }
  if (!out || !/^[A-Za-z0-9-]{1,64}$/.test(out.id)) throw new ProviderError(`${label} didn't share who you are`, 502);
  return out;
}

export const sealTokens = (ws: string, integrationId: string, t: TokenSet) => seal(JSON.stringify(t), `${ws}/${integrationId}/oauth`);
const openTokens = (ws: string, integrationId: string, s: StoredSecret) => JSON.parse(open(s.oauth!, `${ws}/${integrationId}/oauth`)) as TokenSet;

/**
 * The credential to call the provider with. OAuth tokens are refreshed when they expire within 10 minutes;
 * a short database lease keeps concurrent instances from refreshing at the same time.
 */
export async function credentialFor(ws: string, integration: Integration, secret: StoredSecret): Promise<ProviderAuth> {
  if (!secret.oauth) {
    if (!secret.apiKey) throw new ProviderError('No credentials stored — reconnect', 401);
    return { token: open(secret.apiKey, `${ws}/${integration.id}`), oauth: false };
  }
  const ref = secretRef(integration.id);
  for (let attempt = 0; attempt < 6; attempt++) {
    const decision = await db.runTransaction(async (tx) => {
      const s = (await tx.get(ref)).data() as StoredSecret | undefined;
      if (!s?.oauth || s.workspaceId !== ws) throw new ProviderError('No credentials stored — reconnect', 401);
      const t = openTokens(ws, integration.id, s);
      if (t.expiresAt > Date.now() + 10 * 60_000) return { kind: 'use', tokens: t } as const;
      if ((s.refreshLockUntil ?? 0) > Date.now()) return { kind: 'wait' } as const;
      tx.update(ref, { refreshLockUntil: Date.now() + 30_000 });
      return { kind: 'refresh', tokens: t } as const;
    });
    if (decision.kind === 'use') return { token: decision.tokens.access, oauth: true };
    if (decision.kind === 'wait') { await new Promise((r) => setTimeout(r, 1500)); continue; }
    const current = decision.tokens;
    try {
      let next: TokenSet;
      if (current.installationId) next = await planeBotToken(current.installationId);
      else if (current.refresh) next = await exchange(integration.provider, { grant_type: 'refresh_token', refresh_token: current.refresh });
      else throw new ProviderError(`${integration.provider === 'linear' ? 'Linear' : 'Plane'} access expired — reconnect`, 401);
      await ref.update({ oauth: sealTokens(ws, integration.id, next), refreshLockUntil: 0 });
      return { token: next.access, oauth: true };
    } catch (e) {
      await ref.update({ refreshLockUntil: 0 }).catch(() => undefined);
      if (e instanceof ProviderError && e.auth) {
        await integrationRef(ws, integration.id).update({ status: 'error', lastError: e.message, updatedAt: now() }).catch(() => undefined);
      }
      throw e;
    }
  }
  throw new ProviderError('Token refresh is taking too long; will retry', 503);
}

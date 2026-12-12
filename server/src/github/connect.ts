/**
 * Sign-in to GitHub with the OAuth device flow: vBot shows a code, the person approves it on github.com, and the
 * token is kept encrypted on this PC. It needs only an OAuth app's client ID: no secret and no public address.
 */
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { open, seal, type Sealed } from './crypto.js';
import { githubHeaders, githubHttp } from './http.js';

const SCOPE = 'repo';

/** `_server/github/items/{ws}`: not readable by the page. */
interface Stored { clientId?: string; login?: string; token?: Sealed | null; device?: { code: Sealed; expiresAt: number } | null }

const ref = (ws: string) => db.doc(`_server/github/items/${ws}`);
const load = async (ws: string) => ((await ref(ws).get()).data() ?? {}) as Stored;
const clientIdOf = (s: Stored) => process.env.YG_GITHUB_CLIENT_ID?.trim() || s.clientId || null;

export async function githubStatus(ws: string): Promise<{ clientId: string | null; login: string | null }> {
  const s = await load(ws);
  return { clientId: clientIdOf(s), login: s.token ? s.login ?? null : null };
}

async function post(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await githubHttp({
    url, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': 'vBot' },
    body: new URLSearchParams(body).toString(),
  });
  try { return JSON.parse(res.text) as Record<string, unknown>; } catch { return {}; }
}

export async function startGithubSignIn(ws: string, givenClientId?: string) {
  const s = await load(ws);
  const clientId = givenClientId || clientIdOf(s);
  if (!clientId) throw new AppError('failed-precondition', 'Enter your GitHub OAuth app’s client ID first');
  const r = await post('https://github.com/login/device/code', { client_id: clientId, scope: SCOPE });
  const { device_code: code, user_code: userCode, verification_uri: verificationUri } = r;
  if (typeof code !== 'string' || typeof userCode !== 'string' || typeof verificationUri !== 'string' || !/^https:\/\/github\.com\//.test(verificationUri)) {
    throw new AppError('failed-precondition', 'GitHub refused the sign-in. Check the client ID and that “Enable Device Flow” is ticked on the OAuth app.');
  }
  const expiresIn = Number(r.expires_in) || 900;
  await ref(ws).set({ clientId, device: { code: seal(code, `github-device/${ws}`), expiresAt: now() + expiresIn * 1000 } }, { merge: true });
  return { userCode, verificationUri, interval: Number(r.interval) || 5, expiresIn };
}

/** Asks GitHub whether the code was approved yet. `login` is set once it was. */
export async function pollGithubSignIn(ws: string): Promise<{ login: string | null; slowDown: boolean }> {
  const s = await load(ws);
  const clientId = clientIdOf(s);
  if (!s.device || !clientId || s.device.expiresAt < now()) throw new AppError('failed-precondition', 'The code expired. Connect again.');
  const r = await post('https://github.com/login/oauth/access_token', {
    client_id: clientId, device_code: open(s.device.code, `github-device/${ws}`), grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  if (r.error === 'authorization_pending' || r.error === 'slow_down') return { login: null, slowDown: r.error === 'slow_down' };
  if (typeof r.access_token !== 'string') {
    await ref(ws).set({ device: null }, { merge: true });
    throw new AppError('failed-precondition', r.error === 'access_denied' ? 'You declined the sign-in on GitHub' : 'GitHub sign-in failed. Connect again.');
  }
  const me = await githubHttp({ url: 'https://api.github.com/user', method: 'GET', headers: githubHeaders(r.access_token) });
  const login = me.status < 300 ? (JSON.parse(me.text) as { login?: string }).login : undefined;
  if (!login) throw new AppError('failed-precondition', 'GitHub sign-in failed. Connect again.');
  await ref(ws).set({ login, token: seal(r.access_token, `github/${ws}`), device: null }, { merge: true });
  return { login, slowDown: false };
}

/** Forgets the token here. The authorization can also be revoked on github.com. */
export async function disconnectGithub(ws: string) {
  await ref(ws).set({ login: null, token: null, device: null }, { merge: true });
}

export async function githubToken(ws: string): Promise<string> {
  const s = await load(ws);
  if (!s.token) throw new AppError('failed-precondition', 'Connect GitHub first (Settings → Integrations)');
  return open(s.token, `github/${ws}`);
}

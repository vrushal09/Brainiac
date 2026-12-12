/**
 * GitHub access through the GitHub CLI signed in on this PC (`gh auth login` is GitHub's own OAuth sign-in).
 * vBot stores no token: it asks the CLI for it when needed, for workspaces that chose to connect.
 */
import { execFile } from 'node:child_process';
import { db } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { githubHeaders, githubHttp } from './http.js';

/** The CLI's current token, or null when it isn't installed or signed in. */
export type CliToken = () => Promise<string | null>;
const ghToken: CliToken = () => new Promise((resolve) => {
  execFile('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve((!error && stdout.trim()) || null));
});
let cliToken = ghToken;
/** Test hook. */
export function setGithubCliForTests(t: CliToken) { cliToken = t; }

/** `_server/github/items/{ws}`: not readable by the page. */
const ref = (ws: string) => db.doc(`_server/github/items/${ws}`);
const connected = async (ws: string) => (await ref(ws).get()).get('connected') === true;

const SIGN_IN = 'Sign in to the GitHub CLI on this PC first: run “gh auth login”';

async function login(token: string): Promise<string> {
  const res = await githubHttp({ url: 'https://api.github.com/user', method: 'GET', headers: githubHeaders(token) });
  const name = res.status < 300 ? (JSON.parse(res.text) as { login?: string }).login : undefined;
  if (!name) throw new AppError('failed-precondition', 'GitHub refused the CLI’s sign-in. Run “gh auth login” again.');
  return name;
}

export async function githubStatus(ws: string): Promise<{ login: string | null }> {
  if (!await connected(ws)) return { login: null };
  const token = await cliToken();
  return { login: token ? await login(token).catch(() => null) : null };
}

export async function connectGithub(ws: string): Promise<{ login: string }> {
  const token = await cliToken();
  if (!token) throw new AppError('failed-precondition', SIGN_IN);
  const name = await login(token);
  await ref(ws).set({ connected: true });
  return { login: name };
}

/** vBot stops using the sign-in. The CLI itself stays signed in. */
export async function disconnectGithub(ws: string) {
  await ref(ws).set({ connected: false });
}

export async function githubToken(ws: string): Promise<string> {
  if (!await connected(ws)) throw new AppError('failed-precondition', 'Connect GitHub first (Settings → Integrations)');
  const token = await cliToken();
  if (!token) throw new AppError('failed-precondition', SIGN_IN);
  return token;
}

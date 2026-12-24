/**
 * GitHub access, for workspaces that chose to connect. With Firebase on, the token comes from “Sign in with
 * GitHub” in the page and is kept in the data folder (never copied to the cloud). Otherwise it is the GitHub CLI's
 * sign-in on this PC, and Brainiac stores nothing.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '@brainiac/localdb/admin';
import { db } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { githubHeaders, githubHttp, TransportError } from './http.js';

/** The CLI's current token, or null when it isn't installed or signed in. */
export type CliToken = () => Promise<string | null>;
const ghToken: CliToken = () => new Promise((resolve) => {
  execFile('gh', ['auth', 'token', '--hostname', 'github.com'], { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve((!error && stdout.trim()) || null));
});

/** Starts the CLI's own browser sign-in and returns the one-time code to approve on github.com. */
export type CliSignIn = () => Promise<{ code: string; url: string }>;
const NO_CLI = 'Install the GitHub CLI (cli.github.com), then connect again';
let signingIn: ChildProcess | null = null;
const ghSignIn: CliSignIn = () => new Promise((resolve, reject) => {
  signingIn?.kill();
  const child = spawn('gh', ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  signingIn = child;
  let output = '';
  const read = (chunk: Buffer) => {
    output += chunk.toString('utf8');
    const code = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(output)?.[1];
    const url = /https:\/\/github\.com\/login\/device/.exec(output)?.[0];
    if (code && url) resolve({ code, url });
  };
  child.stdout.on('data', read);
  child.stderr.on('data', read);
  child.on('error', () => reject(new AppError('failed-precondition', NO_CLI)));
  child.on('exit', () => reject(new AppError('failed-precondition', 'The GitHub sign-in stopped. Try connecting again.')));
  // The code is valid for 15 minutes.
  setTimeout(() => child.kill(), 15 * 60_000).unref();
});

const tokenFile = () => join(dataDir(), 'github-token');
const oauthToken = (): string | null => {
  try { return readFileSync(tokenFile(), 'utf8').trim() || null; } catch { return null; }
};
const currentToken = async () => oauthToken() ?? await cliToken();

let cliToken = ghToken;
let cliSignIn = ghSignIn;
/** Test hook. */
export function setGithubCliForTests(token: CliToken, signIn: CliSignIn) { cliToken = token; cliSignIn = signIn; }

/**
 * The sign-in belongs to the person at this PC, not to a workspace. `_server/github/items/{id}` is not readable
 * by the page; older installs have one record per workspace, and any connected one still counts.
 */
const items = () => db.collection('_server/github/items');
const PERSON = 'person';
const connected = async () => !(await items().where('connected', '==', true).limit(1).get()).empty;

const SIGN_IN = 'The GitHub CLI is signed out. Connect GitHub again (Profile → Integrations)';

async function login(token: string): Promise<string> {
  const res = await githubHttp({ url: 'https://api.github.com/user', method: 'GET', headers: githubHeaders(token) }).catch((e: unknown) => {
    if (e instanceof TransportError) throw new AppError('failed-precondition', `Cannot reach GitHub: ${e.message}`);
    throw e;
  });
  const name = res.status < 300 ? (JSON.parse(res.text) as { login?: string }).login : undefined;
  if (!name) throw new AppError('failed-precondition', 'GitHub refused the CLI’s sign-in. Run “gh auth login”, then connect again.');
  return name;
}

export async function githubStatus(): Promise<{ login: string | null }> {
  if (!await connected()) return { login: null };
  const token = await currentToken();
  return { login: token ? await login(token).catch(() => null) : null };
}

/** Connected at once when the CLI is already signed in; otherwise returns the code of a new sign-in. */
export async function connectGithub(oauth?: string): Promise<{ login: string } | { login: null; code: string; url: string }> {
  if (oauth) {
    const name = await login(oauth);
    mkdirSync(dataDir(), { recursive: true });
    writeFileSync(tokenFile(), oauth, { mode: 0o600 });
    await items().doc(PERSON).set({ connected: true });
    return { login: name };
  }
  const token = await currentToken();
  const result = token ? { login: await login(token) } : { login: null, ...await cliSignIn() };
  await items().doc(PERSON).set({ connected: true });
  return result;
}

/** Brainiac stops using the sign-in and forgets a token it was given. The CLI itself stays signed in. */
export async function disconnectGithub() {
  const all = await items().limit(200).get();
  await Promise.all(all.docs.map((d) => d.ref.set({ connected: false })));
  rmSync(tokenFile(), { force: true });
}

export async function githubToken(): Promise<string> {
  if (!await connected()) throw new AppError('failed-precondition', 'Connect GitHub first (Profile → Integrations)');
  const token = await currentToken();
  if (!token) throw new AppError('failed-precondition', SIGN_IN);
  return token;
}

/** The connection to the Brainiac server on this PC: who you are, the database and file uploads. */
import type { Database } from '@brainiac/localdb/client';

export interface LocalUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

let token = '';

export const auth: { currentUser: (LocalUser & { getIdToken(): Promise<string> }) | null } = { currentUser: null };

type Session = { uid: string; email?: string; displayName?: string; photoURL?: string | null; token: string };

/** Whether Google sign-in (Firebase) is on for this Brainiac; with it, others can be invited. */
export let googleSignIn = false;

function adopt(session: Session): LocalUser {
  token = session.token;
  const user = { uid: session.uid, email: session.email ?? null, displayName: session.displayName ?? null, photoURL: session.photoURL ?? null };
  auth.currentUser = { ...user, getIdToken: async () => token };
  return user;
}

const KEPT = 'brainiac.session';

/** The session the server gives to its own page, or null when the person still has to sign in. */
export async function loadSession(): Promise<LocalUser | null> {
  const config = await fetch('/local/config');
  if (!config.ok) throw new Error(`The Brainiac server answered ${config.status}`);
  googleSignIn = ((await config.json()) as { signIn: boolean }).signIn;
  if (googleSignIn) {
    const kept = localStorage.getItem(KEPT);
    if (!kept) return null;
    const me = await fetch('/local/me', { headers: { Authorization: `Bearer ${kept}` } });
    return me.ok ? adopt({ ...((await me.json()) as Omit<Session, 'token'>), token: kept }) : null;
  }
  const res = await fetch('/local/session');
  if (!res.ok) throw new Error(`The Brainiac server answered ${res.status}`);
  return adopt((await res.json()) as Session);
}

type BrowserResult = { waiting?: true; error?: string; session?: Session; githubToken?: string };

/** Opens the hosted sign-in page in the browser and waits for it to hand the result back. */
async function inBrowser(provider: 'google' | 'github', onLink?: (url: string) => void): Promise<BrowserResult> {
  const { state, url } = (await postJson('/local/signin/start', { provider })) as { state: string; url: string };
  onLink?.(url);
  window.open(url, '_blank', 'noopener');
  for (;;) {
    await new Promise((done) => setTimeout(done, 1000));
    const result = (await (await fetch(`/local/signin/result?state=${encodeURIComponent(state)}`)).json()) as BrowserResult;
    if (result.error) throw new Error(result.error);
    if (!result.waiting) return result;
  }
}

export async function signInWithGoogle(onLink?: (url: string) => void): Promise<LocalUser> {
  const { session } = await inBrowser('google', onLink);
  localStorage.setItem(KEPT, session!.token);
  return adopt(session!);
}

/** A GitHub access token for repositories and pull requests, approved on github.com. */
export const githubAccessToken = async (): Promise<string> => (await inBrowser('github')).githubToken!;

export async function endSession(): Promise<void> {
  await send('/local/signout', { method: 'POST' }).catch(() => undefined);
  localStorage.removeItem(KEPT);
}

export async function signOut(): Promise<void> {
  await endSession();
  location.assign('/');
}

export class ServerError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** Sends a request with the session and turns the server's error body into a `ServerError`. */
export async function send(path: string, init: RequestInit): Promise<unknown> {
  const res = await fetch(path, { ...init, headers: { Authorization: `Bearer ${token}`, ...init.headers } });
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (!res.ok) throw new ServerError(body?.error?.code ?? 'error', body?.error?.message ?? `Request failed (${res.status})`);
  return body;
}

export const postJson = (path: string, body: unknown) =>
  send(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// One change stream serves every live query.
const listeners = new Set<(collections: string[] | null) => void>();
let stream: EventSource | null = null;

function open() {
  stream = new EventSource(`/db/changes?token=${encodeURIComponent(token)}`);
  stream.onmessage = (e) => {
    const changed = JSON.parse(e.data as string) as string[];
    listeners.forEach((listener) => listener(changed));
  };
  // Changes may have been missed while disconnected.
  let connected = false;
  stream.onopen = () => {
    if (connected) listeners.forEach((listener) => listener(null));
    connected = true;
  };
}

export const db: Database = {
  request: postJson,
  subscribe(listener) {
    listeners.add(listener);
    if (!stream) open();
    return () => {
      listeners.delete(listener);
      if (!listeners.size) { stream?.close(); stream = null; }
    };
  },
};

export async function uploadFile(path: string, file: Blob): Promise<void> {
  await send(`/files?path=${encodeURIComponent(path)}`, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: file });
}

/** The connection to the vBot server on this PC: who you are, the database and file uploads. */
import type { Database } from '@yg/localdb/client';

export interface LocalUser {
  uid: string;
  email: string | null;
  displayName: string | null;
  photoURL: string | null;
}

let token = '';

export const auth: { currentUser: (LocalUser & { getIdToken(): Promise<string> }) | null } = { currentUser: null };

/** Reads the session the server gives to its own page. */
export async function loadSession(): Promise<LocalUser> {
  const res = await fetch('/local/session');
  if (!res.ok) throw new Error(`The vBot server answered ${res.status}`);
  const session = (await res.json()) as { uid: string; email?: string; displayName?: string; photoURL?: string; token: string };
  token = session.token;
  const user = { uid: session.uid, email: session.email ?? null, displayName: session.displayName ?? null, photoURL: session.photoURL ?? null };
  auth.currentUser = { ...user, getIdToken: async () => token };
  return user;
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

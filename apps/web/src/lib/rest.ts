import { auth } from './local';
import { webOrigin } from './desktop';

/** Calls the Brainiac REST API as you. */
const BASE = '/api/v1';

/** The address a helper (brainiac-runner) connects to. In development the page is Vite's, and the server is separate. */
export const runnerUrl = () => (import.meta.env.DEV ? 'http://localhost:47100' : webOrigin());

export class RestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

export async function rest(path: string, init: { method?: string; body?: unknown; idempotencyKey?: string } = {}): Promise<Response> {
  const user = auth.currentUser;
  if (!user) throw new RestError(401, 'unauthenticated', 'Sign in required');
  const headers: Record<string, string> = { Authorization: `Bearer ${await user.getIdToken()}` };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}${path}`, {
      method: init.method ?? 'GET', headers, body: init.body === undefined ? undefined : JSON.stringify(init.body),
    });
    if (res.status === 429 && attempt < 4) { // rate limit: back off and retry
      await new Promise((r) => setTimeout(r, 2_000 * 2 ** attempt));
      continue;
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
      throw new RestError(res.status, body?.error?.code ?? 'error', body?.error?.message ?? `Request failed (${res.status})`);
    }
    return res;
  }
}

export async function restJson<T>(path: string, init?: Parameters<typeof rest>[1]): Promise<T> {
  return ((await (await rest(path, init)).json()) as { data: T }).data;
}

export function download(name: string, content: BlobPart, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

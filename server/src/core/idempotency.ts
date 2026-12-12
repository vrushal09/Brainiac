import { createHash } from 'node:crypto';
import { db, now } from './admin.js';

/** Runs fn once per (scope,key) within 24h, returning the stored result on replays. */
export async function idempotent<T>(scope: string, key: string | undefined, fn: () => Promise<T>): Promise<T> {
  if (!key) return fn();
  if (key.length > 200) key = key.slice(0, 200);
  const id = createHash('sha256').update(`${scope}\n${key}`).digest('hex');
  const ref = db.doc(`_server/idempotency/keys/${id}`);
  const existing = await ref.get();
  if (existing.exists) return existing.get('result') as T;
  const result = await fn();
  await ref.set({ result: JSON.parse(JSON.stringify(result ?? null)), createdAt: now(), expireAt: new Date(now() + 86_400_000) });
  return result;
}

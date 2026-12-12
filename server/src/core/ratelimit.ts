import { isIP } from 'node:net';
import type { Request } from '../platform/https.js';
import { db, now } from './admin.js';
import { AppError } from './errors.js';

/**
 * Fixed-window rate limiter stored in the database (_server/ratelimits).
 */
const bucketId = (key: string, windowStart: number) => `${key}:${windowStart}`.replace(/[^A-Za-z0-9_:-]/g, '_').slice(0, 1400);

export async function rateLimit(key: string, limit: number, windowMs: number): Promise<void> {
  const windowStart = Math.floor(now() / windowMs) * windowMs;
  const ref = db.doc(`_server/ratelimits/buckets/${bucketId(key, windowStart)}`);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const c = (snap.exists ? (snap.get('count') as number) : 0) + 1;
    if (c > limit) throw new AppError('resource-exhausted', 'Rate limit exceeded');
    tx.set(ref, { count: c, expireAt: new Date(windowStart + windowMs * 2) }, { merge: true });
  });
}

export const PRE_AUTH_LIMIT = 300;

function clientAddress(req: Request): string {
  const address = req.socket.remoteAddress?.replace(/^::ffff:(?=\d)/i, '') ?? '';
  return isIP(address) ? address : 'unknown';
}

function clientBucket(req: Request) {
  const windowMs = 60_000;
  const windowStart = Math.floor(now() / windowMs) * windowMs;
  const key = `ip:${clientAddress(req)}`;
  return { key, ref: db.doc(`_server/ratelimits/buckets/${bucketId(key, windowStart)}`) };
}

/**
 * Pre-authentication guard (YG-13). The IP bucket counts only FAILED authentications, so a shared
 * ingress address (e.g. Hosting's proxy) can't throttle legitimate authenticated traffic, while
 * credential-guessing from one address is cut off before any token verification. Checking is a
 * single read; nothing is written for successful or blocked requests.
 */
export async function rateLimitClient(req: Request): Promise<void> {
  const snap = await clientBucket(req).ref.get();
  if (snap.exists && (snap.get('count') as number) >= PRE_AUTH_LIMIT) throw new AppError('resource-exhausted', 'Rate limit exceeded');
}

export async function recordAuthFailure(req: Request): Promise<void> {
  const { key } = clientBucket(req);
  await rateLimit(key, PRE_AUTH_LIMIT, 60_000).catch(() => undefined);
}

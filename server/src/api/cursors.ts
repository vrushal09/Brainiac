import { createHash, randomBytes } from 'node:crypto';
import type { Result, BrainiacClient } from '@brainiac/mcp';
import { db, now } from '../core/admin.js';
import type { Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { rateIdentity } from './auth.js';

/**
 * Opaque continuation tokens. Services page with positional cursors that can contain the id
 * (and timestamp) of a scanned row the caller isn't allowed to see. API and MCP callers never get
 * those: the position is stored server-side under a random handle bound to the caller, the
 * operation and the exact query, and expires after an hour (`expireAt` is swept).
 */
const TTL_MS = 60 * 60_000;
const HANDLE = /^c_[A-Za-z0-9_-]{32}$/;
const ref = (handle: string) => db.doc(`_server/cursors/handles/${handle}`);

function queryHash(operation: string, input: Record<string, unknown>): string {
  const { cursor: _cursor, ...rest } = input;
  const canonical = JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
  return createHash('sha256').update(`${operation}\n${canonical}`).digest('base64url');
}

export async function sealCursor(actor: Actor, operation: string, input: Record<string, unknown>, cursor: string): Promise<string> {
  const handle = `c_${randomBytes(24).toString('base64url')}`;
  await ref(handle).create({
    owner: rateIdentity(actor), uid: actor.uid, query: queryHash(operation, input), cursor, expireAt: new Date(now() + TTL_MS),
  });
  return handle;
}

export async function openCursor(actor: Actor, operation: string, input: Record<string, unknown>, handle: string): Promise<string> {
  const bad = () => new AppError('invalid-argument', 'Bad or expired cursor');
  if (!HANDLE.test(handle)) throw bad();
  const snap = await ref(handle).get();
  const expireAt = snap.get('expireAt') as { toMillis(): number } | undefined;
  if (!snap.exists || !expireAt || expireAt.toMillis() < now()) throw bad();
  if (snap.get('owner') !== rateIdentity(actor) || snap.get('uid') !== actor.uid) throw bad();
  if (snap.get('query') !== queryHash(operation, input)) throw bad();
  return snap.get('cursor') as string;
}

export function withOpaqueCursors(actor: Actor, client: BrainiacClient): BrainiacClient {
  return new Proxy(client, {
    get(target, operation: string) {
      const execute = target[operation as keyof BrainiacClient] as unknown as (input?: Record<string, unknown>) => Promise<Result>;
      if (typeof execute !== 'function') return execute;
      return async (input?: Record<string, unknown>) => {
        let args = input;
        if (input && typeof input.cursor === 'string') {
          args = { ...input, cursor: await openCursor(actor, operation, input, input.cursor) };
        }
        const result = await execute(args);
        if (result && typeof result === 'object' && typeof (result as { nextCursor?: unknown }).nextCursor === 'string') {
          const next = (result as { nextCursor: string }).nextCursor;
          return { ...result, nextCursor: await sealCursor(actor, operation, input ?? {}, next) } as Result;
        }
        return result;
      };
    },
  });
}

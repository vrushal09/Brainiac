import { createHash, randomUUID } from 'node:crypto';
import type { Result } from '@brainiac/mcp';
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import { idempotent } from '../core/idempotency.js';

const ttl = 86_400_000;
const hash = (data: string) => createHash('sha256').update(data).digest('hex');

function canonicalize(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(canonicalize);
  if (input && typeof input === 'object') {
    return Object.fromEntries(Object.entries(input).sort(([a], [b]) => a.localeCompare(b))
      .map(([key, value]) => [key, canonicalize(value)]));
  }
  return input;
}

/** Reserve a key before writing; the core's check-then-write alone permits concurrent duplicates. */
export async function idempotentWrite(scope: string, key: string, input: unknown, execute: () => Promise<Result>,
  checkReplay: (result: Result) => Promise<void>) {
  if (!/^[!-~]{1,200}$/.test(key)) throw new AppError('invalid-argument', 'Invalid Idempotency-Key');
  const fingerprint = hash(JSON.stringify(canonicalize(input)));
  const ref = db.doc(`_server/idempotency/reservations/${hash(`${scope}\n${key}`)}`);
  const reservation = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const startedAt = now();
    if (snap.exists && snap.get('startedAt') + ttl > startedAt) {
      if (snap.get('fingerprint') !== fingerprint) {
        throw new AppError('already-exists', 'Idempotency-Key was used for a different request');
      }
      return { id: snap.get('id') as string, existing: true };
    }
    const id = randomUUID();
    tx.set(ref, { id, fingerprint, startedAt, expireAt: new Date(startedAt + ttl) });
    return { id, existing: false };
  });
  if (reservation.existing) {
    const result = await idempotent<Result>(reservation.id, key, async () => {
      throw new AppError('already-exists', 'A request with this key is still in progress or has an uncertain outcome');
    });
    await checkReplay(result);
    return result;
  }
  try {
    return await idempotent(reservation.id, key, execute);
  } catch (error) {
    // AppErrors are validation/authorization failures raised before a write commits.
    // Unexpected failures can occur after commit, so keep their reservation until TTL.
    if (error instanceof AppError) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.get('id') === reservation.id) tx.delete(ref);
      });
    }
    throw error;
  }
}

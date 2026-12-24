import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '@brainiac/localdb/admin';
import { HttpsError } from '../platform/https.js';
import type { ZodError, ZodType } from 'zod';

export type ErrorCode =
  | 'unauthenticated'
  | 'permission-denied'
  | 'not-found'
  | 'invalid-argument'
  | 'already-exists'
  | 'failed-precondition'
  | 'resource-exhausted'
  | 'internal';

/** Transport-neutral error; callable/REST/MCP adapters map it to their wire format. */
export class AppError extends Error {
  constructor(
    public code: ErrorCode,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const HTTP_STATUS: Record<ErrorCode, number> = {
  unauthenticated: 401,
  'permission-denied': 403,
  'not-found': 404,
  'invalid-argument': 400,
  'already-exists': 409,
  'failed-precondition': 412,
  'resource-exhausted': 429,
  internal: 500,
};

export function parse<T>(schema: ZodType<T>, input: unknown): T {
  const r = schema.safeParse(input);
  if (!r.success) throw new AppError('invalid-argument', 'Invalid input', formatZod(r.error));
  return r.data;
}

function formatZod(e: ZodError) {
  return e.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

export function toHttpsError(e: unknown): HttpsError {
  if (e instanceof HttpsError) return e;
  if (e instanceof AppError) return new HttpsError(e.code, e.message, e.details);
  console.error('Unhandled error', e);
  // The desktop app has no console to read, so the reason is kept on this PC too.
  try {
    mkdirSync(dataDir(), { recursive: true });
    appendFileSync(join(dataDir(), 'errors.log'), `${new Date().toISOString()} ${e instanceof Error ? e.stack : String(e)}\n`);
  } catch { /* logging must not replace the error */ }
  return new HttpsError('internal', 'Internal error');
}

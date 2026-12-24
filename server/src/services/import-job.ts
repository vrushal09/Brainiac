import { createHash } from 'node:crypto';
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';
import type { Actor } from '../core/authz.js';
import type { DocumentReference, DocumentSnapshot, Transaction } from '@brainiac/localdb/admin';

export const MAX_IMPORT_BYTES = 16_000_000;
export const CHUNK_BYTES = 4_000_000;
export const IMPORT_WRITES = 400;

export type ImportReport = {
  dryRun: boolean;
  rows: number;
  imported: number;
  errors: number;
  warnings: number;
  diagnostics: { row: number; level: 'error' | 'warning'; code: string }[];
  workspaceId?: string;
};

export function reportFor(dryRun: boolean, rows: number): ImportReport {
  return { dryRun, rows, imported: 0, errors: 0, warnings: 0, diagnostics: [] };
}

export function diagnostic(
  report: ImportReport,
  row: number,
  level: 'error' | 'warning',
  code: string,
) {
  report[level === 'error' ? 'errors' : 'warnings']++;
  if (report.diagnostics.length < 100) report.diagnostics.push({ row, level, code });
}

export const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function canonical(value: unknown, depth = 0): unknown {
  if (depth > 20) throw new AppError('invalid-argument', 'Import payload is nested too deeply');
  if (Array.isArray(value)) return value.map((item) => canonical(item, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v, depth + 1)]),
    );
  }
  return value;
}

export function importJob(
  actor: Actor,
  workspaceId: string,
  operation: string,
  key: string,
  input: unknown,
) {
  const wire = JSON.stringify(canonical(input));
  if (Buffer.byteLength(wire) > MAX_IMPORT_BYTES)
    throw new AppError('resource-exhausted', 'Import payload exceeds 16 MB');
  const fingerprint = hash(wire);
  const id = hash(JSON.stringify([actor.uid, actor.token?.id ?? null, operation, key]));
  const ref = db.doc(`workspaces/${workspaceId}/_server/imports/jobs/${id}`);
  return { ref, fingerprint };
}

export function jobState(snap: DocumentSnapshot, fingerprint: string) {
  if (snap.exists && snap.get('fingerprint') !== fingerprint) {
    throw new AppError('already-exists', 'Idempotency-Key was used for a different import');
  }
  return {
    offset: (snap.get('offset') ?? 0) as number,
    result: snap.get('result') as ImportReport | undefined,
    destination: snap.get('destination') as string | undefined,
  };
}

export function auditImport(
  tx: Transaction,
  root: DocumentReference,
  actor: Actor,
  operation: string,
  metadata: Record<string, unknown>,
) {
  const ref = root.collection('auditLogs').doc();
  tx.create(ref, {
    id: ref.id,
    actorId: actor.uid,
    via: 'import',
    tokenId: actor.token?.id ?? null,
    action: `import.${operation}`,
    targetType: 'workspace',
    targetId: root.id,
    metadata,
    createdAt: now(),
  });
}

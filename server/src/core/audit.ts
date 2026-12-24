import type { Transaction } from '@brainiac/localdb/admin';
import { db, now } from './admin.js';
import type { Actor } from './authz.js';

/** Append-only audit log. Never include secrets or message bodies in metadata. */
export async function audit(
  workspaceId: string,
  actor: Actor,
  action: string,
  targetType: string,
  targetId: string,
  metadata: Record<string, unknown> = {},
  tx?: Transaction,
): Promise<void> {
  const ref = db.collection(`workspaces/${workspaceId}/auditLogs`).doc();
  const entry = {
    id: ref.id,
    actorId: actor.uid,
    via: actor.via,
    tokenId: actor.token?.id ?? null,
    action,
    targetType,
    targetId,
    metadata,
    createdAt: now(),
  };
  if (tx) tx.create(ref, entry);
  else await ref.set(entry);
}

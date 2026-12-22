import { createHash } from 'node:crypto';
import { z } from 'zod';
import { APPROVAL_TTL_MS, approvalRequired, canonicalChange, idSchema } from '@yg/domain';
import { db, now, collectionRef } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { loadWorkspaceContext, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { rateIdentity } from '../api/auth.js';

/**
 * Human approval for sensitive agent actions over MCP (YG-14). The first call records a pending
 * approval bound to the token, operation, resource and the exact change, notifies the token's user,
 * and fails with `failed-precondition`. The user approves or declines from a signed-in Brainiac session
 * (the app session, never an API token). Retrying the identical call within 10 minutes consumes
 * the approval exactly once.
 */
const approvals = collectionRef('_server/approvals/items');
const notificationId = (id: string) => `approval-${id}`;

export async function requireApproval(actor: Actor, operation: string, input: Record<string, unknown> | undefined): Promise<void> {
  const request = approvalRequired(operation, input);
  if (!request) return;
  const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId : '';
  // Authorize first so unauthorized callers can't create approval prompts for other workspaces.
  await loadWorkspaceContext(actor, workspaceId);
  const id = createHash('sha256').update(`${rateIdentity(actor)}\n${actor.uid}\n${canonicalChange(operation, input)}`).digest('base64url').slice(0, 40);
  const ref = approvals.doc(id);
  const tokenName = actor.token
    ? ((await db.doc(`workspaces/${workspaceId}/apiTokens/${actor.token.id}`).get()).get('name') as string | undefined) ?? null
    : null;
  const outcome = await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const t = now();
    const live = snap.exists && (snap.get('expiresAt') as number) > t && !snap.get('consumedAt');
    if (live && snap.get('status') === 'approved') {
      tx.update(ref, { consumedAt: t });
      return 'approved' as const;
    }
    if (live && snap.get('status') === 'denied') return 'denied' as const;
    if (live) return 'pending' as const;
    const expiresAt = t + APPROVAL_TTL_MS;
    tx.set(ref, {
      uid: actor.uid, workspaceId, owner: rateIdentity(actor), operation, ...request, tokenName,
      status: 'pending', createdAt: t, expiresAt, consumedAt: null, expireAt: new Date(expiresAt + 24 * 3600_000),
    });
    tx.set(db.doc(`users/${actor.uid}/notifications/${notificationId(id)}`), {
      workspaceId, kind: 'approval', issueId: null, issueIdentifier: null,
      title: `Agent requests approval: ${request.summary}`, actorId: actor.uid, createdAt: t, readAt: null, archivedAt: null,
      approval: { id, summary: request.summary, tokenName, status: 'pending', expiresAt },
    });
    return 'created' as const;
  });
  if (outcome === 'approved') {
    await audit(workspaceId, actor, 'mcp.approval_used', request.resourceType, request.resourceId, { action: request.action });
    return;
  }
  if (outcome === 'denied') throw new AppError('permission-denied', 'The user declined this action. Do not retry it.');
  throw new AppError('failed-precondition',
    `Approval required: "${request.summary}". The user must approve it under Brainiac runs in Brainiac; then retry this exact call within 10 minutes. Do not ask the user to paste anything.`);
}

const resolveInput = z.strictObject({ approvalId: z.string().regex(/^[A-Za-z0-9_-]{40}$/), approve: z.boolean() });

/** Callable (app session only): the approval's own user accepts or declines it. */
export async function resolveApproval(actor: Actor, data: unknown): Promise<{ status: 'approved' | 'denied' }> {
  if (actor.token || actor.via !== 'web') throw new AppError('permission-denied', 'Approvals require a signed-in session');
  const { approvalId, approve } = parse(resolveInput, data);
  const ref = approvals.doc(approvalId);
  const snap = await ref.get();
  if (!snap.exists || snap.get('uid') !== actor.uid) throw new AppError('not-found', 'Approval not found');
  const workspaceId = parse(idSchema, snap.get('workspaceId'));
  await loadWorkspaceContext(actor, workspaceId); // still an active member
  const status = approve ? 'approved' as const : 'denied' as const;
  await db.runTransaction(async (tx) => {
    const cur = await tx.get(ref);
    if (cur.get('status') !== 'pending' || (cur.get('expiresAt') as number) <= now()) {
      throw new AppError('failed-precondition', 'This approval is no longer pending');
    }
    tx.update(ref, { status, resolvedAt: now() });
    tx.update(db.doc(`users/${actor.uid}/notifications/${notificationId(approvalId)}`), { 'approval.status': status, readAt: now() });
  });
  await audit(workspaceId, actor, approve ? 'mcp.approval_granted' : 'mcp.approval_denied', snap.get('resourceType') as string, snap.get('resourceId') as string, { action: snap.get('action') });
  return { status };
}

/**
 * Permanently deletes a workspace (owner only, typed confirmation).
 *
 * Order matters: access is cut first (memberships, member docs via the tombstone check), then server-side
 * records keyed by the workspace, remote webhooks, Storage objects, and finally the workspace tree.
 * A tombstone in `_server/workspaceDeletions` lets the same owner re-run a deletion that failed half-way.
 */
import type { CollectionReference, Query } from '@yg/localdb/admin';
import { deleteWorkspaceInput, type Integration } from '@yg/domain';
import { FieldPath } from '@yg/localdb/admin';
const logger = console;
import { db, now } from '../core/admin.js';
import { authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { loadIntegration } from '../integrations/engine.js';
import { cursorRef, integrationsCol, metaRef, registry, secretRef, syncStates } from '../integrations/store.js';
import { webhookCollection, webhookSecret } from '../webhooks/store.js';
import { attachmentBucket } from './attachments.js';

const tombstone = (ws: string) => db.doc(`_server/workspaceDeletions/items/${ws}`);

async function deleteQuery(query: Query, rounds = 200) {
  for (let i = 0; i < rounds; i++) {
    const snap = await query.limit(400).get();
    if (snap.empty) return;
    const batch = db.batch();
    snap.docs.forEach((d) => batch.delete(d.ref));
    await batch.commit();
  }
}

/** Documents named `${ws}__…` (per-issue/per-project sync state). */
const byPrefix = (col: CollectionReference, ws: string) =>
  col.where(FieldPath.documentId(), '>=', `${ws}__`).where(FieldPath.documentId(), '<', `${ws}__`);

async function removeIntegrations(ws: string) {
  const snaps = await integrationsCol(ws).limit(50).get();
  for (const snap of snaps.docs) {
    const integration = { ...(snap.data() as Integration), id: snap.id };
    const loaded = await loadIntegration(ws, snap.id).catch(() => null);
    const secret = (await secretRef(snap.id).get()).get('webhooks') as Record<string, { id: string }> | undefined;
    // Best effort: a provider that is unreachable or already revoked must not block the deletion.
    for (const hook of Object.values(secret ?? {})) await loaded?.provider.deleteWebhook(hook.id).catch(() => undefined);
    const batch = db.batch();
    for (const linkId of [...Object.keys(integration.links ?? {}), 'projects']) batch.delete(cursorRef(snap.id, linkId));
    batch.delete(secretRef(snap.id));
    batch.delete(metaRef(snap.id));
    batch.delete(registry.doc(snap.id));
    batch.delete(db.doc(`_server/integrationPeople/items/${snap.id}`));
    batch.delete(db.doc(`_server/integrationMigrations/items/${snap.id}`));
    await batch.commit();
  }
  await deleteQuery(byPrefix(syncStates, ws));
  await deleteQuery(byPrefix(db.collection('_server/integrationProjectSync/items'), ws));
}

export async function deleteWorkspace(actor: Actor, raw: unknown) {
  if (actor.token) throw new AppError('permission-denied', 'Tokens cannot delete workspaces');
  const { workspaceId: ws, confirmSlug } = parse(deleteWorkspaceInput, raw);
  const wsRef = db.doc(`workspaces/${ws}`);
  const mark = await tombstone(ws).get();
  const resuming = mark.exists && mark.get('requestedBy') === actor.uid;
  if (!resuming) {
    await authorize(actor, ws, 'workspace.delete');
    const snap = await wsRef.get();
    if (!snap.exists) throw new AppError('not-found', 'Workspace not found');
    if (confirmSlug !== snap.get('slug')) throw new AppError('invalid-argument', 'Type the workspace URL key exactly to confirm');
    await tombstone(ws).set({ workspaceId: ws, slug: snap.get('slug'), name: snap.get('name'), requestedBy: actor.uid, requestedAt: now() });
  } else if (confirmSlug !== mark.get('slug')) {
    throw new AppError('invalid-argument', 'Type the workspace URL key exactly to confirm');
  }
  logger.info('workspace.delete.start', { workspaceId: ws, actor: actor.uid, resuming });

  // 1. Cut access: every member loses the workspace from their list; member docs go with the tree below.
  const members = db.collection(`workspaces/${ws}/members`);
  let cursor: string | null = null;
  for (let round = 0; round < 100; round++) {
    let q = members.orderBy(FieldPath.documentId()).select('email').limit(300);
    if (cursor) q = q.startAfter(cursor);
    const page = await q.get();
    if (page.empty) break;
    const batch = db.batch();
    for (const m of page.docs) {
      batch.delete(db.doc(`users/${m.id}/memberships/${ws}`));
      batch.update(m.ref, { deactivated: true });
    }
    await batch.commit();
    for (const m of page.docs) {
      await deleteQuery(db.collection(`users/${m.id}/notifications`).where('workspaceId', '==', ws), 20);
      for (const sub of ['favorites', 'recents']) await deleteQuery(db.collection(`users/${m.id}/${sub}`).where('workspaceId', '==', ws), 5);
    }
    cursor = page.docs.at(-1)!.id;
    if (page.size < 300) break;
  }

  // 2. Pending invites: drop their discovery entries.
  const invites = await db.collection(`workspaces/${ws}/invites`).where('acceptedAt', '==', null).limit(500).get();
  for (const inv of invites.docs) {
    const email = inv.get('email') as string | undefined;
    if (email) await db.doc(`_server/inviteIndex/emails/${encodeURIComponent(email)}/inviteEntries/${ws}`).delete();
  }

  // 3. Integrations (remote webhooks first), outgoing webhooks and other server-side state.
  await removeIntegrations(ws);
  const hooks = await webhookCollection(ws).select().limit(100).get();
  for (const h of hooks.docs) await webhookSecret(h.id).delete();
  await deleteQuery(db.collection('_server/webhookDeliveries/items').where('workspaceId', '==', ws));
  for (const path of ['_server/githubGrants/items', '_server/githubPulls/items']) await deleteQuery(db.collection(path).where('workspaceId', '==', ws));
  await db.recursiveDelete(db.doc(`_server/automationCreators/workspaces/${ws}`));
  // Records that name the workspace: approvals, connected apps (OAuth) and cycle numbering.
  for (const path of ['_server/approvals/items', '_server/oauth/requests', '_server/oauth/codes', '_server/oauth/grants']) {
    await deleteQuery(db.collection(path).where('workspaceId', '==', ws));
  }
  const counters = db.collection('_server/cycles/counters'); // `${ws}.${teamId}`
  await deleteQuery(counters.where(FieldPath.documentId(), '>=', `${ws}.`).where(FieldPath.documentId(), '<', `${ws}.\uf8ff`));
  for (const path of [`_server/attachmentUsage/workspaces/${ws}`, `_server/webhookLimits/workspaces/${ws}`]) await db.doc(path).delete();

  // 4. Attachment files.
  await attachmentBucket().deleteFiles({ prefix: `workspaces/${ws}/`, force: true }).catch((e: unknown) => {
    logger.warn('workspace.delete.storage', { workspaceId: ws, error: String(e) });
  });

  // 5. The workspace tree (issues, comments, projects, docs, audit log, …), then the URL key.
  await db.recursiveDelete(wsRef);
  const slug = (mark.get('slug') as string | undefined) ?? confirmSlug;
  const slugRef = db.doc(`_server/slugs/workspaces/${slug}`);
  const slugSnap = await slugRef.get();
  if (slugSnap.get('workspaceId') === ws) await slugRef.delete();
  await tombstone(ws).update({ completedAt: now() });
  logger.info('workspace.delete.done', { workspaceId: ws, actor: actor.uid });
  return { ok: true };
}

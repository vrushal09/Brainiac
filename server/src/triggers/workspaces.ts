/**
 * Keeps the denormalized workspace name in users/{uid}/memberships (the workspace switcher) in step
 * with renames made in Settings → General (a direct, rules-checked client write).
 */
import { FieldPath } from '@brainiac/localdb/admin';
import { onDocumentUpdated } from '../platform/events.js';
import { db, REGION } from '../core/admin.js';

export async function propagateWorkspaceName(ws: string, name: string) {
  let cursor: string | null = null;
  for (let round = 0; round < 50; round++) {
    let q = db.collection(`workspaces/${ws}/members`).where('deactivated', '==', false).orderBy(FieldPath.documentId()).select().limit(400);
    if (cursor) q = q.startAfter(cursor);
    const page = await q.get();
    if (page.empty) return;
    const batch = db.batch();
    // update (not set): a missing index row means the member left; don't resurrect it.
    const rows = await db.getAll(...page.docs.map((m) => db.doc(`users/${m.id}/memberships/${ws}`)));
    for (const row of rows) if (row.exists && row.get('name') !== name) batch.update(row.ref, { name });
    await batch.commit();
    cursor = page.docs.at(-1)!.id;
    if (page.size < 400) return;
  }
}

export const onWorkspaceRenamed = onDocumentUpdated(
  { document: 'workspaces/{ws}', region: REGION, maxInstances: 5 },
  async (event) => {
    const before = event.data?.before.get('name') as string | undefined;
    const after = event.data?.after.get('name') as string | undefined;
    if (!after || before === after) return;
    await propagateWorkspaceName(event.params.ws, after);
  },
);

/**
 * Workspace project access, applied by writing project.memberIds (the one list the rules, chat and UI read).
 * Private projects are never joined automatically.
 */
import type { QueryDocumentSnapshot } from '@brainiac/localdb/admin';
import { type ProjectAccess } from '@brainiac/domain';
import { FieldValue, type Transaction } from '@brainiac/localdb/admin';
import { db, now } from '../core/admin.js';
import { AppError } from '../core/errors.js';

export const MAX_PROJECT_PEOPLE = 200;
const projectsQuery = (ws: string) => db.collection(`workspaces/${ws}/projects`).limit(200);

export async function readProjects(ws: string, tx?: Transaction) {
  return (tx ? await tx.get(projectsQuery(ws)) : await projectsQuery(ws).get()).docs;
}

/** Writes the memberships for one person. `exact` also removes them from the shared projects not picked. */
export function writeProjectAccess(
  tx: Transaction, projects: QueryDocumentSnapshot[], uid: string,
  access: ProjectAccess, projectIds: string[], exact: boolean,
) {
  const picked = new Set(projectIds);
  if (projectIds.some((id) => !projects.some((p) => p.id === id))) throw new AppError('invalid-argument', 'Unknown project');
  for (const p of projects) {
    const members = (p.get('memberIds') as string[] | undefined) ?? [];
    const shared = p.get('private') !== true;
    const join = picked.has(p.id) || (access !== 'custom' && shared && !p.get('archivedAt'));
    if (join && !members.includes(uid) && members.length < MAX_PROJECT_PEOPLE) {
      tx.update(p.ref, { memberIds: FieldValue.arrayUnion(uid), updatedAt: now() });
    } else if (!join && exact && shared && members.includes(uid)) {
      tx.update(p.ref, { memberIds: FieldValue.arrayRemove(uid), updatedAt: now() });
    }
  }
}

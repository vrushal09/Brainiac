import { expect, it } from 'vitest';
import { addDays, toLocalDateOnly } from '@brainiac/domain';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { createIssue, sweepTodoToBacklog, updateIssue } from '../../src/services/issues.js';
import { createTeam, createWorkspace } from '../../src/services/workspaces.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({ email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`, emailVerified: true, password: 'fixture-password' });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

it('moves Todo tasks with no date or an overdue date to Backlog and leaves the rest', async () => {
  const owner = await user('owner');
  const { workspaceId } = await createWorkspace(owner, { name: 'TB', slug: `t-${crypto.randomUUID().slice(0, 8)}`, kind: 'organization' });
  const { teamId } = await createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS' });
  const today = toLocalDateOnly(Date.now());
  const noDate = await createIssue(owner, workspaceId, { teamId, title: 'No date' });
  const overdue = await createIssue(owner, workspaceId, { teamId, title: 'Overdue', dueDate: addDays(today, -2) });
  const current = await createIssue(owner, workspaceId, { teamId, title: 'Current', dueDate: addDays(today, 3) });
  expect([noDate, overdue, current].map((i) => i.statusCategory)).toEqual(['unstarted', 'unstarted', 'unstarted']);

  expect(await sweepTodoToBacklog()).toBeGreaterThanOrEqual(2);
  const category = async (id: string) => (await db.doc(`workspaces/${workspaceId}/issues/${id}`).get()).get('statusCategory');
  expect(await category(noDate.id)).toBe('backlog');
  expect(await category(overdue.id)).toBe('backlog');
  expect(await category(current.id)).toBe('unstarted');

  // Running again changes nothing; a task already in progress is never touched.
  await updateIssue(owner, workspaceId, current.id, { dueDate: null });
  expect(await sweepTodoToBacklog()).toBeGreaterThanOrEqual(1);
  expect(await category(current.id)).toBe('backlog');
});

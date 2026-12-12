import { expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import { authorize, type Actor } from '../../src/core/authz.js';
import { createTeam, createWorkspace, setWorkspacePaused } from '../../src/services/workspaces.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({ email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`, emailVerified: true, password: 'fixture-password' });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

it('pausing makes the workspace read-only until the owner revives it', async () => {
  const owner = await user('owner');
  const { workspaceId } = await createWorkspace(owner, { name: 'Pause', slug: `p-${crypto.randomUUID().slice(0, 8)}`, kind: 'organization' });

  await setWorkspacePaused(owner, { workspaceId, paused: true });
  expect((await db.doc(`workspaces/${workspaceId}`).get()).get('pausedAt')).toEqual(expect.any(Number));
  await expect(createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS' })).rejects.toThrow(/paused/);
  await expect(authorize(owner, workspaceId, 'issues.read')).resolves.toMatchObject({ paused: true });
  await expect(setWorkspacePaused(await user('stranger'), { workspaceId, paused: false })).rejects.toThrow(/Not a member/);

  await setWorkspacePaused(owner, { workspaceId, paused: false });
  await expect(createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS' })).resolves.toHaveProperty('teamId');
});

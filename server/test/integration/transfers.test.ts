import { beforeAll, describe, expect, it } from 'vitest';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { idle } from '../../src/platform/events.js';
import { bucket } from '../../src/platform/storage.js';
import { transfers } from '../../src/services/transfers.js';
import { createWorkspace } from '../../src/services/workspaces.js';

const person = async (uid: string): Promise<Actor> => {
  await auth.createUser({ uid, email: `${uid}@example.com`, emailVerified: true, displayName: uid });
  return { uid, email: `${uid}@example.com`, via: 'web' };
};

describe('project transfer', () => {
  let sender: Actor;
  let receiver: Actor;
  let from: { workspaceId: string; teamId: string };
  let to: { workspaceId: string; teamId: string };
  const issuePath = () => `workspaces/${from.workspaceId}/issues/task1`;

  beforeAll(async () => {
    sender = await person('sender');
    receiver = await person('receiver');
    const make = (actor: Actor, slug: string) => createWorkspace(actor, { name: slug, slug, kind: 'organization', teamName: 'Website', teamKey: 'WEB' });
    from = await make(sender, 'from-space');
    to = await make(receiver, 'to-space');
    const status = (await db.collection(`workspaces/${from.workspaceId}/statuses`).limit(1).get()).docs[0]!;
    await db.doc(issuePath()).set({
      id: 'task1', teamId: from.teamId, number: 1, identifier: 'WEB-1', title: 'Ship it', description: '', statusId: status.id,
      statusCategory: 'unstarted', assigneeIds: [sender.uid], labelIds: [], subscriberIds: [], creatorId: sender.uid,
      draft: false, teamPrivate: false, createdAt: 1, updatedAt: 1,
    });
    await db.doc(`${issuePath()}/comments/c1`).set({ id: 'c1', issueId: 'task1', authorId: sender.uid, body: 'note', mentions: [], createdAt: 2 });
    await db.doc(`${issuePath()}/attachments/f1`).set({ id: 'f1', issueId: 'task1', name: 'a.txt', fileName: 'a.txt', size: 5, state: 'ready', contentType: 'text/plain' });
    await bucket.file(`${issuePath()}/attachments/f1/a.txt`).save(Buffer.from('hello'), { checked: true });
    const base = `workspaces/${from.workspaceId}`;
    await db.doc(`${base}/workflows/w1`).set({ id: 'w1', teamId: from.teamId, name: 'Nightly', test: 'passed', enabled: true, allowCommands: true, secretNames: ['KEY'], createdBy: sender.uid, createdAt: 1, documentId: null });
    await db.doc(`${base}/views/v1`).set({ id: 'v1', name: 'Mine', ownerId: sender.uid, shared: true, filters: { teamIds: [from.teamId] }, display: {} });
    await db.doc(`users/${receiver.uid}/favorites/${from.workspaceId}_team_${from.teamId}`).set({ workspaceId: from.workspaceId, kind: 'team', targetId: from.teamId, label: 'Website', createdAt: 1, position: 1 });
  });

  const send = () => transfers(sender, { action: 'send', workspaceId: from.workspaceId, teamId: from.teamId, slug: 'to-space' }) as Promise<{ transferId: string }>;
  const inbox = async () => (await transfers(receiver, { action: 'list', workspaceId: to.workspaceId })) as { incoming: { id: string; fromName: string }[] };
  const archived = async () => (await db.doc(`workspaces/${from.workspaceId}/teams/${from.teamId}`).get()).get('archivedAt') as number | null;

  it('changes nothing when declined, and only the receiver can answer', async () => {
    const { transferId } = await send();
    expect((await inbox()).incoming).toMatchObject([{ id: transferId, fromName: 'from-space' }]);
    await expect(send()).rejects.toThrow(/already/);
    await expect(transfers(sender, { action: 'accept', workspaceId: to.workspaceId, transferId })).rejects.toThrow();
    await transfers(receiver, { action: 'decline', workspaceId: to.workspaceId, transferId });
    expect((await inbox()).incoming).toEqual([]);
    expect(await archived()).toBeNull();
  });

  it('copies the project with its files when accepted and archives the original', async () => {
    const { transferId } = await send();
    const { teamId } = (await transfers(receiver, { action: 'accept', workspaceId: to.workspaceId, transferId })) as { teamId: string };
    await idle();
    const team = await db.doc(`workspaces/${to.workspaceId}/teams/${teamId}`).get();
    expect(team.data()).toMatchObject({ name: 'Website', receiving: false, issueCounter: 1 });
    expect(team.get('key')).not.toBe('WEB');
    const issues = await db.collection(`workspaces/${to.workspaceId}/issues`).where('teamId', '==', teamId).limit(10).get();
    expect(issues.docs[0]!.data()).toMatchObject({ title: 'Ship it', assigneeIds: [], creatorId: receiver.uid });
    const copy = issues.docs[0]!.ref;
    expect((await copy.collection('comments').doc('c1').get()).data()).toMatchObject({ authorName: 'sender' });
    const [bytes] = await bucket.file(`${copy.path}/attachments/f1/a.txt`).download();
    expect(bytes.toString()).toBe('hello');

    const at = `workspaces/${to.workspaceId}`;
    expect((await db.doc(`${at}/workflows/${teamId}-w1`).get()).data()).toMatchObject({ teamId, createdBy: receiver.uid, enabled: false, allowCommands: false, secretNames: [] });
    expect((await db.doc(`${at}/views/${teamId}-v1`).get()).data()).toMatchObject({ ownerId: receiver.uid, filters: { teamIds: [teamId] } });
    expect((await db.doc(`users/${receiver.uid}/favorites/${to.workspaceId}_team_${teamId}`).get()).exists).toBe(true);

    await transfers(sender, { action: 'list', workspaceId: from.workspaceId });
    expect(await archived()).toBeGreaterThan(0);
    expect((await db.doc(issuePath()).get()).exists).toBe(true);
  });
});

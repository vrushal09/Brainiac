import { expect, it } from 'vitest';
import { dmChatId, teamChatId } from '@brainiac/domain';
import { auth, db } from '../../src/core/admin.js';
import type { Actor } from '../../src/core/authz.js';
import { idle } from '../../src/platform/events.js';
import { addComment, createIssue, updateIssue } from '../../src/services/issues.js';
import { createTeam, createWorkspace } from '../../src/services/workspaces.js';
import { idleWorkflows, workflowAction } from '../../src/services/workflows.js';
import { setAgentRunner } from '../../src/workflows/agent.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({ email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`, emailVerified: true, password: 'fixture-password' });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

async function setup() {
  const owner = await user('owner');
  const other = await user('other');
  const { workspaceId } = await createWorkspace(owner, { name: 'AM', slug: `a-${crypto.randomUUID().slice(0, 8)}`, kind: 'organization' });
  const { teamId } = await createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS' });
  await db.doc(`workspaces/${workspaceId}/members/${other.uid}`).set({ userId: other.uid, role: 'member', displayName: 'Other', deactivated: false, teamIds: [teamId], projectAccess: 'all' });
  return { owner, other, workspaceId, teamId };
}
const messages = async (ws: string, chatId: string) => (await db.collection(`workspaces/${ws}/chats/${chatId}/messages`).limit(20).get()).docs.map((d) => d.data());

it('sends a direct message to each newly assigned person, once, and none for assigning yourself', async () => {
  const { owner, other, workspaceId, teamId } = await setup();
  const chat = dmChatId(owner.uid, other.uid);
  const issue = await createIssue(owner, workspaceId, { teamId, title: 'Pay the invoice', assigneeIds: [other.uid, owner.uid] });
  await idle();
  const sent = await messages(workspaceId, chat);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({ authorId: owner.uid });
  expect(sent[0]!.body).toContain(`[${issue.identifier}](/${workspaceId}/issue/${issue.identifier}): Pay the invoice`);
  // A later change and a comment each send one message saying what happened.
  await updateIssue(owner, workspaceId, issue.id, { title: 'Pay the invoice today', priority: 1 });
  await idle();
  await addComment(owner, workspaceId, { issueId: issue.id, body: 'Please do it before noon' });
  await idle();
  const bodies = (await messages(workspaceId, chat)).map((m) => String(m.body));
  expect(bodies).toHaveLength(3);
  expect(bodies.find((b) => b.startsWith('I updated'))).toContain('Priority: Urgent\nRenamed from “Pay the invoice”');
  expect(bodies.find((b) => b.startsWith('I commented on'))).toContain('Please do it before noon');
});

it('posts a workflow report to the chosen chats, without acting on what it says', async () => {
  const { owner, other, workspaceId, teamId } = await setup();
  const issue = await createIssue(owner, workspaceId, { teamId, title: 'Pay the invoice' });
  setAgentRunner(async () => `# Summary\n\n${issue.identifier} is done.`);
  const workflow = { name: 'Daily', task: 'Say what is happening today.', schedule: '' };
  const { id } = await workflowAction(owner, { action: 'create', workspaceId, teamId, workflow }) as { id: string };
  await idleWorkflows();
  expect(await messages(workspaceId, 'workspace')).toHaveLength(0);
  // An existing workflow can be given chats later.
  await workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { sendTo: ['workspace', teamChatId(teamId), `user_${other.uid}`] } });
  await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
  await idleWorkflows();
  await idle();
  for (const chat of ['workspace', teamChatId(teamId), dmChatId(owner.uid, other.uid)]) {
    const sent = await messages(workspaceId, chat);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body).toContain('Workflow “Daily” (Ops) finished');
  }
  expect((await db.doc(`workspaces/${workspaceId}/issues/${issue.id}`).get()).get('statusCategory')).not.toBe('completed');
  await expect(workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { sendTo: ['user_nobody'] } })).rejects.toThrow();
});

/**
 * Applies the issue updates written in a workspace or project chat (packages/domain/src/chat-updates.ts).
 * Every change runs as the message's author through the normal services, so it can do nothing the author
 * couldn't do by hand.
 */
import { parseChatCommands, parseChatId, type ChatIssueUpdate, type Issue } from '@brainiac/domain';
import { chatTarget } from './chats.js';
import { db } from '../core/admin.js';
import type { Actor } from '../core/authz.js';
import { AppError } from '../core/errors.js';
import { addComment, createIssue, getIssue, updateIssue } from './issues.js';

const PRIORITY = { 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low' } as const;

async function statusFor(ws: string, issue: Issue, wanted: NonNullable<ChatIssueUpdate['status']>) {
  const snap = await db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', issue.teamId).limit(100).get();
  const statuses = snap.docs
    .map((d) => ({ id: d.id, name: String(d.get('name')), category: String(d.get('category')), position: Number(d.get('position')) }))
    .sort((a, b) => a.position - b.position);
  const review = statuses.find((s) => /review/i.test(s.name));
  if (wanted === 'review') return review ?? statuses.find((s) => s.category === 'started');
  // "In progress" must not land on the review status when both are in the same category.
  return statuses.find((s) => s.category === wanted && s.id !== review?.id) ?? statuses.find((s) => s.category === wanted);
}

async function apply(actor: Actor, ws: string, update: ChatIssueUpdate, note: string) {
  const issue = await getIssue(actor, ws, update.identifier);
  const patch: Record<string, unknown> = {};
  const said: string[] = [];
  if (update.status) {
    const status = await statusFor(ws, issue, update.status);
    if (status && status.id !== issue.statusId) { patch.statusId = status.id; said.push(`status ${status.name}`); }
  }
  if (update.priority && update.priority !== issue.priority) { patch.priority = update.priority; said.push(`priority ${PRIORITY[update.priority]}`); }
  if (update.dueDate && update.dueDate !== issue.dueDate) { patch.dueDate = update.dueDate; said.push(`due ${update.dueDate}`); }
  if (update.assigneeIds && update.assigneeIds.join() !== issue.assigneeIds.join()) {
    const names = await db.getAll(...update.assigneeIds.map((u) => db.doc(`workspaces/${ws}/members/${u}`)));
    patch.assigneeIds = update.assigneeIds;
    said.push(`assigned to ${names.map((m) => m.get('displayName') ?? 'someone').join(', ')}`);
  }
  if (said.length) await updateIssue(actor, ws, issue.id, patch);
  await addComment(actor, ws, { issueId: issue.id, body: note });
  return `${issue.identifier}: ${said.length ? said.join(', ') : 'update added'}`;
}

export async function applyChatCommands(ws: string, chatId: string, message: { authorId: string; body: string; mentions: string[] }): Promise<string[]> {
  const chat = parseChatId(chatId);
  // Direct messages are private: they never change issues.
  if (!chat || chat.kind === 'dm') return [];
  const actor: Actor = { uid: message.authorId, email: null, via: 'web' };
  const mentioned = message.mentions.length ? await db.getAll(...message.mentions.map((u) => db.doc(`workspaces/${ws}/members/${u}`))) : [];
  const commands = parseChatCommands(
    message.body,
    mentioned.filter((m) => m.exists && m.get('deactivated') !== true).map((m) => ({ id: m.id, name: String(m.get('displayName')) })),
    message.authorId,
  );
  const project = await chatTarget(ws, chatId);
  const where = project ? `${project.get('name') ?? 'project'} chat` : 'workspace chat';
  const applied: string[] = [];

  if (commands.task) {
    const teams = await db.collection(`workspaces/${ws}/teams`).limit(50).get();
    const teamId = (chat.kind === 'team' ? chat.teamId : (project?.get('teamIds') as string[] | undefined)?.[0])
      ?? teams.docs.filter((t) => !t.get('archivedAt')).sort((a, b) => Number(a.get('createdAt') ?? 0) - Number(b.get('createdAt') ?? 0))[0]?.id;
    if (teamId) {
      try {
        const issue = await createIssue(actor, ws, {
          teamId, title: commands.task.title, assigneeIds: commands.task.assigneeIds,
          description: `Created from the ${where}:\n\n> ${message.body.replace(/\n/g, '\n> ')}`, ...(chat.kind === 'project' ? { projectId: chat.projectId } : {}),
        });
        applied.push(`Created ${issue.identifier}`);
      } catch (error) {
        if (!(error instanceof AppError)) throw error;
        applied.push(`Couldn't create the task: ${error.message}`);
      }
    }
  }
  for (const update of commands.updates) {
    try {
      applied.push(await apply(actor, ws, update, `From the ${where}:\n\n> ${message.body.replace(/\n/g, '\n> ')}`));
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Unknown or hidden identifiers say nothing (they may just look like one, e.g. "UTF-8").
      if (error.code !== 'not-found') applied.push(`Couldn't update ${update.identifier}: ${error.message}`);
    }
  }
  return applied;
}

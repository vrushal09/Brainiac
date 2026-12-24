/**
 * The chat of an agent run: what the agent says and does (posted by its device), and replies from the person
 * it works for, which the device hands to the same agent session.
 */
import type { Transaction } from '@brainiac/localdb/admin';
import {
  isActiveRunStatus, MAX_RUN_MESSAGES, PREVIEW_REQUEST, runnerMessagesSchema, statusTransitionPatch,
  type AgentRun, type Issue, type ReplyOptions, type RunMessage,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { assertCanSeeTeam, authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { AGENT_ACTOR_ID, addEvent, briefsCol, findBlockedStatus, notify, runsCol, taskFiles, type DeviceActor } from './agents.js';

const messagesCol = (ws: string, runId: string) => runsCol(ws).doc(runId).collection('messages');

/** Only the developer the run works for, or an admin: a reply steers an agent on someone's PC. */
export async function sendMessage(actor: Actor, ws: string, runId: string, text: string, attachmentIds: string[] = [], options: ReplyOptions = {}) {
  if (actor.token) throw new AppError('permission-denied', 'This needs a signed-in Brainiac session');
  const ctx = await authorize(actor, ws, 'agents.run');
  const ref = runsCol(ws).doc(runId);
  await db.runTransaction(async (tx) => {
    const run = (await tx.get(ref)).data() as AgentRun | undefined;
    if (!run) throw new AppError('not-found', 'Run not found');
    assertCanSeeTeam(ctx, run.teamId, run.teamPrivate);
    if (run.runAsUserId !== actor.uid && !ctx.permissions.has('members.manage')) {
      throw new AppError('permission-denied', 'Only the developer this agent works for, or an admin, can reply to it');
    }
    if (!run.chat) throw new AppError('failed-precondition', 'This run does not take replies');
    // A failed run can be talked to: its agent picks the task up again.
    const retry = run.status === 'failed';
    if (!retry && run.status !== 'running' && run.status !== 'review') throw new AppError('failed-precondition', 'This run has ended. Start the agent again');
    // A finished task can still be previewed; anything else needs a new run.
    if (run.pr && run.pr.state !== 'open' && text !== PREVIEW_REQUEST) throw new AppError('failed-precondition', 'The pull request is already closed. Start the agent again');
    if ((run.messageCount ?? 0) >= MAX_RUN_MESSAGES) throw new AppError('resource-exhausted', 'This chat is full. Start the agent again');
    const brief = await tx.get(briefsCol(ws).doc(run.issueId));
    const active = brief.get('activeRunId') as string | null | undefined;
    if (retry && brief.get('lastRunId') !== runId) throw new AppError('failed-precondition', 'A newer agent run replaced this one');
    if (active && active !== runId) {
      const other = (await tx.get(runsCol(ws).doc(active))).data() as AgentRun | undefined;
      if (other && isActiveRunStatus(other.status)) throw new AppError('already-exists', 'Another agent run is working on this issue');
    }
    const t = now();
    // A reply takes a Blocked task back into progress (retrying also takes it out of the Backlog).
    const taskRef = db.doc(`workspaces/${ws}/issues/${run.issueId}`);
    const task = (await tx.get(taskRef)).data() as Issue | undefined;
    let started: string | undefined;
    if (task && (task.statusCategory === 'blocked' || (retry && task.statusCategory === 'backlog'))) {
      const statuses = await tx.get(db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', task.teamId).limit(100));
      started = statuses.docs.filter((s) => s.get('category') === 'started')
        .sort((a, b) => (a.get('position') as number) - (b.get('position') as number))[0]?.id;
    }
    // Only files of this task, uploaded and checked, can be sent along.
    const files: { id: string; name: string }[] = [];
    for (const id of new Set(attachmentIds)) {
      const a = await tx.get(db.doc(`workspaces/${ws}/issues/${run.issueId}/attachments/${id}`));
      if (!a.exists || a.get('state') !== 'ready') throw new AppError('failed-precondition', 'An attached file is not ready yet');
      files.push({ id, name: String(a.get('name')) });
    }
    const message = messagesCol(ws, runId).doc();
    tx.create(message, { id: message.id, at: t, role: 'user', text, authorId: actor.uid, pending: true,
      ...(files.length ? { attachments: files } : {}), ...(Object.keys(options).length ? { options } : {}),
    } satisfies RunMessage);
    tx.update(ref, {
      pendingInput: true, waiting: false, messageCount: (run.messageCount ?? 0) + 1, updatedAt: t,
      ...(retry ? { status: 'running', retry: true, error: null, finishedAt: null } : {}),
    });
    if (retry) {
      tx.set(briefsCol(ws).doc(run.issueId), { activeRunId: runId }, { merge: true });
      addEvent(tx, ref, { kind: 'status', status: 'running', message: 'Trying again after a reply' }, t);
    }
    if (task && started) tx.update(taskRef, { statusId: started, ...statusTransitionPatch(task, 'started', t), updatedAt: t, lastActorId: actor.uid, lastVia: 'web' });
  });
  return { ok: true as const };
}

async function ownRun(tx: Transaction, device: DeviceActor, runId: string) {
  const run = (await tx.get(runsCol(device.workspaceId).doc(runId))).data() as AgentRun | undefined;
  if (!run || run.deviceId !== device.deviceId) throw new AppError('not-found', 'Run not found');
  return run;
}

export async function addMessages(device: DeviceActor, runId: string, raw: unknown) {
  const input = parse(runnerMessagesSchema, raw);
  const ws = device.workspaceId;
  return db.runTransaction(async (tx) => {
    const run = await ownRun(tx, device, runId);
    if (run.status === 'canceled' || run.status === 'failed') return { ignored: true };
    const t = now();
    const count = run.messageCount ?? 0;
    const room = input.messages.slice(0, Math.max(0, MAX_RUN_MESSAGES - count));
    const asked = input.waiting === true && !run.waiting && !run.pendingInput;
    // An agent that cannot go on without an answer leaves its task Blocked until someone replies.
    const taskRef = db.doc(`workspaces/${ws}/issues/${run.issueId}`);
    const task = asked && run.pr?.state !== 'open' ? (await tx.get(taskRef)).data() as Issue | undefined : undefined;
    const blocked = task && ['backlog', 'unstarted', 'started'].includes(task.statusCategory) ? await findBlockedStatus(tx, ws, task.teamId) : undefined;
    if (task && blocked) tx.update(taskRef, { statusId: blocked, ...statusTransitionPatch(task, 'blocked', t), updatedAt: t, lastActorId: AGENT_ACTOR_ID, lastVia: 'agent' });
    room.forEach((m, i) => {
      const ref = messagesCol(ws, runId).doc();
      // Milliseconds apart, so they read in the order the agent produced them.
      tx.create(ref, { id: ref.id, at: t + i, ...m } satisfies RunMessage);
    });
    tx.update(runsCol(ws).doc(runId), {
      messageCount: count + room.length, updatedAt: t,
      ...(input.chat !== undefined ? { chat: input.chat } : {}),
      // A reply sent while the agent was still talking answers the question already.
      ...(input.waiting !== undefined ? { waiting: input.waiting && !run.pendingInput } : {}),
    });
    if (asked) notify(tx, ws, [run.runAsUserId], run, `The agent has a question on ${run.identifier}`, t);
    return { ignored: false };
  });
}

/** Hands the device the replies the agent hasn't seen. */
export async function takeInput(device: DeviceActor, runId: string) {
  const ws = device.workspaceId;
  return db.runTransaction(async (tx) => {
    const run = await ownRun(tx, device, runId);
    if (run.status !== 'running' && run.status !== 'review') return { text: null };
    const pending = await tx.get(messagesCol(ws, runId).where('pending', '==', true).limit(20));
    const sorted = pending.docs.map((d) => d.data() as RunMessage).sort((a, b) => a.at - b.at);
    const texts: string[] = [];
    for (const m of sorted) {
      // The runner is on this PC: files go to the agent as paths it can read.
      const files = m.attachments?.length ? await taskFiles(ws, run.issueId, m.attachments.map((a) => a.id)) : [];
      texts.push(files.length ? `${m.text}\n\nFiles attached:\n${files.map((f) => `- ${f.path}`).join('\n')}` : m.text);
    }
    for (const d of pending.docs) tx.update(d.ref, { pending: false });
    tx.update(runsCol(ws).doc(runId), { pendingInput: false, waiting: false, updatedAt: now() });
    const preview = texts.length === 1 && texts[0] === PREVIEW_REQUEST;
    // The newest reply's settings count.
    const options = sorted.at(-1)?.options;
    return { text: texts.join('\n\n') || null, ...(options ? { options } : {}), ...(preview ? { preview } : {}), ...(run.retry ? { retry: true } : {}) };
  });
}

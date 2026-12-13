/**
 * The chat of an agent run: what the agent says and does (posted by its device), and replies from the person
 * it works for, which the device hands to the same agent session.
 */
import type { Transaction } from '@yg/localdb/admin';
import {
  isActiveRunStatus, MAX_RUN_MESSAGES, PREVIEW_REQUEST, runnerMessagesSchema, type AgentRun, type RunMessage,
} from '@yg/domain';
import { db, now } from '../core/admin.js';
import { assertCanSeeTeam, authorize, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { briefsCol, notify, runsCol, type DeviceActor } from './agents.js';

const messagesCol = (ws: string, runId: string) => runsCol(ws).doc(runId).collection('messages');

/** Only the developer the run works for, or an admin: a reply steers an agent on someone's PC. */
export async function sendMessage(actor: Actor, ws: string, runId: string, text: string) {
  if (actor.token) throw new AppError('permission-denied', 'This needs a signed-in vBot session');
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
    if (run.status !== 'running' && run.status !== 'review') throw new AppError('failed-precondition', 'This run has ended. Start the agent again');
    // A finished task can still be previewed; anything else needs a new run.
    if (run.pr && run.pr.state !== 'open' && text !== PREVIEW_REQUEST) throw new AppError('failed-precondition', 'The pull request is already closed. Start the agent again');
    if ((run.messageCount ?? 0) >= MAX_RUN_MESSAGES) throw new AppError('resource-exhausted', 'This chat is full. Start the agent again');
    const brief = await tx.get(briefsCol(ws).doc(run.issueId));
    const active = brief.get('activeRunId') as string | null | undefined;
    if (active && active !== runId) {
      const other = (await tx.get(runsCol(ws).doc(active))).data() as AgentRun | undefined;
      if (other && isActiveRunStatus(other.status)) throw new AppError('already-exists', 'Another agent run is working on this issue');
    }
    const t = now();
    const message = messagesCol(ws, runId).doc();
    tx.create(message, { id: message.id, at: t, role: 'user', text, authorId: actor.uid, pending: true } satisfies RunMessage);
    tx.update(ref, { pendingInput: true, waiting: false, messageCount: (run.messageCount ?? 0) + 1, updatedAt: t });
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
    room.forEach((m, i) => {
      const ref = messagesCol(ws, runId).doc();
      // Milliseconds apart, so they read in the order the agent produced them.
      tx.create(ref, { id: ref.id, at: t + i, ...m } satisfies RunMessage);
    });
    const asked = input.waiting === true && !run.waiting && !run.pendingInput;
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
    const texts = pending.docs.map((d) => d.data() as RunMessage).sort((a, b) => a.at - b.at).map((m) => m.text);
    for (const d of pending.docs) tx.update(d.ref, { pending: false });
    tx.update(runsCol(ws).doc(runId), { pendingInput: false, waiting: false, updatedAt: now() });
    const preview = texts.length === 1 && texts[0] === PREVIEW_REQUEST;
    return { text: texts.join('\n\n') || null, ...(preview ? { preview } : {}) };
  });
}

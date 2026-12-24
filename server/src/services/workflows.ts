/** Workflows: a plain-words task per project that an agent on this PC does, by hand or on a schedule. */
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DocumentSnapshot } from '@brainiac/localdb/admin';
import {
  buildSearchTokens, buildWorkflowChatPrompt, buildWorkflowPrompt, dmChatId, docTitleFromFile, parseWorkflowChatReply, teamChatId, WORKSPACE_CHAT, workflowReportMessage, MAX_PROJECT_WORKFLOWS, MAX_RUN_OUTPUT, nextCronRun, parseSchedule, workflowActionSchema,
  type SnapshotIssue, type Workflow, type WorkflowChatResult, type WorkflowRun,
} from '@brainiac/domain';
import { db, now } from '../core/admin.js';
import { audit } from '../core/audit.js';
import { assertCanSeeTeam, authorize, isWorkspacePaused, type Actor } from '../core/authz.js';
import { AppError, parse } from '../core/errors.js';
import { chatParticipants, postAutoMessage } from './chats.js';
import { agentRunner, customRunner, findClaude } from '../workflows/agent.js';
import { depsDir, installPackages, pathWith } from '../workflows/deps.js';
import { clearEarlierRuns, projectFolder, removeFolder, runDir, workflowDir } from '../workflows/folder.js';
import { deleteSecrets, loadSecrets, saveSecrets, scrub } from '../workflows/pack.js';

export const workflowsCol = (ws: string) => db.collection(`workspaces/${ws}/workflows`);
const RUN_RETENTION_MS = 30 * 86_400_000;
const MANAGE = 'projects.update' as const;
const MAX_EXTRA_DOCS = 10;
const MAX_DOC_BYTES = 200_000;
export const agentTimeoutMs = () => Number(process.env.BRAINIAC_WORKFLOW_TIMEOUT_MS) || 15 * 60_000;

async function loadTeam(ws: string, teamId: string) {
  const snap = await db.doc(`workspaces/${ws}/teams/${teamId}`).get();
  if (!snap.exists || snap.get('archivedAt')) throw new AppError('not-found', 'Project not found');
  return { id: snap.id, name: String(snap.get('name') ?? ''), private: snap.get('private') === true };
}

async function readWorkflow(ws: string, id: string): Promise<Workflow> {
  const snap = await workflowsCol(ws).doc(id).get();
  if (!snap.exists) throw new AppError('not-found', 'Workflow not found');
  return { ...(snap.data() as Workflow), id: snap.id };
}

/** The server works the schedule out itself; what the page sends is only the words. */
function scheduleOf(text: string): { cron: string | null } {
  if (!text.trim()) return { cron: null };
  const parsed = parseSchedule(text);
  if ('error' in parsed) throw new AppError('invalid-argument', parsed.error);
  return { cron: parsed.cron };
}

/** Secrets and packages are only any use to an agent that may run commands. */
function assertCommandsForPack(allowCommands: boolean, secrets: number, packages: number) {
  if (!allowCommands && (secrets > 0 || packages > 0)) throw new AppError('invalid-argument', 'Secrets and packages need “Let the agent run commands”');
}

async function savePack(ws: string, id: string, secrets: readonly { name: string; value: string }[]): Promise<string[]> {
  try { return await saveSecrets(ws, id, secrets); } catch (e) { throw new AppError('invalid-argument', e instanceof Error ? e.message : 'Could not save the secrets'); }
}

/** The agent is not started if Claude Code is missing: say so at once, not after a minute of waiting. */
function assertAgentAvailable() {
  if (!customRunner() && !findClaude()) {
    throw new AppError('failed-precondition', 'Claude Code was not found on this PC. Install it and sign in, then try again.');
  }
}

/** Whoever chooses where reports go must be able to write there, and a person must be a current member. */
async function assertSendTargets(ws: string, actorUid: string, targets: readonly string[]) {
  for (const target of targets) {
    if (target.startsWith('user_')) {
      const member = await db.doc(`workspaces/${ws}/members/${target.slice(5)}`).get();
      if (!member.exists || member.get('deactivated') === true) throw new AppError('invalid-argument', 'A person the report should go to is no longer in this workspace');
    } else if (!(await chatParticipants(ws, target, [actorUid])).has(actorUid)) {
      throw new AppError('permission-denied', 'You are not in one of the chats the report should go to');
    }
  }
}

/** Posts a run's report to the chosen chats, from the workflow's owner. Returns what could not be sent, or null. */
async function sendReport(ws: string, workflow: Workflow, run: WorkflowRun): Promise<string | null> {
  // Read again: where it goes may have been changed while the agent was working.
  const current = (await workflowsCol(ws).doc(workflow.id).get()).data() as Workflow | undefined;
  const targets = current?.sendTo ?? [];
  if (!targets.length) return null;
  const team = await db.doc(`workspaces/${ws}/teams/${workflow.teamId}`).get();
  const body = workflowReportMessage({
    name: workflow.name, project: String(team.get('name') ?? 'project'), failed: run.status === 'error',
    text: run.status === 'error' ? run.error ?? 'The run failed' : run.output ?? run.summary,
    documentPath: run.status === 'ok' && run.documentIds?.[0] ? `/${ws}/team/${workflow.teamId}/docs/${run.documentIds[0]}` : null,
  });
  const owner = workflow.createdBy;
  let missed = 0;
  for (const target of targets) {
    try {
      const person = target.startsWith('user_') ? target.slice(5) : null;
      // The owner has no chat with themself: the report is on the Documents page.
      if (person === owner) continue;
      const chatId = person ? dmChatId(owner, person) : target === WORKSPACE_CHAT ? WORKSPACE_CHAT : teamChatId(target.slice(5));
      // A person who has left gets nothing.
      if (person && !(await chatParticipants(ws, chatId, [person])).has(person)) { missed++; continue; }
      if (!(await postAutoMessage(ws, chatId, owner, `${run.id}-${target}`, body))) missed++;
    } catch (e) {
      console.error('workflow report not sent', workflow.id, e instanceof Error ? e.message : e);
      missed++;
    }
  }
  return missed ? `The report could not be sent to ${missed} of ${targets.length} chats` : null;
}

export async function workflowAction(actor: Actor, raw: unknown): Promise<unknown> {
  const input = parse(workflowActionSchema, raw);
  const ws = input.workspaceId;
  switch (input.action) {
    case 'create': {
      const ctx = await authorize(actor, ws, MANAGE);
      const team = await loadTeam(ws, input.teamId);
      assertCanSeeTeam(ctx, team.id, team.private);
      const { cron } = scheduleOf(input.workflow.schedule);
      assertAgentAvailable();
      const existing = await workflowsCol(ws).where('teamId', '==', team.id).limit(MAX_PROJECT_WORKFLOWS + 10).get();
      if (existing.docs.filter((d) => d.get('test') === 'passed').length >= MAX_PROJECT_WORKFLOWS) throw new AppError('resource-exhausted', `A project can have ${MAX_PROJECT_WORKFLOWS} workflows`);
      const { secrets, ...fields } = input.workflow;
      assertCommandsForPack(fields.allowCommands, secrets.length, fields.packages.length);
      await assertSendTargets(ws, actor.uid, fields.sendTo);
      const ref = workflowsCol(ws).doc();
      const secretNames = await savePack(ws, ref.id, secrets);
      const t = now();
      const workflow: Workflow = {
        ...fields, secretNames, id: ref.id, teamId: team.id, teamPrivate: team.private, cron, enabled: input.workflow.enabled && cron !== null,
        test: 'testing', testError: null, createdBy: actor.uid, createdAt: t, updatedAt: t, nextRunAt: null,
        lastRunAt: null, lastStatus: null, lastError: null, lastSummary: null, runCount: 0, documentId: null, extraDocuments: {}, runningSince: null,
      };
      await ref.set(workflow);
      await audit(ws, actor, 'workflow.created', 'workflow', ref.id, { teamId: team.id });
      // The first run is a real one: the workflow only exists once its task has worked.
      void testWorkflow(ws, ref.id);
      return { id: ref.id };
    }
    case 'update': {
      const ctx = await authorize(actor, ws, MANAGE);
      const current = await readWorkflow(ws, input.workflowId);
      assertCanSeeTeam(ctx, current.teamId, current.teamPrivate);
      if (current.test === 'testing') throw new AppError('failed-precondition', 'It is being checked right now');
      const { secrets, ...rest } = input.workflow;
      const patch = Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) as Partial<Workflow>;
      assertCommandsForPack(patch.allowCommands ?? current.allowCommands, secrets?.length ?? current.secretNames?.length ?? 0, (patch.packages ?? current.packages ?? []).length);
      // Only what is newly added is checked: a chat already chosen must not block other edits.
      if (patch.sendTo) await assertSendTargets(ws, actor.uid, patch.sendTo.filter((target) => !(current.sendTo ?? []).includes(target)));
      if (secrets) patch.secretNames = await savePack(ws, current.id, secrets);
      const schedule = patch.schedule ?? current.schedule;
      const cron = scheduleOf(schedule).cron;
      const enabled = (patch.enabled ?? current.enabled) && cron !== null;
      const t = now();
      const retest = current.test === 'failed';
      if (retest) assertAgentAvailable();
      await workflowsCol(ws).doc(current.id).update({
        ...patch, schedule, cron, enabled, updatedAt: t, nextRunAt: enabled && cron && !retest ? nextCronRun(cron, t) : null,
        ...(retest ? { test: 'testing', testError: null } : {}),
      });
      await audit(ws, actor, 'workflow.updated', 'workflow', current.id);
      if (retest) void testWorkflow(ws, current.id);
      return { id: current.id };
    }
    case 'delete': {
      const ctx = await authorize(actor, ws, MANAGE);
      const current = await readWorkflow(ws, input.workflowId);
      assertCanSeeTeam(ctx, current.teamId, current.teamPrivate);
      const runs = await workflowsCol(ws).doc(current.id).collection('runs').limit(500).get();
      const batch = db.batch();
      runs.docs.forEach((r) => batch.delete(r.ref));
      batch.delete(workflowsCol(ws).doc(current.id));
      await batch.commit();
      await deleteSecrets(ws, current.id);
      removeFolder(depsDir(ws, current.id));
      removeFolder(workflowDir(ws, current.id));
      await audit(ws, actor, 'workflow.deleted', 'workflow', current.id);
      return { id: current.id };
    }
    case 'run': {
      const ctx = await authorize(actor, ws, MANAGE);
      const current = await readWorkflow(ws, input.workflowId);
      assertCanSeeTeam(ctx, current.teamId, current.teamPrivate);
      if (running.has(`${ws}/${current.id}`) || current.test === 'testing') throw new AppError('failed-precondition', 'This workflow is already running');
      assertAgentAvailable();
      if (current.test === 'failed') {
        await workflowsCol(ws).doc(current.id).update({ test: 'testing', testError: null });
        void testWorkflow(ws, current.id);
        return { started: true };
      }
      // It takes minutes: the page follows `runningSince` and the run log.
      void runWorkflow(ws, current.id, { manual: true }).catch((e: unknown) => console.error('workflow run failed', e instanceof Error ? e.message : e));
      return { started: true };
    }
    case 'chat': {
      const ctx = await authorize(actor, ws, MANAGE);
      const current = await readWorkflow(ws, input.workflowId);
      assertCanSeeTeam(ctx, current.teamId, current.teamPrivate);
      if (current.test === 'testing') throw new AppError('failed-precondition', 'It is being checked right now');
      assertAgentAvailable();
      const team = await loadTeam(ws, current.teamId);
      const [runsSnap, docSnap] = await Promise.all([
        workflowsCol(ws).doc(current.id).collection('runs').orderBy('at', 'desc').limit(3).get(),
        current.documentId ? db.doc(`workspaces/${ws}/documents/${current.documentId}`).get() : Promise.resolve(null),
      ]);
      const recentRuns = runsSnap.docs.map((r) => ({ ...(r.data() as WorkflowRun), id: r.id }));
      const report = docSnap?.exists && !docSnap.get('archivedAt')
        ? { title: String(docSnap.get('title') ?? current.name), content: String(docSnap.get('content') ?? '') }
        : null;
      const dir = workflowDir(ws, current.id);
      mkdirSync(dir, { recursive: true });
      const files = recentRuns[0] ? outputFiles(join(runDir(ws, current.id, recentRuns[0].id), 'outputs')) : [];
      // A chosen folder that is gone is what the last error says; the chat must still open to talk about it.
      const folder = await projectFolder(ws, current.teamId).catch(() => null);
      writeFileSync(join(dir, 'workflow.json'), JSON.stringify({
        id: current.id, name: current.name, project: team.name, task: current.task, schedule: current.schedule, cron: current.cron,
        enabled: current.enabled, allowCommands: current.allowCommands, packages: current.packages ?? [], secretNames: current.secretNames ?? [],
        test: current.test, testError: current.testError, lastStatus: current.lastStatus, lastError: current.lastError, lastSummary: current.lastSummary,
      }, null, 2), 'utf8');
      if (report?.content) writeFileSync(join(dir, 'report.md'), report.content, 'utf8');
      const prompt = buildWorkflowChatPrompt({
        workflow: current, project: team.name, folder, recentRuns, report, files, history: input.history, message: input.message,
      });
      const rawReply = (await agentRunner()({
        prompt, dir, allowCommands: false, timeoutMs: Math.min(agentTimeoutMs(), 5 * 60_000),
      })).trim();
      if (!rawReply) throw new AppError('internal', 'The agent finished without answering');
      const parsed = parseWorkflowChatReply(rawReply);
      if (!parsed.patch) {
        const result: WorkflowChatResult = { reply: parsed.reply, updated: false, ...(parsed.error ? { updateError: parsed.error } : {}) };
        return result;
      }
      try {
        const patch = parsed.patch;
        assertCommandsForPack(patch.allowCommands ?? current.allowCommands, current.secretNames?.length ?? 0, (patch.packages ?? current.packages ?? []).length);
        const schedule = patch.schedule ?? current.schedule;
        const cron = scheduleOf(schedule).cron;
        const enabled = (patch.enabled ?? current.enabled) && cron !== null;
        const t = now();
        await workflowsCol(ws).doc(current.id).update({
          ...patch, schedule, cron, enabled, updatedAt: t,
          nextRunAt: enabled && cron && current.test === 'passed' ? nextCronRun(cron, t) : null,
        });
        await audit(ws, actor, 'workflow.updated', 'workflow', current.id, { viaChat: true });
        const result: WorkflowChatResult = { reply: parsed.reply, updated: true, changes: patch };
        return result;
      } catch (e) {
        const result: WorkflowChatResult = {
          reply: parsed.reply, updated: false,
          updateError: e instanceof Error ? e.message : 'Could not apply the workflow update',
        };
        return result;
      }
    }
  }
}

// ------------------------------------------------------------------ running

const running = new Set<string>();
/** True while a workflow is running or being checked on this PC. */
export const workflowsBusy = () => running.size > 0;

async function saveDocument(ws: string, workflow: Workflow, team: { private: boolean }, existingId: string | null | undefined, title: string, markdown: string, t: number): Promise<string> {
  const docs = db.collection(`workspaces/${ws}/documents`);
  const searchTokens = buildSearchTokens(title, markdown);
  const existing = existingId ? await docs.doc(existingId).get() : null;
  if (existing?.exists && !existing.get('archivedAt')) {
    await existing.ref.update({ title, content: markdown, version: Number(existing.get('version') ?? 1) + 1, lastEditedBy: workflow.createdBy, updatedAt: t, searchTokens, restricted: team.private, source: 'workflow' });
    return existing.id;
  }
  const ref = docs.doc();
  await ref.set({
    id: ref.id, title, content: markdown, parentId: null, projectId: null, teamId: workflow.teamId, restricted: team.private, icon: null,
    authorId: workflow.createdBy, lastEditedBy: workflow.createdBy, version: 1, createdAt: t, updatedAt: t, archivedAt: null, searchTokens, issueIds: [], source: 'workflow',
  });
  return ref.id;
}

function firstLine(markdown: string): string {
  const line = markdown.split('\n').map((l) => l.replace(/^[#>*\-\s]+/, '').replace(/[*_`]+/g, '').trim()).find(Boolean) ?? '';
  return line.slice(0, 200);
}

function outputFiles(dir: string): { name: string; content: string }[] {
  try {
    return readdirSync(dir).filter((n) => /\.md$/i.test(n)).sort().slice(0, MAX_EXTRA_DOCS).flatMap((name) => {
      const file = join(dir, name);
      const stat = statSync(file);
      return stat.isFile() && stat.size > 0 && stat.size <= MAX_DOC_BYTES ? [{ name, content: readFileSync(file, 'utf8') }] : [];
    });
  } catch { return []; }
}

/** One run: gives the agent the task and the project's issues, then saves its report (and any notes it wrote) as documents. */
async function execute(ws: string, workflow: Workflow, options: { manual: boolean; test: boolean }): Promise<WorkflowRun> {
  const started = now();
  const ref = workflowsCol(ws).doc(workflow.id);
  const runRef = ref.collection('runs').doc();
  const run: WorkflowRun = { id: runRef.id, at: started, manual: options.manual, test: options.test, status: 'ok', summary: '', error: null, documents: [], documentIds: [], durationMs: 0 };
  await ref.update({ runningSince: started });
  const extra = { ...(workflow.extraDocuments ?? {}) };
  let documentId = workflow.documentId ?? null;
  let secrets: Record<string, string> = {};
  try {
    const team = await loadTeam(ws, workflow.teamId);
    const [issueSnap, statusSnap, memberSnap] = await Promise.all([
      db.collection(`workspaces/${ws}/issues`).where('teamId', '==', team.id).where('archivedAt', '==', null).limit(2001).get(),
      db.collection(`workspaces/${ws}/statuses`).where('teamId', '==', team.id).limit(100).get(),
      db.collection(`workspaces/${ws}/members`).limit(200).get(),
    ]);
    const statuses = new Map(statusSnap.docs.map((s) => [s.id, String(s.get('name') ?? s.id)]));
    const people = new Map(memberSnap.docs.map((m) => [m.id, String(m.get('displayName') ?? 'Someone')]));
    const issues = issueSnap.docs.filter((d) => d.get('deletedAt') == null && d.get('draft') !== true).map((d) => d.data() as unknown as SnapshotIssue);
    // Each run has a new folder, so one that an earlier run's program still has open is never in the way.
    clearEarlierRuns(ws, workflow.id);
    const own = runDir(ws, workflow.id, run.id);
    const outputs = join(own, 'outputs');
    mkdirSync(outputs, { recursive: true });
    const folder = await projectFolder(ws, team.id);
    // Everything the task needs, put together here: its secrets (decrypted for this run only) and its dependencies.
    const packages = workflow.allowCommands ? workflow.packages ?? [] : [];
    secrets = workflow.allowCommands ? await loadSecrets(ws, workflow.id) : {};
    const installed = packages.length ? await installPackages(ws, workflow.id, packages) : { path: [], env: {} };
    const prompt = buildWorkflowPrompt({
      name: workflow.name, task: workflow.task, project: team.name, now: started, manual: options.manual, allowCommands: workflow.allowCommands,
      issues, total: issues.length, statusName: (id) => statuses.get(id) ?? 'Unknown', personName: (id) => people.get(id) ?? 'Someone',
      secretNames: Object.keys(secrets), packages, ...(folder ? { folder, outputs } : {}),
    });
    const env = { ...secrets, ...installed.env, ...(installed.path.length ? { PATH: pathWith(installed.path) } : {}) };
    const report = scrub((await agentRunner()({ prompt, dir: folder ?? own, ...(folder ? { addDir: outputs } : {}), allowCommands: workflow.allowCommands, timeoutMs: agentTimeoutMs(), env })).trim(), secrets);
    if (!report) throw new Error('The agent finished without writing a report');
    const failed = /^FAILED:\s*(.*)$/m.exec(report);
    if (failed) throw new Error(failed[1]?.trim() || 'The agent said it could not do the task');
    const t = now();
    documentId = await saveDocument(ws, workflow, team, documentId, workflow.name, report + '\n', t);
    run.documents.push(workflow.name);
    run.documentIds!.push(documentId);
    run.output = report.slice(0, MAX_RUN_OUTPUT);
    for (const file of outputFiles(outputs)) {
      const title = `${workflow.name}: ${docTitleFromFile(file.name)}`;
      extra[file.name] = await saveDocument(ws, workflow, team, extra[file.name], title, scrub(file.content, secrets), t);
      run.documents.push(title);
      run.documentIds!.push(extra[file.name]!);
    }
    run.summary = firstLine(report);
  } catch (e) {
    run.status = 'error';
    run.error = scrub(e instanceof Error ? e.message : 'Failed', secrets).slice(0, 500);
  }
  run.durationMs = now() - started;
  // A failed check is shown to the person creating the workflow; it is not news for anyone else.
  if (!options.test || run.status === 'ok') {
    run.sendError = await sendReport(ws, workflow, run).catch((e: unknown) => {
      console.error('workflow report not sent', workflow.id, e instanceof Error ? e.message : e);
      return 'The report could not be sent to chat';
    });
  }
  await runRef.set({ ...run, expireAt: new Date(started + RUN_RETENTION_MS) });
  // The workflow may have been deleted while it ran.
  if ((await ref.get()).exists && !options.test) {
    const t = now();
    const next = workflow.enabled && workflow.cron ? nextCronRun(workflow.cron, t) : null;
    await ref.update({
      lastRunAt: started, lastStatus: run.status, lastError: run.error, lastSummary: run.status === 'ok' ? run.summary : workflow.lastSummary ?? null,
      runCount: workflow.runCount + 1, documentId, extraDocuments: extra, runningSince: null, nextRunAt: next,
    });
  } else if ((await ref.get()).exists) {
    await ref.update({ documentId, extraDocuments: extra, runningSince: null });
  }
  return run;
}

/** Runs a workflow now or on schedule. */
export async function runWorkflow(ws: string, id: string, { manual }: { manual: boolean }): Promise<WorkflowRun> {
  const key = `${ws}/${id}`;
  if (running.has(key)) throw new AppError('failed-precondition', 'This workflow is already running');
  running.add(key);
  try {
    const workflow = await readWorkflow(ws, id);
    // Claim the slot first: a long run must not be picked up again by the next tick.
    if (!manual && workflow.cron) await workflowsCol(ws).doc(id).update({ nextRunAt: nextCronRun(workflow.cron, now()) });
    return await execute(ws, workflow, { manual, test: false });
  } finally { running.delete(key); }
}

/** The check run behind "Test and create": a real run. Success makes it a workflow; failure keeps the reason. */
export async function testWorkflow(ws: string, id: string): Promise<void> {
  const key = `${ws}/${id}`;
  running.add(key);
  const ref = workflowsCol(ws).doc(id);
  try {
    const workflow = await readWorkflow(ws, id);
    const run = await execute(ws, workflow, { manual: true, test: true });
    if (!(await ref.get()).exists) return;
    if (run.status === 'ok') {
      const t = now();
      await ref.update({
        test: 'passed', testError: null, lastRunAt: run.at, lastStatus: 'ok', lastError: null, lastSummary: run.summary, runCount: 1, updatedAt: t,
        nextRunAt: workflow.enabled && workflow.cron ? nextCronRun(workflow.cron, t) : null,
      });
    } else await ref.update({ test: 'failed', testError: run.error ?? 'The test run failed' });
  } catch (e) {
    await ref.update({ test: 'failed', testError: e instanceof Error ? e.message.slice(0, 500) : 'The test run failed', runningSince: null }).catch(() => undefined);
  } finally { running.delete(key); }
}

/** Every minute: runs what is due and tidies up. A run missed while the PC was off happens once at the next start. */
export async function runDueWorkflows(): Promise<number> {
  const t = now();
  // Drafts that never finished testing (the app closed) and runs that never reported back.
  // Workflows are shared through the database, but only the PC of the person who made one runs it.
  const me = db.engine.meta('user');
  const mine = (snap: DocumentSnapshot) => !me || snap.get('createdBy') === me;
  const stale = await db.collectionGroup('workflows').where('createdAt', '<', t - agentTimeoutMs() - 5 * 60_000).limit(100).get();
  for (const snap of stale.docs as DocumentSnapshot[]) {
    if (snap.ref.parent.parent?.parent.path !== 'workspaces' || !mine(snap)) continue;
    const ws = snap.ref.parent.parent.id;
    if (running.has(`${ws}/${snap.id}`)) continue;
    if (snap.get('test') === 'testing') await snap.ref.update({ test: 'failed', testError: 'The check was stopped before it finished', runningSince: null });
    else if (snap.get('runningSince')) await snap.ref.update({ runningSince: null });
  }
  const due = await db.collectionGroup('workflows').where('enabled', '==', true).where('nextRunAt', '<=', t).limit(50).get();
  let ran = 0;
  for (const snap of due.docs as DocumentSnapshot[]) {
    const ws = snap.ref.parent.parent?.id;
    if (!ws || snap.ref.parent.parent?.parent.path !== 'workspaces' || snap.get('test') !== 'passed' || !mine(snap)) continue;
    try {
      if (await isWorkspacePaused(ws)) continue;
      // An archived or moved project's workflows stay as they are and stop running.
      if ((await db.doc(`workspaces/${ws}/teams/${String(snap.get('teamId'))}`).get()).get('archivedAt')) continue;
      const member = await db.doc(`workspaces/${ws}/members/${snap.get('createdBy')}`).get();
      if (!member.exists || member.get('deactivated') === true) {
        await snap.ref.update({ enabled: false, nextRunAt: null, lastStatus: 'error', lastError: 'Turned off: its owner is no longer in this workspace' });
        continue;
      }
      // The agent takes minutes; the next tick must not wait for it.
      void runWorkflow(ws, snap.id, { manual: false }).catch((e: unknown) => console.error('workflow failed', snap.ref.path, e instanceof Error ? e.message : e));
      ran++;
    } catch (e) {
      console.error('workflow failed', snap.ref.path, e instanceof Error ? e.message : e);
    }
  }
  return ran;
}

/** Tests only: waits until nothing is running. */
export async function idleWorkflows() { while (running.size) await new Promise((r) => setTimeout(r, 10)); }

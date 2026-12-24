import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import type { WorkflowChatResult } from '@brainiac/domain';
import { auth, db, now } from '../../src/core/admin.js';
import { type Actor } from '../../src/core/authz.js';
import { createTeam, createWorkspace } from '../../src/services/workspaces.js';
import { idleWorkflows, runDueWorkflows, workflowAction } from '../../src/services/workflows.js';
import { claudeArgs, setAgentRunner, stopAgent, type AgentJob } from '../../src/workflows/agent.js';
import { setCodeFolderLookup } from '../../src/workflows/folder.js';
import { setInstaller } from '../../src/workflows/deps.js';

async function user(name: string): Promise<Actor> {
  const record = await auth.createUser({ email: `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`, emailVerified: true, password: 'fixture-password' });
  return { uid: record.uid, email: record.email!, via: 'web' };
}

const base = { name: 'Overdue check', task: 'List every overdue issue and who owns it.', schedule: 'every weekday at 9am' };
const jobs: AgentJob[] = [];
let answer = (_job: AgentJob): string | Promise<string> => '# Overdue\n\nOPS-1 is overdue.';
setAgentRunner(async (job) => { jobs.push(job); return answer(job); });
afterEach(() => { jobs.length = 0; answer = () => '# Overdue\n\nOPS-1 is overdue.'; });

async function setup() {
  const owner = await user('owner');
  const { workspaceId } = await createWorkspace(owner, { name: 'WF', slug: `w-${crypto.randomUUID().slice(0, 8)}`, kind: 'organization' });
  const { teamId } = await createTeam(owner, { workspaceId, name: 'Ops', key: 'OPS' });
  const status = (await db.collection(`workspaces/${workspaceId}/statuses`).where('teamId', '==', teamId).limit(20).get()).docs.find((s) => s.get('category') === 'unstarted')!;
  await db.doc(`workspaces/${workspaceId}/issues/i1`).set({
    id: 'i1', teamId, identifier: 'OPS-1', title: 'Pay the invoice', statusId: status.id, statusCategory: 'unstarted', priority: 3, assigneeIds: [owner.uid],
    dueDate: '2020-01-01', updatedAt: now(), completedAt: null, archivedAt: null, deletedAt: null, draft: false,
  });
  return { owner, workspaceId, teamId };
}
const get = async (ws: string, id: string) => (await db.doc(`workspaces/${ws}/workflows/${id}`).get()).data()!;
async function create(owner: Actor, workspaceId: string, teamId: string, workflow: object = base) {
  const { id } = await workflowAction(owner, { action: 'create', workspaceId, teamId, workflow }) as { id: string };
  await idleWorkflows();
  return id;
}

it('tests the task before it is a workflow, then saves the report as a project document', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const { id } = await workflowAction(owner, { action: 'create', workspaceId, teamId, workflow: base }) as { id: string };
  expect((await get(workspaceId, id)).test).toBe('testing');
  await idleWorkflows();
  const wf = await get(workspaceId, id);
  expect(wf).toMatchObject({ test: 'passed', cron: '0 9 * * 1-5', enabled: true, lastStatus: 'ok', lastSummary: 'Overdue', runCount: 1 });
  expect(wf.nextRunAt).toBeGreaterThan(now());
  // The agent was given the task and the project's issues.
  expect(jobs).toHaveLength(1);
  expect(jobs[0]!.prompt).toContain('List every overdue issue');
  expect(jobs[0]!.prompt).toContain('OPS-1 | Pay the invoice');
  expect(jobs[0]!.allowCommands).toBe(false);
  const doc = (await db.doc(`workspaces/${workspaceId}/documents/${wf.documentId}`).get()).data()!;
  expect(doc).toMatchObject({ teamId, title: 'Overdue check', source: 'workflow' });
  expect(doc.content).toContain('OPS-1 is overdue.');
  const run = (await db.collection(`workspaces/${workspaceId}/workflows/${id}/runs`).limit(5).get()).docs[0]!.data();
  expect(run).toMatchObject({ test: true, status: 'ok', documents: ['Overdue check'], documentIds: [wf.documentId] });
  // The run keeps what the agent answered, so its page can show it.
  expect(run.output).toContain('OPS-1 is overdue.');
});

it('a task that fails its test never becomes a workflow and says why', async () => {
  const { owner, workspaceId, teamId } = await setup();
  answer = () => { throw new Error('No database found'); };
  const id = await create(owner, workspaceId, teamId);
  expect(await get(workspaceId, id)).toMatchObject({ test: 'failed', testError: 'No database found', enabled: true });
  // Retrying a failed check, after fixing the cause, makes it a workflow.
  answer = () => '# Fine now';
  await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
  expect((await get(workspaceId, id)).test).toBe('testing');
  await idleWorkflows();
  expect(await get(workspaceId, id)).toMatchObject({ test: 'passed', testError: null, lastStatus: 'ok' });
  answer = () => { throw new Error('No database found'); };
  answer = () => 'I looked.\nFAILED: the table is missing';
  const id2 = await create(owner, workspaceId, teamId);
  expect(await get(workspaceId, id2)).toMatchObject({ test: 'failed', testError: 'the table is missing' });
  answer = () => '   ';
  expect((await get(workspaceId, await create(owner, workspaceId, teamId))).test).toBe('failed');
});

it('runs by hand with no schedule, and writes the files the agent leaves in outputs/', async () => {
  const { owner, workspaceId, teamId } = await setup();
  answer = (job) => { writeFileSync(join(job.dir, 'outputs', 'market-research.md'), '# Market\n\nNotes'); return 'Done.\n\nSee notes.'; };
  const id = await create(owner, workspaceId, teamId, { name: 'R&D', task: 'Research competitors and write notes.', schedule: '', allowCommands: true });
  const wf = await get(workspaceId, id);
  expect(wf).toMatchObject({ test: 'passed', cron: null, nextRunAt: null, enabled: false });
  expect(jobs[0]!.allowCommands).toBe(true);
  const titles = (await db.collection(`workspaces/${workspaceId}/documents`).limit(10).get()).docs.map((d) => d.get('title')).sort();
  expect(titles).toEqual(['R&D', 'R&D: market research']);

  await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
  await idleWorkflows();
  expect(jobs).toHaveLength(2);
  expect((await db.collection(`workspaces/${workspaceId}/documents`).limit(10).get()).size).toBe(2); // updated in place
  expect(await get(workspaceId, id)).toMatchObject({ runCount: 2, runningSince: null, lastSummary: 'Done.' });
});

it('the scheduler runs what is due, once; manual-only and off workflows never', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const id = await create(owner, workspaceId, teamId);
  const manual = await create(owner, workspaceId, teamId, { ...base, name: 'Manual', schedule: '' });
  const off = await create(owner, workspaceId, teamId, { ...base, name: 'Off', enabled: false });
  jobs.length = 0;
  expect(await runDueWorkflows()).toBe(0);
  await db.doc(`workspaces/${workspaceId}/workflows/${id}`).update({ nextRunAt: now() - 1000 });
  expect(await runDueWorkflows()).toBe(1);
  await idleWorkflows();
  expect(await runDueWorkflows()).toBe(0);
  expect(jobs).toHaveLength(1);
  expect(await get(workspaceId, id)).toMatchObject({ runCount: 2, lastStatus: 'ok' });
  expect((await get(workspaceId, id)).nextRunAt).toBeGreaterThan(now());
  expect((await get(workspaceId, manual)).runCount).toBe(1);
  expect((await get(workspaceId, off)).enabled).toBe(false);
});

it('checks permissions, schedule words, limits, editing and deletion', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const stranger = await user('stranger');
  await expect(workflowAction(stranger, { action: 'create', workspaceId, teamId, workflow: base })).rejects.toThrow(/Not a member/);
  await expect(workflowAction(owner, { action: 'create', workspaceId, teamId, workflow: { ...base, schedule: 'whenever' } })).rejects.toThrow(/did not understand/);
  await expect(workflowAction(owner, { action: 'create', workspaceId, teamId, workflow: { ...base, task: 'x' } })).rejects.toThrow();

  const id = await create(owner, workspaceId, teamId);
  await workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { enabled: false } });
  expect(await get(workspaceId, id)).toMatchObject({ enabled: false, nextRunAt: null });
  await workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { enabled: true, schedule: 'every 5 minutes' } });
  expect(await get(workspaceId, id)).toMatchObject({ enabled: true, cron: '*/5 * * * *' });
  await workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { schedule: '' } });
  expect(await get(workspaceId, id)).toMatchObject({ cron: null, enabled: false, nextRunAt: null });
  await expect(workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { schedule: 'nonsense' } })).rejects.toThrow(/did not understand/);

  await workflowAction(owner, { action: 'delete', workspaceId, workflowId: id });
  expect((await db.doc(`workspaces/${workspaceId}/workflows/${id}`).get()).exists).toBe(false);
});

it('packs secrets and dependencies: encrypted at rest, never sent to the page, used by the run, scrubbed from its output', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const installs: string[][] = [];
  setInstaller(async (command, args) => { installs.push([command, ...args]); });
  const key = 'sb-secret-VALUE-12345';
  answer = () => `# Done\n\nI used ${key} to read the table.`;
  const id = await create(owner, workspaceId, teamId, {
    ...base, allowCommands: true, secrets: [{ name: 'SUPABASE_KEY', value: key }], packages: ['npm:left-pad@1.3.0', 'pip:requests==2.31.0'],
  });
  const wf = await get(workspaceId, id);
  expect(wf).toMatchObject({ test: 'passed', secretNames: ['SUPABASE_KEY'], packages: ['npm:left-pad@1.3.0', 'pip:requests==2.31.0'] });
  // The workflow record the page reads has the name, never the value.
  expect(JSON.stringify(wf)).not.toContain(key);
  // What is stored is encrypted.
  const stored = (await db.doc(`_server/workflowSecrets/packs/${workspaceId}_${id}`).get()).data()!;
  expect(JSON.stringify(stored)).not.toContain(key);
  expect(stored).toMatchObject({ v: 1 });
  // The agent got the secret as an environment variable, its tools on the path, and was told only the name.
  expect(jobs[0]!.env).toMatchObject({ SUPABASE_KEY: key });
  expect(jobs[0]!.env!.PATH).toContain('node_modules');
  expect(jobs[0]!.prompt).toContain('SUPABASE_KEY');
  expect(jobs[0]!.prompt).not.toContain(key);
  // A value that slipped into the answer is replaced before it is saved.
  const doc = (await db.doc(`workspaces/${workspaceId}/documents/${wf.documentId}`).get()).data()!;
  expect(doc.content).not.toContain(key);
  expect(doc.content).toContain('[secret]');
  const run = (await db.collection(`workspaces/${workspaceId}/workflows/${id}/runs`).limit(5).get()).docs[0]!.data();
  expect(JSON.stringify(run)).not.toContain(key);
  // Installed once; a second run does not install again.
  expect(installs.map((i) => i[0])).toEqual(['npm', process.platform === 'win32' ? 'python' : 'python3']);
  expect(installs[0]).toContain('--ignore-scripts');
  expect(installs[1]).toContain('--only-binary=:all:');
  await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
  await idleWorkflows();
  expect(installs).toHaveLength(2);
  // Editing: an empty value keeps the saved secret; a new one replaces it.
  await workflowAction(owner, { action: 'update', workspaceId, workflowId: id, workflow: { secrets: [{ name: 'SUPABASE_KEY', value: '' }, { name: 'OTHER_KEY', value: 'other-value-1' }] } });
  await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
  await idleWorkflows();
  expect(jobs.at(-1)!.env).toMatchObject({ SUPABASE_KEY: key, OTHER_KEY: 'other-value-1' });
  expect((await get(workspaceId, id)).secretNames).toEqual(['SUPABASE_KEY', 'OTHER_KEY']);
  // Deleting removes the secrets with it.
  await workflowAction(owner, { action: 'delete', workspaceId, workflowId: id });
  expect((await db.doc(`_server/workflowSecrets/packs/${workspaceId}_${id}`).get()).exists).toBe(false);
  setInstaller(null);
});

it('refuses secrets or packages without permission to run commands, a package that is not one, and a secret with no value', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const call = (workflow: object) => workflowAction(owner, { action: 'create', workspaceId, teamId, workflow });
  await expect(call({ ...base, secrets: [{ name: 'A_KEY', value: 'abcd1234' }] })).rejects.toThrow(/run commands/);
  await expect(call({ ...base, allowCommands: true, packages: ['npm:--registry=http://x'] })).rejects.toThrow();
  await expect(call({ ...base, allowCommands: true, secrets: [{ name: 'lower', value: 'abcd1234' }] })).rejects.toThrow();
  await expect(call({ ...base, allowCommands: true, secrets: [{ name: 'A_KEY', value: '' }] })).rejects.toThrow(/Give A_KEY a value/);
});

it('opens edit chat with workflow context and files, and applies validated workflow updates', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const stranger = await user('stranger-chat');
  const id = await create(owner, workspaceId, teamId);
  jobs.length = 0;

  await expect(workflowAction(stranger, { action: 'chat', workspaceId, workflowId: id, message: 'Hello', history: [] })).rejects.toThrow(/Not a member/);

  // Question only: provides workflow.json + report.md in dir, does not modify workflow.
  answer = (job) => {
    expect(job.allowCommands).toBe(false);
    expect(existsSync(join(job.dir, 'workflow.json'))).toBe(true);
    expect(existsSync(join(job.dir, 'report.md'))).toBe(true);
    expect(readFileSync(join(job.dir, 'workflow.json'), 'utf8')).toContain('Overdue check');
    expect(readFileSync(join(job.dir, 'report.md'), 'utf8')).toContain('OPS-1 is overdue.');
    return 'It currently runs every weekday at 9am.';
  };
  const qRes = await workflowAction(owner, { action: 'chat', workspaceId, workflowId: id, message: 'When does this run?', history: [] }) as WorkflowChatResult;
  expect(qRes).toEqual({ reply: 'It currently runs every weekday at 9am.', updated: false });

  // Edit request: applies workflow-update block to task and schedule.
  answer = () => 'I updated the schedule to Mondays at 10am and expanded the task.\n\n```workflow-update\n{"task":"List overdue and urgent issues and their owners.","schedule":"every Monday at 10am"}\n```';
  const editRes = await workflowAction(owner, {
    action: 'chat', workspaceId, workflowId: id,
    message: 'Run on Mondays at 10am and include urgent issues',
    history: [{ role: 'user', text: 'When does this run?' }, { role: 'assistant', text: 'It currently runs every weekday at 9am.' }],
  }) as WorkflowChatResult;
  expect(editRes).toEqual({
    reply: 'I updated the schedule to Mondays at 10am and expanded the task.',
    updated: true,
    changes: { task: 'List overdue and urgent issues and their owners.', schedule: 'every Monday at 10am' },
  });
  expect(await get(workspaceId, id)).toMatchObject({
    task: 'List overdue and urgent issues and their owners.',
    schedule: 'every Monday at 10am',
    cron: '0 10 * * 1',
  });

  // Invalid update (packages without allowCommands): returns updateError without failing the request.
  answer = () => 'Added package.\n```workflow-update\n{"packages":["npm:left-pad"]}\n```';
  const badRes = await workflowAction(owner, { action: 'chat', workspaceId, workflowId: id, message: 'Add left-pad', history: [] }) as WorkflowChatResult;
  expect(badRes.updated).toBe(false);
  expect(badRes.updateError).toMatch(/run commands/);
});

it('works in the folder chosen for the project, and never clears it', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const folder = mkdtempSync(join(tmpdir(), 'brainiac-project-'));
  writeFileSync(join(folder, 'package.json'), '{}');
  await db.doc(`workspaces/${workspaceId}/agentRepos/r1`).set({ id: 'r1', name: 'web', repoUrl: 'https://github.com/acme/web', teamIds: [teamId], updatedAt: 1 });
  setCodeFolderLookup(async (url) => (url === 'https://github.com/acme/web' ? folder : null));
  try {
    answer = (job) => { writeFileSync(join(job.addDir!, 'fix.md'), '# Fix'); return '# Done'; };
    const id = await create(owner, workspaceId, teamId, { ...base, allowCommands: true });
    expect(jobs[0]!.dir).toBe(folder);
    expect(jobs[0]!.addDir).not.toContain(folder);
    expect(jobs[0]!.prompt).toContain(folder);
    expect(jobs[0]!.prompt).toContain(jobs[0]!.addDir);
    // Its schedule uses the same folder.
    await db.doc(`workspaces/${workspaceId}/workflows/${id}`).update({ nextRunAt: now() - 1000 });
    expect(await runDueWorkflows()).toBe(1);
    await idleWorkflows();
    expect(jobs[1]!.dir).toBe(folder);
    expect(await get(workspaceId, id)).toMatchObject({ runCount: 2, lastStatus: 'ok' });
    expect((await db.collection(`workspaces/${workspaceId}/documents`).limit(10).get()).docs.map((d) => d.get('title')).sort()).toEqual(['Overdue check', 'Overdue check: fix']);

    // The edit chat sees the last run's files.
    answer = () => 'Fine.';
    await workflowAction(owner, { action: 'chat', workspaceId, workflowId: id, message: 'Where does it run?', history: [] });
    expect(jobs[2]!.prompt).toContain('fix.md');
    expect(jobs[2]!.prompt).toContain(`Runs work in: ${folder}`);

    await workflowAction(owner, { action: 'delete', workspaceId, workflowId: id });
    expect(readdirSync(folder)).toEqual(['package.json']);

    // A chosen folder that is gone is said plainly; the agent is not started somewhere else.
    rmSync(folder, { recursive: true });
    jobs.length = 0;
    const gone = await create(owner, workspaceId, teamId);
    expect((await get(workspaceId, gone)).testError).toContain('was not found on this PC');
    expect(jobs).toHaveLength(0);
  } finally { setCodeFolderLookup(null); rmSync(folder, { recursive: true, force: true }); }
});

it('runs again while a program from an earlier run still has its folder open', async () => {
  const { owner, workspaceId, teamId } = await setup();
  const id = await create(owner, workspaceId, teamId);
  const held = jobs[0]!.dir;
  const left = spawn(process.execPath, ['-e', 'console.log("up"); setInterval(() => {}, 1000)'], { cwd: held, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    await once(left.stdout, 'data');
    await workflowAction(owner, { action: 'run', workspaceId, workflowId: id });
    await idleWorkflows();
    expect(await get(workspaceId, id)).toMatchObject({ runCount: 2, lastStatus: 'ok', lastError: null });
    expect(jobs[1]!.dir).not.toBe(held);
    await workflowAction(owner, { action: 'delete', workspaceId, workflowId: id });
    expect((await db.doc(`workspaces/${workspaceId}/workflows/${id}`).get()).exists).toBe(false);
  } finally { left.kill(); await once(left, 'exit'); }
});

it('lets the agent write in the notes folder as well as where it works', () => {
  const args = claudeArgs(true, 'C:\\notes');
  expect(args[args.indexOf('--add-dir') + 1]).toBe('C:\\notes');
  expect(args[args.indexOf('--add-dir') + 2]).toBe('--permission-mode'); // the option takes several folders, so another must follow
  expect(claudeArgs(false)).not.toContain('--add-dir');
});

it.runIf(process.platform === 'win32')('stops what the agent started along with the agent', async () => {
  const started = "const c = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); console.log(c.pid); setInterval(() => {}, 1000)";
  const agent = spawn(process.execPath, ['-e', started], { stdio: ['ignore', 'pipe', 'ignore'] });
  const pid = Number(String((await once(agent.stdout, 'data'))[0]));
  const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
  expect(alive()).toBe(true);
  stopAgent(agent);
  await once(agent, 'exit');
  await expect.poll(alive, { timeout: 5000 }).toBe(false);
}, 20_000);

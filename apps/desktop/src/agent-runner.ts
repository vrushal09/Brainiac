/**
 * The agent runner inside the desktop app, one per workspace: it takes the tasks started on this PC, so nothing has
 * to be run in a terminal. Also remembers which folder on this PC holds each repository's code.
 */
import { app } from 'electron';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { repoSlug, type AgentKind } from '@brainiac/domain';
import { createApi, RunnerApiError } from '../../../packages/runner/src/api.js';
import { writePrivateJson } from '../../../packages/runner/src/config.js';
import { exec, spawnLogged } from '../../../packages/runner/src/exec.js';
import { Runner } from '../../../packages/runner/src/runner.js';
import { childEnv } from './claude.js';

interface Saved { workspaces: Record<string, { deviceId: string; token: string }>; folders: Record<string, string> }

const file = () => join(app.getPath('userData'), 'agent.json');
const load = async (): Promise<Saved> => {
  const saved = await readFile(file(), 'utf8').then((t) => JSON.parse(t) as Partial<Saved>).catch(() => ({} as Partial<Saved>));
  return { workspaces: saved.workspaces ?? {}, folders: saved.folders ?? {} };
};
const save = (next: Saved) => writePrivateJson(file(), next);

const running = new Map<string, { deviceId: string; stop(): void; busy(): boolean }>();
export const agentsBusy = () => [...running.values()].some((r) => r.busy());

export const agentDevice = (workspaceId: string) => running.get(workspaceId)?.deviceId ?? null;

export async function codeFolder(repoUrl: string) {
  return (await load()).folders[repoSlug(repoUrl) ?? ''] ?? null;
}

export async function forgetCodeFolder(repoUrl: string) {
  const saved = await load();
  delete saved.folders[repoSlug(repoUrl) ?? ''];
  await save(saved);
}

/** The folder's GitHub address, from its `origin` remote. Work starts from GitHub, so the folder's edits stay alone. */
export async function pickCodeFolder(folder: string) {
  const remote = await exec('git', ['-C', folder, 'remote', 'get-url', 'origin'], { timeoutMs: 15_000 });
  const match = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?\s*$/.exec(remote.stdout);
  if (remote.code !== 0 || !match) throw new Error('That folder is not a git checkout of a GitHub repository');
  const repoUrl = `https://github.com/${match[1]}/${match[2]}`;
  const saved = await load();
  saved.folders[repoSlug(repoUrl)!] = folder;
  await save(saved);
  return { folder, repoUrl };
}

async function run(apiUrl: string, workspaceId: string, deviceId: string, token: string, agentPriority?: () => Promise<AgentKind[]>) {
  running.get(workspaceId)?.stop();
  const runner = new Runner({
    api: createApi(apiUrl, token), exec, spawn: spawnLogged, homeDir: homedir(), env: childEnv(process.env, null),
    config: { apiUrl, token, identities: {}, allowAnyUser: false, pollSeconds: 5 },
    statePath: join(app.getPath('userData'), `agent-state-${workspaceId.replace(/[^\w-]/g, '')}.json`),
    checkoutPath: codeFolder,
    ...(agentPriority ? { agentPriority } : {}),
  });
  await runner.loadState();
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const stop = () => { stopped = true; clearTimeout(timer); runner.stopPreview(); };
  running.set(workspaceId, { deviceId, stop, busy: () => runner.busy });
  const tick = async (): Promise<void> => {
    try {
      await runner.tick();
    } catch (e) {
      // The token was replaced or the device removed: stop until the page connects this PC again.
      if (e instanceof RunnerApiError && e.status === 401) {
        stop();
        running.delete(workspaceId);
      }
      throw e;
    } finally {
      if (!stopped) timer = setTimeout(() => void tick().catch((e: unknown) => console.error('Agent check-in failed', e)), 5000);
    }
  };
  await tick();
}

export async function startAgent(apiUrl: string, workspaceId: string, deviceId: string, token: string, agentPriority?: () => Promise<AgentKind[]>) {
  const saved = await load();
  saved.workspaces[workspaceId] = { deviceId, token };
  await save(saved);
  await run(apiUrl, workspaceId, deviceId, token, agentPriority);
}

/** Carries on after a restart. */
export async function resumeAgents(apiUrl: string, agentPriority?: () => Promise<AgentKind[]>) {
  for (const [workspaceId, { deviceId, token }] of Object.entries((await load()).workspaces)) {
    await run(apiUrl, workspaceId, deviceId, token, agentPriority).catch((e: unknown) => console.error('The agent could not resume', e));
  }
}

export function stopAgents() {
  running.forEach((r) => r.stop());
  running.clear();
}

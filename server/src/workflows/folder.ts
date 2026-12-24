/** Where a workflow's agent works: the folder chosen on this PC for the project's code, and a folder per run for its notes. */
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { dataDir } from '@brainiac/localdb/admin';
import { MAX_AGENT_REPOS, projectRepo, type AgentRepo } from '@brainiac/domain';
import { db } from '../core/admin.js';

export type CodeFolderLookup = (repoUrl: string) => Promise<string | null>;

let lookup: CodeFolderLookup = async () => null;
/** The desktop app knows which folder on this PC holds each repository's code. */
export const setCodeFolderLookup = (next: CodeFolderLookup | null) => { lookup = next ?? (async () => null); };

/** The folder chosen for the project's code, or null when none is. A chosen folder that is gone is an error, never a silent switch to another one. */
export async function projectFolder(ws: string, teamId: string): Promise<string | null> {
  const repos = await db.collection(`workspaces/${ws}/agentRepos`).limit(MAX_AGENT_REPOS).get();
  const repo = projectRepo(repos.docs.map((d) => ({ ...(d.data() as AgentRepo), id: d.id })), teamId);
  const folder = repo ? await lookup(repo.repoUrl) : null;
  if (folder && !statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`The project’s folder ${folder} was not found on this PC. Choose it again in the project’s settings.`);
  }
  return folder;
}

/** A workflow's own folder in the data folder. Never the project's folder: what is in here is deleted. */
export const workflowDir = (ws: string, id: string) => join(dataDir(), 'workflow-runs', ws, id);
export const runDir = (ws: string, id: string, runId: string) => join(workflowDir(ws, id), 'runs', runId);

/** Windows refuses to delete a folder a program still has open. That must not stop anything: it is tried again next time. */
export function removeFolder(path: string) {
  try { rmSync(path, { recursive: true, force: true, maxRetries: 2 }); }
  catch (e) { console.warn('folder left in place', path, e instanceof Error ? e.message : e); }
}

/** Clears what earlier runs left. */
export function clearEarlierRuns(ws: string, id: string) {
  const dir = workflowDir(ws, id);
  const inside = (path: string) => { try { return readdirSync(path); } catch { return []; } };
  for (const name of inside(dir)) if (name !== 'runs') removeFolder(join(dir, name));
  for (const name of inside(join(dir, 'runs'))) removeFolder(join(dir, 'runs', name));
}

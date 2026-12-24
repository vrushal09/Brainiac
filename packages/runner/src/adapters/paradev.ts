import type { ClaimedRun } from '@brainiac/domain';
import type { Adapter, AdapterContext } from './types.js';

/** Builds `paradev workspaces create` arguments. The prompt is passed as one argument (no shell involved). */
export function paradevCreateArgs(claim: ClaimedRun): string[] {
  const { run, mapping, prompt } = claim;
  if (!mapping.paradevProjectId) throw new Error('This repository has no Paradev project on this device (Settings → Device settings)');
  const name = `${run.identifier} · ${run.issueTitle}`.slice(0, 80);
  return [
    'workspaces', 'create', '--local',
    '--project', mapping.paradevProjectId,
    '--name', name,
    '--branch', run.branch, '--skip-branch-prefix',
    '--base-branch', run.baseBranch,
    '--agent', run.agent,
    '--prompt', prompt,
    ...(run.model ? ['--model', run.model] : []),
    ...(run.effort ? ['--effort', run.effort] : []),
    '--tag', 'brainiac',
    '--json',
  ];
}

/** Paradev API key of the developer the run is for, passed through the environment (never argv). */
export function paradevEnv(ctx: Pick<AdapterContext, 'identity' | 'env'>): NodeJS.ProcessEnv {
  const keyVar = ctx.identity?.paradevApiKeyEnv;
  const key = keyVar ? ctx.env[keyVar] : undefined;
  if (keyVar && !key) throw new Error(`Environment variable ${keyVar} (Paradev API key for this developer) is not set on the device`);
  return key ? { ...ctx.env, PARADEV_API_KEY: key } : ctx.env;
}

interface ParadevWorkspace { id?: string; webUrl?: string; worktreePath?: string }

export function parseWorkspace(stdout: string): ParadevWorkspace {
  const json = JSON.parse(stdout) as ParadevWorkspace & { workspace?: ParadevWorkspace; data?: ParadevWorkspace };
  return json.workspace ?? json.data ?? json;
}

export const paradevAdapter: Adapter = {
  async start(claim, ctx) {
    const result = await ctx.exec('paradev', paradevCreateArgs(claim), { env: paradevEnv(ctx), timeoutMs: 180_000 });
    if (result.code !== 0) throw new Error(`paradev workspaces create failed: ${(result.stderr || result.stdout).trim().slice(0, 1500)}`);
    let ws: ParadevWorkspace;
    try {
      ws = parseWorkspace(result.stdout);
    } catch {
      throw new Error('paradev workspaces create returned no JSON');
    }
    if (!ws.id) throw new Error('paradev workspaces create returned no workspace id');
    return {
      externalId: ws.id,
      ...(ws.webUrl && /^https:\/\//.test(ws.webUrl) ? { externalUrl: ws.webUrl } : {}),
      ...(ws.worktreePath ? { worktree: ws.worktreePath } : {}),
      message: `Started ${claim.run.agent} in a Paradev workspace on branch ${claim.run.branch}`,
    };
  },
  async refresh(run, ctx) {
    if (run.worktree || !run.externalId) return {};
    const result = await ctx.exec('paradev', ['workspaces', 'get', run.externalId, '--local', '--json'], { env: ctx.env, timeoutMs: 30_000 });
    if (result.code !== 0) return {};
    try {
      const ws = parseWorkspace(result.stdout);
      return ws.worktreePath ? { worktree: ws.worktreePath } : {};
    } catch {
      return {};
    }
  },
};

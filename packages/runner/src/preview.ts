import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { PreviewSpec } from '@brainiac/domain';
import { killTree, type SpawnDetached } from './exec.js';

export interface Preview { runId: string; url: string; stop(): void }

async function answers(url: string) {
  try {
    await fetch(url, { signal: AbortSignal.timeout(3000) });
    return true;
  } catch {
    return false;
  }
}

/** Starts the project's own server in the run's worktree. `ready` says in words how that went. */
export async function startPreview(
  runId: string, spec: PreviewSpec, ctx: { worktree: string; runDir: string; spawn: SpawnDetached; env: NodeJS.ProcessEnv; waitMs?: number; log?: string },
): Promise<{ preview: Preview; ready: Promise<string> }> {
  const logFile = join(ctx.runDir, 'preview.log');
  await rm(logFile, { force: true });
  // Something else on that port would pass for this build.
  if (await answers(spec.url)) throw new Error(`Something is already running at ${spec.url}. Close it and press Preview again`);
  const [file, ...args] = spec.command;
  const child = await ctx.spawn(file!, args, {
    cwd: join(ctx.worktree, spec.folder), logFile, group: true, env: { ...ctx.env, PORT: new URL(spec.url).port, BROWSER: 'none' },
  });
  let ended = false;
  void child.exited.then(() => { ended = true; });
  const preview: Preview = { runId, url: spec.url, stop: () => { if (!ended && child.pid) killTree(child.pid); } };
  const ready = (async () => {
    for (const end = Date.now() + (ctx.waitMs ?? 90_000); Date.now() < end && !ended;) {
      if (await answers(spec.url)) return `Preview ready: ${spec.url}`;
      await new Promise((r) => setTimeout(r, 1000));
    }
    const log = (await readFile(logFile, 'utf8').catch(() => '')).trim();
    preview.stop();
    return `The preview did not start.${log ? `\n${log.slice(-1200)}` : ''}`;
  })();
  return { preview, ready };
}

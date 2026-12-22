/**
 * Google's Antigravity CLI (`agy`). It takes its turns as JSON lines on stdin and answers with JSON events,
 * which stream.ts reads. Settings passed on the command line last for that session only.
 */

/** Every turn ends the command: `-p=` (an empty prompt) makes it read stdin instead of the arguments. */
const STREAM = ['--input-format', 'stream-json', '--output-format', 'stream-json', '-p='];

/**
 * Headless, a command without an allow rule is refused, and rules only match a whole command line, so a list of
 * programs (git, npm, node) cannot be written. Pushing is blocked through git itself instead: see noPushEnv.
 */
const PERMISSIONS = JSON.stringify({ permissions: { allow: ['command(*)'] } });

export function antigravityInput(prompt: string): string {
  return `${JSON.stringify({ event: 'user', message: { role: 'user', content: prompt } })}\n`;
}

export function antigravityCommand(model: string | null, effort: string | null, sessionId?: string, readDir?: string, plan = false): string[] {
  return [
    'agy', '--mode', plan ? 'plan' : 'accept-edits', ...(plan ? [] : ['--settings', PERMISSIONS]),
    // A model picked for Claude Code means nothing to Antigravity, which has its own names.
    ...(model && !model.startsWith('claude-') ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []),
    ...(sessionId ? ['--conversation', sessionId] : []), ...(readDir ? ['--add-dir', readDir] : []),
    ...STREAM,
  ];
}

/** A question answered without running commands or changing files. */
export const ANTIGRAVITY_ASK_ARGS = ['--mode', 'plan', ...STREAM];

/** Gives the agent's git a push address that goes nowhere. Only the runner pushes. */
export function noPushEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const n = Number(env.GIT_CONFIG_COUNT) || 0;
  return { ...env, GIT_CONFIG_COUNT: String(n + 1), [`GIT_CONFIG_KEY_${n}`]: 'remote.origin.pushurl', [`GIT_CONFIG_VALUE_${n}`]: 'blocked://only-brainiac-pushes' };
}

export interface AntigravityQuota { percent: number; resetsAt: number | null }

/**
 * `agy usage`: tab-separated lines of pool, window, percent remaining and reset time. Only the Gemini pool is
 * read, which is what Antigravity's own models spend.
 */
export function parseAntigravityUsage(output: string): { fiveHour: AntigravityQuota | null; week: AntigravityQuota | null } {
  const read = (window: string) => {
    const m = new RegExp(`^Gemini[^\\t]*\\t${window} Limit Remaining\\t(\\d+(?:\\.\\d+)?)%(?:\\t(\\S+))?`, 'im').exec(output);
    if (!m) return null;
    const at = Date.parse(m[2] ?? '');
    // An untouched pool reports 1970, meaning no reset is pending.
    return { percent: 100 - Number(m[1]), resetsAt: at > 0 ? at : null };
  };
  return { fiveHour: read('Five Hour'), week: read('Weekly') };
}

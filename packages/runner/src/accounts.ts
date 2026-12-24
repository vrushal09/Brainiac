import { createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { AGENT_BIN, MAX_DEVICE_ACCOUNTS, type AgentKind, type DeviceAccount } from '@brainiac/domain';
import { parseAntigravityUsage } from './antigravity.js';
import type { Exec } from './exec.js';

/**
 * Finds who the agent CLIs on this machine are signed in as, by asking the CLIs themselves. Credential
 * files are never read, and only the account's description is sent to Brainiac.
 */
export interface AccountDeps {
  exec: Exec;
  env: NodeJS.ProcessEnv;
  homeDir: string;
  dirs?: { claude?: string[]; codex?: string[] } | undefined;
}

/** Antigravity has one sign-in per PC, so no other folder to look in. */
const HOME_VARIABLE: Partial<Record<AgentKind, string>> = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME' };
/** Antigravity has no sign-in command: running it opens the sign-in. */
export const LOGIN_ARGS: Record<AgentKind, string[]> = { claude: ['auth', 'login'], codex: ['login'], antigravity: [] };
const STATUS_ARGS: Record<AgentKind, string[]> = { claude: ['auth', 'status'], codex: ['login', 'status'], antigravity: ['usage'] };

const clip = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

type Described = Omit<DeviceAccount, 'id' | 'agent' | 'profile'>;

export function parseClaudeStatus(stdout: string): Described | null {
  let status: Record<string, unknown>;
  try {
    status = JSON.parse(stdout) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (status.loggedIn !== true) return null;
  const auth = String(status.authMethod ?? '');
  const method = auth === 'claude.ai' || auth === 'oauth_token' ? 'subscription' : auth.startsWith('api_key') ? 'api_key' : 'other';
  return {
    email: clip(status.email, 254),
    organization: clip(status.orgName, 160),
    plan: method === 'subscription' ? clip(status.subscriptionType, 40) : null,
    method,
  };
}

/** `codex login status` is plain text with no email. It can include part of an API key, so none of it is forwarded. */
export function parseCodexStatus(output: string): Described | null {
  if (!/logged in/i.test(output) || /not logged in/i.test(output)) return null;
  const method = /chatgpt/i.test(output) ? 'subscription' : /api key/i.test(output) ? 'api_key' : 'other';
  return { email: null, organization: null, plan: null, method };
}

/** `agy usage` only reports limits to someone signed in, and names no account. */
export function parseAntigravityStatus(output: string): Described | null {
  const { fiveHour, week } = parseAntigravityUsage(output);
  return fiveHour || week ? { email: null, organization: null, plan: null, method: 'subscription' } : null;
}

export async function findAccounts(agents: readonly AgentKind[], deps: AccountDeps): Promise<DeviceAccount[]> {
  const found: DeviceAccount[] = [];
  for (const agent of agents) {
    const variable = HOME_VARIABLE[agent];
    for (const dir of [null, ...(agent === 'antigravity' ? [] : deps.dirs?.[agent] ?? [])]) {
      if (found.length >= MAX_DEVICE_ACCOUNTS) return found;
      const path = dir?.startsWith('~/') ? join(deps.homeDir, dir.slice(2)) : dir;
      const env = path && variable ? { ...deps.env, [variable]: path } : deps.env;
      // `claude auth status` exits non-zero when signed out, so the output decides, not the exit code.
      const result = await deps.exec(AGENT_BIN[agent], STATUS_ARGS[agent], { env, timeoutMs: 30_000 }).catch(() => null);
      if (!result) continue;
      const account = agent === 'claude' ? parseClaudeStatus(result.stdout) : agent === 'antigravity' ? parseAntigravityStatus(result.stdout) : parseCodexStatus(`${result.stdout}\n${result.stderr}`);
      if (!account) continue;
      const id = createHash('sha256').update([agent, path ?? '', account.email ?? '', account.organization ?? '', account.method].join('\0')).digest('hex').slice(0, 16);
      found.push({ id, agent, profile: path ? basename(path).slice(0, 80) : 'default', ...account });
    }
  }
  return found;
}

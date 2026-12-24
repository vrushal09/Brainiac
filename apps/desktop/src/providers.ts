/**
 * The agent CLIs on this PC: where they are, whether someone is signed in, and signing in with the CLI's own
 * page. Credentials stay with the CLI.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { AGENT_KINDS, AGENT_LABEL, AGENT_LOGIN, type AgentKind, type DesktopProvider } from '@brainiac/domain';
import { findAccounts, LOGIN_ARGS } from '../../../packages/runner/src/accounts.js';
import { ANTIGRAVITY_ASK_ARGS, antigravityInput } from '../../../packages/runner/src/antigravity.js';
import { parseStream } from '../../../packages/runner/src/stream.js';
import { exec, type Exec } from '../../../packages/runner/src/exec.js';
import { childEnv, findClaude } from './claude.js';

const LOGIN_TIMEOUT_MS = 5 * 60_000;

const entries = (dir: string) => {
  try { return readdirSync(dir).map((name) => join(dir, name)); }
  catch { return []; }
};

export function findCodex(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const exe = process.platform === 'win32' ? 'codex.exe' : 'codex';
  if (env.CODEX_BIN && existsSync(env.CODEX_BIN)) return env.CODEX_BIN;
  const onPath = [...(env.PATH ?? '').split(delimiter).filter(Boolean), join(home, '.local', 'bin')].map((d) => join(d, exe));
  // The Codex desktop app and the VS Code extension each carry their own copy, in a folder per version.
  const bundled = [
    ...entries(join(env.LOCALAPPDATA ?? '', 'OpenAI', 'Codex', 'bin')).map((v) => join(v, exe)),
    ...entries(join(home, '.vscode', 'extensions')).filter((d) => /openai\.chatgpt-/.test(d))
      .flatMap((d) => entries(join(d, 'bin')).map((platform) => join(platform, exe))),
  ].filter((c) => existsSync(c)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  return onPath.find((c) => existsSync(c)) ?? bundled[0] ?? null;
}

export function findAntigravity(env: NodeJS.ProcessEnv = process.env, home = homedir()): string | null {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const folders = [...(env.PATH ?? '').split(delimiter).filter(Boolean), join(env.LOCALAPPDATA ?? '', 'agy', 'bin'), join(home, '.local', 'bin')];
  return folders.map((d) => join(d, exe)).find((c) => existsSync(c)) ?? null;
}

const FIND: Record<AgentKind, () => string | null> = { claude: () => findClaude(), codex: () => findCodex(), antigravity: () => findAntigravity() };

export interface ProviderDeps { find: (agent: AgentKind) => string | null; exec: Exec }
const real: ProviderDeps = { find: (agent) => FIND[agent](), exec };

export async function providerStatus(agent: AgentKind, deps: ProviderDeps = real): Promise<DesktopProvider> {
  const binary = deps.find(agent);
  if (!binary) return { agent, installed: false, connected: false, account: null };
  const [account] = await findAccounts([agent], { exec: (_, args, options) => deps.exec(binary, args, options), env: childEnv(process.env, null), homeDir: homedir() });
  return { agent, installed: true, connected: !!account, account: account?.email ?? null };
}

export const allProviders = (deps: ProviderDeps = real) => Promise.all(AGENT_KINDS.map((agent) => providerStatus(agent, deps)));

/** Codex's one-shot answer: read only, no repository needed. The final message is what it prints on stdout. */
export const CODEX_COMPLETE_ARGS = ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-'];

export async function completeWithCodex(prompt: string, cwd: string, deps: ProviderDeps = real, timeoutMs = 60_000): Promise<string> {
  const binary = deps.find('codex');
  if (!binary) throw new Error('Codex was not found on this PC');
  const result = await deps.exec(binary, CODEX_COMPLETE_ARGS, { cwd, env: process.env, input: prompt, timeoutMs });
  if (result.code !== 0) throw new Error(result.stderr.trim().slice(-300) || `Codex stopped (exit ${result.code})`);
  const text = result.stdout.trim();
  if (!text) throw new Error('Codex returned no answer');
  return text;
}

export async function completeWithAntigravity(prompt: string, cwd: string, deps: ProviderDeps = real, timeoutMs = 60_000): Promise<string> {
  const binary = deps.find('antigravity');
  if (!binary) throw new Error('Antigravity was not found on this PC');
  const result = await deps.exec(binary, ANTIGRAVITY_ASK_ARGS, { cwd, env: process.env, input: antigravityInput(prompt), timeoutMs });
  const answer = parseStream(result.stdout).result;
  if (!answer?.ok || !answer.text) throw new Error(answer?.text || result.stderr.trim().slice(-300) || 'Antigravity returned no answer');
  return answer.text;
}

/** Signs in if needed (the CLI opens its own page in the browser). Throws when that doesn't end signed in. */
export async function connectProvider(agent: AgentKind, deps: ProviderDeps = real): Promise<void> {
  if (!AGENT_KINDS.includes(agent)) throw new Error('Unknown provider');
  const before = await providerStatus(agent, deps);
  if (!before.installed) throw new Error(`${AGENT_LABEL[agent]} was not found on this PC`);
  if (before.connected) return;
  if (!LOGIN_ARGS[agent].length) throw new Error(`Run "${AGENT_LOGIN[agent]}" in a terminal and sign in, then try again.`);
  await deps.exec(deps.find(agent)!, LOGIN_ARGS[agent], { env: childEnv(process.env, null), timeoutMs: LOGIN_TIMEOUT_MS });
  if (!(await providerStatus(agent, deps)).connected) {
    throw new Error(`Sign-in didn't finish. Run "${AGENT_LOGIN[agent]}" in a terminal, then try again.`);
  }
}

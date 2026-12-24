import { existsSync } from 'node:fs';
import { LEGACY } from '@brainiac/domain';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

/** Per-developer settings on this device. Keys are Brainiac account emails (lowercase). */
export interface Identity {
  /** Name of an environment variable holding that developer's Paradev API key (sk_live_…). */
  paradevApiKeyEnv?: string;
  /** Git author for commits made in this developer's runs (command adapter). */
  gitName?: string;
  gitEmail?: string;
}

export interface RunnerConfig {
  /** Brainiac origin, e.g. http://localhost:47100 (plain http only for localhost). */
  apiUrl: string;
  /** Device token from Settings → Device settings (`brd_…`). */
  token: string;
  identities: Record<string, Identity>;
  /** Run work for developers without an identity using this machine's default Paradev/git login. */
  allowAnyUser: boolean;
  pollSeconds: number;
  /**
   * Extra sign-ins on this device, besides the default one: directories used as CLAUDE_CONFIG_DIR
   * (Claude Code) or CODEX_HOME (Codex).
   */
  accountDirs?: { claude?: string[]; codex?: string[] };
  /**
   * Command adapter only: the agent command to run in a fresh git worktree. Placeholders:
   * {prompt}, {promptFile}, {worktree}, {branch}, {baseBranch}, {runId}, {model}, {effort}.
   * Example: ["claude", "-p", "{prompt}", "--allowedTools", "Read,Edit,Write,Grep,Glob,Bash(npm:*),Bash(git:*),Bash(gh pr:*),Bash(node:*)"]
   */
  command?: string[];
  /** Command adapter only: where run worktrees are created. */
  worktreesDir?: string;
}

/** The runner's folder; one made before the rename keeps being used. */
export const runnerFolder = (home: string) => (existsSync(join(home, LEGACY.runnerFolder)) ? join(home, LEGACY.runnerFolder) : join(home, '.brainiac-runner'));
export const CONFIG_DIR = process.env.BRAINIAC_RUNNER_HOME ?? runnerFolder(homedir());
export const CONFIG_FILE = join(CONFIG_DIR, 'config.json');
export const STATE_FILE = join(CONFIG_DIR, 'state.json');

export function validateApiUrl(value: string): string {
  const url = URL.parse(value);
  if (!url) throw new Error('apiUrl is not a URL');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new Error('apiUrl must use https:// (http:// only for localhost)');
  return url.toString().replace(/\/$/, '');
}

export function validateToken(value: string): string {
  if (!/^(?:brd|ygd)_[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9_-]{1,128}\.[A-Za-z0-9_-]{20,100}$/.test(value)) throw new Error('That is not a Brainiac device token (brd_…)');
  return value;
}

export async function loadConfig(file = CONFIG_FILE): Promise<RunnerConfig> {
  let raw: string;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    throw new Error(`No runner config at ${file}. Run: brainiac-runner login --url <Brainiac URL> --token <device token>`);
  }
  const parsed = JSON.parse(raw) as Partial<RunnerConfig>;
  return {
    apiUrl: validateApiUrl(String(parsed.apiUrl ?? '')),
    token: validateToken(String(parsed.token ?? '')),
    identities: Object.fromEntries(Object.entries(parsed.identities ?? {}).map(([email, id]) => [email.toLowerCase(), id])),
    allowAnyUser: parsed.allowAnyUser === true,
    pollSeconds: Math.min(Math.max(Number(parsed.pollSeconds ?? 30), 10), 300),
    ...(Array.isArray(parsed.command) && parsed.command.length ? { command: parsed.command.map(String) } : {}),
    ...(parsed.accountDirs ? { accountDirs: parsed.accountDirs } : {}),
    ...(parsed.worktreesDir ? { worktreesDir: String(parsed.worktreesDir) } : {}),
  };
}

/** Writes JSON readable only by this user (the config holds the device token). */
export async function writePrivateJson(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
  await chmod(tmp, 0o600);
  await rename(tmp, file);
}

export async function saveConfig(config: RunnerConfig, file = CONFIG_FILE) {
  await writePrivateJson(file, config);
}

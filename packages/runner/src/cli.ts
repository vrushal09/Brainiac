import './legacy-env.js';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { AGENT_BIN, AGENT_KINDS, AGENT_LABEL, type AgentKind } from '@brainiac/domain';
import { findAccounts, LOGIN_ARGS } from './accounts.js';
import { createApi, RunnerApiError } from './api.js';
import { CONFIG_DIR, CONFIG_FILE, loadConfig, saveConfig, validateApiUrl, validateToken, type RunnerConfig } from './config.js';
import { exec, spawnLogged } from './exec.js';
import { errorText, Runner, RUNNER_VERSION, STATE_FILE } from './runner.js';

const HELP = `brainiac-runner ${RUNNER_VERSION} — connects this machine to Brainiac and runs agent work.

Usage
  brainiac-runner connect --url <Brainiac URL> --token <token> [--agent claude|codex|antigravity]
                                                           Sign in if needed, connect and keep running
  brainiac-runner login --url <Brainiac URL> --token <device token>   Save the device token (Settings → Device settings)
  brainiac-runner start [--once]                                 Check in and work on runs until stopped
  brainiac-runner status                                         One check-in: what Brainiac sees for this device
  brainiac-runner report --run <id> [options]                    Report progress (used by the agent)
      --status running|review|failed  --message <text>  --pr <url>  --preview <url>
      --summary <text>  --error <text>
  brainiac-runner install-service                                Run in the background at login (macOS launchd)

Config: ${CONFIG_FILE} (identities, allowAnyUser, command, pollSeconds). See docs/AGENT_RUNS.md.`;

async function main(argv: string[]) {
  const [command, ...rest] = argv;
  switch (command) {
    case 'connect': return connect(rest);
    case 'login': return login(rest);
    case 'start': return start(rest);
    case 'status': return status();
    case 'report': return report(rest);
    case 'install-service': return installService();
    case undefined: case 'help': case '--help': case '-h':
      console.log(HELP);
      return;
    case '--version': case 'version':
      console.log(RUNNER_VERSION);
      return;
    default:
      throw new Error(`Unknown command "${command}". Run brainiac-runner --help.`);
  }
}

/** What Brainiac's Connect popup runs: the CLI's own sign-in (when signed out), then this device. */
async function connect(args: string[]) {
  const { values } = parseArgs({ args, options: { url: { type: 'string' }, token: { type: 'string' }, agent: { type: 'string', default: 'claude' } }, strict: true });
  const agent = values.agent as AgentKind;
  if (!AGENT_KINDS.includes(agent)) throw new Error(`--agent must be one of ${AGENT_KINDS.join(', ')}`);
  const signedIn = await findAccounts([agent], { exec, env: process.env, homeDir: homedir() });
  if (!signedIn.length) {
    console.log(`Opening the ${AGENT_LABEL[agent]} sign-in…`);
    const result = spawnSync(AGENT_BIN[agent], LOGIN_ARGS[agent], { stdio: 'inherit' });
    if (result.error) throw new Error(`${AGENT_LABEL[agent]} is not installed on this PC.`);
    if (result.status !== 0) throw new Error('Sign-in did not finish. Run the command again.');
  }
  await login(['--url', values.url ?? '', '--token', values.token ?? '']);
  console.log('Connected. Keep this window open.');
  await start([]);
}

async function login(args: string[]) {
  const { values } = parseArgs({ args, options: { url: { type: 'string' }, token: { type: 'string' } }, strict: true });
  const apiUrl = validateApiUrl(values.url ?? process.env.BRAINIAC_URL ?? '');
  const token = validateToken(values.token ?? process.env.BRAINIAC_DEVICE_TOKEN ?? '');
  let existing: Partial<RunnerConfig> = {};
  try { existing = await loadConfig(); } catch { /* new */ }
  const config: RunnerConfig = { identities: {}, allowAnyUser: false, pollSeconds: 30, ...existing, apiUrl, token };
  const runner = makeRunner(config);
  await runner.tick().catch((e: unknown) => { throw new Error(`Brainiac rejected the token or is unreachable: ${errorText(e)}`, { cause: e }); });
  await saveConfig(config);
  const device = runner.lastHeartbeat!.device;
  console.log(`Connected as device "${device.name}" (${device.adapter}). Config saved to ${CONFIG_FILE}.`);
}

function makeRunner(config: RunnerConfig) {
  return new Runner({ api: createApi(config.apiUrl, config.token), exec, spawn: spawnLogged, config, homeDir: homedir(), statePath: STATE_FILE });
}

async function start(args: string[]) {
  const { values } = parseArgs({ args, options: { once: { type: 'boolean', default: false } }, strict: true });
  const config = await loadConfig();
  const runner = makeRunner(config);
  await runner.loadState();
  console.log(`[brainiac-runner] ${RUNNER_VERSION} polling ${config.apiUrl} every ${config.pollSeconds}s`);
  let stopping = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { stopping = true; console.log('[brainiac-runner] stopping after this cycle'); });
  let failures = 0;
  while (!stopping) {
    try {
      await runner.tick();
      failures = 0;
    } catch (e) {
      failures++;
      if (e instanceof RunnerApiError && e.status === 401) throw new Error('The device token was revoked or rotated. Run brainiac-runner login again.', { cause: e });
      console.error(`[brainiac-runner] check-in failed (${failures}): ${errorText(e)}`);
    }
    if (values.once) break;
    const seconds = runner.chatting && !failures ? Math.min(config.pollSeconds, 5) : config.pollSeconds;
    const wait = Math.min(seconds * 1000 * 2 ** Math.min(failures, 4), 300_000);
    await new Promise((r) => setTimeout(r, wait));
  }
}

async function status() {
  const config = await loadConfig();
  const runner = makeRunner(config);
  await runner.loadState();
  const hb = await runner.describe().then((d) => createApi(config.apiUrl, config.token).heartbeat(d));
  console.log(JSON.stringify({ device: hb.device, tracking: [...runner.tracked.values()].map((r) => ({ run: r.runId, issue: r.identifier, branch: r.branch, pr: r.prUrl ?? null })) }, null, 2));
}

async function report(args: string[]) {
  const { values } = parseArgs({
    args, strict: true,
    options: {
      run: { type: 'string' }, status: { type: 'string' }, message: { type: 'string' }, pr: { type: 'string' },
      preview: { type: 'string' }, summary: { type: 'string' }, error: { type: 'string' },
    },
  });
  if (!values.run) throw new Error('--run is required');
  // Under the command adapter the runner finishes the run itself, once the branch is pushed.
  if (process.env.BRAINIAC_MANAGED && values.status === 'review') {
    console.log('Noted. The runner marks the run ready after it pushes the branch.');
    return;
  }
  if (values.status && !['running', 'review', 'failed'].includes(values.status)) throw new Error('--status must be running, review or failed');
  const config = await loadConfig();
  const body = {
    ...(values.status ? { status: values.status as 'running' | 'review' | 'failed' } : {}),
    ...(values.message ? { message: values.message } : {}), ...(values.pr ? { prUrl: values.pr } : {}),
    ...(values.preview ? { previewUrl: values.preview } : {}), ...(values.summary ? { summary: values.summary } : {}),
    ...(values.error ? { error: values.error } : {}),
  };
  const result = await createApi(config.apiUrl, config.token).report(values.run, body);
  console.log(result.ignored ? `Run is already ${result.status}; nothing changed.` : `Reported. Run is ${result.status}.`);
}

async function installService() {
  const bin = resolve(dirname(fileURLToPath(import.meta.url)), '../bin/brainiac-runner.js');
  if (process.platform !== 'darwin') {
    console.log(`Create a service that runs: ${process.execPath} ${bin} start\n(e.g. a systemd user unit with Restart=always and PATH including git, gh and paradev).`);
    return;
  }
  const plist = join(homedir(), 'Library', 'LaunchAgents', 'com.brainiac.runner.plist');
  const log = join(CONFIG_DIR, 'runner.log');
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  await mkdir(dirname(plist), { recursive: true });
  await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.brainiac.runner</string>
  <key>ProgramArguments</key>
  <array><string>${esc(process.execPath)}</string><string>${esc(bin)}</string><string>start</string></array>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>${esc(process.env.PATH ?? '/usr/bin:/bin')}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${esc(log)}</string>
  <key>StandardErrorPath</key><string>${esc(log)}</string>
</dict>
</plist>
`);
  console.log(`Wrote ${plist}\nStart it now with:\n  launchctl bootstrap gui/$(id -u) ${plist}\nStop it with:\n  launchctl bootout gui/$(id -u) ${plist}\nLogs: ${log}`);
}

main(process.argv.slice(2)).catch((e: unknown) => {
  console.error(`brainiac-runner: ${errorText(e)}`);
  process.exitCode = 1;
});

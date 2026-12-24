import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { AGENT_BIN, AGENT_KINDS, AGENT_LABEL, normalizeAgentPriority, parsePreview, pickAgentByPriority, PREVIEW_REQUEST, DONE_LINE, FAILED_PREFIX, QUESTION_PREFIX, type AgentKind, type ClaimedRun, type DeviceAccount, type DeviceAdapter, type LocalProject, type RunnerHeartbeat } from '@brainiac/domain';
import { findAccounts } from './accounts.js';
import { ANTIGRAVITY_ASK_ARGS, antigravityInput } from './antigravity.js';
import type { HeartbeatResult, RunnerApi } from './api.js';
import { commandAdapter, NoChange, publishBranch, removeWorktree, restoreWorktree, resumeAgent, startOtherAgent, newDocuments, withMedia } from './adapters/command.js';
import { paradevAdapter } from './adapters/paradev.js';
import type { Adapter, TrackedRun } from './adapters/types.js';
import { STATE_FILE, writePrivateJson, type RunnerConfig , runnerFolder } from './config.js';
import { startPreview, type Preview } from './preview.js';
import { which, type Exec, type SpawnDetached } from './exec.js';
import { detectLimit, parseStream } from './stream.js';

export const RUNNER_VERSION = '0.1.0';
/** Tries to continue a stopped agent (or retry a push) before the run is reported as failed. */
const MAX_RESUMES = 6;
/** While the agent is at its usage limit, look again at least this often (the person may have changed account or provider). */
const LIMIT_RECHECK = 10 * 60_000;
const RESUME_REQUEST = 'You were interrupted (the app restarted or the connection was lost). Check the state of the work in this folder and continue the task from where you stopped. Do not start over.';

export interface RunnerDeps {
  api: RunnerApi;
  exec: Exec;
  spawn: SpawnDetached;
  config: RunnerConfig;
  homeDir: string;
  env?: NodeJS.ProcessEnv;
  adapters?: Partial<Record<DeviceAdapter, Adapter>>;
  log?: (message: string) => void;
  statePath?: string | null;
  now?: () => number;
  /** A checkout on this PC to work from for a repository, instead of the runner's own clone. */
  checkoutPath?: (repoUrl: string) => Promise<string | null>;
  /** Preferred agent order on this PC, used when handing over after a usage limit. */
  agentPriority?: () => Promise<readonly AgentKind[] | null | undefined> | readonly AgentKind[] | null | undefined;
}

const COMPLETE_REQUEST = `Check the task against every acceptance criterion. If anything is not done or not verified, do it now; do not stop to report what is left. Opening the pull request and pushing are not yours to do. End your reply with a line saying only ${DONE_LINE} when everything is done and verified, or a line starting ${FAILED_PREFIX} with the reason if you cannot finish.`;

/** The reply's lines without the Markdown an agent may put around a marker. */
const replyLines = (text: string) => text.split('\n').map((l) => l.replace(/^[\s*_#>`]+/, '').replace(/[\s*_`.]+$/, ''));

const tail = (text: string, max = 1500) => (text.length > max ? `…${text.slice(-max)}` : text);

export class Runner {
  readonly tracked = new Map<string, TrackedRun>();
  readonly sessions = new Map<string, TrackedRun>();
  /** Turns that only prepare a preview: the run itself stays as it is in Brainiac. */
  readonly previewing = new Map<string, TrackedRun>();
  private preview: Preview | null = null;
  private launching: string | null = null;
  private cleanups: string[] = [];
  private agents: AgentKind[] | null = null;
  private projects: { at: number; list: LocalProject[] } | null = null;
  private accounts: { at: number; list: DeviceAccount[] } | null = null;
  private readonly adapters: Record<DeviceAdapter, Adapter>;
  private readonly log: (message: string) => void;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  lastHeartbeat: HeartbeatResult | null = null;

  constructor(private readonly deps: RunnerDeps) {
    this.adapters = { paradev: paradevAdapter, command: commandAdapter, ...deps.adapters };
    this.log = deps.log ?? ((m) => console.log(`[brainiac-runner] ${new Date().toISOString()} ${m}`));
    this.env = deps.env ?? process.env;
    this.now = deps.now ?? Date.now;
  }

  async loadState() {
    if (!this.deps.statePath) return;
    try {
      const saved = JSON.parse(await readFile(this.deps.statePath, 'utf8')) as { runs?: TrackedRun[]; sessions?: TrackedRun[] };
      for (const run of saved.sessions ?? []) this.sessions.set(run.runId, run);
      for (const run of saved.runs ?? []) this.tracked.set(run.runId, run);
      if (this.tracked.size) this.log(`Resumed tracking ${this.tracked.size} run(s)`);
    } catch { /* first start */ }
  }

  /** The run's pull request was merged. Only now do its worktree and agent session go; until then both are kept. */
  private async mergedCleanup(runId: string) {
    const run = this.sessions.get(runId) ?? this.tracked.get(runId);
    if (!run?.worktree || run.adapter !== 'command') return;
    if (this.preview?.runId === runId) this.stopPreview();
    await removeWorktree(run, { exec: this.deps.exec, env: this.env });
    this.sessions.delete(runId);
    this.log(`${run.identifier}: merged, worktree removed`);
  }

  /** Ends the preview server, if one is up. */
  stopPreview() {
    this.preview?.stop();
    this.preview = null;
  }

  private async saveState() {
    if (!this.deps.statePath) return;
    await writePrivateJson(this.deps.statePath, { runs: [...this.tracked.values()], sessions: [...this.sessions.values()] });
  }

  private async detectAgents(): Promise<AgentKind[]> {
    if (!this.agents) {
      const found: AgentKind[] = [];
      for (const agent of AGENT_KINDS) if (await which(this.deps.exec, AGENT_BIN[agent])) found.push(agent);
      // Paradev starts its own agents; it can run either.
      if (!found.length && await which(this.deps.exec, 'paradev')) found.push('claude', 'codex');
      this.agents = found;
    }
    return this.agents;
  }

  /** Paradev projects on this machine, so admins can map repositories in Brainiac (refreshed every 5 minutes). */
  private async localProjects(): Promise<LocalProject[]> {
    if (this.projects && this.now() - this.projects.at < 300_000) return this.projects.list;
    let list: LocalProject[] = [];
    const result = await this.deps.exec('paradev', ['projects', 'list', '--json'], { env: this.env, timeoutMs: 30_000 }).catch(() => null);
    if (result?.code === 0) {
      try {
        const raw = JSON.parse(result.stdout) as { id?: string; name?: string; repo?: string }[];
        list = raw.filter((p) => typeof p.id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(p.id) && p.name)
          .slice(0, 100).map((p) => ({ id: p.id!, name: String(p.name).slice(0, 160), repoUrl: p.repo && p.repo !== '-' ? String(p.repo).slice(0, 500) : null }));
      } catch { /* not JSON */ }
    }
    this.projects = { at: this.now(), list };
    return list;
  }

  /** Who the agent CLIs are signed in as (refreshed every 5 minutes). */
  private async signedInAccounts(): Promise<DeviceAccount[]> {
    if (this.accounts && this.now() - this.accounts.at < 300_000) return this.accounts.list;
    const list = await findAccounts(await this.detectAgents(), { exec: this.deps.exec, env: this.env, homeDir: this.deps.homeDir, dirs: this.deps.config.accountDirs });
    this.accounts = { at: this.now(), list };
    return list;
  }

  async describe(): Promise<RunnerHeartbeat> {
    return {
      runnerVersion: RUNNER_VERSION,
      hostname: hostname().slice(0, 120) || 'device',
      platform: process.platform,
      agents: await this.detectAgents(),
      localProjects: await this.localProjects(),
      accounts: await this.signedInAccounts(),
      runAsEmails: Object.keys(this.deps.config.identities).filter((e) => e.includes('@')),
      allowAnyUser: this.deps.config.allowAnyUser,
      activeRunIds: [...this.tracked.keys(), ...(this.launching ? [this.launching] : [])],
    };
  }

  /** Checks in while a run is being started, so a long first clone doesn't lose its claim or show the device offline. */
  private async keepClaim() {
    const hb = await this.deps.api.heartbeat(await this.describe());
    // Merged runs are only reported once: the next tick removes their worktrees.
    this.cleanups.push(...(hb.cleanup ?? []));
  }

  /** One cycle: check in, stop what Brainiac ended, watch running work, then claim new work while there is capacity. */
  async tick() {
    const hb = await this.deps.api.heartbeat(await this.describe());
    this.lastHeartbeat = hb;
    for (const stop of hb.stop) {
      const run = this.tracked.get(stop.runId);
      if (!run) continue;
      this.tracked.delete(stop.runId);
      if (run.chat) this.keepSession(run);
      this.log(stop.cancel
        ? `${run.identifier}: canceled in Brainiac. The ${run.adapter === 'paradev' ? 'Paradev workspace' : 'worktree'} is left as is for inspection.`
        : `${run.identifier}: ${stop.status} in Brainiac, no longer tracking`);
    }
    for (const id of [...this.cleanups.splice(0), ...(hb.cleanup ?? [])]) await this.mergedCleanup(id).catch((e: unknown) => this.log(`${id}: ${errorText(e)}`));
    for (const run of [...this.tracked.values()]) await this.watch(run).catch((e: unknown) => this.log(`${run.identifier}: ${errorText(e)}`));
    for (const run of [...this.previewing.values()]) await this.watchPreview(run).catch((e: unknown) => this.log(`${run.identifier}: ${errorText(e)}`));
    for (const pick of hb.picks ?? []) await this.answerPick(pick).catch((e: unknown) => this.log(`repository question: ${errorText(e)}`));
    for (const id of hb.inputs ?? []) await this.reply(id).catch((e: unknown) => this.log(`reply: ${errorText(e)}`));
    while (!hb.device.paused && [...this.tracked.values()].filter((r) => !r.waiting).length < hb.device.maxConcurrent) {
      const claim = await this.deps.api.claim();
      if (!claim) break;
      await this.launch(claim, hb.device.adapter);
    }
    await this.saveState();
  }

  /** Asks the agent which repository a task belongs to. It runs in an empty folder with no tools. */
  private async answerPick(pick: { issueId: string; agent: AgentKind; prompt: string }) {
    const cwd = join(tmpdir(), 'brainiac-runner-pick');
    await mkdir(cwd, { recursive: true });
    const agy = pick.agent === 'antigravity';
    const args = agy ? ANTIGRAVITY_ASK_ARGS : pick.agent === 'codex' ? ['exec', '--sandbox', 'read-only', '--skip-git-repo-check', '-'] : ['-p', '--disallowedTools', 'Bash,Read,Edit,Write,Grep,Glob,WebFetch,WebSearch'];
    const result = await this.deps.exec(AGENT_BIN[pick.agent], args, { cwd, env: this.env, input: agy ? antigravityInput(pick.prompt) : pick.prompt, timeoutMs: 120_000 });
    // Always answer, so a failing agent ends with a question to the person instead of asking forever.
    const answer = agy ? parseStream(result.stdout).result?.text ?? '' : result.stdout;
    await this.deps.api.pick(pick.issueId, answer.slice(-4000));
  }

  /** True while an agent is starting or working; a run waiting for a person is not. */
  get busy() {
    return this.launching !== null || [...this.tracked.values()].some((r) => !r.waiting);
  }

  /** True while a chat may move: check in often. */
  get chatting() {
    return this.previewing.size > 0 || [...this.tracked.values()].some((r) => r.chat);
  }

  /** Hands a person's reply to the run's agent. While the agent is still busy, the reply waits in Brainiac. */
  private async reply(runId: string) {
    const current = this.tracked.get(runId);
    if (this.previewing.has(runId) || (current && !current.waiting)) return;
    const run = current ?? this.sessions.get(runId);
    const { text, preview, retry, options } = await this.deps.api.input(runId);
    if (!text) return;
    try {
      if (!run) throw new Error('This PC no longer has the run’s session. Start the agent again');
      await restoreWorktree(run, { exec: this.deps.exec, env: this.env });
      if (preview && !current) return await this.askForPreview(run);
      // A model or effort picked in the chat stays for the rest of the run; plan mode is for this reply only.
      if (options?.model) run.model = options.model;
      if (options?.effort) run.effort = options.effort;
      const child = await resumeAgent(run, text, { spawn: this.deps.spawn, env: this.env, homeDir: this.deps.homeDir }, options?.plan);
      // A reviewed run is working again.
      if (!current) await this.deps.api.report(runId, { status: 'running' });
      const next: TrackedRun = { ...run, waiting: false, pid: child.pid };
      delete next.exitCode;
      delete next.result;
      delete next.failed;
      delete next.checked;
      delete next.resumes;
      delete next.retryAt;
      delete next.limited;
      this.sessions.delete(runId);
      this.tracked.set(runId, next);
      void child.exited.then((code) => { next.exitCode = code; });
      this.log(`${run.identifier}: replied to the agent`);
    } catch (e) {
      await this.deps.api.messages(runId, { messages: [{ role: 'activity', text: errorText(e) }] });
      this.log(errorText(e));
      // A failed run that could not be picked up again is failed again.
      if (retry && !current) await this.deps.api.report(runId, { status: 'failed', error: tail(errorText(e), 1900) });
    }
  }

  /** The agent says how to start the build; watchPreview then starts it. */
  private async askForPreview(run: TrackedRun) {
    const child = await resumeAgent(run, PREVIEW_REQUEST, { spawn: this.deps.spawn, env: this.env, homeDir: this.deps.homeDir });
    const next: TrackedRun = { ...run, pid: child.pid };
    delete next.exitCode;
    delete next.result;
    this.previewing.set(run.runId, next);
    void child.exited.then((code) => { next.exitCode = code; });
  }

  private async watchPreview(run: TrackedRun) {
    await this.forward(run);
    if (run.exitCode === undefined) return;
    if (!run.result) await this.forward(run);
    this.previewing.delete(run.runId);
    this.keepSession(run);
    const say = (text: string) => this.deps.api.messages(run.runId, { messages: [{ role: 'activity', text }] });
    const spec = parsePreview(run.result?.text ?? '');
    try {
      if (!spec || !run.worktree) throw new Error('The agent did not say how to start the preview. Tell it in the chat, then press Preview');
      // One preview at a time on a PC.
      this.stopPreview();
      const { preview, ready } = await startPreview(run.runId, spec, {
        worktree: run.worktree, runDir: join(runnerFolder(this.deps.homeDir), 'runs', run.runId), spawn: this.deps.spawn, env: this.env,
      });
      this.preview = preview;
      await say(`Starting ${spec.command.join(' ')}…`);
      // Not awaited: the runner keeps checking in while the server comes up.
      void ready.then(say).catch((e: unknown) => this.log(errorText(e)));
    } catch (e) {
      await say(errorText(e));
    }
  }

  /** Sends what the agent wrote since the last check-in to the run's chat. */
  private async forward(run: TrackedRun) {
    if (!run.logFile) return;
    const all = await readFile(run.logFile).catch(() => null);
    if (!all) return;
    const from = run.logOffset ?? 0;
    // Only whole lines; a finished process has nothing more to add.
    const end = run.exitCode !== undefined ? all.length : all.lastIndexOf(10) + 1;
    if (end <= from) return;
    const partial = { ...run.partial };
    const parsed = parseStream(all.subarray(from, end).toString('utf8'), run.worktree, partial);
    for (let i = 0; i < parsed.messages.length; i += 50) await this.deps.api.messages(run.runId, { messages: parsed.messages.slice(i, i + 50) });
    run.logOffset = end;
    run.partial = partial;
    if (parsed.sessionId) run.sessionId = parsed.sessionId;
    if (parsed.result) run.result = parsed.result;
    else if (parsed.other.length) run.result = { ok: false, text: parsed.other.join('\n') };
  }

  /** The agent stopped to ask: keep the run open until someone replies. */
  private async wait(run: TrackedRun) {
    await this.deps.api.messages(run.runId, { messages: [], waiting: true });
    run.waiting = true;
    delete run.pid;
    delete run.exitCode;
    this.log(`${run.identifier}: waiting for a reply`);
  }

  private keepSession(run: TrackedRun) {
    this.sessions.set(run.runId, run);
  }

  async launch(claim: ClaimedRun, adapterName: DeviceAdapter) {
    const { run } = claim;
    const email = run.runAsEmail?.toLowerCase() ?? '';
    const identity = this.deps.config.identities[email] ?? null;
    this.log(`${run.identifier}: claimed (${adapterName}, for ${email || 'unknown developer'})`);
    this.launching = run.id;
    const beat = setInterval(() => void this.keepClaim().catch((e: unknown) => this.log(`check-in: ${errorText(e)}`)), 60_000);
    try {
      if (!identity && !this.deps.config.allowAnyUser && !run.own) throw new Error(`This device has no identity for ${email || 'this developer'} (identities in ~/.brainiac-runner/config.json)`);
      const path = await this.deps.checkoutPath?.(claim.repo.repoUrl);
      const started = await this.adapters[adapterName].start(path ? { ...claim, mapping: { ...claim.mapping, path } } : claim, {
        exec: this.deps.exec, spawn: this.deps.spawn, config: this.deps.config, identity, homeDir: this.deps.homeDir, env: this.env,
      });
      const tracked: TrackedRun = {
        runId: run.id, identifier: run.identifier, adapter: adapterName, branch: run.branch, baseBranch: run.baseBranch, startedAt: this.now(),
        ...(started.externalId ? { externalId: started.externalId } : {}), ...(started.externalUrl ? { externalUrl: started.externalUrl } : {}),
        ...(started.worktree ? { worktree: started.worktree } : {}), ...(started.repoDir ? { repoDir: started.repoDir } : {}),
        ...(started.pid ? { pid: started.pid } : {}),
        ...(started.logFile ? { logFile: started.logFile } : {}), ...(run.followUp === 'rebase' ? { rebase: true } : {}),
        agent: run.agent,
        ...(run.agentPriority?.length ? { agentPriority: run.agentPriority } : {}),
        ...(started.chat ? { chat: true, model: run.model, effort: run.effort } : {}),
      };
      this.tracked.set(run.id, tracked);
      started.exited?.then((code) => { tracked.exitCode = code; });
      await this.deps.api.report(run.id, {
        status: 'running', message: started.message,
        ...(started.externalId ? { externalId: started.externalId } : {}), ...(started.externalUrl ? { externalUrl: started.externalUrl } : {}),
      });
      if (started.chat) await this.deps.api.messages(run.id, { messages: [], chat: true });
      this.log(`${run.identifier}: ${started.message}`);
    } catch (e) {
      this.tracked.delete(run.id);
      this.log(`${run.identifier}: could not start: ${errorText(e)}`);
      await this.deps.api.report(run.id, { status: 'failed', error: tail(errorText(e), 1900) }).catch((r: unknown) => this.log(`report failed: ${errorText(r)}`));
    } finally {
      clearInterval(beat);
      this.launching = null;
    }
  }

  private async watch(run: TrackedRun) {
    if (run.waiting) return;
    const refresh = this.adapters[run.adapter].refresh;
    if (refresh) Object.assign(run, await refresh(run, { exec: this.deps.exec, env: this.env }));
    if (!run.prUrl) {
      const pr = await this.findPullRequest(run);
      if (pr) {
        run.prUrl = pr;
        await this.deps.api.report(run.runId, { prUrl: pr });
        this.log(`${run.identifier}: pull request ${pr}`);
      }
    }
    if (run.adapter === 'command' && run.exitCode === undefined && run.pid && !processAlive(run.pid)) run.exitCode = -1; // runner restarted
    if (run.chat) {
      await this.forward(run);
      // Restarted runner: the turn's own result says how it went.
      if (run.exitCode === -1 && run.result?.ok) run.exitCode = 0;
      // It ended between reading the log and noticing: read the rest next time.
      if (run.exitCode === 0 && !run.result) await this.forward(run);
      if (run.exitCode === 0 && run.result && !run.result.ok) run.exitCode = 1;
      if (run.exitCode === 0 && run.result && replyLines(run.result.text).some((l) => l.startsWith(QUESTION_PREFIX))) return this.wait(run);
      // It stopped without saying the task is complete: send it back once to finish.
      if (run.exitCode === 0 && !run.checked && run.sessionId && run.result
        && !replyLines(run.result.text).some((l) => l === DONE_LINE || l.startsWith(FAILED_PREFIX))) {
        run.checked = true;
        if (await this.restartAgent(run, 'Checking that the whole task is done.', false, COMPLETE_REQUEST)) return;
      }
    }
    // The agent stopped (app restarted, no internet, a crash): carry on in the same session instead of giving up.
    if (run.exitCode !== undefined && run.exitCode !== 0 && await this.tryResume(run)) return;
    if (run.exitCode !== undefined) {
      const log = run.chat ? run.result?.text.trim() ?? '' : await this.plainLog(run);
      let why = run.exitCode === -1 ? 'The agent process stopped while the runner was not watching' : run.exitCode === 0 ? '' : `The agent exited with code ${run.exitCode}`;
      // Without a chat only the agent's last message is read: its log repeats the prompt.
      const reply = why ? '' : run.chat ? log : run.lastMessageFile ? log : '';
      const gaveUp = replyLines(reply).find((l) => l.startsWith(FAILED_PREFIX));
      if (gaveUp) why = `The agent could not do the task: ${gaveUp.slice(FAILED_PREFIX.length).replace(/^[\s*_]+/, '')}`;
      // Asked a second time and still not complete: the task is Blocked, not put in review.
      else if (run.checked && reply && !replyLines(reply).includes(DONE_LINE)) why = 'The agent stopped without finishing the whole task';
      if (!why) {
        try {
          await publishBranch(run, { exec: this.deps.exec, env: this.env });
        } catch (e) {
          // Most likely no internet: the work is safe in the worktree, so try the push again later.
          if (!(e instanceof NoChange) && this.scheduleRetry(run)) {
            this.log(`${run.identifier}: could not push (${errorText(e)}), trying again later`);
            return;
          }
          why = errorText(e);
        }
      }
      // Documents are a bonus: failing to read them never holds back the finished work.
      const documents = why ? [] : await newDocuments(run, { exec: this.deps.exec, env: this.env })
        .then((found) => withMedia(found, run, (path, data) => this.deps.api.file(run.runId, { path, data }), (m) => this.log(`${run.identifier}: ${m}`)))
        .catch((e: unknown) => { this.log(`${run.identifier}: documents not sent (${errorText(e)})`); return []; });
      // Report first: if Brainiac can't be reached the run stays tracked and is reported on the next check-in.
      if (why) await this.deps.api.report(run.runId, { status: 'failed', error: tail(`${why}.${log ? `\n${log}` : ''}`, 1900) });
      else await this.deps.api.report(run.runId, { status: 'review', ...(documents.length ? { documents } : {}), ...(run.prUrl ? { prUrl: run.prUrl } : {}), ...(log ? { summary: tail(log.replace(new RegExp(`\\n[\\s*_\`]*${DONE_LINE}[\\s*_\`.]*$`), ''), 4000) } : {}) });
      if (run.handedOver && !run.chat && log) await this.deps.api.messages(run.runId, { messages: [{ role: 'agent', text: tail(log, 4000) }] }).catch(() => undefined);
      this.tracked.delete(run.runId);
      // A failed run's session is kept too, so its chat can carry on.
      if (run.chat) this.keepSession(run);
      if (why) run.failed = true;
      this.log(`${run.identifier}: agent process ended (${run.exitCode})`);
    }
  }

  /** Counts a retry and sets when the next one may happen (30 s, doubling to 5 min). False once the tries are used up. */
  private scheduleRetry(run: TrackedRun) {
    const tries = run.resumes ?? 0;
    if (tries >= MAX_RESUMES) return false;
    if (run.retryAt !== undefined && this.now() < run.retryAt) return true;
    run.resumes = tries + 1;
    run.retryAt = this.now() + Math.min(30_000 * 2 ** tries, 300_000);
    return true;
  }

  /** What a run without a chat printed: the agent's last message when it wrote one to a file, else its log. */
  private async plainLog(run: TrackedRun) {
    const read = async (file?: string) => (file ? (await readFile(file, 'utf8').catch(() => '')).trim() : '');
    return (await read(run.lastMessageFile)) || read(run.logFile);
  }

  /** Another agent this PC has signed in, in priority order, which has not run out of usage on this run. */
  private async otherAgent(run: TrackedRun, spent: readonly AgentKind[]): Promise<AgentKind | null> {
    const signedIn = await this.signedInAccounts();
    const configured = await Promise.resolve(this.deps.agentPriority?.()).catch(() => null);
    const order = normalizeAgentPriority(configured?.length ? configured : run.agentPriority);
    return pickAgentByPriority(order, { available: signedIn.map((a) => a.agent), exclude: spent });
  }

  /** Carries the task on with `agent` in the same folder, when the first one is out of usage. */
  private async handOver(run: TrackedRun, agent: AgentKind, note: string): Promise<boolean> {
    try {
      await restoreWorktree(run, { exec: this.deps.exec, env: this.env });
      const started = await startOtherAgent(run, agent, { spawn: this.deps.spawn, env: this.env, homeDir: this.deps.homeDir });
      Object.assign(run, { agent, handedOver: true, pid: started.child.pid, logFile: started.logFile, logOffset: 0, chat: started.chat, model: null, effort: null });
      if (started.lastMessageFile) run.lastMessageFile = started.lastMessageFile;
      else delete run.lastMessageFile;
      delete run.sessionId;
      delete run.exitCode;
      delete run.result;
      delete run.partial;
      delete run.retryAt;
      delete run.limited;
      void started.child.exited.then((code) => { run.exitCode = code; });
      this.log(`${run.identifier}: ${note}`);
      await this.deps.api.messages(run.runId, { messages: [{ role: 'activity', text: note }] }).catch(() => undefined);
      return true;
    } catch (e) {
      this.log(`${run.identifier}: could not hand over to ${AGENT_LABEL[agent]} (${errorText(e)})`);
      return false;
    }
  }

  /** Starts a stopped agent's session again. True when the run is handled (resumed, or waiting for the next try). */
  private async tryResume(run: TrackedRun): Promise<boolean> {
    if (!run.worktree || (!run.repoDir && !existsSync(run.worktree))) return false;
    if (run.retryAt !== undefined && this.now() < run.retryAt) return true;
    const output = run.chat ? run.result?.text ?? '' : tail(await this.plainLog(run), 2000);
    const limit = detectLimit(output, this.now());
    // Out of usage: another agent takes over. Each gets the run once, so limited agents don't pass it around.
    if (limit) {
      const current = run.agent ?? 'claude';
      const spent = [...new Set([...(run.spent ?? []), current])];
      const other = await this.otherAgent(run, spent);
      if (other) run.spent = spent;
      if (other && await this.handOver(run, other, `${AGENT_LABEL[current]} hit its usage limit. ${AGENT_LABEL[other]} is continuing in the same folder.`)) return true;
    }
    // Codex has no session to resume: after a hand-over it waits, then starts again in the folder.
    if (limit && !run.chat && run.handedOver) {
      if (!run.limited) {
        run.limited = true;
        run.retryAt = Math.max(this.now() + 60_000, Math.min(limit.resetAt ?? Infinity, this.now() + LIMIT_RECHECK));
        return true;
      }
      return this.handOver(run, run.agent ?? 'codex', 'The agent limit may be lifted. Continuing where it left off.');
    }
    if (!run.chat || !run.sessionId) return false;
    if (limit) {
      // A usage limit is not a failure: wait for the reset (checking again at least every 10 minutes, since the
      // person may have signed in with another account or provider) and continue the same session.
      if (!run.limited) {
        run.limited = true;
        run.retryAt = Math.max(this.now() + 60_000, Math.min(limit.resetAt ?? Infinity, this.now() + LIMIT_RECHECK));
        this.log(`${run.identifier}: agent limit reached, waiting`);
        await this.deps.api.messages(run.runId, { messages: [{ role: 'activity', text: `The agent hit its usage limit${limit.resetAt ? ` (resets ${new Date(limit.resetAt).toLocaleString()})` : ''}. Brainiac will continue this work automatically once it resets or you sign in with another account.` }] }).catch(() => undefined);
        return true;
      }
      // Time to look again. If the limit is still on, the continued session stops at once and waits again.
      run.retryAt = this.now() + LIMIT_RECHECK;
      return this.restartAgent(run, 'The agent limit may be lifted. Continuing where it left off.', true);
    }
    run.limited = false;
    const tries = run.resumes ?? 0;
    if (tries >= MAX_RESUMES) return false;
    run.resumes = tries + 1;
    run.retryAt = this.now() + Math.min(30_000 * 2 ** tries, 300_000);
    return this.restartAgent(run, 'The agent had stopped (restart or lost connection). Continuing where it left off.', false);
  }

  private async restartAgent(run: TrackedRun, note: string, limited: boolean, request = RESUME_REQUEST): Promise<boolean> {
    try {
      await restoreWorktree(run, { exec: this.deps.exec, env: this.env });
      const child = await resumeAgent(run, request, { spawn: this.deps.spawn, env: this.env, homeDir: this.deps.homeDir });
      run.pid = child.pid;
      delete run.exitCode;
      delete run.result;
      void child.exited.then((code) => { run.exitCode = code; });
      this.log(`${run.identifier}: continuing the agent's session${limited || !run.resumes ? '' : ` (try ${run.resumes})`}`);
      await this.deps.api.messages(run.runId, { messages: [{ role: 'activity', text: note }] }).catch(() => undefined);
      return true;
    } catch (e) {
      this.log(`${run.identifier}: could not continue the agent (${errorText(e)}), will try again`);
      return limited || (run.resumes ?? 0) < MAX_RESUMES;
    }
  }

  /** Looks up the PR for the run's branch with the GitHub CLI, if it is installed and signed in. */
  private async findPullRequest(run: TrackedRun): Promise<string | null> {
    if (!run.worktree) return null;
    const result = await this.deps.exec('gh', ['pr', 'list', '--head', run.branch, '--state', 'all', '--json', 'url', '--limit', '1'], { cwd: run.worktree, env: this.env, timeoutMs: 30_000 }).catch(() => null);
    if (result?.code !== 0) return null;
    try {
      const url = (JSON.parse(result.stdout) as { url?: string }[])[0]?.url;
      return url && /^https:\/\//.test(url) ? url : null;
    } catch {
      return null;
    }
  }
}

function processAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function errorText(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}

export { STATE_FILE };

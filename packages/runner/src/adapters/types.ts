import type { AgentKind, ClaimedRun, DeviceAdapter } from '@brainiac/domain';
import type { Identity, RunnerConfig } from '../config.js';
import type { Exec, SpawnDetached } from '../exec.js';

/** A run this device is working on (persisted in state.json so a restart keeps tracking it). */
export interface TrackedRun {
  runId: string;
  identifier: string;
  adapter: DeviceAdapter;
  branch: string;
  baseBranch: string;
  startedAt: number;
  /** The run failed; its worktree is kept. */
  failed?: boolean;
  /** Already sent back once to finish a task it stopped on without saying it was done. */
  checked?: boolean;
  externalId?: string;
  externalUrl?: string;
  /** Checkout the agent works in (where the runner looks for the pull request). */
  worktree?: string;
  /** The checkout the worktree was made from. */
  repoDir?: string;
  pid?: number;
  prUrl?: string;
  /** The branch was rewritten on purpose (rebase onto another base), so the push replaces it. */
  rebase?: boolean;
  /** Command adapter: set when the agent process exits. */
  exitCode?: number;
  logFile?: string;
  /** The agent's output is read into the run's chat, and replies continue its session. */
  chat?: boolean;
  agent?: AgentKind;
  /** Fallback order when the running agent hits its usage limit. */
  agentPriority?: AgentKind[];
  model?: string | null;
  effort?: string | null;
  sessionId?: string;
  /** The first agent ran out of usage and another one took over. */
  handedOver?: boolean;
  /** Agents that ran out of usage on this run, so it is not passed back to them. */
  spent?: AgentKind[];
  /** Antigravity's unfinished replies, kept between two reads of the log. */
  partial?: Record<string, string>;
  /** Where an agent without a chat writes its closing message. */
  lastMessageFile?: string;
  /** How many times the stopped agent (or a failed push) was tried again, and when the next try may be. */
  resumes?: number;
  retryAt?: number;
  /** The agent stopped on a usage limit; the session is continued from `retryAt` without using up the tries. */
  limited?: boolean;
  /** Bytes of the log already sent to the chat. */
  logOffset?: number;
  /** How the current turn ended, once its result event was read. */
  result?: { ok: boolean; text: string };
  /** The agent asked something; its process has ended until someone replies. */
  waiting?: boolean;
}

export interface AdapterContext {
  exec: Exec;
  spawn: SpawnDetached;
  config: RunnerConfig;
  identity: Identity | null;
  homeDir: string;
  env: NodeJS.ProcessEnv;
}

export interface Started {
  externalId?: string;
  externalUrl?: string;
  worktree?: string;
  /** The checkout the worktree was made from. */
  repoDir?: string;
  pid?: number;
  logFile?: string;
  /** Resolves with the exit code when the agent process ends (command adapter). */
  exited?: Promise<number>;
  message: string;
  /** Output is stream-json, so people can follow and reply. */
  chat?: boolean;
}

export interface Adapter {
  start(claim: ClaimedRun, ctx: AdapterContext): Promise<Started>;
  /** Fills in details that appear later, e.g. the worktree path of a Paradev workspace. */
  refresh?(run: TrackedRun, ctx: Pick<AdapterContext, 'exec' | 'env'>): Promise<Partial<TrackedRun>>;
}

/** The bridge the desktop app (apps/desktop) exposes to the web app as `window.brainiacDesktop`. Types only. */
import type { SetupBridge } from './setup.js';
import type { AgentEffort, AgentKind } from './agents.js';

/** plan: read only. edit: may change files. full: may also run commands (confirmed on the PC first). */
export type DesktopPermission = 'plan' | 'edit' | 'full';

export interface DesktopAccount {
  /** 'default' or the extra config folder. */
  id: string;
  email: string | null;
  organization: string | null;
  plan: string | null;
}

export interface DesktopSession {
  id: string;
  title: string;
  folder: string;
  updatedAt: number;
}

export interface DesktopMessage {
  role: 'user' | 'assistant' | 'tool';
  text: string;
}

export interface DesktopSend {
  accountId: string;
  /** Continue this session, or null to start a new one in `folder`. */
  sessionId: string | null;
  /** For a new session: a folder returned by `pickFolder` or listed on a session. */
  folder: string | null;
  prompt: string;
  model: string | null;
  effort: AgentEffort | null;
  permission: DesktopPermission;
}

export type DesktopEvent =
  | { runId: string; kind: 'message'; message: DesktopMessage }
  | { runId: string; kind: 'done'; sessionId: string | null; error: string | null };

export interface DesktopProvider { agent: AgentKind; installed: boolean; connected: boolean; account: string | null }
export interface DesktopProviders { selected: AgentKind | null; priority: AgentKind[]; list: DesktopProvider[] }

/** Tokens spent in a time window. `percent`/`resetsAt` come from the provider's own quota, when it reports one. */
export interface DesktopUsageWindow { tokens: number; brainiacTokens: number; percent: number | null; resetsAt: number | null }
export interface DesktopAgentUsage {
  agent: AgentKind;
  /** The last 5 hours and the last 7 days. `brainiacTokens` is the part spent by tasks Brainiac started. */
  fiveHour: DesktopUsageWindow;
  week: DesktopUsageWindow;
  sessions: number;
  brainiacSessions: number;
  topModels: { model: string; tokens: number }[];
}
export interface DesktopUsage { at: number; list: DesktopAgentUsage[] }


/** A newer release of the desktop app. `ready`: downloaded, installs on restart; otherwise it has to be downloaded. */
export interface DesktopUpdate { version: string; ready: boolean }

/** What asking for an update found. `unavailable`: it could not be checked, and `reason` says why. */
export type DesktopUpdateCheck =
  | { state: 'current' | 'downloading' | 'ready'; version: string }
  | { state: 'unavailable'; reason: string };

export interface DesktopBridge {
  setup: SetupBridge;
  update(): Promise<DesktopUpdate | null>;
  checkUpdate(): Promise<DesktopUpdateCheck>;
  installUpdate(): Promise<void>;
  onUpdate(listener: (update: DesktopUpdate) => void): () => void;
  providers(): Promise<DesktopProviders>;
  /** Opens Windows voice typing on whatever is focused. */
  dictate(): Promise<void>;
  /** Token usage of the agent CLIs on this PC, from their local logs. */
  usage(): Promise<DesktopUsage>;
  /** Signs in on this PC if needed, then makes it the chosen provider. */
  useProvider(agent: AgentKind): Promise<DesktopProviders>;
  /** Saves the preferred agent order (1st is tried first; next ones take over on usage limit). */
  setProviderPriority(priority: AgentKind[]): Promise<DesktopProviders>;
  /** Stops using the chosen provider. The CLI stays signed in. */
  disconnectProvider(): Promise<DesktopProviders>;
  accounts(): Promise<DesktopAccount[]>;
  addAccountFolder(): Promise<DesktopAccount[]>;
  sessions(accountId: string): Promise<DesktopSession[]>;
  transcript(accountId: string, sessionId: string): Promise<DesktopMessage[]>;
  pickFolder(): Promise<string | null>;
  send(input: DesktopSend): Promise<{ runId: string }>;
  stop(runId: string): Promise<void>;
  /** One answer from Claude Code on this PC, with no session and no tools. Rejects when it can't answer. */
  complete(prompt: string): Promise<string>;
  onEvent(listener: (event: DesktopEvent) => void): () => void;
  /** The device this PC works as in a workspace, or null when it isn't taking tasks. */
  agentDevice(workspaceId: string): Promise<string | null>;
  /** Makes this PC take the workspace's tasks. Resolves after its first check-in. */
  startAgent(workspaceId: string, deviceId: string, token: string): Promise<void>;
  /** A folder picked on this PC and the GitHub repository it is a checkout of. */
  pickCodeFolder(): Promise<{ folder: string; repoUrl: string } | null>;
  /** The folder used for a repository, or null when the agent keeps its own clone. */
  codeFolder(repoUrl: string): Promise<string | null>;
  forgetCodeFolder(repoUrl: string): Promise<void>;
}

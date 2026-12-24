import { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, Check, ChevronRight, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { AGENT_KINDS, AGENT_LABEL, AGENT_LOGIN, AUTO_START_LABEL, AUTO_START_MODES, deviceOnline, MAX_USER_PARALLEL, normalizeAgentPriority, userAgentPriority, userParallelLimit, type AgentKind, type AutoStartMode, type Device, type DeviceAccount } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAutoStart, useDevices } from '@/data/agents';
import { desktop } from '@/lib/desktop';
import { useProviders } from '@/stores/providers';
import { errorMessage } from '@/lib/api';
import { runnerUrl } from '@/lib/rest';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/Chips';
import { Dialog } from '@/components/ui/Dialog';
import { inputCls } from '@/components/ui/misc';
import { AntigravityLogo, ClaudeLogo, OpenAiLogo } from '@/components/ui/BrandIcons';

declare const __YG_REPO_DIR__: string;

const LOGO: Record<AgentKind, () => React.JSX.Element> = { claude: ClaudeLogo, codex: OpenAiLogo, antigravity: AntigravityLogo };

type Selection = { deviceId: string; accountId: string };

function accountName(account: DeviceAccount) {
  return account.email ?? (account.method === 'api_key' ? 'API key' : `${AGENT_LABEL[account.agent]} sign-in`);
}

function accountDetail(account: DeviceAccount) {
  const billing = account.method === 'subscription' ? `${account.plan ? `${account.plan} ` : ''}subscription`
    : account.method === 'api_key' ? 'API key, billed per use' : 'other sign-in';
  return [billing, account.organization, account.profile === 'default' ? null : account.profile].filter(Boolean).join(' · ');
}

/** "on DESKTOP-1 (online)": where the sign-in lives and whether that PC is reachable. */
function where(device: Device, now: number) {
  return `on ${device.hostname ?? device.name} (${deviceOnline(device, Math.max(now, device.lastSeenAt ?? 0)) ? 'online' : 'offline'})`;
}

/** The time, re-read while mounted so a PC that connects or drops is noticed. */
function useNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** "When a task is assigned to me": off until the person chooses otherwise. */
function AutoStartSetting() {
  const ws = useWorkspace();
  const pref = useAutoStart(ws);
  const mode = pref.data?.mode ?? 'off';
  const agent = pref.data?.priority?.[0] ?? pref.data?.agent ?? 'claude';
  const save = async (next: { mode: AutoStartMode; agent: AgentKind }) => {
    try {
      await agentCall({ action: 'setAutoStart', workspaceId: ws.workspace.id, ...next });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  const workers = userParallelLimit(pref.data);
  const saveWorkers = async (maxParallel: number) => {
    try {
      await agentCall({ action: 'setWorkers', workspaceId: ws.workspace.id, maxParallel });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };
  if (!ws.can('agents.run')) return null;
  return (
    <div className="border-t border-border px-4 py-3">
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor="auto-start" className="mr-auto text-sm font-medium">When a task is assigned to me</label>
        <select id="auto-start" className={cn(inputCls, 'w-48')} value={mode} disabled={pref.loading} onChange={(e) => void save({ mode: e.target.value as AutoStartMode, agent })}>
          {AUTO_START_MODES.map((m) => <option key={m} value={m}>{AUTO_START_LABEL[m]}</option>)}
        </select>
        {mode !== 'off' && (
          <select aria-label="Agent for assigned tasks" className={cn(inputCls, 'w-36')} value={agent} onChange={(e) => void save({ mode, agent: e.target.value as AgentKind })}>
            {AGENT_KINDS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
          </select>
        )}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <label htmlFor="workers" className="mr-auto text-sm font-medium">
          Tasks worked on at once
          <span className="block text-xs font-normal text-fg-muted">The others wait in the queue. This counts all your tasks, in every project.</span>
        </label>
        <select id="workers" className={cn(inputCls, 'w-20')} value={workers} disabled={pref.loading} onChange={(e) => void saveWorkers(Number(e.target.value))}>
          {Array.from({ length: MAX_USER_PARALLEL }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </div>
      {mode === 'auto' && (
        <p className="mt-1.5 text-xs text-fg-muted">
          The task text drives an agent on your PC, so anyone who can write and assign a task can influence it. The agent works on its own branch; merging is always your click.
        </p>
      )}
    </div>
  );
}

/** The signed-in person's own PC and automatic start, for every member (Profile → Integrations). */
export function MyAgent() {
  const ws = useWorkspace();
  const devices = useDevices(ws);
  const now = useNow();
  const [open, setOpen] = useState(false);
  if (!ws.can('agents.run')) return null;
  const mine = devices.data.find((d) => d.createdBy === ws.me.userId);
  return (
    <section aria-labelledby="my-agent" className="mb-6 rounded-lg border border-border bg-elevated">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <div className="mr-auto min-w-0">
          <h2 id="my-agent" className="font-medium">AI agent</h2>
          <p className="text-xs text-fg-muted">
            {!mine ? 'Connect your PC to let Claude Code, Codex or Antigravity work on your tasks.'
              : `${mine.hostname ?? mine.name} · ${deviceOnline(mine, Math.max(now, mine.lastSeenAt ?? 0)) ? 'online' : 'offline, tasks wait until it is back'}`}
          </p>
        </div>
        <Button disabled={devices.loading} onClick={() => setOpen(true)}>{mine ? 'Reconnect my PC' : 'Connect my PC'}</Button>
      </div>
      <AutoStartSetting />
      {open && (
        <Dialog open onOpenChange={setOpen} title="Connect my PC">
          <MyPcCommand device={mine} />
        </Dialog>
      )}
    </section>
  );
}

/** A fresh command for this person's PC (their earlier one stops working). */
function MyPcCommand({ device }: { device: Device | undefined }) {
  const [agent, setAgent] = useState<AgentKind>('claude');
  const [openedAt] = useState(() => Date.now());
  const token = useDeviceToken(device, true);
  return (
    <div className="space-y-3 p-4 text-sm">
      <select aria-label="Agent to sign in" className={cn(inputCls, 'w-40')} value={agent} onChange={(e) => setAgent(e.target.value as AgentKind)}>
        {AGENT_KINDS.map((a) => <option key={a} value={a}>{AGENT_LABEL[a]}</option>)}
      </select>
      {token ? <RunCommand agent={agent} token={token} connected={(device?.lastSeenAt ?? 0) > openedAt} /> : <p className="text-fg-muted">Preparing your command…</p>}
    </div>
  );
}

/** Creates this person's device, or gives their existing one a new token. */
function useDeviceToken(mine: Device | undefined, wanted: boolean) {
  const ws = useWorkspace();
  const [token, setToken] = useState<string | null>(null);
  const asked = useRef(false);
  useEffect(() => {
    if (!wanted || asked.current) return;
    asked.current = true;
    const name = `${ws.memberById.get(ws.me.userId)?.displayName || 'My'}’s PC`.slice(0, 80);
    agentCall<{ token: string }>(mine
      ? { action: 'rotateDeviceToken', workspaceId: ws.workspace.id, deviceId: mine.id }
      : { action: 'createDevice', workspaceId: ws.workspace.id, device: { name, adapter: 'command' } })
      .then((r) => setToken(r.token))
      .catch((e: unknown) => toast.error(errorMessage(e)));
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps
  return token;
}

/**
 * Profile → Integrations: which Claude Code / Codex sign-in automations use. Brainiac never signs in itself: a
 * command run on the user's PC uses the CLI's own sign-in there and reports whose it is.
 */
export function AiAccounts() {
  return desktop ? <PcProviders /> : <DeviceProviders />;
}

/** Ordered fallback list: #1 is used first, #2 takes over on usage limit, then #3. */
function AgentPriority({ order, disabled, onChange }: { order: AgentKind[]; disabled?: boolean; onChange: (next: AgentKind[]) => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const move = async (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= order.length || saving) return;
    const next = [...order];
    [next[index], next[target]] = [next[target]!, next[index]!];
    setSaving(true);
    try { await onChange(next); } finally { setSaving(false); }
  };
  return (
    <div data-tour="ai-priority" className="border-t border-border px-4 py-3">
      <div className="mb-2">
        <p className="text-sm font-medium">Agent priority</p>
        <p className="text-xs text-fg-muted">Runs start with #1. If it hits its usage limit or is unavailable, Brainiac hands over to #2, then #3.</p>
      </div>
      <ol aria-label="Agent priority" className="space-y-1.5">
        {order.map((agent, i) => {
          const Logo = LOGO[agent];
          return (
            <li key={agent} className="flex items-center gap-2 rounded-md border border-border bg-bg px-2.5 py-1.5 text-sm">
              <span className="w-5 text-xs font-semibold text-fg-muted tabular-nums">#{i + 1}</span>
              <Logo />
              <span className="mr-auto font-medium">{AGENT_LABEL[agent]}</span>
              <Button size="icon" variant="ghost" aria-label={`Move ${AGENT_LABEL[agent]} up`} disabled={disabled || saving || i === 0}
                onClick={() => void move(i, -1)}><ArrowUp size={13} /></Button>
              <Button size="icon" variant="ghost" aria-label={`Move ${AGENT_LABEL[agent]} down`} disabled={disabled || saving || i === order.length - 1}
                onClick={() => void move(i, 1)}><ArrowDown size={13} /></Button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** Desktop app: one button per CLI on this PC. Clicking connects it and makes it the one in use; again disconnects. */
function PcProviders() {
  const ws = useWorkspace();
  const pref = useAutoStart(ws);
  const { data, busy, load, use: connect, setPriority, disconnect } = useProviders();
  useEffect(() => { void load(); }, [load]);
  const order = data?.priority?.length
    ? normalizeAgentPriority(data.priority)
    : userAgentPriority(pref.data, data?.selected ?? ws.me.aiAgent ?? null);
  const syncPriority = async (priority: AgentKind[]) => {
    if (!ws.can('agents.run')) return;
    try { await agentCall({ action: 'setAgentPriority', workspaceId: ws.workspace.id, priority }); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const select = async (agent: AgentKind) => {
    const next = await connect(agent);
    if (next) await syncPriority(next.priority);
  };
  const reorder = async (priority: AgentKind[]) => {
    const next = await setPriority(priority);
    await syncPriority(next?.priority ?? priority);
  };
  return (
    <section data-tour="ai" aria-labelledby="ai-integration" className="mt-4 rounded-lg border border-border bg-elevated">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <h2 id="ai-integration" className="mr-auto font-medium">AI integration</h2>
        {AGENT_KINDS.map((agent) => {
          const Logo = LOGO[agent];
          const state = data?.list.find((p) => p.agent === agent);
          const inUse = data?.selected === agent && !!state?.connected;
          const status = busy === agent ? 'Connecting…' : !state ? '' : !state.installed ? 'Not detected' : inUse ? 'Connected' : state.connected ? 'Use' : 'Connect';
          return (
            <Button key={agent} aria-pressed={inUse} disabled={!state?.installed || !!busy} title={inUse ? 'Click to disconnect' : state?.account ?? undefined}
              className={cn(inUse && 'border-accent')} onClick={() => void (inUse ? disconnect() : select(agent))}>
              <Logo />{AGENT_LABEL[agent]}
              {inUse && <Check size={14} className="text-success" aria-hidden />}
              <span className={cn('text-xs', inUse ? 'text-success' : 'text-fg-muted')}>{status}</span>
            </Button>
          );
        })}
      </div>
      <AgentPriority order={order} disabled={!!busy} onChange={reorder} />
    </section>
  );
}

/** Web: the sign-in lives on a PC that runs a command once. */
function DeviceProviders() {
  const ws = useWorkspace();
  const devices = useDevices(ws);
  const pref = useAutoStart(ws);
  const now = useNow();
  const [open, setOpen] = useState<AgentKind | null>(null);
  const order = userAgentPriority(pref.data, ws.me.aiAgent ?? null);
  const savePriority = async (priority: AgentKind[]) => {
    try { await agentCall({ action: 'setAgentPriority', workspaceId: ws.workspace.id, priority }); }
    catch (e) { toast.error(errorMessage(e)); }
  };

  const select = async (agent: AgentKind, selection: Selection | null) => {
    try {
      await agentCall({ action: 'selectAiAccount', workspaceId: ws.workspace.id, agent, selection });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  // Only a PC that is online can say a CLI is missing; with none online, Connect stays open to set one up.
  const online = devices.data.filter((d) => deviceOnline(d, Math.max(now, d.lastSeenAt ?? 0)));
  const notDetected = (agent: AgentKind) => online.length > 0 && !online.some((d) => d.agents.includes(agent));

  const chosen = AGENT_KINDS.flatMap((agent) => {
    const device = devices.data.find((d) => d.selectedAccounts?.[agent]);
    return device ? [{ agent, device, account: device.accounts?.find((a) => a.id === device.selectedAccounts[agent]) }] : [];
  });

  return (
    <section data-tour="ai" aria-labelledby="ai-integration" className="mt-4 rounded-lg border border-border bg-elevated">
      <div className="flex flex-wrap items-center gap-3 px-4 py-3">
        <h2 id="ai-integration" className="mr-auto font-medium">AI integration</h2>
        {AGENT_KINDS.map((agent) => {
          const Logo = LOGO[agent];
          const mine = chosen.find((c) => c.agent === agent);
          if (!mine) {
            if (notDetected(agent)) {
              return <Button key={agent} disabled><Logo />{AGENT_LABEL[agent]}<span className="text-xs text-fg-muted">Not detected</span></Button>;
            }
            return <Button key={agent} disabled={devices.loading} onClick={() => setOpen(agent)}><Logo />Connect to {AGENT_LABEL[agent]}</Button>;
          }
          // Connected: a click disconnects. Signed out: a click offers another account.
          return (
            <Button key={agent} title={mine.account ? 'Click to disconnect' : undefined}
              onClick={() => (mine.account ? void select(agent, null) : setOpen(agent))}>
              <Logo />{AGENT_LABEL[agent]}
              <StatusBadge tone={mine.account ? 'success' : 'danger'}>{mine.account ? 'Connected' : 'Signed out'}</StatusBadge>
              {!mine.account && <ChevronRight size={14} aria-hidden />}
            </Button>
          );
        })}
      </div>
      {chosen.length > 0 && (
        <ul className="space-y-0.5 border-t border-border px-4 py-2 text-xs text-fg-muted">
          {chosen.map(({ agent, device, account }) => (
            <li key={agent}>
              {AGENT_LABEL[agent]}: {account ? `${accountName(account)} · ${accountDetail(account)} · ${where(device, now)}`
                : <span className="text-danger">the connected account is no longer signed in {where(device, now)}</span>}
            </li>
          ))}
        </ul>
      )}
      {ws.can('agents.run') && <AgentPriority order={order} disabled={pref.loading} onChange={savePriority} />}
      <AutoStartSetting />
      {open && <ConnectDialog agent={open} devices={devices.data} onClose={() => setOpen(null)} onSelect={(s) => select(open, s)} />}
    </section>
  );
}

/** Connected: says how. Otherwise: the one command to run on your PC. */
function ConnectDialog({ agent, devices, onClose, onSelect }: {
  agent: AgentKind; devices: Device[]; onClose: () => void; onSelect: (selection: Selection | null) => Promise<void>;
}) {
  const ws = useWorkspace();
  const now = useNow();
  const [busy, setBusy] = useState(false);
  const autoSelected = useRef(false);

  const options = devices.flatMap((device) => (device.accounts ?? []).filter((a) => a.agent === agent).map((account) => ({ device, account })));
  const connected = options.find((o) => o.device.selectedAccounts?.[agent] === o.account.id);
  const others = options.filter((o) => o !== connected);
  const choose = async (selection: Selection | null) => { setBusy(true); await onSelect(selection); setBusy(false); };

  // With nothing to choose from yet, opening the popup prepares the command. This person's earlier entry is reused.
  const needsCommand = !connected && options.length === 0;
  const token = useDeviceToken(devices.find((d) => d.createdBy === ws.me.userId), needsCommand);

  // The account that arrives from the command just shown is the one the person wanted.
  const arrived = token && !connected && options.length === 1 ? options[0]! : null;
  useEffect(() => {
    if (!arrived || autoSelected.current) return;
    autoSelected.current = true;
    void onSelect({ deviceId: arrived.device.id, accountId: arrived.account.id });
  }, [arrived?.account.id]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Connect to ${AGENT_LABEL[agent]}`}>
      <div className="space-y-3 p-4 text-sm">
        {connected && (
          <div role="status" className="rounded-lg border border-border px-3 py-2">
            <p className="flex items-center gap-2 font-medium"><Check size={14} className="text-success" aria-hidden />Connected as {accountName(connected.account)}</p>
            <p className="mt-0.5 text-xs text-fg-muted">{accountDetail(connected.account)} · {where(connected.device, now)}</p>
            <p className="mt-0.5 text-xs text-fg-muted">Uses the {AGENT_LABEL[agent]} sign-in on that PC.</p>
            <div className="mt-2 flex justify-end"><Button size="sm" variant="ghost" disabled={busy} onClick={() => void choose(null)}>Disconnect</Button></div>
          </div>
        )}
        {others.length > 0 && (
          <ul className="space-y-2">
            {others.map(({ device, account }) => (
              <li key={`${device.id}:${account.id}`}>
                <button type="button" disabled={busy} onClick={() => void choose({ deviceId: device.id, accountId: account.id })}
                  className="w-full rounded-lg border border-border px-3 py-2 text-left hover:border-border-strong">
                  <span className="block truncate font-medium">Use {accountName(account)}</span>
                  <span className="block truncate text-xs text-fg-muted">{accountDetail(account)} · {where(device, now)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {needsCommand && (token ? <RunCommand agent={agent} token={token} /> : <p className="text-fg-muted">Preparing your command…</p>)}
      </div>
    </Dialog>
  );
}

function RunCommand({ agent, token, connected }: { agent: AgentKind; token: string; connected?: boolean }) {
  const folder = __YG_REPO_DIR__ ? __YG_REPO_DIR__.replace(/[\\/]+$/, '') : 'C:\\path\\to\\yg-project-management';
  const command = [
    `cd "${folder}"`,
    'npm install',
    'npm run build -w packages/domain -w packages/runner',
    `node packages/runner/bin/yg-runner.js connect --agent ${agent} --url ${runnerUrl()} --token ${token}`,
  ].join('; ');
  return (
    <>
      <p>Run this in PowerShell on your PC:</p>
      <div className="flex items-start gap-2 rounded-md bg-hover p-3">
        <code aria-label="Connect command" className="min-w-0 flex-1 break-all font-mono text-xs leading-relaxed">{command}</code>
        <Button size="icon" variant="ghost" aria-label="Copy the command" onClick={() => void navigator.clipboard.writeText(command).then(() => toast.success('Copied'))}><Copy size={14} /></Button>
      </div>
      <ul className="list-disc space-y-0.5 pl-4 text-xs text-fg-muted">
        {!__YG_REPO_DIR__ && <li>Replace the folder with where your copy of the Brainiac project is.</li>}
        <li>It uses the {AGENT_LABEL[agent]} account signed in on your PC, and opens the sign-in if there is none. For another account, run <code>{AGENT_LOGIN[agent]}</code> first.</li>
        <li>Keep that window open. Your password stays on your PC.</li>
      </ul>
      <p role="status" className="text-xs text-fg-muted">{connected ? 'Your PC is connected.' : 'Waiting for your PC…'}</p>
    </>
  );
}

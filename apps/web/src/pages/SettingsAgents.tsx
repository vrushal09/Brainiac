import { webOrigin } from '@/lib/desktop';
import { useState } from 'react';
import { Link } from 'react-router';
import { Copy, MonitorSmartphone, Plus, RotateCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DEVICE_ADAPTER_LABEL, DEVICE_ADAPTERS, MAX_DEVICE_CONCURRENCY,
  type AgentRepo, type Device, type DeviceRepoMapping,
} from '@yg/domain';
import { useWorkspace, type WorkspaceData } from '@/data/workspace';
import { agentCall, useAgentRepos, useDevices } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls } from '@/components/ui/misc';
import { DeviceStatus } from '@/components/agents/AgentBits';

/** Settings → Device settings (admins): the machines that run coding agents. */
export function AgentSettings() {
  const ws = useWorkspace();
  const devices = useDevices(ws);
  const repos = useAgentRepos(ws);
  const [registering, setRegistering] = useState(false);
  const [token, setToken] = useState<{ name: string; token: string } | null>(null);

  return (
    <>
      <div className="mb-6">
        <h1 className="text-xl font-semibold">Device settings</h1>
        <p className="mt-1 text-sm text-fg-muted">
          Connect the machines that run coding agents. When an issue with a ready agent brief is started, a device takes it,
          works on a branch, opens a pull request and reports the preview back to the issue.
        </p>
      </div>

      <section aria-labelledby="devices">
        <div className="mb-3 flex items-center gap-2">
          <h2 id="devices" className="text-base font-semibold">Devices</h2>
          <Button variant="primary" className="ml-auto" onClick={() => setRegistering(true)}><Plus size={14} />Register device</Button>
        </div>
        {devices.loading ? null : devices.data.length === 0 ? (
          <EmptyState icon={<MonitorSmartphone size={24} />} title="No devices yet" body="Register the machine that should run agents (for example your Mac mini running Paradev), then start the Brainiac runner on it." />
        ) : (
          <ul className="space-y-3">{devices.data.map((d) => <DeviceCard key={d.id} ws={ws} device={d} repos={repos.data} onToken={(t) => setToken({ name: d.name, token: t })} />)}</ul>
        )}
      </section>


      <RegisterDialog open={registering} onClose={() => setRegistering(false)} onCreated={(name, t) => { setRegistering(false); setToken({ name, token: t }); }} />
      <TokenDialog value={token} onClose={() => setToken(null)} />
    </>
  );
}

function DeviceCard({ ws, device, repos, onToken }: { ws: WorkspaceData; device: Device; repos: AgentRepo[]; onToken: (token: string) => void }) {
  const [name, setName] = useState(device.name);
  const update = async (patch: Record<string, unknown>) => {
    try { await agentCall({ action: 'updateDevice', workspaceId: ws.workspace.id, deviceId: device.id, patch }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const setMapping = (repoId: string, mapping: DeviceRepoMapping | null) => {
    const next = { ...device.repos };
    if (mapping && (mapping.paradevProjectId || mapping.path)) next[repoId] = mapping;
    else delete next[repoId];
    void update({ repos: next });
  };
  const developers = ws.members.filter((m) => m.role !== 'viewer' && m.role !== 'guest');
  return (
    <li className="rounded-lg border border-border bg-elevated">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <MonitorSmartphone size={16} className="text-fg-subtle" />
        <input aria-label="Device name" className="h-7 min-w-40 rounded-md bg-transparent px-1.5 font-medium hover:bg-hover focus:bg-bg focus:outline-1" value={name}
          onChange={(e) => setName(e.target.value)} onBlur={() => { if (name.trim() && name !== device.name) void update({ name: name.trim() }); }} maxLength={80} />
        <DeviceStatus device={device} />
        <span className="text-xs text-fg-subtle">
          {device.hostname ? `${device.hostname} · ${device.platform} · runner ${device.runnerVersion}` : `Token ${device.tokenPrefix}…`}
          {device.activeRunIds.length ? ` · working on ${device.activeRunIds.length}` : ''}
        </span>
        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => update({ paused: !device.paused })}>{device.paused ? 'Resume' : 'Pause'}</Button>
          <Button size="icon" variant="ghost" aria-label="Rotate device token" title="Rotate token" onClick={async () => {
            if (!confirm('Rotate the token? The runner stops working until you log in with the new token.')) return;
            try { onToken((await agentCall<{ token: string }>({ action: 'rotateDeviceToken', workspaceId: ws.workspace.id, deviceId: device.id })).token); } catch (e) { toast.error(errorMessage(e)); }
          }}><RotateCw size={14} /></Button>
          <Button size="icon" variant="ghost" aria-label={`Remove ${device.name}`} onClick={async () => {
            if (!confirm(`Remove ${device.name}? Its token stops working and runs waiting only for it fail.`)) return;
            try { await agentCall({ action: 'deleteDevice', workspaceId: ws.workspace.id, deviceId: device.id }); } catch (e) { toast.error(errorMessage(e)); }
          }}><Trash2 size={14} /></Button>
        </div>
      </div>
      <div className="grid gap-4 px-4 py-3 md:grid-cols-[220px_1fr]">
        <div className="space-y-3">
          <Field label="How it runs work">
            <select className={inputCls} value={device.adapter} onChange={(e) => update({ adapter: e.target.value })}>
              {DEVICE_ADAPTERS.map((a) => <option key={a} value={a}>{DEVICE_ADAPTER_LABEL[a]}</option>)}
            </select>
          </Field>
          <Field label="Runs at the same time">
            <select className={inputCls} value={device.maxConcurrent} onChange={(e) => update({ maxConcurrent: Number(e.target.value) })}>
              {Array.from({ length: MAX_DEVICE_CONCURRENCY }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Field>
          <div className="text-xs text-fg-muted">
            <p className="mb-1 font-medium text-fg-muted">Developer identities on this device</p>
            {device.allowAnyUser ? <p>Anyone (uses the device’s default login)</p>
              : device.runAsEmails.length ? <ul>{device.runAsEmails.map((e) => <li key={e} className="truncate">{e}</li>)}</ul>
                : <p className="text-fg-subtle">{device.lastSeenAt ? 'None configured in the runner config' : 'Reported when the runner connects'}</p>}
          </div>
        </div>
        <div className="space-y-3">
          <div>
            <p className="mb-1 text-sm font-medium text-fg-muted">Repositories on this device</p>
            {repos.length === 0 ? <p className="text-xs text-fg-subtle">Add a repository under <Link className="underline" to={`/${ws.workspace.id}/settings/integrations`}>Integrations</Link> first.</p> : (
              <table className="w-full text-sm">
                <tbody>
                  {repos.map((r) => (
                    <tr key={r.id} className="border-t border-border first:border-t-0">
                      <td className="w-40 py-1.5 pr-2 align-middle">{r.name}</td>
                      <td className="py-1.5">
                        {device.adapter === 'paradev'
                          ? <ParadevProjectSelect device={device} value={device.repos[r.id]?.paradevProjectId ?? null} repoUrl={r.repoUrl}
                            onChange={(id) => setMapping(r.id, id ? { paradevProjectId: id, path: null } : null)} />
                          : <PathInput value={device.repos[r.id]?.path ?? ''} onSave={(path) => setMapping(r.id, path ? { paradevProjectId: null, path } : null)} />}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <details>
            <summary className="cursor-pointer text-sm text-fg-muted">Who can run work here {device.allowedUserIds.length ? `(${device.allowedUserIds.length})` : '(everyone with access)'}</summary>
            <div className="mt-2 grid grid-cols-2 gap-1">
              {developers.map((m) => (
                <label key={m.userId} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" className="accent-[var(--yg-accent)]" checked={device.allowedUserIds.includes(m.userId)}
                    onChange={(e) => update({ allowedUserIds: e.target.checked ? [...device.allowedUserIds, m.userId] : device.allowedUserIds.filter((x) => x !== m.userId) })} />
                  {m.displayName || m.email}
                </label>
              ))}
            </div>
          </details>
        </div>
      </div>
    </li>
  );
}

function ParadevProjectSelect({ device, value, repoUrl, onChange }: { device: Device; value: string | null; repoUrl: string; onChange: (id: string | null) => void }) {
  const known = device.localProjects;
  const match = (url: string | null) => !!url && url.replace(/\.git$/, '').toLowerCase() === repoUrl.replace(/\.git$/, '').toLowerCase();
  const sorted = [...known].sort((a, b) => Number(match(b.repoUrl)) - Number(match(a.repoUrl)) || a.name.localeCompare(b.name));
  if (!known.length) {
    return <PathInput value={value ?? ''} placeholder="Paradev project id (shown once the runner connects)" onSave={(v) => onChange(v || null)} validate={(v) => /^[A-Za-z0-9_-]{0,128}$/.test(v)} />;
  }
  return (
    <select className={inputCls} value={value ?? ''} aria-label="Paradev project" onChange={(e) => onChange(e.target.value || null)}>
      <option value="">Not on this device</option>
      {value && !known.some((p) => p.id === value) && <option value={value}>{value}</option>}
      {sorted.map((p) => <option key={p.id} value={p.id}>{p.name}{match(p.repoUrl) ? ' ✓ same repository' : ''}</option>)}
    </select>
  );
}

function PathInput({ value, onSave, placeholder = '/Users/you/code/repo', validate }: { value: string; onSave: (v: string) => void; placeholder?: string; validate?: (v: string) => boolean }) {
  const [v, setV] = useState(value);
  const ok = validate ? validate(v) : v === '' || /^(\/|~\/)/.test(v);
  return (
    <input className={cn(inputCls, !ok && 'border-danger')} value={v} placeholder={placeholder} aria-label="Checkout location" aria-invalid={!ok}
      onChange={(e) => setV(e.target.value.trim())} onBlur={() => { if (ok && v !== value) onSave(v); }} />
  );
}

function RegisterDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (name: string, token: string) => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState('');
  const [adapter, setAdapter] = useState<Device['adapter']>('paradev');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      const { token } = await agentCall<{ token: string }>({ action: 'createDevice', workspaceId: ws.workspace.id, device: { name: name.trim(), adapter } });
      onCreated(name.trim(), token);
      setName('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()} title="Register a device">
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field label="Name"><input required autoFocus className={inputCls} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Mac mini (office)" /></Field>
        <Field label="How it runs work" hint="Paradev: each run gets its own Paradev workspace on this machine. Custom command: a git worktree plus the agent command from the runner config.">
          <select className={inputCls} value={adapter} onChange={(e) => setAdapter(e.target.value as Device['adapter'])}>
            {DEVICE_ADAPTERS.map((a) => <option key={a} value={a}>{DEVICE_ADAPTER_LABEL[a]}</option>)}
          </select>
        </Field>
        <div className="flex justify-end gap-2"><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" variant="primary" disabled={busy || !name.trim()}>Register</Button></div>
      </form>
    </Dialog>
  );
}

function TokenDialog({ value, onClose }: { value: { name: string; token: string } | null; onClose: () => void }) {
  if (!value) return null;
  const steps = [
    '# In a checkout of the Brainiac repository on the device:',
    'npm install && npm run build -w packages/domain -w packages/runner',
    `node packages/runner/bin/yg-runner.js login --url ${webOrigin()} --token ${value.token}`,
    'node packages/runner/bin/yg-runner.js install-service   # keeps it running in the background',
  ].join('\n');
  const copy = (text: string) => navigator.clipboard.writeText(text).then(() => toast.success('Copied'));
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Connect ${value.name}`}>
      <div className="space-y-3 p-4 text-sm">
        <p className="text-fg-muted">This is the only time the device token is shown. It lets the device take and update runs in this workspace only. Store it in the runner config on the device, nowhere else.</p>
        <div className="flex gap-2">
          <code className="flex-1 break-all rounded-md bg-bg-subtle p-2 font-mono text-xs">{value.token}</code>
          <Button size="icon" aria-label="Copy token" onClick={() => copy(value.token)}><Copy size={14} /></Button>
        </div>
        <p className="font-medium">Set up the device</p>
        <div className="relative">
          <pre tabIndex={0} aria-label="Setup commands" className="overflow-x-auto rounded-md bg-bg-subtle p-3 pr-10 font-mono text-xs leading-relaxed">{steps}</pre>
          <Button size="icon" variant="ghost" className="absolute top-1.5 right-1.5" aria-label="Copy setup commands" onClick={() => copy(steps)}><Copy size={14} /></Button>
        </div>
        <p className="text-fg-muted">Then add each developer to <code>~/.yg-runner/config.json</code> under <code>identities</code> (or set <code>allowAnyUser</code>), and map repositories to this device here.</p>
        <div className="flex justify-end"><Button variant="primary" onClick={onClose}>Done</Button></div>
      </div>
    </Dialog>
  );
}

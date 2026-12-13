import { useCallback, useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes } from 'react-router';
import { collection, doc, limit, orderBy, query, setDoc, updateDoc, deleteDoc, where } from '@yg/localdb/client';
import { ArrowDownUp, Cable, CircleUser, Copy, GitBranch, KeyRound, ScrollText, SlidersHorizontal, Tags, TextCursorInput, Trash2, Users, UsersRound, Webhook, type LucideIcon } from 'lucide-react';
import { toast } from 'sonner';
import { canAssignRole, ROLE_LABEL, TOKEN_SCOPES, type ApiToken, type Role, type Team, type TokenScope, type AuditLog } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useLiveQuery } from '@/hooks/useLive';
import { api, errorMessage } from '@/lib/api';
import { auth, db, googleSignIn } from '@/lib/local';
import { cn, timeAgo } from '@/lib/utils';
import { useSession, type Density, type Theme } from '@/stores/session';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls } from '@/components/ui/misc';
import { Picker } from '@/components/ui/Picker';
import { LabelDot } from '@/components/ui/icons';
import { WorkspaceLogo } from '@/components/ui/WorkspaceLogo';
import { toLogoDataUrl } from '@/lib/logo';
import { DataSettings } from './SettingsData';
import { WebhookSettings } from './SettingsWebhooks';
import { IntegrationSettings } from './SettingsIntegrations';
import { FieldSettings, WorkflowSettings } from './SettingsWorkflow';

export function SettingsPage() {
  const ws = useWorkspace();
  const base = `/${ws.workspace.id}/settings`;
  const item = (path: string, label: string, Icon: LucideIcon) => (
    <NavLink to={`${base}/${path}`} className={({ isActive }) => cn('flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-fg-muted hover:bg-hover hover:text-fg', isActive && 'bg-active text-fg')}>
      <Icon size={14} aria-hidden className="shrink-0" />{label}
    </NavLink>
  );
  const heading = 'px-2 pb-1.5 text-[11px] font-semibold tracking-wider text-fg uppercase';
  return (
    <div className="flex h-full">
      <nav className="w-52 shrink-0 space-y-0.5 border-r border-border p-3" aria-label="Settings">
        <p className={heading}>Account</p>
        {item('account', 'Preferences', SlidersHorizontal)}
        {item('tokens', 'API tokens', KeyRound)}
        <p className={cn(heading, 'mt-4 border-t border-border pt-4')}>Workspace</p>
        {item('general', 'General', CircleUser)}
        {item('members', 'Members', Users)}
        {item('teams', 'Projects', UsersRound)}
        {item('labels', 'Labels', Tags)}
        {ws.can('workflows.manage') && item('workflow', 'Workflow', GitBranch)}
        {ws.can('workflows.manage') && item('fields', 'Custom fields', TextCursorInput)}
        {ws.can('issues.create') && item('data', 'Import & export', ArrowDownUp)}
        {ws.can('integrations.manage') && item('integrations', 'Integrations', Cable)}
        {ws.can('webhooks.manage') && item('webhooks', 'Webhooks', Webhook)}
        {ws.can('audit.read') && item('audit', 'Audit log', ScrollText)}
      </nav>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-8 py-8">
          <Routes>
            <Route index element={<Navigate to="account" replace />} />
            <Route path="account" element={<Account />} />
            <Route path="tokens" element={<Tokens />} />
            <Route path="general" element={<General />} />
            <Route path="members" element={<Members />} />
            <Route path="teams" element={<Teams />} />
            <Route path="labels" element={<Labels />} />
            <Route path="audit" element={<Audit />} />
            <Route path="data" element={<DataSettings />} />
            <Route path="webhooks" element={<WebhookSettings />} />
            <Route path="integrations" element={<IntegrationSettings />} />
            <Route path="workflow" element={<WorkflowSettings />} />
            <Route path="fields" element={<FieldSettings />} />
            <Route path="automations" element={<Navigate to={`/${ws.workspace.id}/automations`} replace />} />
            {/* Device settings are turned off; SettingsAgents.tsx is kept to turn them back on. */}
            <Route path="devices" element={<Navigate to={`${base}/integrations`} replace />} />
            <Route path="agents" element={<Navigate to={`${base}/integrations`} replace />} />
          </Routes>
        </div>
      </div>
    </div>
  );
}

const H = ({ children, sub }: { children: React.ReactNode; sub?: string }) => (
  <div className="mb-6"><h1 className="text-xl font-semibold">{children}</h1>{sub && <p className="mt-1 text-sm text-fg-muted">{sub}</p>}</div>
);
const Card = ({ children, className }: { children: React.ReactNode; className?: string }) => <div className={cn('rounded-lg border border-border bg-elevated', className)}>{children}</div>;

function Account() {
  const { theme, setTheme, density, setDensity } = useSession();
  const user = useSession((s) => s.user);
  const seg = (active: boolean) => cn('rounded px-3 py-1 text-sm', active ? 'bg-active text-fg' : 'text-fg-muted hover:text-fg');
  return (
    <>
      <H sub="Personal preferences apply to this browser.">Preferences</H>
      <Card className="divide-y divide-border">
        <div className="flex items-center gap-3 p-4">
          {user && <Avatar id={user.uid} name={user.displayName ?? '?'} photoURL={user.photoURL} size={36} />}
          <div><p className="font-medium">{user?.displayName}</p><p className="text-sm text-fg-muted">{user?.email}</p></div>
        </div>
        <div className="flex items-center justify-between p-4">
          <span>Theme</span>
          <div className="flex rounded-md border border-border p-0.5">{(['light', 'dark', 'system'] as Theme[]).map((t) => <button key={t} onClick={() => setTheme(t)} className={seg(theme === t)}>{t}</button>)}</div>
        </div>
        <div className="flex items-center justify-between p-4">
          <span>Density</span>
          <div className="flex rounded-md border border-border p-0.5">{(['compact', 'comfortable'] as Density[]).map((d) => <button key={d} onClick={() => setDensity(d)} className={seg(density === d)}>{d}</button>)}</div>
        </div>
      </Card>
    </>
  );
}

function General() {
  const ws = useWorkspace();
  const w = ws.workspace;
  const [name, setName] = useState(w.name);
  const [brand, setBrand] = useState(w.settings?.brandColor ?? '#2567B0');
  const [description, setDescription] = useState(w.settings?.description ?? '');
  const uploadLogo = async (file: File | undefined) => {
    if (!file) return;
    try { await save({ settings: { ...w.settings, logoUrl: await toLogoDataUrl(file) } }); }
    catch (e) { toast.error(errorMessage(e)); }
  };
  const save = async (patch: Record<string, unknown>) => {
    try {
      await updateDoc(doc(db, `workspaces/${w.id}`), { name: w.name, ...patch, updatedAt: Date.now() });
      toast.success('Saved');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const disabled = !ws.can('workspace.update');
  return (
    <>
      <H sub={w.pausedAt ? 'Revive the workspace to change its settings.' : disabled ? 'Only admins can change workspace settings.' : undefined}>General</H>
      <Card className="space-y-4 p-4">
        <Field label="Workspace name"><input disabled={disabled} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== w.name && save({ name: name.trim() })} /></Field>
        <Field label="Description" hint="Shown on your list of workspaces.">
          <textarea disabled={disabled} maxLength={500} rows={3} className={cn(inputCls, 'h-auto py-1.5')} value={description} onChange={(e) => setDescription(e.target.value)} onBlur={() => description.trim() !== (w.settings?.description ?? '') && save({ settings: { ...w.settings, description: description.trim() } })} />
        </Field>
        <div>
          <p className="mb-1 text-sm font-medium text-fg-muted">Logo</p>
          <div className="flex items-center gap-3">
            <WorkspaceLogo name={w.name} logoUrl={w.settings?.logoUrl} size={40} />
            <input type="file" aria-label="Upload logo" accept="image/png,image/jpeg,image/webp" disabled={disabled} className="text-sm" onChange={(e) => { void uploadLogo(e.target.files?.[0]); e.target.value = ''; }} />
            {w.settings?.logoUrl && <Button disabled={disabled} variant="ghost" onClick={() => save({ settings: { ...w.settings, logoUrl: null } })}>Remove</Button>}
          </div>
          <p className="mt-1 text-xs text-fg-subtle">PNG, JPG or WebP. It is cropped to a square.</p>
        </div>
        <Field label="URL key" hint="Set at creation."><input disabled className={inputCls} value={w.slug} /></Field>
        <Field label="Brand color" hint="Used as the accent color for everyone in this workspace.">
          <div className="flex items-center gap-2">
            <input type="color" disabled={disabled} value={brand} onChange={(e) => setBrand(e.target.value)} className="h-8 w-12 rounded border border-border" aria-label="Brand color" />
            <Button disabled={disabled} onClick={() => save({ settings: { ...w.settings, brandColor: brand } })}>Apply</Button>
            <Button disabled={disabled} variant="ghost" onClick={() => save({ settings: { ...w.settings, brandColor: null } })}>Reset</Button>
          </div>
        </Field>
      </Card>
      {ws.can('workspace.delete') && <><PauseWorkspace /><DeleteWorkspace /></>}
    </>
  );
}

function PauseWorkspace() {
  const ws = useWorkspace();
  const w = ws.workspace;
  const [busy, setBusy] = useState(false);
  const paused = !!w.pausedAt;
  const toggle = async () => {
    if (!paused && !confirm(`Pause ${w.name}? Everyone, you included, can only read until you revive it. Syncs, automations and agent runs stop.`)) return;
    setBusy(true);
    try {
      await api.setWorkspacePaused({ workspaceId: w.id, paused: !paused });
      toast.success(paused ? 'Workspace revived' : 'Workspace paused');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  return (
    <Card className="mt-10 flex items-center justify-between gap-6 p-4">
      <div>
        <p className="font-medium">{paused ? 'This workspace is paused' : 'Pause this workspace'}</p>
        <p className="text-sm text-fg-muted">{paused ? 'Revive it to allow changes again.' : 'Keeps all data but makes it read-only for everyone.'}</p>
      </div>
      <Button disabled={busy} variant={paused ? 'primary' : 'secondary'} onClick={() => void toggle()}>{paused ? 'Revive' : 'Pause'}</Button>
    </Card>
  );
}

function DeleteWorkspace() {
  const ws = useWorkspace();
  const w = ws.workspace;
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await api.deleteWorkspace({ workspaceId: w.id, confirmSlug: typed.trim() });
      toast.success(`Deleted ${w.name}`);
      location.assign('/');
    } catch (e) { toast.error(errorMessage(e)); setBusy(false); }
  };
  return (
    <>
      <h2 className="mt-10 mb-2 font-medium text-danger">Danger zone</h2>
      <Card className="flex items-center justify-between gap-6 border-danger/40 p-4">
        <div>
          <p className="font-medium">Delete this workspace</p>
          <p className="text-sm text-fg-muted">Permanently deletes every issue, comment, project, document, attachment and integration in {w.name}, and removes all {ws.members.length} members. This cannot be undone.</p>
        </div>
        <Button variant="danger" onClick={() => { setTyped(''); setOpen(true); }}>Delete workspace</Button>
      </Card>
      <Dialog open={open} onOpenChange={(o) => !busy && setOpen(o)} title={`Delete ${w.name}?`}>
        <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); if (typed.trim() === w.slug) void run(); }}>
          <p className="text-sm text-fg-muted">
            Everything in this workspace is deleted for everyone, permanently. If you may need the data later, download a backup first from{' '}
            <NavLink className="text-accent underline" to={`/${w.id}/settings/data`} onClick={() => setOpen(false)}>Import & export</NavLink>.
          </p>
          <Field label={`Type ${w.slug} to confirm`}>
            <input autoFocus className={inputCls} value={typed} onChange={(e) => setTyped(e.target.value)} aria-label="Workspace URL key" autoComplete="off" />
          </Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant="danger" disabled={busy || typed.trim() !== w.slug}>{busy ? 'Deleting…' : 'Delete permanently'}</Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

function Members() {
  const ws = useWorkspace();
  const roles: Role[] = ['admin', 'member', 'guest', 'viewer'];
  return (
    <>
      <H sub={`${ws.members.length} active members`}>Members</H>
      {googleSignIn && ws.can('members.invite') && <Invites />}
      <Card className="divide-y divide-border">
        {ws.members.map((m) => (
          <div key={m.userId} className="flex items-center gap-3 px-4 py-2.5">
            <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={28} />
            <div className="min-w-0 flex-1"><p className="truncate font-medium">{m.displayName}{m.userId === ws.me.userId && <span className="text-fg-subtle"> (you)</span>}</p><p className="truncate text-sm text-fg-muted">{m.email}</p></div>
            {ws.can('members.manage') && m.userId !== ws.me.userId && canAssignRole(ws.me.role, m.role, m.role) ? (
              <>
                <select value={m.role} aria-label={`Role for ${m.displayName}`} className="h-7 rounded-md border border-border bg-bg px-2 text-sm"
                  onChange={(e) => api.updateMember({ workspaceId: ws.workspace.id, userId: m.userId, role: e.target.value as Role }).then(() => toast.success('Role updated')).catch((er) => toast.error(errorMessage(er)))}>
                  {(['owner', ...roles] as Role[]).filter((r) => r === m.role || canAssignRole(ws.me.role, m.role, r)).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                </select>
                <Button size="sm" variant="ghost" onClick={() => confirm(`Deactivate ${m.displayName}? They lose access immediately and their API tokens are revoked.`) && api.updateMember({ workspaceId: ws.workspace.id, userId: m.userId, deactivated: true }).then(() => toast.success('Member deactivated')).catch((er) => toast.error(errorMessage(er)))}>Remove</Button>
              </>
            ) : <span className="text-sm text-fg-muted">{ROLE_LABEL[m.role]}</span>}
          </div>
        ))}
      </Card>
    </>
  );
}

type Invite = { id: string; email: string; role: Role; acceptedAt: number | null; revokedAt: number | null; expiresAt: number };

function Invites() {
  const ws = useWorkspace();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Exclude<Role, 'owner'>>('member');
  const [busy, setBusy] = useState(false);
  const invites = useLiveQuery(query(collection(db, `workspaces/${ws.workspace.id}/invites`), where('acceptedAt', '==', null), limit(100)), (id, d) => ({ ...d, id }) as Invite, [ws.workspace.id]);
  const pending = invites.data.filter((i) => !i.revokedAt && i.expiresAt > Date.now());
  const send = async () => {
    setBusy(true);
    try {
      const r = await api.createInvite({ workspaceId: ws.workspace.id, email: email.trim().toLowerCase(), role });
      if (r.emailed) toast.success('Invitation emailed');
      else toast.warning('Invitation saved, but the email was not sent. Ask them to sign in to vBot with that address.');
      setEmail('');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="mb-3 divide-y divide-border">
      <form className="flex flex-wrap items-center gap-2 px-4 py-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@gmail.com" aria-label="Email to invite" className={cn(inputCls, 'min-w-48 flex-1')} />
        <select value={role} aria-label="Role" className="h-7 rounded-md border border-border bg-bg px-2 text-sm" onChange={(e) => setRole(e.target.value as Exclude<Role, 'owner'>)}>
          {(['admin', 'member', 'guest', 'viewer'] as const).filter((r) => canAssignRole(ws.me.role, null, r)).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
        </select>
        <Button type="submit" variant="primary" size="sm" disabled={busy || !email.trim()}>{busy ? 'Inviting…' : 'Invite'}</Button>
      </form>
      {pending.map((i) => (
        <div key={i.id} className="flex items-center gap-3 px-4 py-2.5">
          <p className="min-w-0 flex-1 truncate text-sm">{i.email}</p>
          <span className="text-sm text-fg-muted">{ROLE_LABEL[i.role]} · invited</span>
          <Button size="sm" variant="ghost" onClick={() => api.revokeInvite({ workspaceId: ws.workspace.id, inviteId: i.id }).catch((e) => toast.error(errorMessage(e)))}>Revoke</Button>
        </div>
      ))}
    </Card>
  );
}

function Teams() {
  const ws = useWorkspace();
  const [editing, setEditing] = useState<string | null>(null);
  const editingTeam = editing ? ws.teamById.get(editing) : undefined;
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const [priv, setPriv] = useState(false);
  const create = async () => {
    try {
      await api.createTeam({ workspaceId: ws.workspace.id, name: name.trim(), key, private: priv });
      toast.success('Project created');
      setName(''); setKey('');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <>
      <H sub="Projects hold issues and workflows. Issue IDs use the project key.">Projects</H>
      {ws.can('teams.create') && (
        <Card className="mb-6 p-4">
          <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Field label="Name"><input required className={cn(inputCls, 'w-56')} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Key"><input required className={cn(inputCls, 'w-24')} value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} placeholder="OPS" /></Field>
            <label className="flex h-8 items-center gap-2 text-sm"><input type="checkbox" checked={priv} onChange={(e) => setPriv(e.target.checked)} className="accent-[var(--yg-accent)]" />Private</label>
            <Button type="submit" variant="primary">Create project</Button>
          </form>
        </Card>
      )}
      <Card className="divide-y divide-border">
        {ws.teams.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-4 py-2.5">
            <span className="w-12 font-mono text-sm text-fg-muted">{t.key}</span>
            <span className="flex-1 font-medium">{t.name}</span>
            {t.private && <span className="text-xs text-fg-subtle">private</span>}
            <span className="text-sm text-fg-subtle">{ws.members.filter((m) => m.teamIds?.includes(t.id)).length} members · {t.issueCounter} issues</span>
            {ws.can('teams.manage') && <Button size="sm" variant="ghost" onClick={() => setEditing(t.id)}>Manage</Button>}
          </div>
        ))}
      </Card>
      {editingTeam && <TeamDialog team={editingTeam} onClose={() => setEditing(null)} />}
    </>
  );
}

export function TeamDialog({ team, onClose }: { team: Team; onClose: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState(team.name);
  const [description, setDescription] = useState(team.description ?? '');
  const [pending, setPending] = useState<string | null>(null);
  const inTeam = ws.members.filter((m) => m.teamIds?.includes(team.id));
  const others = ws.members.filter((m) => !m.teamIds?.includes(team.id));
  const saveDetails = async () => {
    try {
      await updateDoc(doc(db, `workspaces/${ws.workspace.id}/teams/${team.id}`), { name: name.trim(), description: description.trim(), updatedAt: Date.now() });
      toast.success('Project updated');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const setMember = async (userId: string, member: boolean) => {
    setPending(userId);
    try { await api.setTeamMember({ workspaceId: ws.workspace.id, teamId: team.id, userId, member }); } catch (e) { toast.error(errorMessage(e)); } finally { setPending(null); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`${team.key} · ${team.name}`}>
      <div className="space-y-4 p-4">
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void saveDetails(); }}>
          <Field label="Name"><input required maxLength={80} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Description"><input maxLength={500} className={inputCls} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <p className="text-xs text-fg-subtle">The key ({team.key}) is part of every issue ID and{team.private ? ' privacy' : ' visibility'} is fixed at creation, so neither can be changed here.</p>
          <div className="flex justify-end"><Button type="submit" disabled={!name.trim() || (name.trim() === team.name && description.trim() === (team.description ?? ''))}>Save</Button></div>
        </form>
        <div>
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-sm font-medium">Members ({inTeam.length})</h3>
            <Picker
              align="end"
              value={null}
              onChange={(uid) => void setMember(uid, true)}
              placeholder="Add a member…"
              emptyText="Everyone is already in this project"
              options={others.map((m) => ({ value: m.userId, label: m.displayName, keywords: [m.email] }))}
              trigger={<Button size="sm" disabled={!others.length}>Add member</Button>}
            />
          </div>
          {!team.private && <p className="mb-2 text-xs text-fg-subtle">Public project: members and admins can already see it. Adding people here gives guests access and puts the project in everyone's sidebar.</p>}
          <div className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {inTeam.length === 0 && <p className="px-3 py-3 text-sm text-fg-subtle">No members yet.</p>}
            {inTeam.map((m) => (
              <div key={m.userId} className="flex items-center gap-2 px-3 py-2">
                <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={22} />
                <span className="min-w-0 flex-1 truncate text-sm">{m.displayName} <span className="text-fg-subtle">{m.email}</span></span>
                <span className="text-xs text-fg-subtle">{ROLE_LABEL[m.role]}</span>
                <Button size="sm" variant="ghost" disabled={pending === m.userId} onClick={() => void setMember(m.userId, false)}>Remove</Button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

const LABEL_COLORS = ['#EF4444', '#F97316', '#EAB308', '#22C55E', '#14B8A6', '#3B82F6', '#6366F1', '#8B5CF6', '#EC4899', '#64748B'];

function Labels() {
  const ws = useWorkspace();
  const [name, setName] = useState('');
  const [color, setColor] = useState(LABEL_COLORS[5]!);
  const can = ws.can('labels.manage');
  const add = async () => {
    const ref = doc(collection(db, `workspaces/${ws.workspace.id}/labels`));
    try {
      await setDoc(ref, { id: ref.id, name: name.trim(), color, teamId: null, parentId: null, createdAt: Date.now() });
      setName('');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  return (
    <>
      <H>Labels</H>
      {can && (
        <Card className="mb-6 p-4">
          <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) void add(); }}>
            <Field label="New label"><input className={cn(inputCls, 'w-56')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></Field>
            <Picker value={color} onChange={setColor} options={LABEL_COLORS.map((c) => ({ value: c, label: c, icon: <LabelDot color={c} /> }))} trigger={<button type="button" className="flex h-8 items-center gap-2 rounded-md border border-border px-2" aria-label="Color"><LabelDot color={color} /></button>} />
            <Button type="submit" variant="primary">Add</Button>
          </form>
        </Card>
      )}
      <Card className="divide-y divide-border">
        {ws.labels.map((l) => (
          <div key={l.id} className="flex items-center gap-3 px-4 py-2">
            <LabelDot color={l.color} /><span className="flex-1">{l.name}</span>
            {can && <Button size="icon" variant="ghost" aria-label={`Delete ${l.name}`} onClick={() => confirm(`Delete label "${l.name}"? It will be removed from the label list (existing issues keep the id but won't display it).`) && deleteDoc(doc(db, `workspaces/${ws.workspace.id}/labels/${l.id}`)).catch((e) => toast.error(errorMessage(e)))}><Trash2 size={13} /></Button>}
          </div>
        ))}
      </Card>
    </>
  );
}

function Tokens() {
  const ws = useWorkspace();
  const uid = auth.currentUser!.uid;
  const { data } = useLiveQuery<ApiToken>(
    query(collection(db, `workspaces/${ws.workspace.id}/apiTokens`), where('userId', '==', uid), limit(100)),
    (id, d) => ({ ...(d as unknown as ApiToken), id }),
    [ws.workspace.id, uid],
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<TokenScope[]>(['read']);
  const [days, setDays] = useState<number | null>(90);
  const [secret, setSecret] = useState<string | null>(null);
  const create = async () => {
    try {
      const r = await api.createApiToken({ workspaceId: ws.workspace.id, name: name.trim(), scopes, expiresInDays: days });
      setSecret(r.token);
      setName('');
    } catch (e) { toast.error(errorMessage(e)); }
  };
  const active = data.filter((t) => !t.revokedAt).sort((a, b) => b.createdAt - a.createdAt);
  return (
    <>
      <H sub="Personal tokens for the vBot REST API and MCP server. Tokens act as you, limited to this workspace and the chosen scopes.">API tokens</H>
      {ws.can('tokens.create') && <Button variant="primary" className="mb-4" onClick={() => { setSecret(null); setOpen(true); }}><KeyRound size={14} />New token</Button>}
      <Card className="divide-y divide-border">
        {active.length === 0 && <p className="p-4 text-sm text-fg-subtle">No active tokens.</p>}
        {active.map((t) => (
          <div key={t.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <div className="min-w-0 flex-1"><p className="font-medium">{t.name}</p><p className="font-mono text-xs text-fg-subtle">{t.prefix}… · {t.scopes.join(', ')}</p></div>
            <span className="text-fg-subtle">{t.lastUsedAt ? `used ${timeAgo(t.lastUsedAt)}` : 'never used'}</span>
            <span className="text-fg-subtle">{t.expiresAt ? (t.expiresAt < Date.now() ? 'expired' : `expires ${timeAgo(t.expiresAt)}`) : 'no expiry'}</span>
            <Button size="sm" variant="ghost" onClick={() => confirm('Revoke this token? Clients using it stop working immediately.') && api.revokeApiToken({ workspaceId: ws.workspace.id, tokenId: t.id }).catch((e) => toast.error(errorMessage(e)))}>Revoke</Button>
          </div>
        ))}
      </Card>
      <Dialog open={open} onOpenChange={setOpen} title={secret ? 'Copy your token' : 'New API token'}>
        {secret ? (
          <div className="space-y-3 p-4">
            <p className="text-sm text-fg-muted">This is the only time the token is shown. Store it in a secret manager.</p>
            <div className="flex gap-2"><code className="flex-1 break-all rounded-md bg-bg-subtle p-2 font-mono text-xs">{secret}</code>
              <Button size="icon" onClick={() => navigator.clipboard.writeText(secret).then(() => toast.success('Copied'))} aria-label="Copy token"><Copy size={14} /></Button></div>
            <div className="flex justify-end"><Button variant="primary" onClick={() => { setSecret(null); setOpen(false); }}>Done</Button></div>
          </div>
        ) : (
          <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <Field label="Name"><input required maxLength={80} className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Claude Code on laptop" /></Field>
            <fieldset><legend className="mb-1 text-sm font-medium text-fg-muted">Scopes</legend>
              <div className="grid grid-cols-2 gap-1">
                {TOKEN_SCOPES.filter((s) => s !== 'admin' || ws.isAdmin).map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-[var(--yg-accent)]" checked={scopes.includes(s)} onChange={(e) => setScopes((c) => (e.target.checked ? [...c, s] : c.filter((x) => x !== s)))} />{s}</label>
                ))}
              </div>
            </fieldset>
            <Field label="Expiration">
              <select className={inputCls} value={days ?? 0} onChange={(e) => setDays(Number(e.target.value) || null)}>
                <option value={30}>30 days</option><option value={90}>90 days</option><option value={365}>1 year</option><option value={0}>No expiration</option>
              </select>
            </Field>
            <div className="flex justify-end"><Button type="submit" variant="primary" disabled={!name.trim() || !scopes.length}>Create token</Button></div>
          </form>
        )}
      </Dialog>
      <ConnectedApps />
    </>
  );
}

/** OAuth connections made from MCP clients (functions/src/oauth/server.ts). */
function ConnectedApps() {
  const ws = useWorkspace();
  type Grant = Awaited<ReturnType<typeof api.listOAuthGrants>>[number];
  const [grants, setGrants] = useState<Grant[] | null>(null);
  const load = useCallback(() => api.listOAuthGrants({ workspaceId: ws.workspace.id }).then(setGrants, (e: unknown) => toast.error(errorMessage(e))), [ws.workspace.id]);
  useEffect(() => { void load(); }, [load]);
  const revoke = async (g: Grant) => {
    if (!confirm(`Disconnect ${g.clientName}? It loses access immediately.`)) return;
    try { await api.revokeOAuthGrant({ workspaceId: ws.workspace.id, grantId: g.id }); toast.success('Disconnected'); } catch (e) { toast.error(errorMessage(e)); }
    void load();
  };
  return (
    <section className="mt-8" aria-labelledby="connected-apps">
      <h2 id="connected-apps" className="mb-1 font-medium">Connected apps</h2>
      <p className="mb-3 text-sm text-fg-muted">MCP clients you allowed with “Connect to vBot”. They act as you in this workspace with the listed scopes.</p>
      {grants === null ? <p className="text-sm text-fg-muted">Loading…</p> : grants.length === 0 ? <p className="text-sm text-fg-muted">No connected apps.</p> : (
        <Card className="divide-y divide-border">
          {grants.map((g) => (
            <div key={g.id} className="flex items-center gap-3 px-4 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">{g.clientName} <span className="text-xs font-normal text-fg-subtle">{g.clientHost}</span></p>
                <p className="truncate text-xs text-fg-muted">{g.readOnly ? 'read-only · ' : ''}{g.scopes.join(', ')} · connected {timeAgo(g.createdAt)}{g.lastUsedAt ? ` · used ${timeAgo(g.lastUsedAt)}` : ''}</p>
              </div>
              <Button size="sm" variant="ghost" onClick={() => void revoke(g)}>Disconnect</Button>
            </div>
          ))}
        </Card>
      )}
    </section>
  );
}

function Audit() {
  const ws = useWorkspace();
  const { data } = useLiveQuery<AuditLog>(
    query(collection(db, `workspaces/${ws.workspace.id}/auditLogs`), orderBy('createdAt', 'desc'), limit(200)),
    (id, d) => ({ ...(d as unknown as AuditLog), id }),
    [ws.workspace.id],
  );
  return (
    <>
      <H sub="Security-relevant actions in this workspace (last 200).">Audit log</H>
      <Card className="divide-y divide-border text-sm">
        {data.map((a) => (
          <div key={a.id} className="flex gap-3 px-4 py-2">
            <span className="w-28 shrink-0 text-fg-subtle">{timeAgo(a.createdAt)}</span>
            <span className="w-32 shrink-0 truncate">{ws.memberById.get(a.actorId)?.displayName ?? a.actorId}</span>
            <span className="font-mono text-xs">{a.action}</span>
            <span className="truncate text-fg-muted">{a.targetType}:{a.targetId}</span>
            <span className="ml-auto text-xs text-fg-subtle">{a.via}</span>
          </div>
        ))}
      </Card>
    </>
  );
}

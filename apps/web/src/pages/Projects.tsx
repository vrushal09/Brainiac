import { webOrigin } from '@/lib/desktop';
import { useState } from 'react';
import { Link } from 'react-router';
import { DropdownMenu } from 'radix-ui';
import { Check, Hexagon, Link2, MoreHorizontal, Pencil, Plus, SquarePen, Star } from 'lucide-react';
import { doc, updateDoc } from '@yg/localdb/client';
import { db } from '@/lib/local';
import { toast } from 'sonner';
import { PROVIDER_LABEL, suggestTeamKey, teamKeySchema, type Member, type Team } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { LogoField } from '@/components/ui/LogoField';
import { useAgentRepos } from '@/data/agents';
import { ProjectRepos, saveRepoProjects } from '@/components/agents/ProjectRepos';
import { toggleFavorite, useFavorites } from '@/data/recents';
import { useUi } from '@/stores/ui';
import { cn } from '@/lib/utils';
import { TeamDialog } from './Settings';
import { api, errorMessage } from '@/lib/api';
import { Avatar } from '@/components/ui/Avatar';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { EmptyState, Field, inputCls } from '@/components/ui/misc';

/** The workspace's projects. Each holds its own issues and workflow (stored as a team). */
export function ProjectsPage() {
  const ws = useWorkspace();
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const editingProject = editing ? ws.teamById.get(editing) : undefined;
  const newProject = ws.can('teams.create') && <Button size="sm" onClick={() => setCreating(true)}><Plus size={14} />New project</Button>;
  return (
    <div className="flex h-full flex-col">
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4">
        <Hexagon size={16} /><h1 className="font-semibold">Projects</h1><span className="text-sm text-fg-subtle">{ws.teams.length}</span>
        <div className="ml-auto">{newProject}</div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {ws.teams.length === 0 ? (
          <EmptyState icon={<Hexagon size={28} />} title="No projects yet" body="A project holds its issues and workflow." action={newProject} />
        ) : (
          <ul className="grid gap-3 p-4 sm:grid-cols-2 xl:grid-cols-3" aria-label="Projects">
            {ws.teams.map((t) => (
              <li key={t.id} className="relative flex flex-col gap-3 rounded-lg border border-border bg-elevated p-4 transition hover:border-border-strong">
                <div className="flex items-start gap-2">
                  {/* The link's ::after covers the card, so the whole card opens the project. */}
                  <Link to={`/${ws.workspace.id}/team/${t.id}`} className="flex min-w-0 flex-1 items-center gap-2 font-medium after:absolute after:inset-0 after:rounded-lg">
                    <ProjectIcon project={t} size={16} /><span className="truncate">{t.name}</span>{t.private && <span className="text-xs font-normal text-fg-subtle">private</span>}
                  </Link>
                  <div className="relative z-10"><CardMenu project={t} onEdit={() => setEditing(t.id)} /></div>
                </div>
                <p className="line-clamp-2 min-h-10 text-sm text-fg-muted">{t.description || 'No description'}</p>
                <div className="flex items-center gap-2 text-xs text-fg-subtle">
                  <span className="rounded-sm bg-hover px-1.5 py-0.5 text-fg-muted">{t.key}</span>
                  {t.integration && <span>Synced with {PROVIDER_LABEL[t.integration.provider]}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
      {creating && <NewProjectDialog onClose={() => setCreating(false)} />}
      {editingProject && <TeamDialog team={editingProject} onClose={() => setEditing(null)} />}
    </div>
  );
}

const menuItem = 'flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-base outline-none data-[highlighted]:bg-hover';

function CardMenu({ project, onEdit }: { project: Team; onEdit: () => void }) {
  const ws = useWorkspace();
  const openCreate = useUi((s) => s.openCreate);
  const fav = useFavorites().data.some((f) => f.workspaceId === ws.workspace.id && f.kind === 'team' && f.targetId === project.id);
  return (
    <DropdownMenu.Root modal={false}>
      <DropdownMenu.Trigger aria-label={`${project.name} options`} className="rounded p-1 text-fg-subtle hover:bg-active hover:text-fg"><MoreHorizontal size={14} /></DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content align="end" sideOffset={4} className="z-50 w-56 animate-in rounded-lg bg-elevated p-1 shadow-pop">
          {ws.can('issues.create') && <DropdownMenu.Item onSelect={() => openCreate({ teamId: project.id })} className={menuItem}><SquarePen size={14} />New issue in project</DropdownMenu.Item>}
          {ws.can('teams.manage') && <DropdownMenu.Item onSelect={onEdit} className={menuItem}><Pencil size={14} />Edit</DropdownMenu.Item>}
          <DropdownMenu.Item className={menuItem} onSelect={() => void toggleFavorite(ws.workspace.id, 'team', project.id, project.name, !fav).catch((e: unknown) => toast.error(errorMessage(e)))}>
            <Star size={14} className={cn(fav && 'fill-warning text-warning')} />{fav ? 'Remove from favorites' : 'Add to favorites'}
          </DropdownMenu.Item>
          <DropdownMenu.Item className={menuItem} onSelect={() => void navigator.clipboard.writeText(`${webOrigin()}/${ws.workspace.id}/team/${project.id}`).then(() => toast.success('Link copied'))}><Link2 size={14} />Copy link</DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const ws = useWorkspace();
  const [name, setName] = useState('');
  const [typedKey, setKey] = useState<string | null>(null);
  // null: everyone in the workspace (a public project). A list: only these people, plus owners and admins.
  const [selected, setSelected] = useState<string[] | null>(null);
  const people = ws.members.filter((m) => !m.deactivated);
  const always = (m: Member) => m.userId === ws.me.userId || m.role === 'owner' || m.role === 'admin';
  const choosable = people.filter((m) => !always(m));
  const has = (m: Member) => always(m) || (selected ? selected.includes(m.userId) : m.role === 'member');
  const flip = (m: Member) => {
    const current = selected ?? choosable.filter((x) => x.role === 'member').map((x) => x.userId);
    setSelected(current.includes(m.userId) ? current.filter((id) => id !== m.userId) : [...current, m.userId]);
  };
  const [busy, setBusy] = useState(false);
  // Repositories are managed by admins; others don't see the choice.
  const canAssign = ws.can('agents.manage');
  const repos = useAgentRepos(ws);
  const [repoIds, setRepoIds] = useState<string[]>([]);
  const [icon, setIcon] = useState<string | null>(null);
  const taken = ws.teams.map((t) => t.key);
  const key = typedKey ?? (name.trim() ? suggestTeamKey(name, taken, 'plane') : '');
  const keyOk = teamKeySchema.safeParse(key).success && !taken.includes(key);
  const create = async () => {
    setBusy(true);
    try {
      const { teamId } = await api.createTeam({ workspaceId: ws.workspace.id, name: name.trim(), key, private: selected !== null });
      const added = await Promise.allSettled(choosable.filter((m) => selected?.includes(m.userId))
        .map((m) => api.setTeamMember({ workspaceId: ws.workspace.id, teamId, userId: m.userId, member: true })));
      if (icon) {
        await updateDoc(doc(db, `workspaces/${ws.workspace.id}/teams/${teamId}`), { icon, updatedAt: Date.now() })
          .catch(() => toast.error('Project created, but its logo could not be saved. Add it from the project’s Settings.'));
      }
      const failed = added.filter((r) => r.status === 'rejected').length;
      const assigned = await Promise.allSettled(repos.data.filter((r) => repoIds.includes(r.id))
        .map((r) => saveRepoProjects(ws.workspace.id, r, [...r.teamIds, teamId])));
      if (assigned.some((r) => r.status === 'rejected')) toast.error('Project created, but a repository could not be assigned. Add it from the project’s Settings.');
      if (failed) toast.error(`Project created, but ${failed} people could not be added. Add them from its People page.`);
      else toast.success('Project created');
      onClose();
    } catch (e) { toast.error(errorMessage(e)); setBusy(false); }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="New project">
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <LogoField project={{ icon, color: '#6366F1' }} onChange={setIcon} disabled={busy} />
        <Field label="Name"><input required autoFocus className={inputCls} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
        <Field label="Key" hint="Starts every issue number, for example OPS-1."><input required className={inputCls} value={key} onChange={(e) => setKey(e.target.value.toUpperCase())} maxLength={6} aria-invalid={!!key && !keyOk} /></Field>
        <div>
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="text-sm font-medium">Access <span className="font-normal text-fg-subtle">{people.filter(has).length} of {people.length}</span></span>
            <div className="flex gap-1" role="group" aria-label="Who has access">
              {([['Everyone', null], ['Selected people', []]] as const).map(([label, value]) => (
                <Button key={label} size="sm" variant={(selected === null) === (value === null) ? 'secondary' : 'ghost'} aria-pressed={(selected === null) === (value === null)}
                  onClick={() => setSelected(value === null ? null : selected ?? [])}>{label}</Button>
              ))}
            </div>
          </div>
          <ul className="max-h-56 divide-y divide-border overflow-y-auto rounded-md border border-border" aria-label="People">
            {people.map((m) => (
              <li key={m.userId}>
                <button type="button" disabled={always(m)} aria-pressed={has(m)} onClick={() => flip(m)}
                  className={cn('flex w-full items-center gap-2 px-3 py-2 text-left text-sm enabled:hover:bg-hover', has(m) && 'bg-hover')}>
                  <Avatar id={m.userId} name={m.displayName} photoURL={m.photoURL} size={22} />
                  <span className="min-w-0 flex-1 truncate">{m.displayName} <span className="text-fg-subtle">{m.email}</span></span>
                  {always(m) && <span className="text-xs text-fg-subtle">Always</span>}
                  <Check size={14} className={has(m) ? 'text-accent-text' : 'invisible'} aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-fg-subtle">{selected === null ? 'Every member sees it, including people who join later.' : 'Only the selected people, plus owners and admins.'}</p>
        </div>
        {canAssign && !repos.loading && (
          <div>
            <span className="mb-1.5 block text-sm font-medium">Repositories <span className="font-normal text-fg-subtle">optional</span></span>
            <ProjectRepos repos={repos.data} disabled={busy} checked={(r) => repoIds.includes(r.id)}
              onToggle={(r) => setRepoIds((ids) => (ids.includes(r.id) ? ids.filter((id) => id !== r.id) : [...ids, r.id]))} />
            {repoIds.some((id) => !repos.data.find((r) => r.id === id)?.teamIds.length) && (
              <p className="mt-1 text-xs text-fg-subtle">A repository marked “Every project” will then belong to this project only.</p>
            )}
          </div>
        )}
        <div className="flex justify-end"><Button type="submit" variant="primary" disabled={busy || !name.trim() || !keyOk}>{busy ? 'Creating…' : 'Create project'}</Button></div>
      </form>
    </Dialog>
  );
}

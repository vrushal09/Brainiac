import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { ROLE_LABEL, slugSchema, type Role } from '@yg/domain';
import { api, errorMessage } from '@/lib/api';
import { googleSignIn } from '@/lib/local';
import { slugify } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, Spinner, inputCls } from '@/components/ui/misc';
import { WorkspaceCard } from '@/components/workspace/WorkspaceCard';
import { useMemberships } from '@/data/memberships';
import { HomeHeader } from '@/layout/HomeShell';

// Issues still belong to a team until projects replace teams, so every new workspace gets this one.
const FIRST_TEAM = { teamName: 'Project 1', teamKey: 'PRJ' };

/** Invitations addressed to the signed-in email. */
function Invitations({ onJoined }: { onJoined: (workspaceId: string) => void }) {
  const [items, setItems] = useState<Awaited<ReturnType<typeof api.listMyInvites>>>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api.listMyInvites().then(setItems, (e: unknown) => toast.error(errorMessage(e)));
  }, []);
  const answer = async (i: (typeof items)[number], accept: boolean) => {
    setBusy(true);
    try {
      const ids = { workspaceId: i.workspaceId, inviteId: i.inviteId };
      if (accept) await api.acceptInvite(ids);
      else await api.declineInvite(ids);
      setItems((all) => all.filter((x) => x !== i));
      if (accept) onJoined(i.workspaceId);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!items.length) return null;
  return (
    <ul aria-label="Invitations" className="space-y-2 p-4 pb-0">
      {items.map((i) => (
        <li key={i.inviteId} className="flex items-center gap-3 rounded-lg border border-border px-4 py-2.5">
          <p className="min-w-0 flex-1 truncate text-sm">You're invited to <strong>{i.workspaceName}</strong> as {ROLE_LABEL[i.role as Role]}</p>
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer(i, true)}>Accept</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(i, false)}>Decline</Button>
        </li>
      ))}
    </ul>
  );
}

export function Onboarding() {
  const navigate = useNavigate();
  const memberships = useMemberships();
  const existing = memberships.data;
  const [params] = useSearchParams();
  const [creating, setCreating] = useState(() => params.has('new'));
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  const slugOk = slugSchema.safeParse(slug).success;

  const create = async () => {
    setBusy(true);
    try {
      const r = await api.createWorkspace({ name: name.trim(), slug, kind: 'organization', ...FIRST_TEAM });
      toast.success('Workspace created');
      navigate(`/${r.workspaceId}/team/${r.teamId}`, { replace: true });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {googleSignIn && <Invitations onJoined={(id) => navigate(`/${id}`)} />}
      <HomeHeader title="Workspaces" count={memberships.loading ? undefined : existing.length}>
        <Button variant="primary" onClick={() => setCreating(true)}><Plus size={14} />New workspace</Button>
      </HomeHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {memberships.loading ? <Spinner />
          : memberships.error ? <p role="alert" className="text-sm text-danger">Couldn't load your workspaces. Reload to try again.</p>
            : existing.length === 0 ? <p className="py-16 text-center text-fg-subtle">No workspaces</p>
              : <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">{existing.map((w) => <WorkspaceCard key={w.id} id={w.id} name={w.name} role={w.role} />)}</ul>}
      </div>

      <Dialog open={creating} onOpenChange={(o) => !busy && setCreating(o)} title="New workspace" className="w-[min(420px,calc(100vw-24px))]">
        <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void create(); }}>
          <Field label="Name">
            <input autoFocus className={inputCls} value={name} maxLength={80} required onChange={(e) => { setName(e.target.value); if (!slugTouched) setSlug(slugify(e.target.value)); }} placeholder="Acme Inc." />
          </Field>
          <Field label="URL key" hint={slug && !slugOk ? '3–40 lowercase letters, digits or dashes.' : undefined}>
            <input className={inputCls} value={slug} onChange={(e) => { setSlugTouched(true); setSlug(e.target.value.toLowerCase()); }} placeholder="acme" />
          </Field>
          <Button type="submit" variant="primary" size="md" className="w-full justify-center" disabled={busy || !name.trim() || !slugOk}>
            {busy ? 'Creating…' : 'Create workspace'}
          </Button>
        </form>
      </Dialog>
    </>
  );
}

import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { Plus } from 'lucide-react';
import { slugSchema } from '@yg/domain';
import { api, errorMessage } from '@/lib/api';
import { slugify } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, Spinner, inputCls } from '@/components/ui/misc';
import { MyTasksDialog, useMyTasksPopup } from '@/components/workspace/MyTasksDialog';
import { WorkspaceCard } from '@/components/workspace/WorkspaceCard';
import { useMemberships } from '@/data/memberships';
import { HomeHeader } from '@/layout/HomeShell';
import { requestFirstTour } from '@/stores/tour';

// Issues still belong to a team until projects replace teams, so every new workspace gets this one.
const FIRST_TEAM = { teamName: 'Project 1', teamKey: 'PRJ' };

export function Onboarding() {
  const navigate = useNavigate();
  const memberships = useMemberships();
  const existing = memberships.data;
  // In the address, so a link opens it from anywhere, this page included.
  const [params, setParams] = useSearchParams();
  const creating = params.has('new');
  const setCreating = (open: boolean) => setParams(open ? { new: '1' } : {}, { replace: true });
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugTouched, setSlugTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  const myTasks = useMyTasksPopup();

  const slugOk = slugSchema.safeParse(slug).success;

  const create = async () => {
    setBusy(true);
    try {
      const r = await api.createWorkspace({ name: name.trim(), slug, kind: 'organization', ...FIRST_TEAM });
      toast.success('Workspace created');
      if (!memberships.loading && !memberships.error && existing.length === 0) requestFirstTour();
      navigate(`/${r.workspaceId}/team/${r.teamId}`, { replace: true });
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <HomeHeader title="Workspaces" count={memberships.loading ? undefined : existing.length}>
        <div className="flex gap-2">
          {existing.length > 0 && <Button variant="ghost" onClick={myTasks.show}>My tasks</Button>}
          <Button variant="primary" onClick={() => setCreating(true)}><Plus size={14} />New workspace</Button>
        </div>
      </HomeHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {memberships.loading ? <Spinner />
          : memberships.error ? <p role="alert" className="text-sm text-danger">Couldn't load your workspaces. Reload to try again.</p>
            : existing.length === 0 ? <p className="py-16 text-center text-fg-subtle">No workspaces</p>
              : <ul className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-3">{existing.map((w) => <WorkspaceCard key={w.id} id={w.id} name={w.name} role={w.role} />)}</ul>}
      </div>

      <MyTasksDialog memberships={existing} loading={myTasks.loading} open={myTasks.open} onClose={myTasks.close} onFound={myTasks.onFound} />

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

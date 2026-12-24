import { useState, type ReactNode } from 'react';
import { useMemberships } from '@/data/memberships';
import { useWorkspaceLoader, WorkspaceProvider } from '@/data/workspace';
import { inputCls, Spinner } from '@/components/ui/misc';
import { cn } from '@/lib/utils';

const KEPT = 'brainiac.profile.workspace';

/** Profile pages for the settings a person has per workspace: choose it, then show them. */
export function ForWorkspace({ children }: { children: ReactNode }) {
  const list = useMemberships();
  const [chosen, setChosen] = useState(() => localStorage.getItem(KEPT) ?? '');
  const id = list.data.find((w) => w.id === chosen)?.id ?? list.data[0]?.id;
  if (list.loading) return <Spinner />;
  if (!id) return <p className="text-sm text-fg-muted">Create or join a workspace first.</p>;
  return (
    <div className="space-y-4">
      {list.data.length > 1 && (
        <label className="flex items-center gap-2 text-sm text-fg-muted">
          Workspace
          <select className={cn(inputCls, 'w-56')} value={id} onChange={(e) => { setChosen(e.target.value); localStorage.setItem(KEPT, e.target.value); }}>
            {list.data.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        </label>
      )}
      <Loaded key={id} id={id}>{children}</Loaded>
    </div>
  );
}

function Loaded({ id, children }: { id: string; children: ReactNode }) {
  const state = useWorkspaceLoader(id);
  if (state.status === 'loading') return <Spinner />;
  if (state.status === 'missing') return <p className="text-sm text-fg-muted">This workspace is not available.</p>;
  return <WorkspaceProvider value={state.data}><div className="space-y-4">{children}</div></WorkspaceProvider>;
}

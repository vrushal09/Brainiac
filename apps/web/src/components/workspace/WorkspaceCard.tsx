import { Link } from 'react-router';
import { doc } from '@brainiac/localdb/client';
import { ROLE_LABEL, type Role, type Workspace } from '@brainiac/domain';
import { WorkspaceLogo } from '@/components/ui/WorkspaceLogo';
import { useLiveDoc } from '@/hooks/useLive';
import { db } from '@/lib/local';

/** One card of the workspace grid. Settings are reached from inside the workspace. */
export function WorkspaceCard({ id, name, role }: { id: string; name: string; role: Role }) {
  const ws = useLiveDoc<Workspace>(doc(db, `workspaces/${id}`), (_, d) => d as unknown as Workspace, [id]).data;
  const title = ws?.name ?? name;
  return (
    <li className="relative flex min-h-36 flex-col rounded-lg border border-border bg-elevated p-4 transition-colors focus-within:border-border-strong hover:border-border-strong hover:bg-hover">
      <WorkspaceLogo name={title} logoUrl={ws?.settings?.logoUrl} size={40} />
      {/* The link stretches over the whole card. */}
      <Link to={`/${id}`} className="mt-3 truncate font-medium after:absolute after:inset-0 after:rounded-lg">{title}</Link>
      {ws?.settings?.description && <p className="mt-0.5 line-clamp-2 text-sm text-fg-muted">{ws.settings.description}</p>}
      <p className="mt-auto flex items-center gap-2 pt-3 text-xs text-fg-subtle">
        {ROLE_LABEL[role]}
        {ws?.pausedAt && <span className="rounded bg-warning/10 px-1.5 text-warning">Paused</span>}
      </p>
    </li>
  );
}

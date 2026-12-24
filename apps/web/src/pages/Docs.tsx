import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { collection, doc, limit, orderBy, query, where } from '@brainiac/localdb/client';
import Markdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChevronRight, FileText, Folder, History } from 'lucide-react';
import { atLeast, isAgentDocument, type Document } from '@brainiac/domain';
import { useWorkspace, type WorkspaceData } from '@/data/workspace';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { DocumentMedia } from '@/components/docs/DocumentMedia';
import { useProjectScope } from '@/data/project-scope';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { useWorkflows } from '@/data/workflows';
import { db } from '@/lib/local';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { RecordRecent } from '@/data/recents';
import { groupDocsByProject, type DocTreeNode } from './project-groups';

const mapDoc = (id: string, d: Record<string, unknown>) => ({ ...(d as unknown as Document), id });

/** Admins list everything. Others list the open pages, plus the pages of the private projects they are in. */
export function useDocs(ws: WorkspaceData) {
  const wsId = ws.workspace.id;
  const isAdmin = atLeast(ws.me.role, 'admin');
  const mine = isAdmin ? [] : ws.teams.filter((t) => t.private && ws.me.teamIds?.includes(t.id)).map((t) => t.id).slice(0, 30);
  const base = collection(db, `workspaces/${wsId}/documents`);
  const tail = [where('archivedAt', '==', null), orderBy('updatedAt', 'desc'), limit(300)];
  const open = useLiveQuery<Document>(isAdmin ? query(base, ...tail) : query(base, where('restricted', '==', false), ...tail), mapDoc, [wsId, isAdmin]);
  const own = useLiveQuery<Document>(mine.length ? query(base, where('teamId', 'in', mine), ...tail) : null, mapDoc, [wsId, mine.join()]);
  return useMemo(() => ({
    data: [...new Map([...open.data, ...own.data].map((d) => [d.id, d])).values()].filter((d) => !d.teamId || !ws.archivedTeamIds.has(d.teamId)).sort((a, b) => b.updatedAt - a.updatedAt),
    loading: open.loading || (mine.length > 0 && own.loading),
    error: open.error ?? own.error,
  }), [open, own, mine.length, ws.archivedTeamIds]);
}

export function DocsPage() {
  const ws = useWorkspace();
  const { docId } = useParams();
  const { project, base } = useProjectScope();
  const all = useDocs(ws);
  const loading = all.loading;
  // For now only what agents wrote is listed. Workflow reports written before documents were marked are found through the workflow itself.
  const workflows = useWorkflows(ws, project?.id);
  const known = useMemo(() => new Set(workflows.data.flatMap((w) => [w.documentId, ...Object.values(w.extraDocuments ?? {})]).filter((id): id is string => !!id)), [workflows.data]);
  const data = useMemo(() => all.data.filter((d) => isAgentDocument(d, known) && (!project || d.teamId === project.id)), [all.data, project, known]);
  const [filter, setFilter] = useState('');
  const [collapsedProjects, setCollapsedProjects] = useState<Record<string, boolean>>({});
  const [collapsedDocs, setCollapsedDocs] = useState<Record<string, boolean>>({});

  const list = useMemo(() => (filter ? data.filter((d) => (d.title || 'Untitled').toLowerCase().includes(filter.toLowerCase())) : data), [data, filter]);
  const groups = useMemo(() => groupDocsByProject(list, workflows.data, ws.teamById), [list, workflows.data, ws.teamById]);

  const selected = list.find((d) => d.id === docId) ?? (docId ? undefined : list[0]);
  const toggleProject = (id: string) => setCollapsedProjects((prev) => ({ ...prev, [id]: !prev[id] }));
  const toggleDoc = (id: string) => setCollapsedDocs((prev) => ({ ...prev, [id]: !prev[id] }));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-1.5">
        <FileText size={15} className="text-fg-muted" /><h1 className="mr-auto text-sm font-medium">Documents</h1>
      </header>
      {loading ? <div className="p-6"><Spinner /></div>
        : data.length === 0 ? (
          <div className="p-6">
            <EmptyState icon={<FileText size={28} />} title={project ? `${project.name} documents` : 'No documents yet'} body="Reports and notes your workflows and coding agents write show up here. You can read them but not edit them." />
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col md:flex-row">
            <nav aria-label="Documents" className="max-h-[45%] shrink-0 overflow-y-auto border-b border-border md:max-h-none md:w-80 md:border-r md:border-b-0">
              <div className="border-b border-border p-2">
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search" aria-label="Filter documents" className="h-7 w-full rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent" />
              </div>
              <div className="space-y-1 p-1.5">
                {groups.map((g) => {
                  const open = !!filter || !collapsedProjects[g.id];
                  return (
                    <section key={g.id} aria-label={g.label}>
                      <button
                        type="button"
                        aria-expanded={open}
                        onClick={() => toggleProject(g.id)}
                        className="flex w-full items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-xs font-medium text-fg-muted hover:bg-hover hover:text-fg"
                      >
                        <ChevronRight size={13} className={cn('shrink-0 transition-transform', open && 'rotate-90')} />
                        {g.team ? <ProjectIcon project={g.team} size={16} /> : <Folder size={15} className="shrink-0 text-fg-subtle" />}
                        <span className="min-w-0 flex-1 truncate">{g.label}</span>
                        <span className="text-[11px] text-fg-subtle">{g.count}</span>
                      </button>
                      {open && (
                        <ul className="mt-0.5 space-y-0.5 pl-3">
                          {g.nodes.map((node) => (
                            <DocTreeItem
                              key={node.doc.id}
                              node={node}
                              base={base}
                              selectedId={selected?.id ?? null}
                              expanded={!!filter || !collapsedDocs[node.doc.id]}
                              onToggle={() => toggleDoc(node.doc.id)}
                            />
                          ))}
                        </ul>
                      )}
                    </section>
                  );
                })}
                {groups.length === 0 && <p className="px-3 py-2 text-sm text-fg-subtle">Nothing matches.</p>}
              </div>
            </nav>
            <section className="min-h-0 min-w-0 flex-1">
              {selected ? <DocView key={selected.id} docId={selected.id} /> : <EmptyState title="Document not found" />}
            </section>
          </div>
        )}
    </div>
  );
}

/** One `<Document>` node under a project, with any nested child/extra docs underneath it. */
function DocTreeItem({
  node, base, selectedId, expanded, onToggle,
}: {
  node: DocTreeNode;
  base: string;
  selectedId: string | null;
  expanded: boolean;
  onToggle: () => void;
}) {
  const { doc: d, children } = node;
  const hasChildren = children.length > 0;
  return (
    <li>
      <div className={cn('flex items-center gap-0.5 rounded-md transition-colors hover:bg-hover', d.id === selectedId && 'bg-active')}>
        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={expanded}
            aria-label={`${expanded ? 'Collapse' : 'Expand'} sub-documents for ${d.title || 'Untitled'}`}
            className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:text-fg"
          >
            <ChevronRight size={12} className={cn('transition-transform', expanded && 'rotate-90')} />
          </button>
        ) : (
          <span className="w-2 shrink-0" aria-hidden />
        )}
        <Link
          to={`${base}/docs/${d.id}`}
          aria-current={d.id === selectedId || undefined}
          className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <FileText size={14} className="shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{d.title || 'Untitled'}</span>
            <span className="block truncate text-[11px] text-fg-muted">{timeAgo(d.updatedAt)}</span>
          </span>
        </Link>
      </div>
      {hasChildren && expanded && (
        <ul className="mt-0.5 ml-4 space-y-0.5 border-l border-border pl-2" aria-label={`Documents under ${d.title || 'Untitled'}`}>
          {children.map((child) => (
            <li key={child.id}>
              <Link
                to={`${base}/docs/${child.id}`}
                aria-current={child.id === selectedId || undefined}
                className={cn(
                  'flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent',
                  child.id === selectedId && 'bg-active text-fg',
                )}
              >
                <FileText size={12} className="shrink-0 text-fg-subtle" />
                <span className="min-w-0 flex-1 truncate">{child.title || 'Untitled'}</span>
                <span className="shrink-0 text-[11px] text-fg-subtle">{timeAgo(child.updatedAt)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

/** Kept outside the component: a new renderer on each render would load every picture again. */
const MARKDOWN: Components = {
  img: (p) => <DocumentMedia key={String(p.src)} src={typeof p.src === 'string' ? p.src : undefined} alt={p.alt} />,
};

/** A document, read only. */
function DocView({ docId }: { docId: string }) {
  const ws = useWorkspace();
  const ref = doc(db, `workspaces/${ws.workspace.id}/documents/${docId}`);
  const { data: d, loading } = useLiveDoc<Document>(ref, mapDoc, [docId]);
  if (loading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!d) return <EmptyState title="Document not found" />;
  const editor = ws.memberById.get(d.lastEditedBy);
  const team = d.teamId ? ws.teamById.get(d.teamId) : undefined;
  return (
    <div className="flex h-full flex-col">
      <RecordRecent kind="docs" targetId={d.id} label={d.title || 'Untitled'} />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
        <span className="text-fg-subtle">Written {timeAgo(d.updatedAt)}{editor ? ` for ${editor.displayName}` : ''} · v{d.version}</span>
        <div className="ml-auto"><VersionHistory docRef={ref.path} /></div>
      </header>
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-8 py-8">
          <div className="mb-4 flex items-center gap-2.5">
            {team && <ProjectIcon project={team} size={24} />}
            <h1 className="text-2xl font-semibold">{d.title || 'Untitled'}</h1>
          </div>
          <div className="prose-brainiac">{d.content ? <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{d.content}</Markdown> : <p className="text-fg-subtle">Empty document</p>}</div>
        </div>
      </div>
    </div>
  );
}

function VersionHistory({ docRef }: { docRef: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useLiveQuery<{ id: string; version: number; title: string; savedAt: number; previousEditor: string }>(
    open ? query(collection(db, `${docRef}/versions`), orderBy('savedAt', 'desc'), limit(50)) : null,
    (id, d) => ({ ...(d as { version: number; title: string; savedAt: number; previousEditor: string }), id }),
    [open, docRef],
  );
  const ws = useWorkspace();
  return (
    <div className="relative">
      <Button size="sm" variant="ghost" onClick={() => setOpen(!open)} aria-expanded={open}><History size={13} />History</Button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 max-h-80 w-72 overflow-y-auto rounded-lg bg-elevated p-1 shadow-pop">
          {data.length === 0 ? <p className="p-3 text-sm text-fg-subtle">No previous versions</p> : data.map((v) => (
            <div key={v.id} className="rounded px-2 py-1.5 text-sm">
              <p>v{v.version} · {v.title || 'Untitled'}</p>
              <p className="text-xs text-fg-subtle">{ws.memberById.get(v.previousEditor)?.displayName ?? 'someone'} · {timeAgo(v.savedAt)}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { collection, doc, limit, orderBy, query, runTransaction, setDoc, updateDoc, where } from '@yg/localdb/client';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { FileText, History, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { atLeast, buildSearchTokens, type Document } from '@yg/domain';
import { useWorkspace, type WorkspaceData } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { useLiveDoc, useLiveQuery } from '@/hooks/useLive';
import { auth, db } from '@/lib/local';
import { errorMessage } from '@/lib/api';
import { cn, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { EmptyState, Spinner } from '@/components/ui/misc';
import { RecordRecent } from '@/data/recents';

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
    data: [...new Map([...open.data, ...own.data].map((d) => [d.id, d])).values()].sort((a, b) => b.updatedAt - a.updatedAt),
    loading: open.loading || (mine.length > 0 && own.loading),
    error: open.error ?? own.error,
  }), [open, own, mine.length]);
}

/** The web can link a new page to a shared project; private projects go through the API. */
export async function createDocument(wsId: string, parentId: string | null = null, projectId: string | null = null, teamId: string | null = null, restricted = false) {
  const uid = auth.currentUser!.uid;
  const ref = doc(collection(db, `workspaces/${wsId}/documents`));
  const t = Date.now();
  await setDoc(ref, {
    id: ref.id, title: '', content: '', parentId, projectId, ...(teamId ? { teamId } : {}), restricted, icon: null, authorId: uid, lastEditedBy: uid,
    version: 1, createdAt: t, updatedAt: t, archivedAt: null, searchTokens: [],
  } satisfies Document);
  return ref.id;
}

export function DocsPage() {
  const ws = useWorkspace();
  const navigate = useNavigate();
  const { docId } = useParams();
  const { project, base } = useProjectScope();
  const all = useDocs(ws);
  const loading = all.loading;
  const data = useMemo(() => (project ? all.data.filter((d) => d.teamId === project.id) : all.data), [all.data, project]);
  const canNew = ws.can('documents.write');
  const [filter, setFilter] = useState('');
  const tree = useMemo(() => {
    const kids = new Map<string | null, Document[]>();
    for (const d of data) kids.set(d.parentId, [...(kids.get(d.parentId) ?? []), d]);
    return kids;
  }, [data]);
  const newDoc = async (parentId: string | null = null) => {
    // A child page belongs to the same project as its parent; otherwise the project whose page we are on.
    const teamId = (parentId ? data.find((d) => d.id === parentId)?.teamId : project?.id) ?? null;
    const restricted = !!teamId && ws.teamById.get(teamId)?.private === true;
    try { navigate(`${base}/docs/${await createDocument(ws.workspace.id, parentId, null, teamId, restricted)}`); } catch (e) { toast.error(errorMessage(e)); }
  };
  const visible = filter ? data.filter((d) => (d.title || 'Untitled').toLowerCase().includes(filter.toLowerCase())) : null;
  const renderTree = (parent: string | null, depth: number): React.ReactNode =>
    (tree.get(parent) ?? []).sort((a, b) => (a.title || '').localeCompare(b.title || '')).map((d) => (
      <div key={d.id}>
        <Link to={`${base}/docs/${d.id}`} style={{ paddingLeft: 8 + depth * 14 }} className={cn('flex h-7 items-center gap-2 rounded-md pr-2 text-sm hover:bg-hover', d.id === docId && 'bg-active')}>
          <FileText size={13} className="shrink-0 text-fg-subtle" /><span className="truncate">{d.title || 'Untitled'}</span>
        </Link>
        {depth < 6 && renderTree(d.id, depth + 1)}
      </div>
    ));
  return (
    <div className="flex h-full">
      <aside className="flex w-64 shrink-0 flex-col border-r border-border" aria-label="Documents">
        <header className="flex h-11 items-center gap-2 border-b border-border px-3">
          <FileText size={15} /><h1 className="font-semibold">Documents</h1>
          {canNew && <Button className="ml-auto" size="icon" variant="ghost" onClick={() => newDoc()} aria-label="New document"><Plus size={14} /></Button>}
        </header>
        <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter…" aria-label="Filter documents" className="mx-2 mt-2 h-7 rounded-md border border-border bg-bg px-2 text-sm outline-none focus:border-accent" />
        <nav className="flex-1 overflow-y-auto p-2">
          {loading ? <Spinner /> : visible ? visible.map((d) => (
            <Link key={d.id} to={`${base}/docs/${d.id}`} className="flex h-7 items-center gap-2 rounded-md px-2 text-sm hover:bg-hover"><FileText size={13} />{d.title || 'Untitled'}</Link>
          )) : renderTree(null, 0)}
        </nav>
      </aside>
      <section className="min-w-0 flex-1">
        {docId ? <DocEditor key={docId} docId={docId} onNewChild={() => newDoc(docId)} /> : (
          <EmptyState icon={<FileText size={28} />} title={project ? `${project.name} documents` : 'Workspace knowledge base'} body="Specs, runbooks and notes, linked to projects and issues." action={canNew && <Button variant="primary" onClick={() => newDoc()}>New document</Button>} />
        )}
      </section>
    </div>
  );
}

/**
 * Editing model: local draft, explicit/auto save with optimistic concurrency (version+1
 * enforced by rules). If someone else saved first, we stop and offer to reload — no
 * silent overwrite. Real-time co-editing (CRDT) is intentionally not built
 * keystrokes; see docs/DECISIONS.md.
 */
function DocEditor({ docId, onNewChild }: { docId: string; onNewChild: () => void }) {
  const ws = useWorkspace();
  const ref = doc(db, `workspaces/${ws.workspace.id}/documents/${docId}`);
  const { data: d, loading } = useLiveDoc<Document>(ref, mapDoc, [docId]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [baseVersion, setBaseVersion] = useState(0);
  const [mode, setMode] = useState<'edit' | 'preview'>('preview');
  const [saving, setSaving] = useState(false);
  const dirty = !!d && (title !== d.title || content !== d.content);
  const conflict = !!d && dirty && d.version !== baseVersion;
  const canEdit = ws.can('documents.write');

  useEffect(() => {
    if (d && (!dirty || baseVersion === 0)) { setTitle(d.title); setContent(d.content); setBaseVersion(d.version); if (!d.content && canEdit) setMode('edit'); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d?.version]);

  const save = async () => {
    if (!d || !dirty || saving) return;
    setSaving(true);
    const uid = auth.currentUser!.uid;
    try {
      await runTransaction(db, async (tx) => {
        const cur = await tx.get(ref);
        if (cur.get('version') !== baseVersion) throw new Error('This document was changed by someone else. Reload to see their changes.');
        const t = Date.now();
        // Snapshot id == version (one per version); rules check it matches the replaced content.
        tx.set(doc(collection(ref, 'versions'), String(baseVersion)), { version: baseVersion, title: cur.get('title'), content: cur.get('content'), editedBy: uid, previousEditor: cur.get('lastEditedBy'), savedAt: t });
        tx.update(ref, { title, content, version: baseVersion + 1, lastEditedBy: uid, updatedAt: t, searchTokens: buildSearchTokens(title) });
      });
      setBaseVersion(baseVersion + 1);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => {
    if (!dirty || conflict) return;
    const t = setTimeout(save, 2000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [title, content]);

  if (loading) return <div className="flex h-full items-center justify-center"><Spinner /></div>;
  if (!d) return <EmptyState title="Document not found" />;
  const editor = ws.memberById.get(d.lastEditedBy);
  return (
    <div className="flex h-full flex-col">
      <RecordRecent kind="docs" targetId={d.id} label={d.title || 'Untitled'} />
      <header className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-4 text-sm">
        <span className="text-fg-subtle">Edited {timeAgo(d.updatedAt)} by {editor?.displayName ?? 'someone'} · v{d.version}</span>
        <span className="text-fg-subtle" aria-live="polite">{saving ? 'Saving…' : dirty ? 'Unsaved' : 'Saved'}</span>
        <div className="ml-auto flex gap-1">
          {canEdit && <Button size="sm" variant="ghost" onClick={onNewChild}><Plus size={13} />Sub-page</Button>}
          <VersionHistory docRef={ref.path} />
          {canEdit && (
            <div className="flex rounded-md border border-border p-0.5">
              {(['edit', 'preview'] as const).map((m) => <button key={m} onClick={() => setMode(m)} className={cn('rounded px-2 py-0.5 text-xs capitalize', mode === m ? 'bg-active' : 'text-fg-subtle')}>{m}</button>)}
            </div>
          )}
          {canEdit && <Button size="sm" variant="ghost" onClick={() => updateDoc(ref, { archivedAt: Date.now(), version: d.version + 1, lastEditedBy: auth.currentUser!.uid, updatedAt: Date.now() }).catch((e) => toast.error(errorMessage(e)))}>Archive</Button>}
        </div>
      </header>
      {conflict && (
        <div role="alert" className="flex items-center gap-3 border-b border-border bg-warning/10 px-4 py-2 text-sm text-warning">
          Someone else saved a newer version.
          <Button size="sm" onClick={() => { setTitle(d.title); setContent(d.content); setBaseVersion(d.version); }}>Discard mine & reload</Button>
          <Button size="sm" variant="ghost" onClick={() => navigator.clipboard.writeText(content).then(() => toast.success('Your draft was copied'))}>Copy my draft</Button>
        </div>
      )}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto max-w-3xl px-8 py-8">
          <input value={title} disabled={!canEdit} onChange={(e) => setTitle(e.target.value)} placeholder="Untitled" aria-label="Title" maxLength={255} className="mb-4 w-full bg-transparent text-2xl font-semibold outline-none placeholder:text-fg-subtle" />
          {mode === 'edit' && canEdit ? (
            <textarea value={content} onChange={(e) => setContent(e.target.value)} onKeyDown={(e) => { if (e.key === 's' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void save(); } }} placeholder="Write in Markdown…" aria-label="Content" className="field-sizing-content min-h-[50vh] w-full resize-none bg-transparent font-mono text-sm leading-relaxed outline-none" />
          ) : (
            <div className="prose-yg">{content ? <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown> : <p className="text-fg-subtle">Empty document</p>}</div>
          )}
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

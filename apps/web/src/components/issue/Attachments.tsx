import { useEffect, useRef, useState } from 'react';
import { collection, limit, orderBy, query } from '@yg/localdb/client';
import { Download, FileText, Loader2, Paperclip, Trash2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { MAX_ATTACHMENT_BYTES, MAX_ISSUE_ATTACHMENTS, isRasterAttachment, type Attachment, type Issue } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { useLiveQuery } from '@/hooks/useLive';
import { api, errorMessage } from '@/lib/api';
import { auth, db, uploadFile } from '@/lib/local';
import { download, rest } from '@/lib/rest';
import { cn, pastedFiles, timeAgo } from '@/lib/utils';
import { Button } from '../ui/Button';

/** Issue attachments (docs/ATTACHMENTS.md): reserve via callable, upload to Storage, server verifies, download via REST. */

const REJECTED: Record<NonNullable<Attachment['rejectReason']>, string> = {
  'unsupported-type': 'File type not allowed',
  'quota-exceeded': 'Workspace storage is full',
  'invalid-upload': 'Upload was incomplete',
  'access-revoked': 'Uploader lost access',
};
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);
const withId = (id: string, d: Record<string, unknown>) => ({ ...(d as unknown as Attachment), id });

export function Attachments({ issue, canEdit }: { issue: Issue; canEdit: boolean }) {
  const ws = useWorkspace();
  const base = `/workspaces/${ws.workspace.id}/issues/${issue.id}/attachments`;
  const { data: items } = useLiveQuery<Attachment>(
    query(collection(db, `workspaces/${ws.workspace.id}/issues/${issue.id}/attachments`), orderBy('createdAt', 'asc'), limit(MAX_ISSUE_ATTACHMENTS)),
    withId, [ws.workspace.id, issue.id],
  );
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const upload = async (files: File[]) => {
    for (const file of files) {
      if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES) { toast.error(`${file.name}: files must be under 25 MB`); continue; }
      setUploading((n) => n + 1);
      try {
        const slot = await api.createAttachmentUpload({ workspaceId: ws.workspace.id, issueId: issue.id, name: file.name, size: file.size });
        await uploadFile(slot.path, file);
      } catch (e) {
        toast.error(`${file.name}: ${errorMessage(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };
  const remove = async (a: Attachment) => {
    if (!confirm(`Delete ${a.name}?`)) return;
    try { await rest(`${base}/${a.id}`, { method: 'DELETE' }); } catch (e) { toast.error(errorMessage(e)); }
  };
  const save = async (a: Attachment) => {
    try { download(a.name, await (await rest(`${base}/${a.id}/content`)).blob(), a.contentType ?? 'application/octet-stream'); } catch (e) { toast.error(errorMessage(e)); }
  };
  const uid = auth.currentUser?.uid;
  const canUpload = canEdit && items.length < MAX_ISSUE_ATTACHMENTS;

  // Ctrl+V anywhere on the issue attaches copied files and screenshots (text pastes are left alone).
  useEffect(() => {
    if (!canUpload) return;
    const onPaste = (e: ClipboardEvent) => {
      if (e.defaultPrevented) return;
      const files = pastedFiles(e.clipboardData);
      if (!files.length) return;
      e.preventDefault();
      void upload(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  });

  return (
    <section
      aria-label="Attachments"
      className={cn('mt-8 rounded-lg', dragging && 'outline-2 outline-dashed outline-[var(--yg-accent)]')}
      onDragOver={(e) => { if (canUpload && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => { if (!canUpload) return; e.preventDefault(); setDragging(false); void upload([...e.dataTransfer.files]); }}
    >
      <div className="mb-2 flex items-center gap-2">
        <h2 className="text-sm font-medium text-fg-muted">Attachments{items.length ? ` · ${items.length}` : ''}</h2>
        {canUpload && (
          <>
            <Button size="sm" variant="ghost" onClick={() => input.current?.click()} disabled={uploading > 0}>
              {uploading ? <Loader2 size={13} className="animate-spin" /> : <Paperclip size={13} />}{uploading ? 'Uploading…' : 'Attach files'}
            </Button>
            <input ref={input} type="file" multiple hidden aria-label="Attach files" onChange={(e) => { void upload([...(e.target.files ?? [])]); e.target.value = ''; }} />
          </>
        )}
      </div>
      {items.length === 0 ? (
        canUpload && <p className="text-xs text-fg-subtle">Drop or paste files here, or use Attach files. Images, PDFs, Office documents, text, CSV and JSON up to 25 MB.</p>
      ) : (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {items.map((a) => (
            <li key={a.id} className="flex items-center gap-3 rounded-md border border-border bg-elevated p-2">
              {a.state === 'ready' && a.contentType && isRasterAttachment(a.contentType)
                ? <Thumb url={`${base}/${a.id}/content`} name={a.name} />
                : <span className="flex size-10 shrink-0 items-center justify-center rounded bg-hover text-fg-muted">{a.state === 'rejected' ? <TriangleAlert size={16} /> : a.state === 'pending' ? <Loader2 size={16} className="animate-spin" /> : <FileText size={16} />}</span>}
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm" title={a.name}>{a.name}</p>
                <p className={cn('truncate text-xs', a.state === 'rejected' ? 'text-danger' : 'text-fg-subtle')}>
                  {a.state === 'pending' ? 'Checking file…' : a.state === 'rejected' ? REJECTED[a.rejectReason ?? 'invalid-upload'] : `${size(a.size)} · ${ws.memberById.get(a.uploadedBy)?.displayName ?? 'someone'} · ${timeAgo(a.createdAt)}`}
                </p>
              </div>
              {a.state === 'ready' && <Button size="icon" variant="ghost" aria-label={`Download ${a.name}`} onClick={() => void save(a)}><Download size={13} /></Button>}
              {canEdit && (a.uploadedBy === uid || ws.isAdmin) && <Button size="icon" variant="ghost" aria-label={`Delete ${a.name}`} onClick={() => void remove(a)}><Trash2 size={13} /></Button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Raster previews are fetched with the user's credentials and shown from a blob URL (no public URLs exist). */
function Thumb({ url, name }: { url: string; name: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let revoked = false;
    let objectUrl: string | null = null;
    rest(url).then((r) => r.blob()).then((b) => {
      if (revoked) return;
      objectUrl = URL.createObjectURL(b);
      setSrc(objectUrl);
    }, () => undefined);
    return () => { revoked = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [url]);
  return src
    ? <img src={src} alt={name} className="size-10 shrink-0 rounded object-cover" />
    : <span className="size-10 shrink-0 animate-pulse rounded bg-hover" aria-hidden />;
}

/** Copied files by the address they came from, so Markdown images with that address render from the copy. */
export function useImportedFiles(wsId: string, issueId: string) {
  const { data } = useLiveQuery<Attachment>(
    query(collection(db, `workspaces/${wsId}/issues/${issueId}/attachments`), limit(MAX_ISSUE_ATTACHMENTS)),
    withId, [wsId, issueId],
  );
  return new Map(data.filter((a) => a.sourceUrl && a.state === 'ready').map((a) => [a.sourceUrl!, a]));
}

/** Markdown <img>: copied files load through the authenticated download route; others stay as links (CSP blocks remote images). */
export function MarkdownImage({ src, alt, wsId, issueId, files }: { src?: string; alt?: string; wsId: string; issueId: string; files: Map<string, Attachment> }) {
  const copy = src ? files.get(src) : undefined;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!copy?.contentType || !isRasterAttachment(copy.contentType)) return;
    let revoked = false;
    let objectUrl: string | null = null;
    void rest(`/workspaces/${wsId}/issues/${issueId}/attachments/${copy.id}/content`).then((r) => r.blob()).then((b) => {
      if (revoked) return;
      objectUrl = URL.createObjectURL(b);
      setUrl(objectUrl);
    }).catch(() => undefined);
    return () => { revoked = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [copy, wsId, issueId]);
  if (url) return <img src={url} alt={alt ?? ''} className="max-w-full rounded" />;
  if (copy) return <span className="inline-flex items-center gap-1 text-fg-muted"><Paperclip size={12} />{copy.name}</span>;
  return src ? <a href={src} target="_blank" rel="noreferrer noopener">{alt || 'image'}</a> : null;
}

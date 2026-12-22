import type { Document as YgDocument } from '@yg/domain';
import { doc, onSnapshot } from 'firebase/firestore';
import { ArrowLeft, FileText, Loader2 } from 'lucide-react';
import Markdown from 'react-markdown';
import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { MobileEmpty, ProjectBadge } from '@/components/MobilePrimitives';
import { useMobileWorkspace } from '@/data/firestore-sync';
import { db } from '@/lib/firebase';
import { formatDateTime } from '@/lib/utils';

export function ReportReaderScreen() {
  const { docId = '' } = useParams();
  const ws = useMobileWorkspace();
  const navigate = useNavigate();

  const [document, setDocument] = useState<YgDocument | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!docId) return;
    setLoading(true);
    return onSnapshot(
      doc(db, 'workspaces', ws.workspace.id, 'documents', docId),
      (snap) => {
        setDocument(snap.exists() ? ({ ...(snap.data() as YgDocument), id: snap.id }) : null);
        setLoading(false);
      },
      () => {
        setDocument(null);
        setLoading(false);
      },
    );
  }, [ws.workspace.id, docId]);

  const team = document?.teamId ? ws.teamById.get(document.teamId) : undefined;
  const author = document?.lastEditedBy ? ws.memberById.get(document.lastEditedBy) : undefined;

  return (
    <div className="flex h-dvh flex-col bg-bg pt-safe pb-safe">
      <header className="flex h-14 shrink-0 items-center gap-2.5 border-b border-border bg-panel px-3">
        <button
          type="button"
          aria-label="Back"
          onClick={() => navigate(-1)}
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-hover active:scale-[0.95]"
        >
          <ArrowLeft size={20} />
        </button>
        {team && <ProjectBadge project={team} size={26} />}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-bold text-fg">
            {document?.title || 'Report'}
          </h1>
          {document && (
            <p className="truncate text-[11px] text-fg-subtle">
              v{document.version} · {formatDateTime(document.updatedAt)}
            </p>
          )}
        </div>
        <span className="rounded-full bg-hover px-2 py-0.5 text-[10px] font-medium text-fg-subtle">
          Read-only
        </span>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {loading ? (
          <div className="flex h-48 items-center justify-center">
            <Loader2 size={22} className="animate-spin text-accent" />
          </div>
        ) : !document ? (
          <MobileEmpty
            icon={<FileText size={22} />}
            title="Report not found"
            body="This report may have been archived or restricted."
          />
        ) : (
          <article className="mx-auto max-w-2xl">
            <div className="mb-4 border-b border-border pb-4">
              <h2 className="selectable text-2xl leading-tight font-bold text-fg">
                {document.title || 'Untitled Report'}
              </h2>
              <p className="mt-1.5 text-xs text-fg-muted">
                {team ? `${team.name} · ` : ''}
                {author ? `For ${author.displayName} · ` : ''}
                Updated {formatDateTime(document.updatedAt)}
              </p>
            </div>

            {document.content?.trim() ? (
              <div className="prose-yg">
                <Markdown remarkPlugins={[remarkGfm]}>{document.content}</Markdown>
              </div>
            ) : (
              <p className="text-sm text-fg-subtle">This report has no content yet.</p>
            )}
          </article>
        )}
      </div>
    </div>
  );
}

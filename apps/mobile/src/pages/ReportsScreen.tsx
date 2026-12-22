import { isAgentDocument } from '@yg/domain';
import { Bot, CalendarClock, ChevronRight, FileText, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  CardSkeletonList,
  MobileEmpty,
  ProjectBadge,
} from '@/components/MobilePrimitives';
import {
  useMobileDocuments,
  useMobileWorkflows,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { cn, timeAgo } from '@/lib/utils';

export function ReportsScreen() {
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const docs = useMobileDocuments(ws);
  const workflows = useMobileWorkflows(ws);

  const [search, setSearch] = useState('');
  const [teamFilter, setTeamFilter] = useState<string>('all');

  const knownWorkflowDocIds = useMemo(
    () =>
      new Set(
        workflows.data
          .flatMap((w) => [w.documentId, ...Object.values(w.extraDocuments ?? {})])
          .filter((id): id is string => Boolean(id)),
      ),
    [workflows.data],
  );

  const reports = useMemo(() => {
    const q = search.trim().toLowerCase();
    return docs.data.filter((d) => {
      if (!isAgentDocument(d, knownWorkflowDocIds) && docs.data.length > 0) {
        // Show all readable documents including agent notes & workflow reports
      }
      if (teamFilter !== 'all' && d.teamId !== teamFilter) return false;
      if (q && !(d.title || 'Untitled').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [docs.data, knownWorkflowDocIds, teamFilter, search]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Search + Project Filter Chips */}
      <div className="shrink-0 space-y-2.5 border-b border-border bg-panel px-4 pt-3 pb-3">
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-fg-subtle"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search reports & agent notes…"
            className="h-11 w-full rounded-2xl border border-border bg-bg-subtle pr-4 pl-10 text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
          />
        </div>

        {ws.teams.length > 1 && (
          <div className="no-scrollbar -mx-4 flex gap-1.5 overflow-x-auto px-4">
            <button
              type="button"
              onClick={() => setTeamFilter('all')}
              className={cn(
                'shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition',
                teamFilter === 'all'
                  ? 'bg-accent text-accent-fg'
                  : 'border border-border bg-elevated text-fg-muted',
              )}
            >
              All Projects
            </button>
            {ws.teams.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTeamFilter(t.id)}
                className={cn(
                  'shrink-0 rounded-full px-3 py-1 text-xs font-semibold transition',
                  teamFilter === t.id
                    ? 'bg-accent text-accent-fg'
                    : 'border border-border bg-elevated text-fg-muted',
                )}
              >
                {t.name}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Reports List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {docs.loading ? (
          <CardSkeletonList count={4} />
        ) : reports.length === 0 ? (
          <MobileEmpty
            icon={<FileText size={22} />}
            title={search ? 'No matching reports' : 'No reports yet'}
            body="Reports from scheduled workflows and coding-agent summaries appear here automatically."
          />
        ) : (
          <div className="space-y-2.5">
            {reports.map((d) => {
              const team = d.teamId ? ws.teamById.get(d.teamId) : undefined;
              const isWf = d.source === 'workflow' || knownWorkflowDocIds.has(d.id);
              const isAgent = d.source === 'agent' || d.id.startsWith('run-');
              return (
                <button
                  key={d.id}
                  type="button"
                  onClick={() => {
                    void haptic('light');
                    navigate(`/${ws.workspace.id}/reports/${d.id}`);
                  }}
                  className="flex w-full items-start gap-3 rounded-2xl border border-border bg-elevated p-4 text-left shadow-2xs transition active:scale-[0.985]"
                >
                  {team ? (
                    <ProjectBadge project={team} size={36} />
                  ) : (
                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-hover text-fg-muted">
                      <FileText size={18} />
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      {isWf ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent-text">
                          <CalendarClock size={10} /> Workflow Report
                        </span>
                      ) : isAgent ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-hover px-2 py-0.5 text-[10px] font-semibold text-fg-muted">
                          <Bot size={10} /> Agent Notes
                        </span>
                      ) : null}
                      <span className="ml-auto text-[11px] text-fg-subtle">
                        {timeAgo(d.updatedAt)}
                      </span>
                    </div>
                    <h3 className="mt-1 line-clamp-2 text-sm font-bold text-fg">
                      {d.title || 'Untitled Report'}
                    </h3>
                    <p className="mt-0.5 text-xs text-fg-muted">
                      {team ? `${team.name} · ` : ''}v{d.version}
                    </p>
                  </div>
                  <ChevronRight size={17} className="mt-2 shrink-0 text-fg-subtle" />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

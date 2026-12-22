import { isActiveRunStatus } from '@yg/domain';
import { AlertTriangle, Bot, ChevronRight, Hexagon, Lock, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import {
  CardSkeletonList,
  MobileEmpty,
  ProjectBadge,
} from '@/components/MobilePrimitives';
import {
  useMobileAgentRuns,
  useMobileIssues,
  useMobileWorkflows,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { haptic } from '@/lib/native';

export function ProjectsScreen() {
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const issues = useMobileIssues(ws);
  const runs = useMobileAgentRuns(ws);
  const workflows = useMobileWorkflows(ws);
  const [search, setSearch] = useState('');

  const statsByTeam = useMemo(() => {
    const map = new Map<
      string,
      { total: number; done: number; activeRuns: number; waitingRuns: number; activeCrons: number }
    >();
    for (const t of ws.teams) {
      map.set(t.id, { total: 0, done: 0, activeRuns: 0, waitingRuns: 0, activeCrons: 0 });
    }
    for (const issue of issues.data) {
      const s = map.get(issue.teamId);
      if (!s) continue;
      if (issue.statusCategory === 'canceled') continue;
      s.total++;
      if (issue.statusCategory === 'completed') s.done++;
    }
    for (const run of runs.data) {
      const s = map.get(run.teamId);
      if (!s) continue;
      if (run.waiting) s.waitingRuns++;
      else if (isActiveRunStatus(run.status)) s.activeRuns++;
    }
    for (const wf of workflows.data) {
      const s = map.get(wf.teamId);
      if (!s) continue;
      if (wf.enabled && wf.cron) s.activeCrons++;
    }
    return map;
  }, [ws.teams, issues.data, runs.data, workflows.data]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return ws.teams;
    return ws.teams.filter(
      (t) =>
        t.name.toLowerCase().includes(q) ||
        t.key.toLowerCase().includes(q) ||
        t.description?.toLowerCase().includes(q),
    );
  }, [ws.teams, search]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Search Header */}
      <div className="shrink-0 px-4 pt-3 pb-2">
        <div className="relative">
          <Search
            size={16}
            className="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 text-fg-subtle"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={`Search ${ws.teams.length} ${ws.teams.length === 1 ? 'project' : 'projects'}…`}
            className="h-11 w-full rounded-2xl border border-border bg-elevated pr-4 pl-10 text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
          />
        </div>
      </div>

      {/* Project Cards */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-6">
        {issues.loading && ws.teams.length === 0 ? (
          <CardSkeletonList count={4} />
        ) : filtered.length === 0 ? (
          <MobileEmpty
            icon={<Hexagon size={22} />}
            title={search ? 'No matching projects' : 'No projects in this workspace'}
            body="Projects created on Brainiac PC appear here automatically."
          />
        ) : (
          <div className="space-y-3">
            {filtered.map((team) => {
              const st = statsByTeam.get(team.id) ?? {
                total: 0,
                done: 0,
                activeRuns: 0,
                waitingRuns: 0,
                activeCrons: 0,
              };
              const pct = st.total > 0 ? Math.round((st.done / st.total) * 100) : 0;

              return (
                <button
                  key={team.id}
                  type="button"
                  onClick={() => {
                    void haptic('light');
                    navigate(`/${ws.workspace.id}/projects/${team.id}`);
                  }}
                  className="block w-full rounded-2xl border border-border bg-elevated p-4 text-left shadow-2xs transition active:scale-[0.985]"
                >
                  <div className="flex items-start gap-3">
                    <ProjectBadge project={team} size={40} />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-[11px] font-semibold text-fg-subtle">
                          {team.key}
                        </span>
                        {team.private && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-hover px-1.5 py-0.5 text-[10px] text-fg-muted">
                            <Lock size={9} /> Private
                          </span>
                        )}
                      </div>
                      <h3 className="truncate text-base font-bold text-fg">{team.name}</h3>
                      {team.description && (
                        <p className="mt-0.5 line-clamp-1 text-xs text-fg-muted">
                          {team.description}
                        </p>
                      )}
                    </div>
                    <ChevronRight size={18} className="mt-2 shrink-0 text-fg-subtle" />
                  </div>

                  {/* Progress & Live Automation Badges */}
                  <div className="mt-3.5 space-y-2">
                    <div className="flex items-center gap-2.5">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-hover">
                        <div
                          className="h-full rounded-full bg-accent transition-all"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-fg-muted tabular-nums">
                        {st.done}/{st.total} done
                      </span>
                    </div>

                    {(st.waitingRuns > 0 || st.activeRuns > 0 || st.activeCrons > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {st.waitingRuns > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2.5 py-0.5 text-[11px] font-semibold text-warning">
                            <AlertTriangle size={11} />
                            {st.waitingRuns} waiting for answer
                          </span>
                        )}
                        {st.activeRuns > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2.5 py-0.5 text-[11px] font-semibold text-accent-text">
                            <Bot size={11} />
                            {st.activeRuns} active {st.activeRuns === 1 ? 'task' : 'tasks'}
                          </span>
                        )}
                        {st.activeCrons > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-hover px-2.5 py-0.5 text-[11px] font-medium text-fg-muted">
                            {st.activeCrons} scheduled {st.activeCrons === 1 ? 'workflow' : 'workflows'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { ChevronsUpDown, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Link } from 'react-router';
import { AGENT_KINDS, AGENT_LABEL, projectRepo, type AgentKind, type AgentRepo, type GithubIssueStatusMap } from '@brainiac/domain';
import { agentCall, useAgentRepos } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { RepoDialog } from '@/components/agents/RepoDialog';
import { CodeFolder } from '@/components/agents/CodeFolder';
import { Button } from '@/components/ui/Button';
import { GitLogo } from '@/components/ui/BrandIcons';
import { Field, inputCls } from '@/components/ui/misc';
import { Picker } from '@/components/ui/Picker';
import { cn, timeAgo } from '@/lib/utils';

interface GithubRepo { url: string; fullName: string; defaultBranch: string }
interface Code { repoUrl: string; defaultBranch: string; agent: AgentKind }
const short = (url: string) => url.replace('https://github.com/', '');

/** A project's agent settings: its repository, the folder with its code on this PC, branch to merge into and agent. Saved on change. */
export function CodeSource({ teamId }: { teamId: string }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const current: AgentRepo | null = projectRepo(repos.data, teamId);
  const [github, setGithub] = useState<GithubRepo[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [editing, setEditing] = useState(false);
  const workspaceId = ws.workspace.id;
  const repoUrl = current?.repoUrl;
  const statuses = ws.statusesByTeam.get(teamId) ?? [];
  const issueSync = current?.githubIssueSync;
  const syncEnabled = issueSync?.enabled !== false;
  const statusMap: GithubIssueStatusMap = issueSync?.statusMap ?? {};

  useEffect(() => {
    setBranches([]);
    if (!repoUrl) return;
    let live = true;
    agentCall<{ branches: string[] }>({ action: 'repoBranches', workspaceId, repoUrl })
      .then((r) => { if (live) setBranches(r.branches); })
      .catch((e: unknown) => toast.error(errorMessage(e)));
    return () => { live = false; };
  }, [repoUrl, workspaceId]);

  const admin = ws.can('agents.manage');
  useEffect(() => {
    if (!admin) return;
    api.github({ action: 'repos', workspaceId }).then((r) => setGithub(r as GithubRepo[])).catch(() => setGithub([]));
  }, [admin, workspaceId]);

  const options = github.map((r) => ({ value: r.url, label: r.fullName }));
  if (repoUrl && !github.some((r) => r.url === repoUrl)) options.unshift({ value: repoUrl, label: short(repoUrl) });

  const save = (code: Code) => agentCall({ action: 'setProjectCode', workspaceId, teamId, ...code });
  const change = (next: Partial<Code>) => current && act(() => save({ repoUrl: current.repoUrl, defaultBranch: current.defaultBranch, agent: current.agent ?? 'claude', ...next }));
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };

  const syncNow = async () => {
    setSyncing(true);
    try {
      const res = await api.github({ action: 'syncIssues', workspaceId, teamId }) as { synced: number; created: number; updated: number };
      const parts = [res.created && `${res.created} new`, res.updated && `${res.updated} updated`].filter(Boolean);
      toast.success(parts.length ? `Synced GitHub issues (${parts.join(', ')})` : `GitHub issues are up to date (${res.synced} checked)`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSyncing(false);
    }
  };

  const updateIssueSync = async (next: { enabled?: boolean; statusMap?: GithubIssueStatusMap }) => {
    if (!current) return;
    const enabled = next.enabled ?? syncEnabled;
    const mergedMap: GithubIssueStatusMap = { ...statusMap, ...(next.statusMap ?? {}) };
    await act(() => agentCall({
      action: 'updateRepo',
      workspaceId,
      repoId: current.id,
      patch: {
        githubIssueSync: {
          enabled,
          statusMap: mergedMap,
          ...(issueSync?.lastSyncedAt != null ? { lastSyncedAt: issueSync.lastSyncedAt } : {}),
        },
      },
    }));
    if (next.enabled === true) void syncNow();
  };
  return (
    <div className="space-y-3">
      <Field label="Repository">
        <Picker value={repoUrl ?? null} options={options} placeholder="Search repositories…" emptyText="No repository found" className="w-(--radix-popover-trigger-width)"
          onChange={(url) => { const r = github.find((x) => x.url === url); if (r && url !== repoUrl) void act(() => save({ repoUrl: r.url, defaultBranch: r.defaultBranch, agent: current?.agent ?? 'claude' })); }}
          trigger={
            <button type="button" disabled={busy || !admin} className={cn(inputCls, 'flex items-center gap-2 text-left disabled:opacity-60')}>
              <span className={cn('min-w-0 flex-1 truncate', !repoUrl && 'text-fg-subtle')}>{repoUrl ? short(repoUrl) : 'Choose…'}</span>
              <ChevronsUpDown size={14} className="shrink-0 text-fg-subtle" aria-hidden />
            </button>
          } />
      </Field>
      {admin && !github.length && (
        <p className="text-xs text-fg-subtle">No repositories to choose from? Connect GitHub in <Link to="/profile/integrations" className="underline">Integrations</Link>.</p>
      )}
      {admin && current && <button type="button" className="text-xs text-fg-subtle underline hover:text-fg" onClick={() => setEditing(true)}>Repository options</button>}
      {editing && current && <RepoDialog repo={current} onClose={() => setEditing(false)} />}
      {repoUrl && (
        <div>
          <p className="mb-1 text-sm font-medium text-fg-muted">Folder on this PC</p>
          {desktop?.codeFolder ? <CodeFolder url={repoUrl} /> : <p className="text-sm text-fg-subtle">Choose it in the Brainiac desktop app.</p>}
          <p className="mt-1 text-xs text-fg-subtle">Without a folder the agent keeps its own clone.</p>
        </div>
      )}
      {current && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Merge into">
            <select className={inputCls} value={current.defaultBranch} disabled={busy} onChange={(e) => void change({ defaultBranch: e.target.value })}>
              {!branches.includes(current.defaultBranch) && <option value={current.defaultBranch}>{current.defaultBranch}</option>}
              {branches.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
          </Field>
          <Field label="Agent">
            <select className={inputCls} value={current.agent ?? 'claude'} disabled={busy} onChange={(e) => void change({ agent: e.target.value as AgentKind })}>
              {AGENT_KINDS.map((k) => <option key={k} value={k}>{AGENT_LABEL[k]}</option>)}
            </select>
          </Field>
        </div>
      )}
      {current && (
        <div className="space-y-3 rounded-lg border border-border bg-elevated p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitLogo size={15} />
              <span className="text-sm font-medium">GitHub Issues</span>
              {issueSync?.lastSyncedAt && (
                <span className="text-xs text-fg-subtle">Synced {timeAgo(issueSync.lastSyncedAt)}</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {admin && (
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-fg-muted">
                  <input
                    type="checkbox"
                    className="accent-[var(--brainiac-accent)]"
                    checked={syncEnabled}
                    disabled={busy}
                    onChange={(e) => void updateIssueSync({ enabled: e.target.checked })}
                  />
                  Live sync
                </label>
              )}
              {syncEnabled && (
                <Button size="sm" variant="ghost" disabled={syncing || busy} onClick={() => void syncNow()}>
                  <RefreshCw size={13} className={cn(syncing && 'animate-spin')} />
                  Sync now
                </Button>
              )}
            </div>
          </div>
          {syncEnabled && statuses.length > 0 && (
            <div className="space-y-2 border-t border-border pt-2.5">
              <p className="text-xs font-medium text-fg-muted">Status mapping</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <Field label="Open issue">
                  <select
                    className={inputCls}
                    disabled={busy || !admin}
                    value={statusMap.openStatusId ?? ''}
                    onChange={(e) => void updateIssueSync({ statusMap: { openStatusId: e.target.value || null } })}
                  >
                    <option value="">Auto (Todo)</option>
                    {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
                <Field label="Closed (completed)">
                  <select
                    className={inputCls}
                    disabled={busy || !admin}
                    value={statusMap.closedStatusId ?? ''}
                    onChange={(e) => void updateIssueSync({ statusMap: { closedStatusId: e.target.value || null } })}
                  >
                    <option value="">Auto (Done)</option>
                    {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
                <Field label="Closed (not planned)">
                  <select
                    className={inputCls}
                    disabled={busy || !admin}
                    value={statusMap.notPlannedStatusId ?? ''}
                    onChange={(e) => void updateIssueSync({ statusMap: { notPlannedStatusId: e.target.value || null } })}
                  >
                    <option value="">Auto (Canceled)</option>
                    {statuses.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                </Field>
              </div>
              <p className="text-xs text-fg-subtle">
                GitHub labels matching a status name (e.g. <code className="font-mono">in-progress</code>, <code className="font-mono">blocked</code>) also map automatically. Moving a synced task to Done or Canceled closes it on GitHub.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

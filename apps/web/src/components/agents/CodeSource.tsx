import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import { toast } from 'sonner';
import { AGENT_KINDS, AGENT_LABEL, projectRepo, type AgentKind, type AgentRepo } from '@yg/domain';
import { agentCall, useAgentRepos } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { Button } from '@/components/ui/Button';
import { Field, inputCls } from '@/components/ui/misc';

interface GithubRepo { url: string; fullName: string; defaultBranch: string }
interface Code { repoUrl: string; defaultBranch: string; agent: AgentKind }
const short = (url: string) => url.replace('https://github.com/', '');

/** A project's agent settings: its repository, folder on this PC, branch to merge into and agent. Saved on change. */
export function CodeSource({ teamId }: { teamId: string }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const current: AgentRepo | null = projectRepo(repos.data, teamId);
  const [folder, setFolder] = useState<string | null>(null);
  const [github, setGithub] = useState<GithubRepo[]>([]);
  const [branches, setBranches] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const workspaceId = ws.workspace.id;
  const repoUrl = current?.repoUrl;

  useEffect(() => {
    setFolder(null);
    setBranches([]);
    if (!repoUrl) return;
    let live = true;
    void desktop?.codeFolder(repoUrl).then((f) => { if (live) setFolder(f); });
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

  const save = (code: Code) => agentCall({ action: 'setProjectCode', workspaceId, teamId, ...code });
  const change = (next: Partial<Code>) => current && act(() => save({ repoUrl: current.repoUrl, defaultBranch: current.defaultBranch, agent: current.agent ?? 'claude', ...next }));
  const act = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const pickFolder = () => act(async () => {
    const picked = await desktop!.pickCodeFolder();
    if (!picked) return;
    const found = await agentCall<{ default: string }>({ action: 'repoBranches', workspaceId, repoUrl: picked.repoUrl });
    const same = current?.repoUrl.toLowerCase() === picked.repoUrl.toLowerCase();
    await save({ repoUrl: picked.repoUrl, defaultBranch: same ? current.defaultBranch : found.default, agent: current?.agent ?? 'claude' });
    setFolder(picked.folder);
  });

  return (
    <div className="space-y-3">
      <Field label="Repository">
        <select className={inputCls} value={repoUrl ?? ''} disabled={busy || !admin}
          onChange={(e) => { const r = github.find((x) => x.url === e.target.value); if (r) void act(() => save({ repoUrl: r.url, defaultBranch: r.defaultBranch, agent: current?.agent ?? 'claude' })); }}>
          {!repoUrl && <option value="">Choose…</option>}
          {repoUrl && !github.some((r) => r.url === repoUrl) && <option value={repoUrl}>{short(repoUrl)}</option>}
          {github.map((r) => <option key={r.url} value={r.url}>{r.fullName}</option>)}
        </select>
      </Field>
      {desktop && (
        <div className="flex items-center gap-2">
          <Button size="sm" type="button" disabled={busy} onClick={() => void pickFolder()}><FolderOpen size={14} />{folder ?? 'Use a local folder'}</Button>
          {folder && repoUrl && (
            <Button size="icon" type="button" variant="ghost" disabled={busy} aria-label="Stop using this folder" title="Stop using this folder"
              onClick={() => void act(async () => { await desktop!.forgetCodeFolder(repoUrl); setFolder(null); })}><X size={14} /></Button>
          )}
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
    </div>
  );
}

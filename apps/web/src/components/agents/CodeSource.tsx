import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { projectRepo, type AgentRepo } from '@yg/domain';
import { agentCall, useAgentRepos } from '@/data/agents';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { Button } from '@/components/ui/Button';
import { inputCls } from '@/components/ui/misc';

interface GithubRepo { url: string; fullName: string; defaultBranch: string }

/** Where a project's code is: a GitHub repository, and optionally the folder holding its checkout on this PC. */
export function CodeSource({ teamId }: { teamId: string }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const current: AgentRepo | null = projectRepo(repos.data, teamId);
  const [folder, setFolder] = useState<string | null>(null);
  const [github, setGithub] = useState<GithubRepo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = ws.can('agents.manage');

  useEffect(() => {
    setFolder(null);
    if (desktop && current) void desktop.codeFolder(current.repoUrl).then(setFolder);
  }, [current?.repoUrl]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!admin) return;
    api.github({ action: 'repos', workspaceId: ws.workspace.id }).then((r) => setGithub(r as GithubRepo[])).catch(() => setGithub([]));
  }, [admin, ws.workspace.id]);

  const choose = async (repoUrl: string, defaultBranch: string) => {
    await agentCall({ action: 'setProjectCode', workspaceId: ws.workspace.id, teamId, repoUrl, defaultBranch });
  };
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    try { await work(); } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  };
  const pickFolder = () => act(async () => {
    const picked = await desktop!.pickCodeFolder();
    if (!picked) return;
    const branches = await agentCall<{ default: string }>({ action: 'repoBranches', workspaceId: ws.workspace.id, repoUrl: picked.repoUrl });
    await choose(picked.repoUrl, branches.default);
    setFolder(picked.folder);
  });

  return (
    <div className="space-y-2 text-sm">
      <p className="text-fg-muted">
        {current ? <>Code: <span className="font-medium text-fg">{current.repoUrl.replace('https://github.com/', '')}</span></> : 'No code chosen yet.'}
        {current && <span className="block text-xs">{folder ? `Folder on this PC: ${folder}` : 'The agent keeps its own clone on this PC.'}</span>}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {admin && !!github?.length && (
          <select aria-label="GitHub repository" className={`${inputCls} w-64`} value="" disabled={busy}
            onChange={(e) => { const r = github.find((x) => x.url === e.target.value); if (r) void act(() => choose(r.url, r.defaultBranch)); }}>
            <option value="">{current ? 'Change repository…' : 'Choose a GitHub repository…'}</option>
            {github.map((r) => <option key={r.url} value={r.url}>{r.fullName}</option>)}
          </select>
        )}
        {desktop && <Button size="sm" type="button" disabled={busy} onClick={() => void pickFolder()}>Choose folder on this PC…</Button>}
        {folder && current && <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => void act(async () => { await desktop!.forgetCodeFolder(current.repoUrl); setFolder(null); })}>Stop using folder</Button>}
      </div>
    </div>
  );
}

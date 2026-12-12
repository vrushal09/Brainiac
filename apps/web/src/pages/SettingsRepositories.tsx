import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ChevronRight, FolderGit2, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { agentRepoInputSchema, PREVIEW_TOKENS, type AgentRepo, type AgentRepoInput } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAgentRepos } from '@/data/agents';
import { desktop, FINISH_IN_BROWSER } from '@/lib/desktop';
import { api, errorMessage } from '@/lib/api';
import { clearGithubInstall, githubInstallTried, goToGithubInstall } from '@/lib/github-install';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls, Spinner } from '@/components/ui/misc';
import { GitLogo } from '@/components/ui/BrandIcons';

interface GithubRepo { fullName: string; url: string; defaultBranch: string; private: boolean }

/**
 * Settings → Integrations: the repositories coding agents work on. Devices map them to checkouts.
 * `github`: link to choose repositories for vBot's GitHub App; null = not set up; undefined = still checking.
 */
export function RepositorySettings({ github }: { github: string | null | undefined }) {
  const ws = useWorkspace();
  const repos = useAgentRepos(ws);
  const [editingRepo, setEditingRepo] = useState<AgentRepo | 'new' | null>(null);
  const [opening, setOpening] = useState(false);
  const [listing, setListing] = useState(false);
  const connected = repos.data.length > 0;
  const byUrl = () => { setListing(false); setEditingRepo('new'); };
  const [params, setParams] = useSearchParams();

  const connect = async () => {
    if (!github) { setEditingRepo('new'); return; }
    setOpening(true);
    try {
      const { url } = await api.integrations({ action: 'githubStart', workspaceId: ws.workspace.id }) as { url: string };
      if (!/^https:\/\//.test(url)) throw new Error('Unexpected sign-in address');
      window.location.assign(url);
      if (desktop) { toast.info(FINISH_IN_BROWSER); setOpening(false); }
    } catch (e) {
      toast.error(errorMessage(e));
      setOpening(false);
    }
  };

  // Back from GitHub sign-in: connect every repository chosen there that isn't connected yet.
  const finishId = params.get('github');
  useEffect(() => {
    if (!finishId || github === undefined || repos.loading) return;
    setParams({}, { replace: true });
    const known = new Set(repos.data.map((r) => r.repoUrl));
    const sync = async () => {
      const pending = toast.loading('Connecting your repositories…');
      let added = 0;
      try {
        const shared = await api.integrations({ action: 'githubRepos', workspaceId: ws.workspace.id, finishId }) as GithubRepo[];
        const fresh = shared.filter((r) => !known.has(r.url));
        // Nothing new to connect: open GitHub's page to choose the account or organization and repositories.
        if (!fresh.length && github && !githubInstallTried()) { goToGithubInstall(github); return; }
        clearGithubInstall();
        for (const r of fresh) {
          const repo = agentRepoInputSchema.parse({ name: r.fullName.slice(-80), repoUrl: r.url, defaultBranch: r.defaultBranch });
          await agentCall({ action: 'createRepo', workspaceId: ws.workspace.id, repo });
          added++;
        }
        if (added) toast.success(`Connected ${added} ${added === 1 ? 'repository' : 'repositories'}`, { id: pending });
        else toast.info(shared.length ? 'Your selected repositories are already connected' : 'No repositories were selected on GitHub', { id: pending });
      } catch (e) {
        toast.error(added ? `Connected ${added}, then stopped: ${errorMessage(e)}` : errorMessage(e), { id: pending });
      }
    };
    void sync();
  }, [finishId, github, repos.loading, repos.data, setParams, ws.workspace.id]);

  // Back from GitHub's chooser: sign in again (instant, already approved) to read what was picked.
  const installed = params.get('githubInstalled');
  const resumed = useRef(false);
  useEffect(() => {
    if (!installed || !github || resumed.current) return;
    resumed.current = true;
    setParams({}, { replace: true });
    void connect();
  });

  const disconnect = async (r: AgentRepo) => {
    if (!confirm(`Disconnect ${r.name}? Devices forget its mapping; briefs that use it must pick another repository.`)) return;
    try { await agentCall({ action: 'deleteRepo', workspaceId: ws.workspace.id, repoId: r.id }); toast.success(`Disconnected ${r.name}`); } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-border bg-elevated px-4 py-3">
        <h2 className="mr-auto font-medium">Git integration</h2>
        {connected ? (
          <Button onClick={() => setListing(true)}>
            <GitLogo />Connected
            <span className="rounded-full bg-success/10 px-1.5 text-xs text-success">{repos.data.length}</span>
            <ChevronRight size={14} aria-hidden />
          </Button>
        ) : (
          <Button disabled={github === undefined || opening || repos.loading} onClick={() => void connect()}>{opening ? <Spinner /> : <GitLogo />}Connect with Git</Button>
        )}
      </div>
      {github && !connected && (
        <button type="button" className="mt-1.5 block text-xs text-fg-subtle underline hover:text-fg" onClick={byUrl}>Not on GitHub? Add a repository by URL</button>
      )}

      <Dialog open={listing && connected} onOpenChange={setListing} title="Connected repositories">
        <div className="space-y-3 p-4">
          <ul aria-label="Repositories" className="max-h-[50vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
            {repos.data.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-3 py-2">
                <FolderGit2 size={16} className="shrink-0 text-fg-subtle" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{r.name}</p>
                  <p className="truncate text-xs text-fg-muted">from {r.defaultBranch}</p>
                </div>
                <Button size="sm" variant="ghost" aria-label={`Disconnect ${r.name}`} onClick={() => void disconnect(r)}><Unplug size={14} />Disconnect</Button>
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button type="button" className="text-xs text-fg-subtle underline hover:text-fg" onClick={byUrl}>Add a repository by URL</button>
            {github && <Button size="sm" disabled={opening} onClick={() => void connect()}>{opening ? <Spinner /> : <GitLogo />}Add from GitHub</Button>}
          </div>
        </div>
      </Dialog>

      {editingRepo && <RepoDialog repo={editingRepo === 'new' ? null : editingRepo} onClose={() => setEditingRepo(null)} />}
    </>
  );
}

function RepoDialog({ repo, onClose }: { repo: AgentRepo | null; onClose: () => void }) {
  const ws = useWorkspace();
  const [form, setForm] = useState<Required<AgentRepoInput>>(() => {
    const base = agentRepoInputSchema.parse({ name: repo?.name ?? 'x', repoUrl: repo?.repoUrl ?? 'https://github.com/x/y' });
    return { ...base, ...(repo ?? {}), name: repo?.name ?? '', repoUrl: repo?.repoUrl ?? '' } as Required<AgentRepoInput>;
  });
  const [busy, setBusy] = useState(false);
  const [keywords, setKeywords] = useState((repo?.keywords ?? []).join(', '));
  const set = <K extends keyof AgentRepoInput>(k: K, v: AgentRepoInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const parsed = agentRepoInputSchema.safeParse(form);
  const problem = parsed.success ? null : parsed.error.issues[0];
  const submit = async () => {
    if (!parsed.success) return;
    setBusy(true);
    try {
      const fields = Object.fromEntries(Object.keys(agentRepoInputSchema.shape).map((k) => [k, parsed.data[k as keyof typeof parsed.data]]));
      if (repo) await agentCall({ action: 'updateRepo', workspaceId: ws.workspace.id, repoId: repo.id, patch: fields });
      else await agentCall({ action: 'createRepo', workspaceId: ws.workspace.id, repo: parsed.data });
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const area = 'field-sizing-content min-h-16 w-full rounded-md border border-border bg-bg p-2 text-sm outline-none focus:border-accent';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={repo ? `Edit ${repo.name}` : 'Add repository'}>
      <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Name"><input required className={inputCls} value={form.name} maxLength={80} onChange={(e) => set('name', e.target.value)} placeholder="LandBnk web" /></Field>
          <Field label="Repository URL"><input required className={inputCls} value={form.repoUrl} onChange={(e) => set('repoUrl', e.target.value.trim())} placeholder="https://github.com/org/repo" /></Field>
          <Field label="Default base branch"><input className={inputCls} value={form.defaultBranch} onChange={(e) => set('defaultBranch', e.target.value.trim())} /></Field>
          <Field label="Branch prefix" hint="Agent branches look like yg/eng-12-short-title."><input className={inputCls} value={form.branchPrefix} onChange={(e) => set('branchPrefix', e.target.value.trim())} /></Field>
          <Field label="Setup command" hint="Optional, e.g. npm install"><input className={inputCls} value={form.setupCommand} maxLength={500} onChange={(e) => set('setupCommand', e.target.value)} /></Field>
          <Field label="Test command" hint="Must pass before the PR is opened"><input className={inputCls} value={form.testCommand} maxLength={500} onChange={(e) => set('testCommand', e.target.value)} /></Field>
        </div>
        <Field label="What is in this repository" hint="Helps pick the right repository for a task, e.g. “Customer web app and sign-in pages”.">
          <input className={inputCls} value={form.description} maxLength={500} onChange={(e) => set('description', e.target.value)} />
        </Field>
        <Field label="Keywords" hint="Words tasks use for it, separated by commas, e.g. checkout, invoices.">
          <input className={inputCls} value={keywords} onChange={(e) => { setKeywords(e.target.value); set('keywords', e.target.value.split(',').map((k) => k.trim()).filter((k) => k.length >= 2).slice(0, 20)); }} />
        </Field>
        <Field label="Preview URL pattern" hint={<>Optional. Tokens: {PREVIEW_TOKENS.map((t) => `{${t}}`).join(', ')} — e.g. https://myapp--pr{'{pr}'}.web.app</>}>
          <input className={inputCls} value={form.previewUrlTemplate} onChange={(e) => set('previewUrlTemplate', e.target.value.trim())} />
        </Field>
        <Field label="Move the issue to this status when the PR is ready" hint="Matched by name. Empty = leave the status alone.">
          <input className={inputCls} value={form.reviewStatusName} maxLength={40} onChange={(e) => set('reviewStatusName', e.target.value)} />
        </Field>
        <Field label="Conventions for agents" hint="Included in every prompt for this repository: stack, commands, code style, what reviewers expect. Markdown.">
          <textarea className={area} value={form.instructions} maxLength={20000} onChange={(e) => set('instructions', e.target.value)} />
        </Field>
        {!ws.singleTeam && (
        <fieldset>
          <legend className="mb-1 text-sm font-medium text-fg-muted">Suggest for projects <span className="font-normal text-fg-subtle">(none = all)</span></legend>
          <div className="grid grid-cols-3 gap-1">
            {ws.teams.map((t) => (
              <label key={t.id} className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="accent-[var(--yg-accent)]" checked={form.teamIds.includes(t.id)}
                  onChange={(e) => set('teamIds', e.target.checked ? [...form.teamIds, t.id] : form.teamIds.filter((x) => x !== t.id))} />{t.name}
              </label>
            ))}
          </div>
        </fieldset>
        )}
        {problem && (form.name || form.repoUrl) && <p className="text-xs text-danger">{problem.path.join('.')}: {problem.message}</p>}
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !parsed.success}>{repo ? 'Save' : 'Add repository'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

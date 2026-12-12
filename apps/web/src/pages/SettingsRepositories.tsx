import { useEffect, useState } from 'react';
import { FolderGit2, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { agentRepoInputSchema, PREVIEW_TOKENS, type AgentRepo, type AgentRepoInput } from '@yg/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall, useAgentRepos } from '@/data/agents';
import { api, errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls, Spinner } from '@/components/ui/misc';
import { GitLogo } from '@/components/ui/BrandIcons';

interface GithubRepo { fullName: string; url: string; defaultBranch: string; private: boolean }
interface GithubStatus { clientId: string | null; login: string | null }
interface DeviceCode { userCode: string; verificationUri: string; interval: number; expiresIn: number }

/** Settings → Integrations: the GitHub sign-in and the repositories coding agents work on. Devices map them to checkouts. */
export function RepositorySettings() {
  const ws = useWorkspace();
  const workspaceId = ws.workspace.id;
  const repos = useAgentRepos(ws);
  const [editingRepo, setEditingRepo] = useState<AgentRepo | 'new' | null>(null);
  const [status, setStatus] = useState<GithubStatus | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [picking, setPicking] = useState(false);

  useEffect(() => {
    api.github({ action: 'status', workspaceId }).then((s) => setStatus(s as GithubStatus)).catch(() => setStatus({ clientId: null, login: null }));
  }, [workspaceId]);

  const signOut = async () => {
    if (!confirm('Disconnect GitHub? Pull requests stop working until you connect again.')) return;
    try {
      await api.github({ action: 'disconnect', workspaceId });
      setStatus((s) => s && { ...s, login: null });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const disconnect = async (r: AgentRepo) => {
    if (!confirm(`Remove ${r.name}? Devices forget its mapping; briefs that use it must pick another repository.`)) return;
    try { await agentCall({ action: 'deleteRepo', workspaceId: ws.workspace.id, repoId: r.id }); toast.success(`Removed ${r.name}`); } catch (e) { toast.error(errorMessage(e)); }
  };

  return (
    <>
      <section aria-labelledby="git-integration" className="mt-4 rounded-lg border border-border bg-elevated">
        <div className="flex flex-wrap items-center gap-3 px-4 py-3">
          <h2 id="git-integration" className="mr-auto font-medium">Git integration</h2>
          {status?.login ? (
            <>
              <span className="text-sm text-fg-muted">Signed in as <b className="font-medium text-fg">{status.login}</b></span>
              <Button size="sm" onClick={() => setPicking(true)}><GitLogo />Add repositories</Button>
              <Button size="sm" variant="ghost" onClick={() => void signOut()}><Unplug size={14} />Disconnect</Button>
            </>
          ) : (
            <Button disabled={!status} onClick={() => setSigningIn(true)}>{status ? <GitLogo /> : <Spinner />}Connect with GitHub</Button>
          )}
        </div>
        {repos.data.length > 0 && (
          <ul aria-label="Repositories" className="divide-y divide-border border-t border-border">
            {repos.data.map((r) => (
              <li key={r.id} className="flex items-center gap-3 px-4 py-2">
                <FolderGit2 size={16} className="shrink-0 text-fg-subtle" />
                <button type="button" className="min-w-0 flex-1 text-left" title="Edit" onClick={() => setEditingRepo(r)}>
                  <p className="truncate text-sm font-medium">{r.name}</p>
                  <p className="truncate text-xs text-fg-muted">from {r.defaultBranch}</p>
                </button>
                <Button size="sm" variant="ghost" aria-label={`Remove ${r.name}`} onClick={() => void disconnect(r)}><Unplug size={14} />Remove</Button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <button type="button" className="mt-1.5 block text-xs text-fg-subtle underline hover:text-fg" onClick={() => setEditingRepo('new')}>Add a repository by URL</button>

      {signingIn && status && (
        <GithubSignIn clientId={status.clientId} onClose={() => setSigningIn(false)}
          onDone={(clientId, login) => { setStatus({ clientId, login }); setSigningIn(false); setPicking(true); }} />
      )}
      {picking && <RepoPicker known={repos.data.map((r) => r.repoUrl)} onClose={() => setPicking(false)} />}
      {editingRepo && <RepoDialog repo={editingRepo === 'new' ? null : editingRepo} onClose={() => setEditingRepo(null)} />}
    </>
  );
}

/** GitHub's device sign-in: show a code, wait until it is approved on github.com. */
function GithubSignIn({ clientId: saved, onClose, onDone }: { clientId: string | null; onClose: () => void; onDone: (clientId: string, login: string) => void }) {
  const workspaceId = useWorkspace().workspace.id;
  const [clientId, setClientId] = useState(saved ?? '');
  const [code, setCode] = useState<DeviceCode | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code) return;
    let stopped = false;
    let seconds = code.interval;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const r = await api.github({ action: 'poll', workspaceId }) as { login: string | null; slowDown: boolean };
        if (stopped) return;
        if (r.login) { toast.success(`Connected to GitHub as ${r.login}`); onDone(clientId.trim(), r.login); return; }
        if (r.slowDown) seconds += 5;
        timer = setTimeout(() => void poll(), seconds * 1000);
      } catch (e) {
        if (stopped) return;
        toast.error(errorMessage(e));
        setCode(null);
      }
    };
    timer = setTimeout(() => void poll(), seconds * 1000);
    return () => { stopped = true; clearTimeout(timer); };
    // Restarts only for a new code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const start = async () => {
    setBusy(true);
    try {
      const next = await api.github({ action: 'start', workspaceId, clientId: clientId.trim() }) as DeviceCode;
      setCode(next);
      window.open(next.verificationUri, '_blank', 'noopener');
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Connect with GitHub">
      {code ? (
        <div className="space-y-3 p-4 text-sm">
          <p>Enter this code on GitHub:</p>
          <p className="select-all text-center font-mono text-2xl font-semibold tracking-widest">{code.userCode}</p>
          <p className="text-center"><a className="underline" href={code.verificationUri} target="_blank" rel="noopener noreferrer">{code.verificationUri}</a></p>
          <p className="flex items-center gap-2 text-fg-muted"><Spinner />Waiting for you to approve it…</p>
        </div>
      ) : (
        <form className="space-y-3 p-4" onSubmit={(e) => { e.preventDefault(); void start(); }}>
          {!saved && (
            <ol className="list-decimal space-y-1 pl-5 text-sm text-fg-muted">
              <li><a className="underline" href="https://github.com/settings/applications/new" target="_blank" rel="noopener noreferrer">Register an OAuth app</a> on GitHub, once. Any homepage and callback URL will do, e.g. http://localhost:47100.</li>
              <li>Tick <b>Enable Device Flow</b>.</li>
              <li>Paste its <b>Client ID</b> here. No client secret is needed.</li>
            </ol>
          )}
          <Field label="Client ID"><input required className={inputCls} value={clientId} onChange={(e) => setClientId(e.target.value)} /></Field>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={busy || !clientId.trim()}>{busy ? <Spinner /> : <GitLogo />}Sign in</Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

function RepoPicker({ known, onClose }: { known: string[]; onClose: () => void }) {
  const workspaceId = useWorkspace().workspace.id;
  const [list, setList] = useState<GithubRepo[] | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.github({ action: 'repos', workspaceId }).then((r) => setList(r as GithubRepo[])).catch((e: unknown) => { toast.error(errorMessage(e)); setList([]); });
  }, [workspaceId]);

  const shown = (list ?? []).filter((r) => !known.includes(r.url) && r.fullName.toLowerCase().includes(filter.toLowerCase()));
  const add = async () => {
    setBusy(true);
    let added = 0;
    try {
      for (const r of (list ?? []).filter((x) => chosen.includes(x.url) && !known.includes(x.url))) {
        const repo = agentRepoInputSchema.parse({ name: r.fullName.slice(-80), repoUrl: r.url, defaultBranch: r.defaultBranch });
        await agentCall({ action: 'createRepo', workspaceId, repo });
        added++;
      }
      toast.success(`Added ${added} ${added === 1 ? 'repository' : 'repositories'}`);
      onClose();
    } catch (e) {
      toast.error(added ? `Added ${added}, then stopped: ${errorMessage(e)}` : errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Add repositories">
      <div className="space-y-3 p-4">
        <input className={inputCls} placeholder="Search" aria-label="Search repositories" value={filter} onChange={(e) => setFilter(e.target.value)} />
        {!list ? <Spinner /> : shown.length === 0 ? <p className="text-sm text-fg-muted">No other repositories found.</p> : (
          <ul className="max-h-[45vh] divide-y divide-border overflow-y-auto rounded-md border border-border">
            {shown.map((r) => (
              <li key={r.url}>
                <label className="flex items-center gap-3 px-3 py-2 text-sm">
                  <input type="checkbox" className="accent-[var(--yg-accent)]" checked={chosen.includes(r.url)}
                    onChange={(e) => setChosen((c) => e.target.checked ? [...c, r.url] : c.filter((u) => u !== r.url))} />
                  <span className="min-w-0 flex-1 truncate">{r.fullName}</span>
                  {r.private && <span className="text-xs text-fg-subtle">private</span>}
                </label>
              </li>
            ))}
          </ul>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" disabled={busy || !chosen.length} onClick={() => void add()}>Add {chosen.length || ''}</Button>
        </div>
      </div>
    </Dialog>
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

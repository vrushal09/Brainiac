import { useCallback, useEffect, useState } from 'react';
import { Unplug } from 'lucide-react';
import { toast } from 'sonner';
import { forgetRepoAccess } from '@/data/repo-access';
import { useWorkspace } from '@/data/workspace';
import { api, errorMessage } from '@/lib/api';
import { githubAccessToken, googleSignIn } from '@/lib/local';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Spinner } from '@/components/ui/misc';
import { GitLogo } from '@/components/ui/BrandIcons';

/** Your own GitHub sign-in on this PC. Workspaces share their repositories, never this sign-in. */
export function GitHubAccount() {
  const workspaceId = useWorkspace().workspace.id;
  /** undefined = still checking. */
  const [login, setLogin] = useState<string | null | undefined>(undefined);
  const [connecting, setConnecting] = useState(false);
  const [signIn, setSignIn] = useState<{ code: string; url: string } | null>(null);

  const status = useCallback(() => api.github({ action: 'status', workspaceId }).then((s) => (s as { login: string | null }).login), [workspaceId]);
  useEffect(() => { status().then(setLogin, () => setLogin(null)); }, [status]);

  const done = useCallback((name: string) => {
    setSignIn(null);
    setLogin(name);
    forgetRepoAccess();
    toast.success(`Connected to GitHub as ${name}`);
  }, []);

  // While the sign-in is open in the browser.
  useEffect(() => {
    if (!signIn) return;
    const timer = setInterval(() => void status().then((name) => { if (name) done(name); }).catch(() => undefined), 3000);
    return () => clearInterval(timer);
  }, [signIn, status, done]);

  const connect = async () => {
    setConnecting(true);
    try {
      type Result = { login: string } | { login: null; code: string; url: string };
      // The GitHub CLI's sign-in on this PC first. Without the CLI, GitHub is approved on the sign-in page instead.
      const r = await (api.github({ action: 'connect', workspaceId }) as Promise<Result>).catch(async (e: unknown) => {
        if (!googleSignIn) throw e;
        return await api.github({ action: 'connect', workspaceId, token: await githubAccessToken() }) as Result;
      });
      if (r.login !== null) { done(r.login); return; }
      // Signed out: GitHub asks for this code in the browser.
      void navigator.clipboard.writeText(r.code).catch(() => undefined);
      window.open(r.url, '_blank', 'noopener');
      setSignIn(r);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setConnecting(false);
    }
  };

  const disconnect = async () => {
    if (!confirm('Disconnect GitHub? Pull requests stop working until you connect again.')) return;
    try {
      await api.github({ action: 'disconnect', workspaceId });
      setLogin(null);
      forgetRepoAccess();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  return (
    <section data-tour="github" aria-labelledby="git-integration" className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-elevated px-4 py-3">
      <h2 id="git-integration" className="mr-auto font-medium">GitHub</h2>
      {login ? (
        <>
          <span className="text-sm text-fg-muted">Signed in as <b className="font-medium text-fg">{login}</b></span>
          <Button size="sm" variant="ghost" onClick={() => void disconnect()}><Unplug size={14} />Disconnect</Button>
        </>
      ) : (
        <Button disabled={login === undefined || connecting} onClick={() => void connect()}>{login === undefined || connecting ? <Spinner /> : <GitLogo />}Connect with GitHub</Button>
      )}
      {signIn && (
        <Dialog open onOpenChange={(o) => !o && setSignIn(null)} title="Sign in to GitHub">
          <div className="space-y-3 p-4 text-sm">
            <p>Paste this code on the GitHub page that just opened (it is already copied):</p>
            <p className="select-all text-center font-mono text-2xl font-semibold tracking-widest">{signIn.code}</p>
            <p className="text-center"><a className="underline" href={signIn.url} target="_blank" rel="noopener noreferrer">{signIn.url}</a></p>
            <p className="flex items-center gap-2 text-fg-muted"><Spinner />Waiting for you to approve it…</p>
          </div>
        </Dialog>
      )}
    </section>
  );
}

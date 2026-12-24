import { useEffect, useState } from 'react';
import { GitMerge, GitPullRequest, RefreshCw, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { MERGE_METHOD_LABEL, MERGE_METHODS, mergeBlocker, type AgentRun, type Issue, type MergeMethod, type RunPullRequest } from '@brainiac/domain';
import { useWorkspace } from '@/data/workspace';
import { agentCall } from '@/data/agents';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Field, inputCls, Spinner } from '@/components/ui/misc';

const CHECKS: Record<RunPullRequest['checks'], string> = { none: 'No checks', pending: 'Checks running', passing: 'Checks passed', failing: 'Checks failed' };
const REFRESH_MS = 30_000;

/** A finished run's branch: raise the pull request into a chosen branch, then merge it. */
export function PullRequestPanel({ issue, run }: { issue: Issue; run: AgentRun }) {
  const ws = useWorkspace();
  const [raising, setRaising] = useState(false);
  const [method, setMethod] = useState<MergeMethod>('squash');
  const [busy, setBusy] = useState<null | 'refresh' | 'merge' | 'fix'>(null);
  const pr = run.pr ?? null;
  const mine = ws.can('agents.merge') && (run.runAsUserId === ws.me.userId || ws.can('members.manage'));
  const workspaceId = ws.workspace.id;

  const refreshCall = () => agentCall({ action: 'refreshPr', workspaceId, runId: run.id });
  const refresh = async () => {
    setBusy('refresh');
    try {
      await refreshCall();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  // Follow it while the issue is open: on arrival, then while GitHub may still change its mind.
  const following = pr ? pr.state === 'open' : !!run.prUrl;
  useEffect(() => {
    if (!following) return;
    const poll = () => { if (!document.hidden) agentCall({ action: 'refreshPr', workspaceId, runId: run.id }).catch(() => undefined); };
    poll();
    const timer = setInterval(poll, REFRESH_MS);
    return () => clearInterval(timer);
  }, [following, workspaceId, run.id]);

  const act = async (kind: 'merge' | 'fix', call: () => Promise<unknown>, done: string) => {
    setBusy(kind);
    try {
      await call();
      toast.success(done);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const merge = () => {
    if (!pr || !confirm(`Merge pull request #${pr.number} into ${pr.base}?`)) return;
    void act('merge', () => agentCall({ action: 'mergePr', workspaceId, runId: run.id, method, headSha: pr.headSha }), `Merged into ${pr.base}`);
  };
  const blocker = pr ? mergeBlocker(pr) : null;
  const broken = pr?.state === 'open' && (pr.checks === 'failing' || pr.mergeableState === 'dirty');

  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2 text-sm" role="group" aria-label="Pull request">
      {!pr ? (
        <>
          <GitPullRequest size={15} className="text-fg-muted" aria-hidden />
          <span className="mr-auto min-w-0 truncate">Work is ready on <code className="font-mono text-xs">{run.branch}</code></span>
          {mine ? <Button size="sm" variant="primary" onClick={() => setRaising(true)}><GitPullRequest size={13} />Raise PR</Button>
            : <span className="text-xs text-fg-muted">{ws.memberById.get(run.runAsUserId)?.displayName ?? 'The developer'} or an admin can raise the pull request</span>}
        </>
      ) : (
        <>
          <GitPullRequest size={15} className={pr.state === 'merged' ? 'text-accent-text' : 'text-fg-muted'} aria-hidden />
          <span className="mr-auto min-w-0">
            <a href={pr.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">#{pr.number}</a>
            <span className="text-fg-muted"> into </span><code className="font-mono text-xs">{pr.base}</code>
            <span className={cn('ml-2 text-xs', pr.state === 'merged' ? 'text-success' : pr.checks === 'failing' ? 'text-danger' : 'text-fg-muted')}>
              {pr.state === 'merged' ? 'Merged' : pr.state === 'closed' ? 'Closed' : pr.settling ? 'Waiting for checks' : CHECKS[pr.checks]}
            </span>
          </span>
          {pr.state === 'open' && (
            <>
              <Button size="icon" variant="ghost" aria-label="Refresh pull request" disabled={busy !== null} onClick={() => void refresh()}>
                {busy === 'refresh' ? <Spinner /> : <RefreshCw size={13} />}
              </Button>
              {broken && ws.can('agents.run') && (
                <Button size="sm" disabled={busy !== null} onClick={() => void act('fix', () => agentCall({ action: 'followUpRun', workspaceId, runId: run.id, kind: 'fix' }), 'Sent to the agent')}>
                  <Wrench size={13} />Fix with agent
                </Button>
              )}
              {mine && (
                <>
                  <select aria-label="Merge method" className={cn(inputCls, 'h-7 w-44 text-xs')} value={method} onChange={(e) => setMethod(e.target.value as MergeMethod)}>
                    {MERGE_METHODS.map((m) => <option key={m} value={m}>{MERGE_METHOD_LABEL[m]}</option>)}
                  </select>
                  <Button size="sm" variant="primary" disabled={!!blocker || busy !== null} onClick={merge}>
                    {busy === 'merge' ? <Spinner /> : <GitMerge size={13} />}Merge
                  </Button>
                </>
              )}
              {blocker && <p className="w-full text-right text-xs text-fg-muted">{blocker}</p>}
            </>
          )}
        </>
      )}
      {raising && <RaiseDialog issue={issue} run={run} onClose={() => setRaising(false)} />}
    </div>
  );
}

function RaiseDialog({ issue, run, onClose }: { issue: Issue; run: AgentRun; onClose: () => void }) {
  const ws = useWorkspace();
  const workspaceId = ws.workspace.id;
  const [branches, setBranches] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [base, setBase] = useState(run.baseBranch);
  const [extra, setExtra] = useState<{ base: string; extra: number; commits: string[] } | null>(null);
  const [title, setTitle] = useState(`${issue.identifier}: ${issue.title}`.slice(0, 200));
  const [body, setBody] = useState(run.summary ?? '');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    agentCall<{ branches: string[] }>({ action: 'listBranches', workspaceId, runId: run.id })
      .then((r) => setBranches(r.branches))
      .catch((e: unknown) => setError(errorMessage(e)));
  }, [workspaceId, run.id]);

  // Another base may not contain what the agent started from: say what would come along.
  useEffect(() => {
    let live = true;
    if (base === run.baseBranch) return;
    agentCall<{ extra: number; commits: string[] }>({ action: 'compareBranch', workspaceId, runId: run.id, base })
      .then((r) => { if (live) setExtra({ base, ...r }); })
      .catch((e: unknown) => { if (live) setError(errorMessage(e)); });
    return () => { live = false; };
  }, [base, workspaceId, run.id, run.baseBranch]);

  const comparing = base !== run.baseBranch && extra?.base !== base;
  const carried = extra && extra.base === base && base !== run.baseBranch ? extra : null;

  const submit = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(done);
      onClose();
    } catch (e) {
      toast.error(errorMessage(e));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title="Raise pull request">
      <form className="space-y-3 p-4" onSubmit={(e) => {
        e.preventDefault();
        void submit(() => agentCall({ action: 'raisePr', workspaceId, runId: run.id, base, title: title.trim(), body }), `Pull request opened into ${base}`);
      }}>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <Field label="Merge into" hint={`The agent started from ${run.baseBranch}.`}>
          <select className={inputCls} value={base} disabled={!branches} onChange={(e) => setBase(e.target.value)}>
            {(branches ?? [run.baseBranch]).map((b) => <option key={b} value={b}>{b}</option>)}
          </select>
        </Field>
        {!!carried?.extra && (
          <div role="status" className="rounded-md border border-warning/50 p-3 text-sm">
            <p className="font-medium text-warning">This would also bring {carried.extra} commit{carried.extra > 1 ? 's' : ''} from {run.baseBranch} into {base}.</p>
            <ul className="mt-1 list-disc pl-4 text-xs text-fg-muted">{carried.commits.map((c, i) => <li key={i}>{c}</li>)}</ul>
            <Button size="sm" className="mt-2" disabled={busy}
              onClick={() => void submit(() => agentCall({ action: 'followUpRun', workspaceId, runId: run.id, kind: 'rebase', base }), 'The agent is moving the work')}>
              Redo on {base} instead
            </Button>
          </div>
        )}
        <Field label="Title"><input required className={inputCls} value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label="Description">
          <textarea className="min-h-28 w-full rounded-md border border-border bg-bg p-2 text-sm outline-none focus:border-accent" value={body} maxLength={20000} onChange={(e) => setBody(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2 border-t border-border pt-3">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={busy || !branches || comparing || !title.trim()}>{busy ? 'Working…' : 'Raise PR'}</Button>
        </div>
      </form>
    </Dialog>
  );
}

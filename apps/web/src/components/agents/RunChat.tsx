import { useEffect, useRef, useState } from 'react';
import { collection, limit, orderBy, query } from '@yg/localdb/client';
import { Link } from 'react-router';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUp } from 'lucide-react';
import { toast } from 'sonner';
import { isActiveRunStatus, type AgentRun, type Issue, type RunMessage } from '@yg/domain';
import { useLiveQuery } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { agentCall } from '@/data/agents';
import { db } from '@/lib/local';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { RunStatusBadge } from './AgentBits';
import { PullRequestPanel } from './PullRequestPanel';

/** The newest messages of a run, oldest first. */
function useRunMessages(runId: string) {
  const ws = useWorkspace();
  const result = useLiveQuery<RunMessage>(
    query(collection(db, `workspaces/${ws.workspace.id}/agentRuns/${runId}/messages`), orderBy('at', 'desc'), limit(200)),
    (id, d) => ({ ...(d as unknown as RunMessage), id }), [ws.workspace.id, runId],
  );
  return { ...result, data: [...result.data].reverse() };
}

/** Why a reply can't be sent right now, or null. */
function replyBlocker(run: AgentRun, mayReply: boolean, owner: string): string | null {
  if (!mayReply) return `Only ${owner} or an admin can reply to this agent`;
  if (run.status === 'queued' || run.status === 'starting') return 'The agent has not started yet';
  if (run.status === 'failed' || run.status === 'canceled') return 'This run has ended. Start the agent again from the issue';
  if (run.pr && run.pr.state !== 'open') return 'The pull request is closed';
  if (!run.chat) return 'This run has no live chat (Codex, Paradev or a custom command)';
  return null;
}

/** One agent run as a conversation: what it says and does, and replies to it. */
export function RunChat({ run, issue }: { run: AgentRun; issue: Issue | undefined }) {
  const ws = useWorkspace();
  const { base } = useProjectScope();
  const messages = useRunMessages(run.id);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  const owner = ws.memberById.get(run.runAsUserId)?.displayName ?? 'the developer';
  const mayReply = ws.can('agents.run') && (run.runAsUserId === ws.me.userId || ws.can('members.manage'));
  const blocker = replyBlocker(run, mayReply, owner);
  const last = messages.data.at(-1)?.id;
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [last]);

  const call = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      return true;
    } catch (e) {
      toast.error(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    const value = text.trim();
    if (!value || busy || blocker) return;
    if (await call(() => agentCall({ action: 'sendMessage', workspaceId: ws.workspace.id, runId: run.id, text: value }))) setText('');
  };

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Agent chat for ${run.identifier}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm">
        <Link to={`${base}/issue/${run.identifier}`} className="min-w-0 flex-1 truncate font-medium hover:underline">
          <span className="font-mono text-xs text-fg-muted">{run.identifier}</span> {run.issueTitle}
        </Link>
        <span className="text-xs text-fg-muted">{run.repoName} · {owner}</span>
        {run.waiting ? <span className="rounded bg-warning/15 px-1.5 text-xs font-medium text-warning">Needs your answer</span> : <RunStatusBadge status={run.status} />}
        {isActiveRunStatus(run.status) && ws.can('agents.run') && (
          <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => confirm(`Stop the agent on ${run.identifier}?`) && void call(() => agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id }))}>
            Stop
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 py-3" role="log" aria-live="polite">
        {!messages.loading && !messages.data.length && (
          <p className="text-sm text-fg-muted">
            {run.status === 'queued' ? `Waiting for ${owner}’s PC to pick this up.` : run.summary ?? 'Nothing from the agent yet.'}
          </p>
        )}
        {messages.data.map((m) => m.role === 'activity' ? (
          <p key={m.id} className="truncate font-mono text-xs text-fg-subtle" title={m.text}>{m.text}</p>
        ) : (
          <div key={m.id} className={cn('max-w-[85%] rounded-lg px-3 py-2 text-sm break-words', m.role === 'user' ? 'ml-auto bg-active whitespace-pre-wrap' : 'prose-yg border border-border bg-elevated')}>
            {m.role === 'user' ? m.text : <Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{m.text}</Markdown>}
            {m.pending && <span className="mt-1 block text-xs text-fg-subtle">Waiting for the PC…</span>}
          </div>
        ))}
        <div ref={end} />
      </div>

      {issue && run.status === 'review' && <PullRequestPanel key={run.id} issue={issue} run={run} />}
      <form className="border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="flex items-end gap-2 rounded-lg border border-border bg-bg p-2 focus-within:border-accent">
          <textarea
            aria-label="Reply to the agent" rows={2} maxLength={8000} value={text} disabled={!!blocker}
            placeholder={blocker ?? (run.waiting ? 'Answer the agent…' : 'Message the agent…')}
            className="min-h-10 flex-1 resize-none bg-transparent text-sm outline-none placeholder:text-fg-subtle"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          />
          <Button type="submit" size="icon" variant="primary" aria-label="Send" disabled={!!blocker || busy || !text.trim()}><ArrowUp size={14} /></Button>
        </div>
      </form>
    </section>
  );
}

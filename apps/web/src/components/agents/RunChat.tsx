import { useEffect, useRef, useState } from 'react';
import { collection, limit, orderBy, query } from '@yg/localdb/client';
import { Link } from 'react-router';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUp, Bot, ChevronRight, ExternalLink, FilePen, FileText, GitBranch, Play, Search, Square, SquareTerminal, TriangleAlert, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { isActiveRunStatus, PREVIEW_REQUEST, type AgentRun, type Issue, type RunMessage } from '@yg/domain';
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
  if (!mayReply) return `Only ${owner} or an admin can reply`;
  if (run.status === 'queued' || run.status === 'starting') return 'Starting…';
  if (run.status === 'canceled' || (run.status === 'failed' && !run.chat)) return 'This run has ended';
  if (run.pr && run.pr.state !== 'open') return 'Pull request closed';
  if (!run.chat) return 'No live chat for this agent';
  return null;
}

const TOOL_ICONS = { Read: FileText, Edit: FilePen, Write: FilePen, Grep: Search, Glob: Search, Bash: SquareTerminal };
const PREVIEW_READY = /^Preview ready: (http:\/\/(?:localhost|127\.0\.0\.1):\d+\S*)$/;
const PREVIEW_FAILED = /^(The preview did not start|The agent did not say how|Something is already running)/;

/** Consecutive tool calls fold into one block; everything else stands alone. */
function blocks(messages: RunMessage[]) {
  const out: (RunMessage | RunMessage[])[] = [];
  for (const m of messages) {
    const last = out.at(-1);
    if (m.role !== 'activity' || PREVIEW_READY.test(m.text) || PREVIEW_FAILED.test(m.text)) out.push(m);
    else if (Array.isArray(last)) last.push(m);
    else out.push([m]);
  }
  return out;
}

function Step({ text }: { text: string }) {
  const [tool, ...rest] = text.split(' ');
  const Icon = TOOL_ICONS[tool as keyof typeof TOOL_ICONS] ?? Wrench;
  return (
    <p className="flex items-center gap-2 text-xs text-fg-subtle" title={text}>
      <Icon size={13} className="shrink-0" aria-label={tool} />
      <span className="truncate font-mono">{Icon === Wrench ? text : rest.join(' ')}</span>
    </p>
  );
}

function Steps({ steps, open: startOpen }: { steps: RunMessage[]; open: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? startOpen;
  return (
    <div className="rounded-lg border border-border bg-panel px-3 py-2">
      <button type="button" className="flex w-full items-center gap-2 text-xs text-fg-muted hover:text-fg" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        <ChevronRight size={13} className={cn('shrink-0 transition-transform', shown && 'rotate-90')} />
        {steps.length} {steps.length === 1 ? 'step' : 'steps'}
      </button>
      {shown && <div className="mt-2 space-y-1.5">{steps.map((m) => <Step key={m.id} text={m.text} />)}</div>}
    </div>
  );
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
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [last, run.status]);
  const previewUrl = messages.data.map((m) => PREVIEW_READY.exec(m.text)?.[1]).filter(Boolean).at(-1);
  // A finished task can be previewed even after its pull request is merged.
  const canPreview = mayReply && !!run.chat && run.status === 'review';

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
  const say = (value: string) => call(() => agentCall({ action: 'sendMessage', workspaceId: ws.workspace.id, runId: run.id, text: value }));
  const send = async () => {
    const value = text.trim();
    if (!value || busy || blocker) return;
    if (await say(value)) setText('');
  };

  const list = blocks(messages.data);
  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Agent chat for ${run.identifier}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm">
        <div className="min-w-0 flex-1">
          <Link to={`${base}/issue/${run.identifier}`} className="block truncate font-medium hover:underline">{run.issueTitle}</Link>
          <p className="flex items-center gap-1.5 truncate text-xs text-fg-subtle">
            <span className="font-mono">{run.identifier}</span><GitBranch size={11} className="shrink-0" /><span className="truncate">{run.repoName} · {owner}</span>
          </p>
        </div>
        {run.waiting ? <span className="inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 text-xs font-medium text-warning"><TriangleAlert size={11} />Answer needed</span> : <RunStatusBadge status={run.status} />}
        {previewUrl && (
          <a href={previewUrl} target="_blank" rel="noopener noreferrer" className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border px-2 text-sm hover:bg-hover">
            <ExternalLink size={13} />Open
          </a>
        )}
        {canPreview && <Button size="sm" variant="primary" disabled={busy} onClick={() => void say(PREVIEW_REQUEST)}><Play size={13} />Preview</Button>}
        {isActiveRunStatus(run.status) && ws.can('agents.run') && (
          <Button size="sm" variant="ghost" disabled={busy}
            onClick={() => confirm(`Stop the agent on ${run.identifier}?`) && void call(() => agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id }))}>
            <Square size={12} />Stop
          </Button>
        )}
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="log" aria-live="polite">
        <div className="mx-auto max-w-3xl space-y-3">
          {!messages.loading && !messages.data.length && (
            <p className="flex items-center gap-2 text-sm text-fg-muted">
              <Bot size={15} />{run.status === 'queued' ? `Waiting for ${owner}’s PC` : run.summary ?? 'Nothing yet'}
            </p>
          )}
          {list.map((m, i) => {
            if (Array.isArray(m)) return <Steps key={m[0]!.id} steps={m} open={i === list.length - 1 && run.status === 'running'} />;
            const ready = PREVIEW_READY.exec(m.text)?.[1];
            if (ready) {
              return (
                <a key={m.id} href={ready} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 rounded-lg border border-success/40 px-3 py-2 text-sm hover:bg-hover">
                  <Play size={14} className="text-success" />Preview ready<span className="min-w-0 flex-1 truncate font-mono text-xs text-fg-subtle">{ready}</span><ExternalLink size={13} />
                </a>
              );
            }
            if (m.role === 'activity') {
              return (
                <div key={m.id} className="flex gap-2 rounded-lg border border-warning/40 px-3 py-2 text-sm">
                  <TriangleAlert size={14} className="mt-0.5 shrink-0 text-warning" />
                  <p className="min-w-0 break-words whitespace-pre-wrap">{m.text}</p>
                </div>
              );
            }
            if (m.role === 'user') {
              return (
                <div key={m.id} className="ml-auto w-fit max-w-[85%] rounded-lg bg-accent-soft px-3 py-2 text-sm break-words whitespace-pre-wrap">
                  {m.text === PREVIEW_REQUEST ? <span className="flex items-center gap-1.5"><Play size={13} />Start a preview</span> : m.text}
                  {m.pending && <span className="mt-1 block text-xs text-fg-subtle">Waiting for the PC…</span>}
                </div>
              );
            }
            return (
              <div key={m.id} className="flex gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-text"><Bot size={14} /></span>
                <div className="prose-yg min-w-0 flex-1 text-sm break-words [&>:first-child]:mt-0 [&>:last-child]:mb-0">
                  <Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{m.text}</Markdown>
                </div>
              </div>
            );
          })}
          {run.status === 'failed' && (
            <div className="rounded-lg border border-danger/50 px-3 py-2 text-sm" role="alert">
              <p className="flex items-center gap-2 font-medium text-danger"><TriangleAlert size={14} />The agent could not finish</p>
              {run.error && <p className="mt-1 max-h-48 overflow-y-auto text-xs break-words whitespace-pre-wrap text-fg-muted">{run.error}</p>}
            </div>
          )}
          <div ref={end} />
        </div>
      </div>

      {issue && run.status === 'review' && <PullRequestPanel key={run.id} issue={issue} run={run} />}
      <form className="border-t border-border p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <div className="mx-auto flex max-w-3xl items-end gap-2 rounded-xl border border-border bg-elevated p-2 focus-within:border-accent">
          <textarea
            aria-label="Reply to the agent" rows={1} maxLength={8000} value={text} disabled={!!blocker}
            placeholder={blocker ?? (run.waiting ? 'Answer the agent…' : run.status === 'failed' ? 'Tell the agent what to try…' : 'Message the agent…')}
            className="min-h-8 flex-1 resize-none self-center bg-transparent px-1 text-sm outline-none [field-sizing:content] placeholder:text-fg-subtle"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); } }}
          />
          <Button type="submit" size="icon" variant="primary" aria-label="Send" disabled={!!blocker || busy || !text.trim()}><ArrowUp size={14} /></Button>
        </div>
      </form>
    </section>
  );
}

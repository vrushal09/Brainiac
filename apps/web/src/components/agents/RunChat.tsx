import { BrainiacAgentIcon } from '@/components/ui/BrainiacAgentIcon';
import { useEffect, useRef, useState } from 'react';
import { collection, limit, orderBy, query } from '@brainiac/localdb/client';
import { Link } from 'react-router';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowDown, ChevronRight, ExternalLink, FilePen, FileText, GitBranch, Loader2, Paperclip, Play, Search, SquareTerminal, TriangleAlert, Wrench, X } from 'lucide-react';
import { toast } from 'sonner';
import { isActiveRunStatus, MAX_ATTACHMENT_BYTES, MAX_MESSAGE_ATTACHMENTS, PREVIEW_REQUEST, type AgentRun, type Attachment, type Issue, type ReplyOptions, type RunMessage } from '@brainiac/domain';
import { useLiveQuery } from '@/hooks/useLive';
import { useWorkspace } from '@/data/workspace';
import { useProjectScope } from '@/data/project-scope';
import { agentCall } from '@/data/agents';
import { db, uploadFile } from '@/lib/local';
import { api, errorMessage } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/Button';
import { StatusBadge } from '@/components/ui/Chips';
import { ProjectIcon } from '@/components/ui/ProjectIcon';
import { RunStatusBadge } from './AgentBits';
import { PullRequestPanel } from './PullRequestPanel';
import { RunComposer } from './RunComposer';
import { MessageActions } from '@/components/chat/MessageActions';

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

/** The agent is busy: how long it has been since it last said something. */
function Working({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-fg-muted">
      <Loader2 size={14} className="animate-spin text-accent" />Working…
      <span className="text-xs text-fg-subtle tabular-nums">{seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}</span>
    </p>
  );
}

/** One agent run as a conversation: what it says and does, and replies to it. */
export function RunChat({ run, issue }: { run: AgentRun; issue: Issue | undefined }) {
  const ws = useWorkspace();
  const { base } = useProjectScope();
  const messages = useRunMessages(run.id);
  const [busy, setBusy] = useState(false);
  const [files, setFiles] = useState<{ id: string; name: string }[]>([]);
  const [uploading, setUploading] = useState(0);
  const project = ws.teams.find((t) => t.id === run.teamId);
  // The upload is checked by the server before the file counts as ready.
  const stored = useLiveQuery<Attachment>(
    query(collection(db, `workspaces/${ws.workspace.id}/issues/${run.issueId}/attachments`), limit(50)),
    (id, d) => ({ ...(d as unknown as Attachment), id }), [ws.workspace.id, run.issueId],
  ).data;
  const stateOf = (id: string) => stored.find((a) => a.id === id)?.state ?? 'pending';
  const rejected = (id: string) => stateOf(id) === 'rejected';
  const checking = files.some((f) => stateOf(f.id) === 'pending');
  const end = useRef<HTMLDivElement>(null);
  const owner = ws.memberById.get(run.runAsUserId)?.displayName ?? 'the developer';
  const mayReply = ws.can('agents.run') && (run.runAsUserId === ws.me.userId || ws.can('members.manage'));
  const blocker = replyBlocker(run, mayReply, owner);
  const last = messages.data.at(-1)?.id;
  /** Whether the end is in view: new messages then scroll to it, and reading back is left alone. */
  const [atEnd, setAtEnd] = useState(true);
  const follow = useRef(true);
  useEffect(() => { if (follow.current) end.current?.scrollIntoView({ block: 'end' }); }, [last, run.status]);
  const working = run.status === 'starting' || (run.status === 'running' && !run.waiting);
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
  const say = (value: string, attachmentIds?: string[], options: ReplyOptions = {}) => call(() => agentCall({ action: 'sendMessage', workspaceId: ws.workspace.id, runId: run.id, text: value, ...options, ...(attachmentIds?.length ? { attachmentIds } : {}) }));
  const send = async (value: string, options: ReplyOptions) => {
    follow.current = true;
    const sent = await say(value, files.filter((f) => !rejected(f.id)).map((f) => f.id), options);
    if (sent) setFiles([]);
    return sent;
  };
  const stop = isActiveRunStatus(run.status) && ws.can('agents.run')
    ? () => { if (confirm(`Stop Brainiac on ${run.identifier}?`)) void call(() => agentCall({ action: 'cancelRun', workspaceId: ws.workspace.id, runId: run.id })); }
    : null;
  const attach = async (picked: File[]) => {
    for (const file of picked.slice(0, Math.max(0, MAX_MESSAGE_ATTACHMENTS - files.length))) {
      if (file.size === 0 || file.size > MAX_ATTACHMENT_BYTES) { toast.error(`${file.name}: files must be under 25 MB`); continue; }
      setUploading((n) => n + 1);
      try {
        const slot = await api.createAttachmentUpload({ workspaceId: ws.workspace.id, issueId: run.issueId, name: file.name, size: file.size });
        await uploadFile(slot.path, file);
        setFiles((f) => [...f, { id: slot.attachment.id, name: file.name }]);
      } catch (e) {
        toast.error(`${file.name}: ${errorMessage(e)}`);
      } finally {
        setUploading((n) => n - 1);
      }
    }
  };

  const list = blocks(messages.data);
  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={`Agent chat for ${run.identifier}`}>
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-sm">
        {project && <span title={project.name} className="flex shrink-0"><ProjectIcon project={project} size={20} /><span className="sr-only">{project.name}</span></span>}
        <div className="min-w-0 flex-1">
          <Link to={`${base}/issue/${run.identifier}`} className="block truncate font-medium hover:underline">{run.issueTitle}</Link>
          <p className="flex items-center gap-1.5 truncate text-xs text-fg-subtle" title={`${run.repoName} · ${owner}`}>
            <span className="font-mono">{run.identifier}</span><GitBranch size={11} className="shrink-0" /><span className="truncate">{run.repoName}</span>
          </p>
        </div>
        {run.waiting ? <StatusBadge tone="warning" icon={<TriangleAlert size={11} />}>Answer needed</StatusBadge> : <RunStatusBadge status={run.status} />}
        {previewUrl && (
          <a href={previewUrl} target="_blank" rel="noopener noreferrer" aria-label="Open the preview" title="Open the preview" className="inline-flex h-7 w-7 items-center justify-center rounded-md border border-border hover:bg-hover">
            <ExternalLink size={13} />
          </a>
        )}
        {canPreview && <Button size="icon" variant="primary" aria-label="Preview" title="Preview" disabled={busy} onClick={() => void say(PREVIEW_REQUEST)}><Play size={13} /></Button>}
      </header>

      <div className="relative flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4" role="log" aria-live="polite"
        onScroll={(e) => { const el = e.currentTarget; const near = el.scrollHeight - el.scrollTop - el.clientHeight < 60; follow.current = near; setAtEnd(near); }}>
        <div className="mx-auto max-w-3xl space-y-3">
          {!messages.loading && !messages.data.length && (
            <p className="flex items-center gap-2 text-sm text-fg-muted">
              <BrainiacAgentIcon size={15} />{run.status === 'queued' ? `Waiting for ${owner}’s PC` : run.summary ?? 'Nothing yet'}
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
                  {!!m.attachments?.length && (
                    <span className="mt-1.5 flex flex-wrap gap-1">
                      {m.attachments.map((a) => <span key={a.id} className="inline-flex max-w-48 items-center gap-1 rounded bg-bg/50 px-1.5 py-0.5 text-xs"><Paperclip size={11} className="shrink-0" /><span className="truncate">{a.name}</span></span>)}
                    </span>
                  )}
                  {m.pending && <span className="mt-1 block text-xs text-fg-subtle" title="Waiting for the PC"><Loader2 size={11} className="animate-spin" aria-label="Waiting for the PC" /></span>}
                </div>
              );
            }
            return (
              <div key={m.id} className="group flex gap-2.5">
                <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-accent-soft text-accent-text"><BrainiacAgentIcon size={14} /></span>
                <div className="min-w-0 flex-1">
                  <div className="prose-brainiac text-sm break-words [&>:first-child]:mt-0 [&>:last-child]:mb-0">
                    <Markdown remarkPlugins={[remarkGfm]} components={{ img: () => null }}>{m.text}</Markdown>
                  </div>
                  <MessageActions text={m.text} />
                </div>
              </div>
            );
          })}
          {run.status === 'failed' && (
            <div className="rounded-lg border border-danger/50 px-3 py-2 text-sm" role="alert">
              <p className="flex items-center gap-2 font-medium text-danger"><TriangleAlert size={14} />Brainiac could not finish</p>
              {run.error && <p className="mt-1 max-h-48 overflow-y-auto text-xs break-words whitespace-pre-wrap text-fg-muted">{run.error}</p>}
            </div>
          )}
          {working && <Working since={messages.data.at(-1)?.at ?? run.updatedAt} />}
          <div ref={end} />
        </div>
      </div>
      {!atEnd && (
        <button type="button" aria-label="Scroll to the latest" title="Scroll to the latest" onClick={() => end.current?.scrollIntoView({ block: 'end', behavior: 'smooth' })}
          className="absolute bottom-2 left-1/2 flex h-7 w-7 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-elevated shadow-pop"><ArrowDown size={14} /></button>
      )}
      </div>

      {issue && run.status === 'review' && <PullRequestPanel key={run.id} issue={issue} run={run} />}
      <RunComposer
        key={run.id} runId={run.id} claude={run.agent === 'claude'} blocker={blocker}
        placeholder={blocker ?? (run.waiting ? 'Answer Brainiac…' : run.status === 'failed' ? 'Tell Brainiac what to try…' : run.agent === 'claude' ? 'Reply to Claude…  / for commands' : 'Message Brainiac…')}
        history={messages.data.filter((m) => m.role === 'user' && m.text !== PREVIEW_REQUEST).map((m) => m.text)}
        canSend={!blocker && !busy && !checking && !uploading} attachFull={files.length >= MAX_MESSAGE_ATTACHMENTS}
        onAttach={(picked) => void attach(picked)} onSend={send} onStop={stop}
        files={(files.length > 0 || uploading > 0) && (
          <div className="mb-2 flex flex-wrap gap-1.5 px-1">
            {files.map((f) => (
              <span key={f.id} className={cn('inline-flex max-w-56 items-center gap-1 rounded-md border border-border bg-bg py-0.5 pr-0.5 pl-1.5 text-xs', rejected(f.id) && 'border-danger/50 text-danger')} title={rejected(f.id) ? 'File not accepted' : f.name}>
                {stateOf(f.id) === 'pending' ? <Loader2 size={11} className="shrink-0 animate-spin" /> : rejected(f.id) ? <TriangleAlert size={11} className="shrink-0" /> : <Paperclip size={11} className="shrink-0" />}
                <span className="truncate">{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} className="rounded p-0.5 hover:bg-hover" onClick={() => setFiles((all) => all.filter((x) => x.id !== f.id))}><X size={11} /></button>
              </span>
            ))}
            {uploading > 0 && <span className="inline-flex items-center px-1.5 text-fg-subtle"><Loader2 size={12} className="animate-spin" aria-label="Uploading" /></span>}
          </div>
        )}
      />
    </section>
  );
}

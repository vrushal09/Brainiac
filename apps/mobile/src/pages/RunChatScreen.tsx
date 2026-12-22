import { AGENT_LABEL, type AgentRun, type RunMessage } from '@yg/domain';
import { doc, onSnapshot } from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  Bot,
  CheckCheck,
  ChevronRight,
  Clock,
  ExternalLink,
  FilePen,
  FileText,
  GitBranch,
  GitPullRequest,
  Info,
  Loader2,
  Search,
  Send,
  SquareTerminal,
  Wrench,
} from 'lucide-react';
import Markdown from 'react-markdown';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import remarkGfm from 'remark-gfm';
import { toast } from 'sonner';
import {
  MobileAvatar,
  MobileBottomSheet,
  MobileEmpty,
  ProjectBadge,
  RunStatusPill,
} from '@/components/MobilePrimitives';
import { TaskDetailSheet } from '@/components/TaskDetailSheet';
import {
  mobileRunReplyBlocker,
  sendMobileRunReply,
  useMobileIssues,
  useMobileRunEvents,
  useMobileRunMessages,
  useMobileWorkspace,
} from '@/data/firestore-sync';
import { db } from '@/lib/firebase';
import { haptic } from '@/lib/native';
import { cn, formatDateTime, timeAgo } from '@/lib/utils';

const TOOL_ICONS = {
  Read: FileText,
  Edit: FilePen,
  Write: FilePen,
  Grep: Search,
  Glob: Search,
  Bash: SquareTerminal,
};

function groupRunBlocks(messages: RunMessage[]): (RunMessage | RunMessage[])[] {
  const out: (RunMessage | RunMessage[])[] = [];
  for (const m of messages) {
    const last = out[out.length - 1];
    if (m.role !== 'activity') {
      out.push(m);
    } else if (Array.isArray(last)) {
      last.push(m);
    } else {
      out.push([m]);
    }
  }
  return out;
}

function ToolStepsBlock({ steps, defaultOpen }: { steps: RunMessage[]; defaultOpen: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  const shown = open ?? defaultOpen;

  return (
    <div className="rounded-2xl border border-border bg-elevated px-3.5 py-2.5">
      <button
        type="button"
        onClick={() => setOpen(!shown)}
        className="flex w-full items-center gap-2 text-xs font-medium text-fg-muted"
      >
        <ChevronRight
          size={14}
          className={cn('shrink-0 transition-transform', shown && 'rotate-90')}
        />
        <span>
          {steps.length} agent {steps.length === 1 ? 'step' : 'steps'}
        </span>
        <span className="ml-auto truncate max-w-44 font-mono text-[11px] text-fg-subtle">
          {steps[steps.length - 1]?.text}
        </span>
      </button>
      {shown && (
        <div className="mt-2.5 space-y-1.5 border-t border-border pt-2">
          {steps.map((s) => {
            const [tool = '', ...rest] = s.text.split(' ');
            const Icon = TOOL_ICONS[tool as keyof typeof TOOL_ICONS] ?? Wrench;
            return (
              <div key={s.id} className="flex items-center gap-2 text-xs text-fg-subtle">
                <Icon size={13} className="shrink-0 text-fg-muted" />
                <span className="truncate font-mono text-[11.5px]">
                  {Icon === Wrench ? s.text : rest.join(' ')}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function LiveWorkingTimer({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const sec = Math.max(0, Math.round((now - since) / 1000));
  const label = sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;

  return (
    <div className="inline-flex items-center gap-2 rounded-2xl border border-accent/25 bg-accent-soft/50 px-3.5 py-2 text-xs font-medium text-accent-text">
      <Loader2 size={14} className="animate-spin" />
      <span>Agent working on Brainiac PC…</span>
      <span className="font-mono tabular-nums opacity-80">{label}</span>
    </div>
  );
}

export function RunChatScreen() {
  const { runId = '' } = useParams();
  const ws = useMobileWorkspace();
  const navigate = useNavigate();

  const [run, setRun] = useState<AgentRun | null>(null);
  const [loadingRun, setLoadingRun] = useState(true);
  const [infoOpen, setInfoOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);

  const issues = useMobileIssues(ws);
  const messages = useMobileRunMessages(ws.workspace.id, runId);
  const events = useMobileRunEvents(ws.workspace.id, runId);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!runId) return;
    setLoadingRun(true);
    return onSnapshot(
      doc(db, 'workspaces', ws.workspace.id, 'agentRuns', runId),
      (snap) => {
        setRun(snap.exists() ? ({ ...(snap.data() as AgentRun), id: snap.id }) : null);
        setLoadingRun(false);
      },
      () => {
        setRun(null);
        setLoadingRun(false);
      },
    );
  }, [ws.workspace.id, runId]);

  const lastMessageId = messages.data[messages.data.length - 1]?.id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [lastMessageId, run?.status, run?.waiting]);

  const issue = useMemo(
    () => (run ? issues.data.find((i) => i.id === run.issueId) ?? null : null),
    [issues.data, run],
  );

  if (loadingRun) {
    return (
      <div className="flex h-dvh items-center justify-center bg-bg">
        <Loader2 size={24} className="animate-spin text-accent" />
      </div>
    );
  }

  if (!run) {
    return (
      <div className="flex h-dvh flex-col bg-bg pt-safe">
        <header className="flex h-14 items-center gap-2 border-b border-border bg-panel px-3">
          <button
            type="button"
            onClick={() => navigate(`/${ws.workspace.id}/automations`)}
            className="flex h-10 w-10 items-center justify-center rounded-xl"
          >
            <ArrowLeft size={20} />
          </button>
          <span className="font-semibold">Automation not found</span>
        </header>
        <MobileEmpty
          icon={<Bot size={22} />}
          title="Task run unavailable"
          body="This automation run may have been removed or belongs to a private project."
        />
      </div>
    );
  }

  const project = ws.teamById.get(run.teamId);
  const blocker = mobileRunReplyBlocker(ws, run);
  const blocks = groupRunBlocks(messages.data);
  const isWorking = run.status === 'starting' || (run.status === 'running' && !run.waiting);
  const lastAt = messages.data[messages.data.length - 1]?.at ?? run.startedAt ?? run.updatedAt;

  const handleSend = async () => {
    const text = draft.trim();
    if (!text || sending || blocker) return;
    setSending(true);
    try {
      await sendMobileRunReply(ws, run, text);
      void haptic('success');
      setDraft('');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Could not send reply');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-dvh flex-col bg-bg pt-safe pb-safe">
      {/* Sticky Chat Header */}
      <header className="shrink-0 border-b border-border bg-panel px-3 py-2.5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Back"
            onClick={() => navigate(-1)}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl hover:bg-hover active:scale-[0.95]"
          >
            <ArrowLeft size={20} />
          </button>

          <button
            type="button"
            onClick={() => issue && setTaskOpen(true)}
            className="min-w-0 flex-1 text-left"
          >
            <div className="flex items-center gap-1.5">
              {project && <ProjectBadge project={project} size={16} />}
              <span className="font-mono text-xs font-semibold text-fg-subtle">
                {run.identifier}
              </span>
              <span className="truncate text-xs text-fg-muted">
                · {AGENT_LABEL[run.agent] ?? run.agent}
              </span>
            </div>
            <h1 className="truncate text-sm font-bold text-fg">{run.issueTitle}</h1>
          </button>

          <RunStatusPill status={run.status} waiting={run.waiting} />

          <button
            type="button"
            aria-label="Run details"
            onClick={() => setInfoOpen(true)}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border bg-bg-subtle text-fg-muted"
          >
            <Info size={16} />
          </button>
        </div>

        {/* Quick PR / Question Banner */}
        {run.waiting && (
          <div className="mt-2 flex items-center gap-2 rounded-xl bg-warning/15 px-3 py-2 text-xs font-medium text-warning">
            <AlertTriangle size={14} className="shrink-0" />
            <span>The agent paused to ask a question. Reply below to continue on your PC.</span>
          </div>
        )}
        {run.prUrl && !run.waiting && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-xl border border-border bg-bg-subtle px-3 py-1.5 text-xs">
            <span className="flex items-center gap-1.5 truncate text-fg-muted">
              <GitPullRequest size={13} className="shrink-0 text-success" />
              <span className="truncate font-mono">{run.branch}</span>
            </span>
            <a
              href={run.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1 font-semibold text-accent-text"
            >
              View PR <ExternalLink size={11} />
            </a>
          </div>
        )}
      </header>

      {/* Live Conversation Stream */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {!messages.loading && blocks.length === 0 && (
          <div className="rounded-2xl border border-border bg-elevated p-4 space-y-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-fg">
              <Bot size={17} className="text-accent-text" />
              <span>
                {run.status === 'queued'
                  ? 'Queued — waiting for Brainiac PC'
                  : run.status === 'starting'
                    ? 'Launching coding agent on PC…'
                    : 'Connected to Brainiac PC'}
              </span>
            </div>
            {run.summary && (
              <div className="prose-yg text-sm">
                <Markdown remarkPlugins={[remarkGfm]}>{run.summary}</Markdown>
              </div>
            )}
            {run.error && <p className="text-xs font-medium text-danger">{run.error}</p>}
            {!run.summary && !run.error && (
              <p className="text-xs text-fg-muted">
                Live agent messages and tool steps stream here automatically as the agent works on your PC.
              </p>
            )}
          </div>
        )}

        {blocks.map((item, idx) => {
          if (Array.isArray(item)) {
            return (
              <ToolStepsBlock
                key={item[0]!.id}
                steps={item}
                defaultOpen={idx === blocks.length - 1 && run.status === 'running'}
              />
            );
          }

          if (item.role === 'user') {
            const sender = item.authorId ? ws.memberById.get(item.authorId) : ws.me;
            return (
              <div key={item.id} className="flex flex-col items-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-sm bg-accent px-4 py-2.5 text-[15px] leading-relaxed text-accent-fg shadow-2xs selectable">
                  <p className="whitespace-pre-wrap">{item.text}</p>
                </div>
                <div className="mt-1 flex items-center gap-1.5 px-1 text-[11px] text-fg-subtle">
                  <span>{sender?.userId === ws.me.userId ? 'You' : sender?.displayName ?? 'User'}</span>
                  <span>·</span>
                  <span>{timeAgo(item.at)}</span>
                  {item.pending ? (
                    <span className="inline-flex items-center gap-0.5 text-warning font-medium">
                      <Clock size={10} /> Sending to PC…
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-0.5 text-success">
                      <CheckCheck size={11} /> Delivered to PC
                    </span>
                  )}
                </div>
              </div>
            );
          }

          return (
            <div key={item.id} className="flex items-start gap-2.5">
              <MobileAvatar id="yg-agent" name="Brainiac Agent" size={28} className="mt-0.5" />
              <div className="min-w-0 flex-1 rounded-2xl rounded-tl-sm border border-border bg-elevated px-4 py-3 shadow-2xs">
                <div className="prose-yg">
                  <Markdown remarkPlugins={[remarkGfm]}>{item.text}</Markdown>
                </div>
                <p className="mt-1.5 text-[11px] text-fg-subtle">{timeAgo(item.at)}</p>
              </div>
            </div>
          );
        })}

        {isWorking && <LiveWorkingTimer since={lastAt} />}

        {run.status === 'failed' && run.error && (
          <div className="rounded-2xl border border-danger/35 bg-danger/10 p-3.5 text-xs text-danger">
            <p className="font-semibold">Run failed on PC</p>
            <p className="mt-0.5 whitespace-pre-wrap">{run.error}</p>
            {!blocker && (
              <p className="mt-1.5 text-fg-muted">
                Send a message below to have the agent try again on your PC.
              </p>
            )}
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Bottom Keyboard-Aware Composer */}
      <footer className="shrink-0 border-t border-border bg-panel px-3 py-2.5">
        {blocker ? (
          <div className="flex h-10 items-center justify-center rounded-2xl bg-bg-subtle px-4 text-xs font-medium text-fg-subtle">
            {blocker}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSend();
            }}
            className="flex items-end gap-2"
          >
            <textarea
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder={
                run.waiting
                  ? 'Answer the agent to continue…'
                  : run.status === 'failed'
                    ? 'Reply to retry this task on PC…'
                    : 'Message this task on Brainiac PC…'
              }
              className="max-h-32 min-h-11 flex-1 resize-none rounded-2xl border border-border bg-bg-subtle px-4 py-2.5 leading-snug text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
            <button
              type="submit"
              disabled={!draft.trim() || sending}
              aria-label="Send message to task"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-accent text-accent-fg shadow-xs transition active:scale-[0.94] disabled:opacity-40"
            >
              {sending ? <Loader2 size={18} className="animate-spin" /> : <Send size={18} />}
            </button>
          </form>
        )}
      </footer>

      {/* Run Timeline & Metadata Sheet */}
      <MobileBottomSheet open={infoOpen} onOpenChange={setInfoOpen} title="Automation Run Info">
        <div className="space-y-4 px-4 pt-2 pb-6">
          <h2 className="text-lg font-bold">Run Details</h2>
          <div className="space-y-2 rounded-2xl border border-border bg-bg-subtle p-3.5 text-xs">
            <div className="flex justify-between gap-2">
              <span className="text-fg-subtle">Agent</span>
              <span className="font-semibold text-fg">{AGENT_LABEL[run.agent] ?? run.agent}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-fg-subtle">PC / Device</span>
              <span className="font-medium text-fg">{run.deviceName ?? 'Waiting for PC'}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-fg-subtle">Repository</span>
              <span className="font-medium text-fg">{run.repoName}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-fg-subtle">Branch</span>
              <span className="truncate font-mono text-fg">{run.branch}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="text-fg-subtle">Started</span>
              <span className="text-fg">{formatDateTime(run.startedAt ?? run.createdAt)}</span>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {issue && (
              <button
                type="button"
                onClick={() => {
                  setInfoOpen(false);
                  setTaskOpen(true);
                }}
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-elevated text-xs font-semibold text-fg"
              >
                <FileText size={14} /> Read Task Brief
              </button>
            )}
            {run.prUrl && (
              <a
                href={run.prUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent text-xs font-semibold text-accent-fg"
              >
                <GitBranch size={14} /> Open GitHub PR
              </a>
            )}
            {run.previewUrl && (
              <a
                href={run.previewUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl border border-border bg-elevated text-xs font-semibold text-fg"
              >
                <ExternalLink size={14} /> Open Preview
              </a>
            )}
          </div>

          {events.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-xs font-semibold tracking-wider text-fg-subtle uppercase">
                Timeline ({events.length})
              </h3>
              <div className="space-y-2 rounded-2xl border border-border bg-elevated p-3.5">
                {events.map((ev) => (
                  <div key={ev.id} className="flex items-start justify-between gap-3 text-xs">
                    <span className="text-fg">{ev.message}</span>
                    <span className="shrink-0 text-fg-subtle">{timeAgo(ev.at)}</span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      </MobileBottomSheet>

      <TaskDetailSheet issue={taskOpen ? issue : null} activeRun={run} onClose={() => setTaskOpen(false)} />
    </div>
  );
}

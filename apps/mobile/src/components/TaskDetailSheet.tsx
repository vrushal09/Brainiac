import { AGENT_LABEL, type AgentRun, type Issue } from '@yg/domain';
import { Bot, Calendar, ExternalLink, GitPullRequest, MessageSquare } from 'lucide-react';
import Markdown from 'react-markdown';
import { useNavigate } from 'react-router';
import remarkGfm from 'remark-gfm';
import { useMobileIssueComments, useMobileWorkspace } from '@/data/firestore-sync';
import { haptic } from '@/lib/native';
import { formatShortDate, timeAgo } from '@/lib/utils';
import {
  MobileAvatar,
  MobileBottomSheet,
  PriorityPill,
  ProjectBadge,
  RunStatusPill,
  StatusGlyph,
} from './MobilePrimitives';

export function TaskDetailSheet({
  issue,
  activeRun,
  onClose,
}: {
  issue: Issue | null;
  activeRun?: AgentRun | null;
  onClose: () => void;
}) {
  const ws = useMobileWorkspace();
  const navigate = useNavigate();
  const comments = useMobileIssueComments(ws.workspace.id, issue?.id ?? null);

  if (!issue) return null;
  const status = ws.statusById.get(issue.statusId);
  const project = ws.teamById.get(issue.teamId);
  const assignees = (issue.assigneeIds ?? [])
    .map((id) => ws.memberById.get(id))
    .filter((m): m is NonNullable<typeof m> => Boolean(m));

  return (
    <MobileBottomSheet open={Boolean(issue)} onOpenChange={(o) => !o && onClose()} title={issue.title} tall>
      <div className="space-y-5 px-4 pt-2 pb-6">
        {/* Header Metadata */}
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            {project && (
              <span className="inline-flex items-center gap-1.5 rounded-lg bg-hover px-2 py-0.5 text-xs font-medium text-fg-muted">
                <ProjectBadge project={project} size={16} />
                {project.name}
              </span>
            )}
            <span className="font-mono text-xs font-semibold text-fg-subtle">{issue.identifier}</span>
            <span className="ml-auto rounded-full bg-hover px-2 py-0.5 text-[11px] text-fg-subtle">
              Read-only
            </span>
          </div>
          <h2 className="selectable text-xl leading-snug font-bold text-fg">{issue.title}</h2>
        </div>

        {/* Status, Priority, Due Date & Assignees */}
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-bg-subtle p-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-elevated px-2.5 py-1 text-xs font-medium shadow-2xs">
            <StatusGlyph category={issue.statusCategory} color={status?.color} size={14} />
            {status?.name ?? issue.statusCategory}
          </span>
          <PriorityPill priority={issue.priority} />
          {issue.dueDate && (
            <span className="inline-flex items-center gap-1 rounded-full bg-elevated px-2.5 py-1 text-xs text-fg-muted">
              <Calendar size={12} />
              {formatShortDate(issue.dueDate)}
            </span>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            {assignees.length > 0 ? (
              assignees.map((m) => (
                <MobileAvatar key={m.userId} id={m.userId} name={m.displayName} photoURL={m.photoURL} size={24} />
              ))
            ) : (
              <span className="text-xs text-fg-subtle">Unassigned</span>
            )}
          </div>
        </div>

        {/* Connected Agent Automation Card */}
        {activeRun && (
          <div className="rounded-2xl border border-accent/30 bg-elevated p-3.5 shadow-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-accent-text">
                  <Bot size={16} />
                </span>
                <div>
                  <p className="text-sm font-semibold text-fg">
                    {AGENT_LABEL[activeRun.agent] ?? activeRun.agent}
                    {activeRun.deviceName ? ` · ${activeRun.deviceName}` : ''}
                  </p>
                  <p className="font-mono text-[11px] text-fg-subtle">{activeRun.branch}</p>
                </div>
              </div>
              <RunStatusPill status={activeRun.status} waiting={activeRun.waiting} />
            </div>

            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  void haptic('light');
                  onClose();
                  navigate(`/${ws.workspace.id}/automations/run/${activeRun.id}`);
                }}
                className="inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-sm font-semibold text-accent-fg active:scale-[0.98]"
              >
                <MessageSquare size={14} />
                {activeRun.waiting ? 'Answer Agent Question' : 'Open Task Chat'}
              </button>
              {activeRun.prUrl && (
                <a
                  href={activeRun.prUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border bg-bg-subtle px-3 text-xs font-medium text-fg"
                >
                  <GitPullRequest size={13} /> PR <ExternalLink size={11} />
                </a>
              )}
            </div>
          </div>
        )}

        {/* Description */}
        <section>
          <h3 className="mb-1.5 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
            Description
          </h3>
          {issue.description?.trim() ? (
            <div className="prose-yg rounded-2xl border border-border bg-elevated p-3.5">
              <Markdown remarkPlugins={[remarkGfm]}>{issue.description}</Markdown>
            </div>
          ) : (
            <p className="rounded-2xl border border-border bg-elevated p-3.5 text-sm text-fg-subtle">
              No description written.
            </p>
          )}
        </section>

        {/* Comments & Agent Activity */}
        <section>
          <h3 className="mb-2 text-xs font-semibold tracking-wider text-fg-subtle uppercase">
            Comments & Updates ({comments.data.length})
          </h3>
          {comments.data.length === 0 ? (
            <p className="text-sm text-fg-subtle">No comments yet.</p>
          ) : (
            <div className="space-y-2.5">
              {comments.data.map((c) => {
                const member = ws.memberById.get(c.authorId);
                const authorName =
                  c.authorId === 'yg-agent' || c.authorId === 'vbot-agent'
                    ? 'Brainiac Agent'
                    : member?.displayName ?? 'Teammate';
                return (
                  <div key={c.id} className="rounded-2xl border border-border bg-elevated p-3.5">
                    <div className="mb-1.5 flex items-center gap-2">
                      <MobileAvatar
                        id={c.authorId}
                        name={authorName}
                        photoURL={member?.photoURL}
                        size={22}
                      />
                      <span className="text-xs font-semibold text-fg">{authorName}</span>
                      <span className="ml-auto text-[11px] text-fg-subtle">{timeAgo(c.createdAt)}</span>
                    </div>
                    <div className="prose-yg text-sm">
                      <Markdown remarkPlugins={[remarkGfm]}>{c.body}</Markdown>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </MobileBottomSheet>
  );
}

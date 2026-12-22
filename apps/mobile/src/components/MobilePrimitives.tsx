import {
  AGENT_RUN_STATUS_LABEL,
  PRIORITY_LABEL,
  type AgentRunStatus,
  type Priority,
  type StatusCategory,
  type Team,
  STATUS_CATEGORY_COLOR,
} from '@yg/domain';
import { StatusIcon } from '../../../web/src/components/ui/icons';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Clock,
  Flame,
  Hexagon,
  Loader2,
  XCircle,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { Drawer } from 'vaul';
import { avatarColor, cn, initials } from '@/lib/utils';

// ---------------------------------------------------------------------------
// Avatar
// ---------------------------------------------------------------------------

export function MobileAvatar({
  id,
  name,
  photoURL,
  size = 36,
  className,
}: {
  id: string;
  name: string;
  photoURL?: string | null;
  size?: number;
  className?: string;
}) {
  if (id === 'yg-agent' || id === 'vbot-agent' || id === 'yg-automation') {
    return (
      <span
        style={{ width: size, height: size }}
        className={cn(
          'inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent-text',
          className,
        )}
      >
        <Bot size={Math.round(size * 0.54)} />
      </span>
    );
  }

  if (photoURL) {
    return (
      <img
        src={photoURL}
        alt={name}
        referrerPolicy="no-referrer"
        style={{ width: size, height: size }}
        className={cn('shrink-0 rounded-full object-cover ring-1 ring-border', className)}
      />
    );
  }

  return (
    <span
      style={{
        width: size,
        height: size,
        backgroundColor: avatarColor(id || name),
        fontSize: Math.max(10, Math.round(size * 0.38)),
      }}
      className={cn(
        'inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white',
        className,
      )}
    >
      {initials(name)}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Workspace & Project Icons
// ---------------------------------------------------------------------------

export function WorkspaceTile({
  name,
  logoUrl,
  size = 36,
}: {
  name: string;
  logoUrl?: string | null;
  size?: number;
}) {
  const radius = size >= 40 ? 'rounded-2xl' : 'rounded-xl';
  if (logoUrl) {
    return (
      <img
        src={logoUrl}
        alt=""
        style={{ width: size, height: size }}
        className={cn('shrink-0 object-cover ring-1 ring-border', radius)}
      />
    );
  }
  return (
    <span
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${avatarColor(name)}, #fd5f8e)`,
        fontSize: Math.max(12, Math.round(size * 0.4)),
      }}
      className={cn('inline-flex shrink-0 items-center justify-center font-bold text-white shadow-xs', radius)}
    >
      {initials(name)}
    </span>
  );
}

export function ProjectBadge({ project, size = 28 }: { project: Pick<Team, 'name' | 'color' | 'icon'>; size?: number }) {
  const color = project.color || '#fd5f8e';
  if (project.icon && (project.icon.startsWith('data:image/') || project.icon.startsWith('https://'))) {
    return (
      <img
        src={project.icon}
        alt=""
        style={{ width: size, height: size }}
        className="shrink-0 rounded-lg object-cover ring-1 ring-border"
      />
    );
  }
  if (project.icon && project.icon.length <= 4) {
    return (
      <span
        style={{ width: size, height: size, backgroundColor: `${color}20`, fontSize: Math.round(size * 0.55) }}
        className="inline-flex shrink-0 items-center justify-center rounded-lg"
      >
        {project.icon}
      </span>
    );
  }
  return (
    <span
      style={{ width: size, height: size, backgroundColor: `${color}22`, color }}
      className="inline-flex shrink-0 items-center justify-center rounded-lg"
    >
      <Hexagon size={Math.round(size * 0.58)} />
    </span>
  );
}

// ---------------------------------------------------------------------------
// Status & Priority Badges
// ---------------------------------------------------------------------------

/** The PC app's own status icon, so a status looks the same on both. */
export function StatusGlyph({ category, color, size = 15 }: { category: StatusCategory; color?: string; size?: number }) {
  return <StatusIcon category={category} color={color || STATUS_CATEGORY_COLOR[category]} size={size} />;
}

export function PriorityPill({ priority }: { priority: Priority }) {
  if (priority === 0) return null;
  const tone =
    priority === 1
      ? 'bg-danger/12 text-danger'
      : priority === 2
        ? 'bg-warning/15 text-warning'
        : 'bg-hover text-fg-muted';
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', tone)}>
      {priority === 1 && <Flame size={11} />}
      {PRIORITY_LABEL[priority]}
    </span>
  );
}

export function RunStatusPill({
  status,
  waiting,
}: {
  status: AgentRunStatus;
  waiting?: boolean;
}) {
  if (waiting) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-semibold text-warning">
        <AlertTriangle size={12} />
        Needs answer
      </span>
    );
  }
  switch (status) {
    case 'running':
    case 'starting':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-2.5 py-0.5 text-xs font-semibold text-accent-text">
          <Loader2 size={12} className="animate-spin" />
          {AGENT_RUN_STATUS_LABEL[status]}
        </span>
      );
    case 'queued':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-hover px-2.5 py-0.5 text-xs font-medium text-fg-muted">
          <Clock size={12} />
          Queued
        </span>
      );
    case 'review':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-semibold text-success">
          <CheckCircle2 size={12} />
          PR Ready
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-danger/15 px-2.5 py-0.5 text-xs font-semibold text-danger">
          <XCircle size={12} />
          Failed
        </span>
      );
    case 'canceled':
      return (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-hover px-2.5 py-0.5 text-xs font-medium text-fg-subtle">
          Canceled
        </span>
      );
  }
}

// ---------------------------------------------------------------------------
// Vaul Gesture Bottom Sheet
// ---------------------------------------------------------------------------

export function MobileBottomSheet({
  open,
  onOpenChange,
  title,
  children,
  tall = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  tall?: boolean;
}) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-black/55 backdrop-blur-[2px]" />
        <Drawer.Content
          className={cn(
            'fixed inset-x-0 bottom-0 z-50 flex flex-col rounded-t-[22px] bg-panel outline-none',
            tall ? 'h-[88dvh]' : 'max-h-[82dvh]',
          )}
          style={{ boxShadow: 'var(--shadow-sheet)' }}
        >
          <div className="mx-auto mt-2.5 mb-1 h-1.5 w-10 shrink-0 rounded-full bg-border-strong" />
          <Drawer.Title className="sr-only">{title}</Drawer.Title>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-safe-or-3">{children}</div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}

// ---------------------------------------------------------------------------
// Empty State & Skeletons
// ---------------------------------------------------------------------------

export function MobileEmpty({
  icon,
  title,
  body,
  action,
}: {
  icon: ReactNode;
  title: string;
  body?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-hover text-fg-muted">
        {icon}
      </div>
      <h3 className="text-base font-semibold text-fg">{title}</h3>
      {body && <p className="mt-1 max-w-xs text-sm text-fg-muted">{body}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function CardSkeletonList({ count = 4 }: { count?: number }) {
  return (
    <div className="space-y-2.5 p-4">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="animate-pulse rounded-2xl border border-border bg-elevated p-4">
          <div className="mb-2.5 flex items-center gap-2.5">
            <div className="h-7 w-7 rounded-lg bg-hover" />
            <div className="h-4 w-36 rounded-md bg-hover" />
          </div>
          <div className="h-3 w-52 rounded-md bg-hover" />
        </div>
      ))}
    </div>
  );
}

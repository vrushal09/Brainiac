import type { ReactNode } from 'react';
import type { StatusCategory } from '@brainiac/domain';
import { cn } from '@/lib/utils';
import { LabelDot, StatusIcon } from './icons';

/**
 * The one look for status and labels across the app.
 *
 * Status: a fully rounded, softly tinted pill with a glyph; text in the status colour.
 * Label: a quiet outlined tag with a colour dot and neutral text, so the two never read alike.
 * Every status badge (issue, agent run, workflow, webhook, device) is built from `StatusBadge`;
 * every label / field chip from `LabelTag`. Do not hand-roll pills elsewhere.
 */

const text = (color: string) => `color-mix(in srgb, ${color} 80%, var(--brainiac-fg))`;
const tint = (color: string) => `color-mix(in srgb, ${color} 14%, transparent)`;

const BASE = 'inline-flex h-6 max-w-full shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium whitespace-nowrap';

export function StatusPill({ category, color, children, className }: { category: StatusCategory; color: string; children: ReactNode; className?: string }) {
  return (
    <span className={cn(BASE, className)} style={{ background: tint(color), color: text(color) }}>
      <StatusIcon category={category} color={color} size={12} />
      <span className="truncate">{children}</span>
    </span>
  );
}

export type StatusTone = 'success' | 'danger' | 'warning' | 'accent' | 'neutral';

const TONE_COLOR: Record<StatusTone, string> = {
  success: 'var(--brainiac-success)',
  danger: 'var(--brainiac-danger)',
  warning: 'var(--brainiac-warning)',
  accent: 'var(--brainiac-accent-text)',
  neutral: 'var(--brainiac-fg-muted)',
};

/** Same pill as `StatusPill`, for states that are not issue statuses (runs, workflows, webhooks, devices). */
export function StatusBadge({ tone, icon, children, className }: { tone: StatusTone; icon?: ReactNode; children: ReactNode; className?: string }) {
  const color = TONE_COLOR[tone];
  return (
    <span className={cn(BASE, className)} style={{ background: tint(color), color: tone === 'neutral' ? color : text(color) }}>
      {icon}
      <span className="truncate">{children}</span>
    </span>
  );
}

export function LabelTag({ color, children, className }: { color?: string; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 max-w-full shrink-0 items-center gap-1.5 rounded-md border border-border px-1.5 text-xs text-fg-muted whitespace-nowrap', className)}>
      {color && <LabelDot color={color} />}
      <span className="truncate">{children}</span>
    </span>
  );
}

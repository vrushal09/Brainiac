import type { ReactNode } from 'react';
import type { StatusCategory } from '@yg/domain';
import { cn } from '@/lib/utils';
import { LabelDot, StatusIcon } from './icons';

/**
 * Status: a soft tinted pill (status colour at low opacity) with the progress glyph.
 * Labels are deliberately different: no fill, no outline, just a dot and text.
 */
export function StatusPill({ category, color, children, className }: { category: StatusCategory; color: string; children: ReactNode; className?: string }) {
  return (
    <span
      className={cn('inline-flex h-6 max-w-full items-center gap-1.5 rounded-md px-2 text-xs font-medium text-fg', className)}
      style={{ background: `color-mix(in srgb, ${color} 14%, transparent)` }}
    >
      <StatusIcon category={category} color={color} size={12} />
      <span className="truncate">{children}</span>
    </span>
  );
}

export function LabelTag({ color, children, className }: { color: string; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-5 max-w-full items-center gap-1.5 text-xs text-fg-muted', className)}>
      <LabelDot color={color} />
      <span className="truncate">{children}</span>
    </span>
  );
}

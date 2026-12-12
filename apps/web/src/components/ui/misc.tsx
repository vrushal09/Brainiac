import type { ReactNode } from 'react';
import { Tooltip as T } from 'radix-ui';
import { cn } from '@/lib/utils';

export function Tooltip({ content, children, shortcut }: { content: ReactNode; children: ReactNode; shortcut?: string }) {
  return (
    <T.Root delayDuration={400}>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content sideOffset={6} className="z-50 flex animate-in items-center gap-2 rounded-md bg-elevated px-2 py-1 text-sm text-fg shadow-pop">
          {content}
          {shortcut && <span className="kbd">{shortcut}</span>}
        </T.Content>
      </T.Portal>
    </T.Root>
  );
}

export function EmptyState({ icon, title, body, action, className }: { icon?: ReactNode; title: string; body?: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 px-6 py-16 text-center', className)}>
      {icon && <div className="mb-2 flex h-12 w-12 items-center justify-center rounded-full bg-hover text-fg-subtle ring-1 ring-border">{icon}</div>}
      <h3 className="text-lg font-medium">{title}</h3>
      {body && <p className="max-w-sm text-sm text-fg-muted">{body}</p>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <span role="status" aria-label="Loading" className={cn('inline-block h-4 w-4 animate-spin rounded-full border-2 border-border-strong border-t-accent', className)} />;
}

export function ListSkeleton({ rows = 8 }: { rows?: number }) {
  return (
    <div className="px-4 py-2" aria-busy>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="row flex items-center gap-3 border-b border-border/60">
          <div className="skeleton h-3 w-3" />
          <div className="skeleton h-3 w-14" />
          <div className="skeleton h-3" style={{ width: `${30 + ((i * 37) % 40)}%` }} />
        </div>
      ))}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium text-fg-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-fg-subtle">{hint}</span>}
    </label>
  );
}

export const inputCls = 'h-8 w-full rounded-md border border-border bg-bg px-2.5 text-base outline-none transition-colors placeholder:text-fg-subtle focus:border-accent focus:ring-2 focus:ring-accent/20';

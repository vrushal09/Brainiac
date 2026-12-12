import type { ReactNode } from 'react';
import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Dialog({ open, onOpenChange, title, description, children, className, hideTitle }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: ReactNode; className?: string; hideTitle?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="yg-fade fixed inset-0 z-40 bg-black/35 backdrop-blur-[2px]" />
        <D.Content className={cn('fixed left-1/2 top-[10vh] z-50 flex max-h-[80vh] w-[min(640px,calc(100vw-24px))] -translate-x-1/2 animate-in flex-col overflow-y-auto overscroll-contain rounded-xl bg-elevated shadow-pop focus:outline-none', className)}>
          <div className={cn('flex items-center justify-between px-4 pt-3', hideTitle && 'sr-only')}>
            <D.Title className="text-base font-semibold">{title}</D.Title>
            <D.Close className="rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg" aria-label="Close"><X size={16} /></D.Close>
          </div>
          {description ? <D.Description className="px-4 text-sm text-fg-muted">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

import type { ReactNode } from 'react';
import { Dialog as D } from 'radix-ui';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

export function Dialog({ open, onOpenChange, title, description, children, className, hideTitle, centered }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; description?: string; children: ReactNode; className?: string; hideTitle?: boolean;
  /** Sits in the middle of the screen, with the app logo above a centered title. */
  centered?: boolean;
}) {
  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="brainiac-fade fixed inset-0 z-40 bg-black/35 backdrop-blur-[2px]" />
        <D.Content className={cn('fixed inset-x-3 z-50 mx-auto flex max-h-[84dvh] max-w-[640px] animate-in flex-col overflow-y-auto overscroll-contain rounded-xl bg-elevated shadow-pop focus:outline-none', centered ? 'inset-y-0 my-auto h-fit' : 'top-[8dvh]', className)}>
          <div className={cn('flex items-center', centered ? 'flex-col gap-3 px-6 pt-6 text-center' : 'justify-between px-4 pt-3', hideTitle && 'sr-only')}>
            {centered && <img src="/favicon.svg" alt="" className="size-12" />}
            <D.Title className="text-base font-semibold">{title}</D.Title>
            <D.Close className={cn('rounded-md p-1 text-fg-subtle transition-colors hover:bg-hover hover:text-fg', centered && 'absolute right-3 top-3')} aria-label="Close"><X size={16} /></D.Close>
          </div>
          {description ? <D.Description className="px-4 text-sm text-fg-muted">{description}</D.Description> : <D.Description className="sr-only">{title}</D.Description>}
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

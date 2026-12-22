import { useState, type ReactNode } from 'react';
import { Popover } from 'radix-ui';
import { Command } from 'cmdk';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface PickerOption {
  value: string;
  label: string;
  icon?: ReactNode;
  keywords?: string[];
  shortcut?: string;
}

interface Props {
  trigger: ReactNode;
  options: PickerOption[];
  value: string | string[] | null;
  onChange: (value: string) => void;
  multi?: boolean;
  placeholder?: string;
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  align?: 'start' | 'end';
  emptyText?: string;
  /** Extra classes for the list, e.g. a width. */
  className?: string;
}

/** Keyboard-first searchable picker (single or multi). */
export function Picker({ trigger, options, value, onChange, multi, placeholder = 'Search…', open, onOpenChange, align = 'start', emptyText = 'No results', className }: Props) {
  const [internal, setInternal] = useState(false);
  const isOpen = open ?? internal;
  const setOpen = onOpenChange ?? setInternal;
  const selected = new Set(Array.isArray(value) ? value : value ? [value] : []);
  return (
    <Popover.Root open={isOpen} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align={align}
          sideOffset={4}
          className={cn('z-50 w-64 animate-in rounded-lg bg-elevated shadow-pop', className)}
          onClick={(e) => e.stopPropagation()}
        >
          <Command loop>
            <Command.Input autoFocus placeholder={placeholder} className="h-9 w-full border-b border-border bg-transparent px-3 text-base outline-none placeholder:text-fg-subtle" />
            <Command.List className="max-h-72 overflow-y-auto p-1">
              <Command.Empty className="px-3 py-6 text-center text-sm text-fg-subtle">{emptyText}</Command.Empty>
              {options.map((o) => (
                <Command.Item
                  key={o.value}
                  value={`${o.label} ${o.value}`}
                  keywords={o.keywords}
                  onSelect={() => {
                    onChange(o.value);
                    if (!multi) setOpen(false);
                  }}
                  className="flex h-8 cursor-default items-center gap-2 rounded-md px-2 text-base text-fg data-[selected=true]:bg-hover"
                >
                  {o.icon}
                  <span className="flex-1 truncate">{o.label}</span>
                  {o.shortcut && <span className="kbd">{o.shortcut}</span>}
                  <Check size={14} className={cn('text-fg-muted', !selected.has(o.value) && 'invisible')} />
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

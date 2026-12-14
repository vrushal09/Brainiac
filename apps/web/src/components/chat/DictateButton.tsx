import type { RefObject } from 'react';
import { Mic } from 'lucide-react';
import { toast } from 'sonner';
import { desktop } from '@/lib/desktop';
import { errorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';

/** Speak instead of typing: opens Windows voice typing on the box. Desktop app only. */
export function DictateButton({ target, disabled }: { target: RefObject<HTMLTextAreaElement | null>; disabled?: boolean }) {
  if (!desktop?.dictate) return null;
  return (
    <Button type="button" size="icon" variant="ghost" aria-label="Voice input" title="Voice input (Windows voice typing)" disabled={disabled}
      onClick={() => { target.current?.focus(); void desktop!.dictate().catch((e: unknown) => toast.error(errorMessage(e))); }}>
      <Mic size={14} />
    </Button>
  );
}

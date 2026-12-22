import { cn } from '@/lib/utils';

/** The one place the Brainiac logo is drawn. Use this wherever Brainiac (or its agent or automations) is shown. */
export function BrainiacLogo({ size = 20, className }: { size?: number; className?: string }) {
  return <img src="/favicon.svg" alt="" aria-hidden width={size} height={size} style={{ width: size, height: size }} className={cn('shrink-0', className)} />;
}

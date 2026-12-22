import type { SVGProps } from 'react';

/**
 * The Brainiac agent icon: a brain with a spark. Replaces the generic robot.
 * Draws in the current text colour, sized like a lucide icon.
 */
export function BrainiacAgentIcon({ size = 16, className, ...rest }: { size?: number | string } & Omit<SVGProps<SVGSVGElement>, 'width' | 'height'>) {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden className={className} {...rest}>
      <path d="M12 5v14" />
      <path d="M12 5a3 3 0 0 0-5.6-1.2A3.4 3.4 0 0 0 4 8a3.3 3.3 0 0 0 .6 4.6A3.4 3.4 0 0 0 7 18.4 3 3 0 0 0 12 19" />
      <path d="M12 5a3 3 0 0 1 4.2-2.8" />
      <path d="M12 19a3 3 0 0 0 5.2 1.2" />
      <path d="M8 9.5a2 2 0 0 0 2-2M8 14.5a2 2 0 0 1 2 2" />
      <path d="M18.5 7.5l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" />
    </svg>
  );
}

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { BrainiacLogo } from '@/components/ui/BrainiacLogo';
import { Button } from '@/components/ui/Button';
import { cn } from '@/lib/utils';
import { useTour, type TourPlace } from '@/stores/tour';
import { tourSteps } from './steps';

interface Box { top: number; left: number; width: number; height: number }
interface Size { width: number; height: number }
const PAD = 5;
const GAP = 14;
const MARGIN = 16;

/** Beside the spotlight where the card fits (right, left, below, above), otherwise centred; always inside the window. */
export function placeCard(target: Box | null, card: Size, view: Size) {
  const clampTop = (top: number) => Math.max(MARGIN, Math.min(top, view.height - card.height - MARGIN));
  const clampLeft = (left: number) => Math.max(MARGIN, Math.min(left, view.width - card.width - MARGIN));
  const centred = { top: clampTop((view.height - card.height) / 2), left: clampLeft((view.width - card.width) / 2) };
  if (!target) return centred;
  const right = target.left + target.width + GAP;
  const left = target.left - GAP - card.width;
  const below = target.top + target.height + GAP;
  const above = target.top - GAP - card.height;
  const middleTop = clampTop(target.top + target.height / 2 - card.height / 2);
  const middleLeft = clampLeft(target.left + target.width / 2 - card.width / 2);
  if (right + card.width + MARGIN <= view.width) return { top: middleTop, left: right };
  if (left >= MARGIN) return { top: middleTop, left };
  if (below + card.height + MARGIN <= view.height) return { top: below, left: middleLeft };
  if (above >= MARGIN) return { top: above, left: middleLeft };
  return centred;
}

/** The first of these on screen; elements under a hidden parent have no boxes. */
function findTarget(names: string[]) {
  for (const name of names) {
    for (const element of document.querySelectorAll<HTMLElement>(`[data-tour="${name}"]`)) if (element.getClientRects().length) return element;
  }
  return null;
}

/** Walks through the real pages: opens each one, dims it, and spotlights the part the card is about. */
export function Tour({ place }: { place: TourPlace }) {
  const navigate = useNavigate();
  const stop = useTour((s) => s.stop);
  const [steps] = useState(() => tourSteps(place, !!findTarget(['usage'])));
  const [index, setIndex] = useState(0);
  const [spot, setSpot] = useState<Box | null>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const step = steps[index]!;
  const last = index === steps.length - 1;
  const Icon = step.icon;

  const close = (to = place.from) => { stop(); void navigate(to, { replace: true }); };
  const go = (next: number) => {
    if (next < 0) return;
    if (next >= steps.length) { close(); return; }
    setIndex(next);
    const path = steps[next]!.path;
    if (path) void navigate(path, { replace: true });
  };

  const measure = useCallback(() => {
    const rect = findTarget(step.targets)?.getBoundingClientRect();
    // Kept inside the window, so the ring around a whole page stays visible.
    const top = rect ? Math.max(2, rect.top - PAD) : 0;
    const left = rect ? Math.max(2, rect.left - PAD) : 0;
    const box = rect ? { top, left, width: Math.min(window.innerWidth - 2, rect.right + PAD) - left, height: Math.min(window.innerHeight - 2, rect.bottom + PAD) - top } : null;
    setSpot(box);
    if (card.current) setPosition(placeCard(box, { width: card.current.offsetWidth, height: card.current.offsetHeight }, { width: window.innerWidth, height: window.innerHeight }));
  }, [step]);

  // Pages load their data after they open, so measure again whenever the page changes, scrolls or resizes, and once its entry animation is over.
  useLayoutEffect(() => {
    let shown: HTMLElement | null = null;
    const update = () => {
      const target = findTarget(step.targets);
      if (target && target !== shown) { shown = target; target.scrollIntoView?.({ block: 'nearest' }); }
      measure();
    };
    update();
    const settled = setTimeout(measure, 400);
    const changes = new MutationObserver(() => { update(); });
    changes.observe(document.getElementById('root') ?? document.body, { childList: true, subtree: true });
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      clearTimeout(settled);
      changes.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [step, measure]);

  // Escape skips, the arrow keys move, Tab stays inside the card, and app shortcuts such as Ctrl+K wait until the tour is over.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey) e.stopPropagation();
      else if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') go(index + 1);
      else if (e.key === 'ArrowLeft') go(index - 1);
      else if (e.key === 'Tab' && card.current) {
        const buttons = [...card.current.querySelectorAll<HTMLElement>('button')];
        const edge = e.shiftKey ? buttons[0] : buttons.at(-1);
        if (!card.current.contains(document.activeElement) || document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? buttons.at(-1) : buttons[0])?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // With nothing to spotlight, the hole shrinks to the middle and its shadow dims everything.
  const hole = spot ?? { top: window.innerHeight / 2, left: window.innerWidth / 2, width: 0, height: 0 };
  return (
    <div className="fixed inset-0 z-50">
      <div aria-hidden className={cn('pointer-events-none fixed rounded-lg transition-all duration-300 ease-out', spot && 'outline-2 outline-accent')}
        style={{ ...hole, boxShadow: '0 0 0 200vmax rgb(0 0 0 / 0.6)' }} />
      <div ref={card} role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-body"
        className={cn('fixed w-88 max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl bg-elevated shadow-pop transition-[top,left,opacity] duration-300 ease-out', !position && 'opacity-0')}
        style={position ?? { top: 0, left: 0 }}>
        <div aria-hidden className="h-1 bg-hover"><div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${(index / (steps.length - 1)) * 100}%` }} /></div>
        <div className="space-y-4 p-5">
          <div className="flex items-center justify-between">
            {Icon ? <span className="flex size-10 items-center justify-center rounded-lg bg-accent-soft text-accent-text"><Icon size={20} /></span> : <BrainiacLogo size={40} />}
            {index > 0 && !last && <span className="text-xs font-medium text-fg-subtle tabular-nums">Step {index} of {steps.length - 2}</span>}
          </div>
          <div aria-live="polite">
            <h2 id="tour-title" className="text-lg font-semibold">{step.title}</h2>
            <p id="tour-body" className="mt-1 leading-relaxed text-fg-muted">{step.body}</p>
          </div>
          <div className="flex items-center justify-between gap-2">
            {last ? <Button size="md" variant="ghost" className="-ml-3" onClick={() => close('/profile/integrations')}>Open Integrations</Button>
              : <Button size="md" variant="ghost" className="-ml-3" onClick={() => close()}>Skip tour</Button>}
            <div className="flex gap-2">
              {index > 0 && <Button size="md" aria-label="Back" onClick={() => go(index - 1)}><ArrowLeft size={14} /></Button>}
              <Button key={step.id} autoFocus size="md" variant="primary" onClick={() => go(index + 1)}>
                {index === 0 ? 'Start tour' : last ? 'Finish' : 'Next'}{!last && <ArrowRight size={14} />}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

import { useEffect } from 'react';
import { Popover } from 'radix-ui';
import { create } from 'zustand';
import { AGENT_LABEL, type AgentKind, type DesktopAgentUsage, type DesktopUsage, type DesktopUsageWindow } from '@brainiac/domain';
import { desktop } from '@/lib/desktop';
import { cn } from '@/lib/utils';
import { AntigravityLogo, ClaudeLogo, OpenAiLogo } from '@/components/ui/BrandIcons';

const LOGO: Record<AgentKind, () => React.JSX.Element> = { claude: ClaudeLogo, codex: OpenAiLogo, antigravity: AntigravityLogo };
const REFRESH_MS = 60_000;

const useUsage = create<{ data: DesktopUsage | null; load(): Promise<void> }>((set) => ({
  data: null,
  load: async () => {
    if (!desktop) return;
    try { set({ data: await desktop.usage() }); } catch { /* keeps the last numbers */ }
  },
}));

export function tokenText(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

function resetText(at: number | null, now: number): string | null {
  if (!at || at <= now) return null;
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `resets in ${hours}h ${minutes % 60}m` : `resets in ${Math.round(hours / 24)}d`;
}

/** The provider's own percentage (0 when it reports none), and the part of it spent by Brainiac's tasks. */
export function ringShares(window: DesktopUsageWindow): { used: number; brainiac: number } {
  const used = window.percent ?? 0;
  const brainiac = window.tokens > 0 ? used * Math.min(1, window.brainiacTokens / window.tokens) : 0;
  return { used, brainiac };
}

/** How close a window is to its limit: drives the colour. */
export function pressure(percent: number | null): 'ok' | 'warn' | 'high' {
  if (percent === null) return 'ok';
  return percent >= 90 ? 'high' : percent >= 75 ? 'warn' : 'ok';
}
const OTHER = { ok: 'bg-fg-subtle', warn: 'bg-warning', high: 'bg-danger' } as const;
const OTHER_STROKE = { ok: 'stroke-fg-subtle', warn: 'stroke-warning', high: 'stroke-danger' } as const;
const TEXT = { ok: '', warn: 'text-warning', high: 'text-danger' } as const;

const whole = (value: number) => (value > 0 && value < 1 ? '<1' : String(Math.round(value)));
const RADIUS = 8;
const CIRCLE = 2 * Math.PI * RADIUS;

/** Two arcs on one ring: Brainiac's part first, then the rest of what is used. */
function Ring({ window }: { window: DesktopUsageWindow }) {
  const { used, brainiac } = ringShares(window);
  const arc = (percent: number, offset: number, tone: string) => (
    <circle cx="11" cy="11" r={RADIUS} fill="none" strokeWidth="3" className={tone}
      strokeDasharray={`${(percent / 100) * CIRCLE} ${CIRCLE}`} strokeDashoffset={-(offset / 100) * CIRCLE} transform="rotate(-90 11 11)" />
  );
  return (
    <svg width="18" height="18" viewBox="0 0 22 22" aria-hidden="true">
      <circle cx="11" cy="11" r={RADIUS} fill="none" strokeWidth="3" className="stroke-border" />
      {arc(brainiac, 0, 'stroke-accent')}
      {arc(used - brainiac, brainiac, OTHER_STROKE[pressure(window.percent)])}
    </svg>
  );
}

function Limit({ title, window, now }: { title: string; window: DesktopUsageWindow; now: number }) {
  const reset = resetText(window.resetsAt, now);
  const { used, brainiac } = ringShares(window);
  const level = pressure(window.percent);
  const known = window.percent !== null;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-2">
        <b className="text-xs font-medium">{title}</b>
        <span className={cn('text-lg leading-none font-semibold tabular-nums', TEXT[level])}>{known ? `${Math.round(used)}%` : '–'}</span>
      </div>
      <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-border" role="img" aria-label={known ? `${title}: ${Math.round(used)}% used, ${whole(brainiac)}% by Brainiac` : `${title}: limit not reported`}>
        <i className="h-full bg-accent transition-all" style={{ width: `${brainiac}%` }} />
        <i className={cn('h-full transition-all', OTHER[level])} style={{ width: `${used - brainiac}%` }} />
      </div>
      <p className="mt-1 flex items-center gap-2 text-[11px] text-fg-subtle">
        {window.tokens > 0 && <>
          <span className="flex items-center gap-1"><i className="h-1.5 w-1.5 rounded-full bg-accent" />Brainiac {known ? `${whole(brainiac)}%` : tokenText(window.brainiacTokens)}</span>
          <span className="flex items-center gap-1"><i className={cn('h-1.5 w-1.5 rounded-full', OTHER[level])} />Other {known ? `${whole(used - brainiac)}%` : tokenText(window.tokens - window.brainiacTokens)}</span>
        </>}
        {reset && <span className="ml-auto">{reset}</span>}
      </p>
    </div>
  );
}

function Provider({ usage, now }: { usage: DesktopAgentUsage; now: number }) {
  const Logo = LOGO[usage.agent];
  return (
    <section className="flex flex-col gap-3">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-fg-muted"><Logo />{AGENT_LABEL[usage.agent]} usage</h3>
      <Limit title="5-hour limit" window={usage.fiveHour} now={now} />
      <Limit title="Weekly limit" window={usage.week} now={now} />
    </section>
  );
}

/** Desktop app: a small ring of the 5-hour limit for every AI provider on this PC. A click shows both limits. */
export function UsageRings() {
  const { data, load } = useUsage();
  useEffect(() => {
    if (!desktop) return;
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  const list = data?.list.filter((u) => u.week.tokens > 0 || u.week.percent !== null) ?? [];
  if (!desktop || list.length === 0 || !data) return null;
  const figure = (u: DesktopAgentUsage) => (u.fiveHour.percent === null ? tokenText(u.fiveHour.tokens) : `${Math.round(u.fiveHour.percent)}%`);
  const label = `AI usage, 5 hours: ${list.map((u) => `${AGENT_LABEL[u.agent]} ${figure(u)}`).join(', ')}`;
  return (
    <Popover.Root onOpenChange={(open) => open && void load()}>
      <Popover.Trigger aria-label={label} title={label} className="mb-1 flex w-full items-center justify-center gap-4 rounded-lg px-2 py-1.5 transition-colors hover:bg-hover data-[state=open]:bg-hover">
        {list.map((usage) => {
          const Logo = LOGO[usage.agent];
          return (
            <span key={usage.agent} className="flex items-center gap-1.5 text-xs tabular-nums">
              <Logo />
              <Ring window={usage.fiveHour} />
              <span className={TEXT[pressure(usage.fiveHour.percent)]}>{figure(usage)}</span>
            </span>
          );
        })}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="end" sideOffset={8} aria-label="AI usage" className="z-50 w-72 animate-in rounded-xl bg-elevated p-4 shadow-pop">
          <div className="flex flex-col gap-5">
            {list.map((usage) => <Provider key={usage.agent} usage={usage} now={data.at} />)}
          </div>
          <p className="mt-3 text-[11px] leading-snug text-fg-subtle">Brainiac's share is estimated from the tokens in the CLI logs on this PC.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

import { useEffect } from 'react';
import { Popover } from 'radix-ui';
import { create } from 'zustand';
import { AGENT_LABEL, type AgentKind, type DesktopAgentUsage, type DesktopUsage, type DesktopUsageWindow } from '@yg/domain';
import { desktop } from '@/lib/desktop';
import { cn } from '@/lib/utils';
import { ClaudeLogo, OpenAiLogo } from '@/components/ui/BrandIcons';

const LOGO: Record<AgentKind, () => React.JSX.Element> = { claude: ClaudeLogo, codex: OpenAiLogo };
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

/**
 * The length of a bar: the provider's own percentage when it reports one, otherwise a full bar.
 * `vbot` is the part of it spent by Brainiac's tasks.
 */
export function ringShares(window: DesktopUsageWindow): { used: number; vbot: number } {
  const used = window.percent === null ? (window.tokens > 0 ? 100 : 0) : window.percent;
  const vbot = window.tokens > 0 ? used * Math.min(1, window.vbotTokens / window.tokens) : 0;
  return { used, vbot };
}

/** How close a window is to its limit: drives the colour of the bar. */
export function pressure(percent: number | null): 'ok' | 'warn' | 'high' {
  if (percent === null) return 'ok';
  return percent >= 90 ? 'high' : percent >= 75 ? 'warn' : 'ok';
}
const FILL = { ok: 'bg-fg-subtle', warn: 'bg-warning', high: 'bg-danger' } as const;
const TEXT = { ok: '', warn: 'text-warning', high: 'text-danger' } as const;

function Limit({ title, window, now }: { title: string; window: DesktopUsageWindow; now: number }) {
  const reset = resetText(window.resetsAt, now);
  const { used, vbot } = ringShares(window);
  const level = pressure(window.percent);
  return (
    <div>
      <div className="flex items-baseline gap-2 text-xs">
        <span className="font-medium">{title}</span>
        {reset && <span className="text-fg-subtle">{reset}</span>}
        <span className={cn('ml-auto tabular-nums', TEXT[level])}>{window.percent !== null ? `${Math.round(window.percent)}%` : '–'}</span>
      </div>
      <div className="mt-1 h-1 overflow-hidden rounded-full bg-border" role="img" aria-label={`${title}: ${tokenText(window.tokens)} tokens overall, ${tokenText(window.vbotTokens)} by Brainiac`}>
        <div className={cn('relative h-full rounded-full transition-all', FILL[level])} style={{ width: `${used}%` }}>
          <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: used ? `${(vbot / used) * 100}%` : 0 }} />
        </div>
      </div>
      <p className="mt-0.5 text-[11px] text-fg-subtle">{tokenText(window.tokens)} overall · <span className="text-accent">{tokenText(window.vbotTokens)} Brainiac</span></p>
    </div>
  );
}

function Provider({ usage, now }: { usage: DesktopAgentUsage; now: number }) {
  const Logo = LOGO[usage.agent];
  return (
    <section className="flex flex-col gap-2.5">
      <h3 className="flex items-center gap-1.5 text-xs font-medium text-fg-muted"><Logo />{AGENT_LABEL[usage.agent]}</h3>
      <Limit title="5 hours" window={usage.fiveHour} now={now} />
      <Limit title="Week" window={usage.week} now={now} />
    </section>
  );
}

/** Desktop app: one small control for every AI provider found on this PC. A click shows all their limits in one popover. */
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
  const label = `AI usage: ${list.map((u) => `${AGENT_LABEL[u.agent]} ${tokenText(u.fiveHour.tokens)} tokens in 5 hours`).join(', ')}`;
  return (
    <Popover.Root onOpenChange={(open) => open && void load()}>
      <Popover.Trigger aria-label={label} title={label} className="mb-1 flex w-full items-center justify-center gap-3 rounded-lg px-2 py-1.5 transition-colors hover:bg-hover data-[state=open]:bg-hover">
        {list.map((usage) => {
          const Logo = LOGO[usage.agent];
          const { used } = ringShares(usage.fiveHour);
          const level = pressure(usage.fiveHour.percent);
          return (
            <span key={usage.agent} className="flex items-center gap-1.5">
              <Logo />
              <span className="h-1 w-8 overflow-hidden rounded-full bg-border" aria-hidden>
                <span className={cn('block h-full rounded-full', FILL[level])} style={{ width: `${used}%` }} />
              </span>
            </span>
          );
        })}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content side="right" align="end" sideOffset={8} aria-label="AI usage" className="z-50 w-72 animate-in rounded-xl bg-elevated p-4 shadow-pop">
          <div className="flex flex-col gap-4">
            {list.map((usage) => <Provider key={usage.agent} usage={usage} now={data.at} />)}
          </div>
          <p className="mt-3 text-[11px] leading-snug text-fg-subtle">
            <span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-accent" aria-hidden />Brainiac's share. Read from the CLI logs on this PC.
          </p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

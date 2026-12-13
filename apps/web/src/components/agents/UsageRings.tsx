import { useEffect } from 'react';
import { Popover } from 'radix-ui';
import { Clock, Gauge, Hash, Sparkles } from 'lucide-react';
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
 * The arc length of a ring: the provider's own percentage when it reports one, otherwise a full ring.
 * `vbot` is the part of it spent by vBot's tasks.
 */
export function ringShares(window: DesktopUsageWindow): { used: number; vbot: number } {
  const used = window.percent === null ? (window.tokens > 0 ? 100 : 0) : window.percent;
  const vbot = window.tokens > 0 ? used * Math.min(1, window.vbotTokens / window.tokens) : 0;
  return { used, vbot };
}

/** How close a window is to its limit: drives the colour of the ring and the bar. */
export function pressure(percent: number | null): 'ok' | 'warn' | 'high' {
  if (percent === null) return 'ok';
  return percent >= 90 ? 'high' : percent >= 75 ? 'warn' : 'ok';
}
const STROKE = { ok: 'stroke-fg-subtle', warn: 'stroke-warning', high: 'stroke-danger' } as const;
const FILL = { ok: 'bg-fg-subtle', warn: 'bg-warning', high: 'bg-danger' } as const;
const TEXT = { ok: '', warn: 'text-warning', high: 'text-danger' } as const;

const R = 15;
const C = 2 * Math.PI * R;

function Ring({ usage }: { usage: DesktopAgentUsage }) {
  const Logo = LOGO[usage.agent];
  const { used, vbot } = ringShares(usage.fiveHour);
  const level = pressure(usage.fiveHour.percent);
  const arc = (percent: number) => `${(C * percent) / 100} ${C}`;
  return (
    <span className="flex flex-col items-center gap-0.5">
      <span className="relative flex h-9 w-9 items-center justify-center">
        <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
          <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" className="stroke-border" />
          <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" strokeLinecap="round" className={cn('transition-all', STROKE[level])} strokeDasharray={arc(used)} />
          <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-accent transition-all" strokeDasharray={arc(vbot)} />
        </svg>
        <Logo />
      </span>
      {usage.fiveHour.percent !== null && (
        <span className={cn('text-[10px] font-medium leading-none tabular-nums text-fg-subtle', TEXT[level])}>
          {Math.round(usage.fiveHour.percent)}%
        </span>
      )}
    </span>
  );
}

function Row({ icon, label, children, accent }: { icon: React.ReactNode; label: string; children: React.ReactNode; accent?: boolean }) {
  return (
    <div className="flex items-center gap-2 py-0.5 text-xs">
      <span className={cn('text-fg-subtle', accent && 'text-accent')} aria-hidden>{icon}</span>
      <span className="flex-1 text-fg-muted">{label}</span>
      <span className="font-medium tabular-nums">{children}</span>
    </div>
  );
}

function WindowBlock({ title, window, now }: { title: string; window: DesktopUsageWindow; now: number }) {
  const reset = resetText(window.resetsAt, now);
  const { used, vbot } = ringShares(window);
  const level = pressure(window.percent);
  return (
    <section>
      <div className="flex items-baseline gap-2 text-sm">
        <span className="flex-1 font-medium">{title}</span>
        {reset && <span className="text-xs text-fg-subtle">{reset}</span>}
        <span className={cn('w-10 text-right font-medium tabular-nums', TEXT[level])}>
          {window.percent !== null ? `${Math.round(window.percent)}%` : '–'}
        </span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-border" role="img" aria-label={`${title}: ${tokenText(window.tokens)} tokens overall, ${tokenText(window.vbotTokens)} by vBot`}>
        <div className={cn('relative h-full rounded-full transition-all', FILL[level])} style={{ width: `${used}%` }}>
          <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: used ? `${(vbot / used) * 100}%` : 0 }} />
        </div>
      </div>
      <div className="mt-1.5 flex items-center justify-between text-[11px] text-fg-subtle">
        <span className="flex items-center gap-1"><Hash size={11} aria-hidden />Overall {tokenText(window.tokens)}</span>
        <span className="flex items-center gap-1 text-accent"><Sparkles size={11} aria-hidden />vBot {tokenText(window.vbotTokens)}</span>
      </div>
      {window.percent === null && <p className="mt-0.5 text-[11px] text-fg-subtle">no limit reported</p>}
    </section>
  );
}

function Details({ usage, now }: { usage: DesktopAgentUsage; now: number }) {
  const Logo = LOGO[usage.agent];
  return (
    <div className="flex flex-col gap-4 text-sm">
      <div className="flex items-center gap-2 text-fg-muted"><Logo />Usage limits · {AGENT_LABEL[usage.agent]}</div>
      <WindowBlock title="5-hour limit" window={usage.fiveHour} now={now} />
      <WindowBlock title="Weekly" window={usage.week} now={now} />
      <div className="border-t border-border pt-2">
        <Row icon={<Clock size={13} />} label="Sessions this week">{usage.sessions} <span className="text-accent">({usage.vbotSessions} vBot)</span></Row>
        {usage.topModels.map((m) => <Row key={m.model} icon={<Gauge size={13} />} label={m.model}>{tokenText(m.tokens)}</Row>)}
      </div>
      <p className="text-[11px] leading-snug text-fg-subtle">
        <span className="mr-1 inline-block h-2 w-2 rounded-full bg-accent" aria-hidden />vBot's share of the bar. Read from {AGENT_LABEL[usage.agent]}'s logs on this PC. Counts new input and output tokens.
      </p>
    </div>
  );
}

/** Desktop app: one ring per AI provider found on this PC, around its logo. A click shows the details beside it. */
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
  return (
    <div className="mb-1 flex items-center justify-center gap-2 px-1 py-1" role="group" aria-label="AI usage">
      {list.map((usage) => {
        const label = `${AGENT_LABEL[usage.agent]} usage: ${tokenText(usage.fiveHour.tokens)} tokens in 5 hours, ${tokenText(usage.fiveHour.vbotTokens)} by vBot`;
        return (
          <Popover.Root key={usage.agent} onOpenChange={(open) => open && void load()}>
            <Popover.Trigger aria-label={label} title={label} className="rounded-lg p-0.5 transition-colors hover:bg-hover data-[state=open]:bg-hover">
              <Ring usage={usage} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="right" align="end" sideOffset={8} className="z-50 w-80 animate-in rounded-xl bg-elevated p-4 shadow-pop">
                <Details usage={usage} now={data.at} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
    </div>
  );
}

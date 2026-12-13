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

const R = 15;
const C = 2 * Math.PI * R;

function Ring({ usage }: { usage: DesktopAgentUsage }) {
  const Logo = LOGO[usage.agent];
  const { used, vbot } = ringShares(usage.fiveHour);
  const arc = (percent: number) => `${(C * percent) / 100} ${C}`;
  return (
    <span className="relative flex h-9 w-9 items-center justify-center">
      <svg viewBox="0 0 36 36" className="absolute inset-0 -rotate-90" aria-hidden>
        <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" className="stroke-border" />
        <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-fg-subtle transition-all" strokeDasharray={arc(used)} />
        <circle cx="18" cy="18" r={R} fill="none" strokeWidth="3" strokeLinecap="round" className="stroke-accent transition-all" strokeDasharray={arc(vbot)} />
      </svg>
      <Logo />
    </span>
  );
}

function Row({ icon, label, children, accent }: { icon: React.ReactNode; label: string; children: React.ReactNode; accent?: boolean }) {
  return (
    <div className="flex items-center gap-2 py-1">
      <span className={cn('text-fg-subtle', accent && 'text-accent')} aria-hidden>{icon}</span>
      <span className="flex-1 text-fg-muted">{label}</span>
      <span className="font-medium tabular-nums">{children}</span>
    </div>
  );
}

function WindowBlock({ title, window, now }: { title: string; window: DesktopUsageWindow; now: number }) {
  const reset = resetText(window.resetsAt, now);
  const { used, vbot } = ringShares(window);
  return (
    <div className="py-2">
      <div className="mb-1 flex items-center justify-between text-xs text-fg-subtle">
        <span>{title}</span>
        <span>{window.percent !== null ? `${Math.round(window.percent)}% of limit${reset ? ` · ${reset}` : ''}` : 'no limit reported'}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-border" role="img" aria-label={`${title}: ${tokenText(window.tokens)} tokens, ${tokenText(window.vbotTokens)} by vBot`}>
        <div className="relative h-full rounded-full bg-fg-subtle" style={{ width: `${used}%` }}>
          <div className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: used ? `${(vbot / used) * 100}%` : 0 }} />
        </div>
      </div>
      <Row icon={<Hash size={13} />} label="Overall">{tokenText(window.tokens)}</Row>
      <Row icon={<Sparkles size={13} />} label="By vBot" accent>{tokenText(window.vbotTokens)}</Row>
    </div>
  );
}

function Details({ usage, now }: { usage: DesktopAgentUsage; now: number }) {
  const Logo = LOGO[usage.agent];
  return (
    <div className="text-sm">
      <div className="flex items-center gap-2 font-semibold"><Logo />{AGENT_LABEL[usage.agent]}</div>
      <WindowBlock title="Last 5 hours" window={usage.fiveHour} now={now} />
      <div className="border-t border-border" />
      <WindowBlock title="Last 7 days" window={usage.week} now={now} />
      <div className="border-t border-border pt-1">
        <Row icon={<Clock size={13} />} label="Sessions this week">{usage.sessions} <span className="text-accent">({usage.vbotSessions} vBot)</span></Row>
        {usage.topModels.map((m) => <Row key={m.model} icon={<Gauge size={13} />} label={m.model}>{tokenText(m.tokens)}</Row>)}
      </div>
      <p className="mt-1 text-[11px] leading-snug text-fg-subtle">
        Read from {AGENT_LABEL[usage.agent]}'s logs on this PC. Counts new input and output tokens.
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
            <Popover.Trigger aria-label={label} title={label} className="rounded-full transition-colors hover:bg-hover data-[state=open]:bg-hover">
              <Ring usage={usage} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="right" align="end" sideOffset={8} className="z-50 w-64 animate-in rounded-lg bg-elevated p-3 shadow-pop">
                <Details usage={usage} now={data.at} />
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
        );
      })}
    </div>
  );
}

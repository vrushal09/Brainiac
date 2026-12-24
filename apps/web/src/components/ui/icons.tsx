import type { Priority, StatusCategory } from '@brainiac/domain';

/** Status glyph: ring filled proportionally to workflow progress. */
export function StatusIcon({ category, color, size = 14 }: { category: StatusCategory; color: string; size?: number }) {
  const r = 5.5;
  const c = 2 * Math.PI * 2.75;
  const fill = { triage: 0, backlog: 0, unstarted: 0, started: 0.5, blocked: 0, completed: 1, canceled: 1 }[category];
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="shrink-0">
      <circle cx="7" cy="7" r={r} fill="none" stroke={color} strokeWidth="1.5" strokeDasharray={category === 'backlog' ? '2 1.6' : undefined} />
      {category === 'triage' && <path d="M5 7h4M7 5v4" stroke={color} strokeWidth="1.4" strokeLinecap="round" />}
      {category === 'blocked' && <path d="M4.5 7h5" stroke={color} strokeWidth="1.8" strokeLinecap="round" />}
      {category === 'started' && (
        <circle cx="7" cy="7" r="2.75" fill="none" stroke={color} strokeWidth="5.5" strokeDasharray={`${c * fill} ${c}`} transform="rotate(-90 7 7)" />
      )}
      {category === 'completed' && (
        <>
          <circle cx="7" cy="7" r={r} fill={color} />
          <path d="M4.6 7.1l1.6 1.6 3.3-3.4" fill="none" stroke="var(--brainiac-bg)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      )}
      {category === 'canceled' && (
        <>
          <circle cx="7" cy="7" r={r} fill={color} />
          <path d="M5.2 5.2l3.6 3.6M8.8 5.2l-3.6 3.6" stroke="var(--brainiac-bg)" strokeWidth="1.5" strokeLinecap="round" />
        </>
      )}
    </svg>
  );
}

export function PriorityIcon({ priority, size = 14 }: { priority: Priority; size?: number }) {
  if (priority === 1) {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="shrink-0">
        <rect x="1" y="1" width="12" height="12" rx="3" fill="var(--brainiac-warning)" />
        <path d="M7 3.6v4.2" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        <circle cx="7" cy="10.2" r="1" fill="#fff" />
      </svg>
    );
  }
  if (priority === 0) {
    return (
      <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="shrink-0 text-fg-subtle">
        {[2.5, 6, 9.5].map((x) => <rect key={x} x={x} y="6.3" width="2" height="1.4" rx=".5" fill="currentColor" />)}
      </svg>
    );
  }
  const bars = { 2: 3, 3: 2, 4: 1 }[priority];
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" aria-hidden className="shrink-0">
      {[0, 1, 2].map((i) => (
        <rect key={i} x={2 + i * 3.6} y={9 - i * 3} width="2.4" height={3 + i * 3} rx=".6" fill={i < bars ? 'var(--brainiac-fg-muted)' : 'var(--brainiac-border-strong)'} />
      ))}
    </svg>
  );
}

export function LabelDot({ color }: { color: string }) {
  return <span aria-hidden className="inline-block h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />;
}

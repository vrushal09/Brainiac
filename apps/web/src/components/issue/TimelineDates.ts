import { addDays, dateOnly, dateTime, DAY_MS } from './CalendarDates';

export type TimelineScale = 'day' | 'week' | 'month' | 'quarter' | 'year';

export const TIMELINE_SCALES: readonly { value: TimelineScale; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
  { value: 'quarter', label: 'Quarter' },
  { value: 'year', label: 'Year' },
];

export const SUNDAY_WEEKDAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export const SUNDAY_WEEKDAYS_SHORT = ['S', 'M', 'T', 'W', 'T', 'F', 'S'] as const;

export function taskSpan({ start, end }: { start: string | null; end: string | null }): { from: string; to: string } | null {
  const from = start ?? end;
  const to = end ?? start;
  return from && to && from <= to ? { from, to } : null;
}

/** Sunday (YYYY-MM-DD) on or before `date`. */
export function sundayWeekStart(date: string): string {
  const dow = new Date(dateTime(date)).getUTCDay();
  return addDays(date, -dow);
}

/** The 7 Sunday-first dates of the week containing `anchor`. */
export function weekDates(anchor: string): string[] {
  const start = sundayWeekStart(anchor);
  return Array.from({ length: 7 }, (_, i) => addDays(start, i));
}

/** Days in a given `YYYY-MM` month. */
export function daysInMonth(yearMonth: string): number {
  const [y, m] = yearMonth.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * Sunday-first 7-column grid for `YYYY-MM`.
 * Leading and trailing slots outside the month are `null` so the grid stays airy like the calendar reference.
 */
export function sundayMonthGrid(yearMonth: string): (string | null)[] {
  const first = dateTime(`${yearMonth}-01`);
  const leading = new Date(first).getUTCDay();
  const count = daysInMonth(yearMonth);
  const total = Math.ceil((leading + count) / 7) * 7;
  return Array.from({ length: total }, (_, idx) => {
    const day = idx - leading + 1;
    if (day < 1 || day > count) return null;
    return `${yearMonth}-${String(day).padStart(2, '0')}`;
  });
}

/** 0-based quarter index (0 = Q1 .. 3 = Q4). */
export function quarterIndex(date: string): number {
  const month = Number(date.slice(5, 7));
  return Math.floor((month - 1) / 3);
}

/** Three `YYYY-MM` strings belonging to the quarter of `date`. */
export function quarterMonths(date: string): string[] {
  const year = date.slice(0, 4);
  const startMonth = quarterIndex(date) * 3 + 1;
  return [0, 1, 2].map((offset) => `${year}-${String(startMonth + offset).padStart(2, '0')}`);
}

/** All 12 `YYYY-MM` strings for a given year. */
export function yearMonths(year: number): string[] {
  return Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
}

/** Visible inclusive `[from, to]` date bounds for a scale and anchor date. */
export function periodBounds(anchor: string, scale: TimelineScale): { from: string; to: string } {
  if (scale === 'day') return { from: anchor, to: anchor };
  if (scale === 'week') {
    const from = sundayWeekStart(anchor);
    return { from, to: addDays(from, 6) };
  }
  if (scale === 'month') {
    const ym = anchor.slice(0, 7);
    return { from: `${ym}-01`, to: `${ym}-${String(daysInMonth(ym)).padStart(2, '0')}` };
  }
  if (scale === 'quarter') {
    const months = quarterMonths(anchor);
    const last = months[2]!;
    return { from: `${months[0]}-01`, to: `${last}-${String(daysInMonth(last)).padStart(2, '0')}` };
  }
  const year = anchor.slice(0, 4);
  return { from: `${year}-01-01`, to: `${year}-12-31` };
}

/** Shift an anchor date forward or backward by `delta` units of `scale`. */
export function shiftAnchor(anchor: string, scale: TimelineScale, delta: number): string {
  if (scale === 'day') return addDays(anchor, delta);
  if (scale === 'week') return addDays(anchor, delta * 7);
  const [y, m] = anchor.split('-').map(Number) as [number, number];
  if (scale === 'month') {
    const target = new Date(Date.UTC(y, m - 1 + delta, 1));
    return dateOnly(target);
  }
  if (scale === 'quarter') {
    const qStart = Math.floor((m - 1) / 3) * 3;
    const target = new Date(Date.UTC(y, qStart + delta * 3, 1));
    return dateOnly(target);
  }
  return `${y + delta}-01-01`;
}

/** Week of year (1..53) using Sunday-based weeks. */
export function weekOfYear(date: string): number {
  const yearStart = dateTime(`${date.slice(0, 4)}-01-01`);
  const diffDays = Math.floor((dateTime(date) - yearStart) / DAY_MS);
  const startDow = new Date(yearStart).getUTCDay();
  return Math.floor((diffDays + startDow) / 7) + 1;
}

/**
 * Bucket tasks onto every date within `[from, to]` that their `[start..end]` span covers.
 * Clamped to `[from, to]` so multi-month tasks only allocate entries for visible dates.
 */
export function bucketTasksByDate<T extends { start: string | null; end: string | null }>(
  tasks: readonly T[],
  from: string,
  to: string,
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  const fromMs = dateTime(from);
  const toMs = dateTime(to);
  for (const task of tasks) {
    const range = taskSpan(task);
    if (!range) continue;
    const startMs = Math.max(dateTime(range.from), fromMs);
    const endMs = Math.min(dateTime(range.to), toMs);
    if (startMs > endMs) continue;
    for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
      const key = dateOnly(new Date(ms));
      const list = buckets.get(key);
      if (list) list.push(task);
      else buckets.set(key, [task]);
    }
  }
  return buckets;
}

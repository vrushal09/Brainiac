// Use UTC for date-only arithmetic so month and day navigation ignore daylight saving.
export const DAY_MS = 86_400_000;
export const dateOnly = (date: Date) => date.toISOString().slice(0, 10);
export const dateTime = (value: string) => Date.parse(`${value}T00:00:00Z`);
export const addDays = (value: string, days: number) => dateOnly(new Date(dateTime(value) + days * DAY_MS));

export function monthDays(month: string): string[] {
  const first = dateTime(`${month}-01`);
  const firstDate = new Date(first);
  const leading = (firstDate.getUTCDay() + 6) % 7;
  const next = new Date(first);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const weeks = Math.ceil((leading + (next.getTime() - first) / DAY_MS) / 7);
  return Array.from({ length: weeks * 7 }, (_, index) => dateOnly(new Date(first + (index - leading) * DAY_MS)));
}

export function bucketByDueDate<T extends { dueDate: string | null }>(items: readonly T[], days: readonly string[]) {
  const buckets = new Map(days.map((day) => [day, [] as T[]]));
  for (const item of items) {
    if (item.dueDate) buckets.get(item.dueDate)?.push(item);
  }
  return buckets;
}

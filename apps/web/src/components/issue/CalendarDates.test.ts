import { describe, expect, it } from 'vitest';
import { bucketByDueDate, monthDays } from './CalendarDates';

describe('calendar date bucketing', () => {
  it('builds Monday-based weeks across month boundaries and includes leap day', () => {
    const days = monthDays('2024-02');
    expect(days).toHaveLength(35);
    expect(days[0]).toBe('2024-01-29');
    expect(days).toContain('2024-02-29');
    expect(days.at(-1)).toBe('2024-03-03');
  });

  it('keeps ordered issues on visible days, including the adjacent month', () => {
    const items = [
      { id: 'one', dueDate: '2024-02-29' }, { id: 'two', dueDate: '2024-02-29' },
      { id: 'adjacent', dueDate: '2024-03-01' }, { id: 'later', dueDate: '2024-03-05' },
      { id: 'undated', dueDate: null },
    ];
    const buckets = bucketByDueDate(items, monthDays('2024-02'));
    expect(buckets.get('2024-02-29')).toEqual(items.slice(0, 2));
    expect(buckets.get('2024-03-01')).toEqual([items[2]]);
    expect(buckets.get('2024-02-28')).toEqual([]);
    expect(buckets.has('2024-03-05')).toBe(false);
  });
});

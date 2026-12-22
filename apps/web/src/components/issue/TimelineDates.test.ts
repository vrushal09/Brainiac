import { describe, expect, it } from 'vitest';
import {
  bucketTasksByDate,
  daysInMonth,
  periodBounds,
  quarterIndex,
  quarterMonths,
  shiftAnchor,
  sundayMonthGrid,
  sundayWeekStart,
  taskSpan,
  weekDates,
  weekOfYear,
  yearMonths,
} from './TimelineDates';

describe('TimelineDates', () => {
  it('computes Sunday-first week starts and 7-day weeks', () => {
    expect(sundayWeekStart('2026-12-17')).toBe('2026-12-13'); // Thu -> Sun
    expect(sundayWeekStart('2026-12-13')).toBe('2026-12-13'); // Sun -> Sun
    expect(weekDates('2026-12-17')).toEqual([
      '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19',
    ]);
  });

  it('builds Sunday-first month grids with null padding outside the month', () => {
    // Jan 2023 started on Sunday (matches reference image)
    const jan2023 = sundayMonthGrid('2023-01');
    expect(jan2023).toHaveLength(35);
    expect(jan2023[0]).toBe('2023-01-01');
    expect(jan2023[30]).toBe('2023-01-31');
    expect(jan2023[31]).toBeNull();
    expect(jan2023[34]).toBeNull();

    // Leap year Feb 2024 started on Thursday (4 leading nulls)
    const feb2024 = sundayMonthGrid('2024-02');
    expect(daysInMonth('2024-02')).toBe(29);
    expect(feb2024.slice(0, 4)).toEqual([null, null, null, null]);
    expect(feb2024[4]).toBe('2024-02-01');
    expect(feb2024).toContain('2024-02-29');
  });

  it('computes quarter and year helpers accurately', () => {
    expect(quarterIndex('2026-01-15')).toBe(0);
    expect(quarterIndex('2026-04-01')).toBe(1);
    expect(quarterIndex('2026-12-17')).toBe(3);
    expect(quarterMonths('2026-05-10')).toEqual(['2026-04', '2026-05', '2026-06']);
    expect(yearMonths(2026)).toHaveLength(12);
    expect(yearMonths(2026)[0]).toBe('2026-01');
    expect(yearMonths(2026)[11]).toBe('2026-12');
    expect(weekOfYear('2026-01-01')).toBe(1);
  });

  it('computes period bounds and shifts anchors across all 5 scales', () => {
    expect(periodBounds('2026-02-14', 'day')).toEqual({ from: '2026-02-14', to: '2026-02-14' });
    expect(periodBounds('2026-02-14', 'week')).toEqual({ from: '2026-02-08', to: '2026-02-14' });
    expect(periodBounds('2026-02-14', 'month')).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodBounds('2026-02-14', 'quarter')).toEqual({ from: '2026-01-01', to: '2026-03-31' });
    expect(periodBounds('2026-02-14', 'year')).toEqual({ from: '2026-01-01', to: '2026-12-31' });

    expect(shiftAnchor('2026-01-31', 'day', 1)).toBe('2026-02-01');
    expect(shiftAnchor('2026-01-15', 'week', 1)).toBe('2026-01-22');
    expect(shiftAnchor('2026-01-31', 'month', 1)).toBe('2026-02-01');
    expect(shiftAnchor('2026-02-14', 'quarter', 1)).toBe('2026-04-01');
    expect(shiftAnchor('2026-02-14', 'quarter', -1)).toBe('2025-10-01');
    expect(shiftAnchor('2026-06-15', 'year', 1)).toBe('2027-01-01');
  });

  it('buckets single-day and multi-day tasks clamped to the visible range', () => {
    expect(taskSpan({ start: null, end: null })).toBeNull();
    expect(taskSpan({ start: '2026-01-10', end: '2026-01-05' })).toBeNull();
    expect(taskSpan({ start: null, end: '2026-01-05' })).toEqual({ from: '2026-01-05', to: '2026-01-05' });

    const tasks = [
      { id: 'a', start: '2026-01-01', end: '2026-01-03' },
      { id: 'b', start: null, end: '2026-01-02' },
      { id: 'c', start: '2025-12-28', end: '2026-01-02' },
      { id: 'd', start: null, end: null },
      { id: 'outside', start: '2026-02-01', end: '2026-02-05' },
    ];
    const buckets = bucketTasksByDate(tasks, '2026-01-01', '2026-01-31');
    expect(buckets.get('2026-01-01')?.map((t) => t.id)).toEqual(['a', 'c']);
    expect(buckets.get('2026-01-02')?.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(buckets.get('2026-01-03')?.map((t) => t.id)).toEqual(['a']);
    expect(buckets.has('2025-12-31')).toBe(false);
    expect(buckets.has('2026-02-01')).toBe(false);
  });
});

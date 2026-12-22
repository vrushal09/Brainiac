import { describe, expect, it } from 'vitest';
import { customFieldInput, fieldAppliesTo, validateCustomValue } from './fields.js';

const select = { type: 'select' as const, options: [{ id: 'hi', name: 'High', color: '#ff0000' }] };

describe('custom fields', () => {
  it('validates definitions', () => {
    expect(customFieldInput.safeParse({ name: 'Severity', type: 'select', options: [] }).success).toBe(false);
    expect(customFieldInput.safeParse({ name: 'Notes', type: 'text', options: select.options }).success).toBe(false);
    expect(customFieldInput.safeParse({ name: 'Sev', type: 'select', options: [...select.options, { id: 'x', name: 'high', color: '#000000' }] }).success).toBe(false);
    expect(customFieldInput.parse({ name: ' Points ', type: 'number' })).toMatchObject({ name: 'Points', options: [], teamIds: [] });
  });
  it('normalizes values by type', () => {
    expect(validateCustomValue({ type: 'number', options: [] }, '3.5')).toEqual({ ok: true, value: 3.5 });
    expect(validateCustomValue({ type: 'number', options: [] }, 'abc').ok).toBe(false);
    expect(validateCustomValue(select, 'hi')).toEqual({ ok: true, value: 'hi' });
    expect(validateCustomValue(select, 'nope').ok).toBe(false);
    expect(validateCustomValue({ type: 'date', options: [] }, '2026-13-1').ok).toBe(false);
    expect(validateCustomValue({ type: 'url', options: [] }, 'javascript:alert(1)').ok).toBe(false);
    expect(validateCustomValue({ type: 'url', options: [] }, 'https://example.com/a b')).toEqual({ ok: true, value: 'https://example.com/a%20b' });
    expect(validateCustomValue({ type: 'checkbox', options: [] }, '')).toEqual({ ok: true, value: null });
  });
  it('applies to scoped teams only and not when archived', () => {
    expect(fieldAppliesTo({ teamIds: [], archivedAt: null }, { teamId: 't' })).toBe(true);
    expect(fieldAppliesTo({ teamIds: ['a'], archivedAt: null }, { teamId: 't' })).toBe(false);
    expect(fieldAppliesTo({ teamIds: [], archivedAt: 1 }, { teamId: 't' })).toBe(false);
  });
});

describe('custom field filters', () => {
  it('matches any-of values, unset (null) and any value (__set)', async () => {
    const { matchesFilter } = await import('./logic.js');
    const base = { archivedAt: null, deletedAt: null, teamId: 't', assigneeIds: [], labelIds: [], title: 'x', identifier: 'T-1' };
    const hi = { ...base, customFields: { sev: 'hi', pts: 3, ok: true } } as never;
    const none = { ...base, customFields: {} } as never;
    expect(matchesFilter(hi, { customFields: { sev: ['hi', 'lo'] } })).toBe(true);
    expect(matchesFilter(hi, { customFields: { sev: ['lo'] } })).toBe(false);
    expect(matchesFilter(none, { customFields: { sev: [null] } })).toBe(true);
    expect(matchesFilter(hi, { customFields: { sev: [null] } })).toBe(false);
    expect(matchesFilter(hi, { customFields: { pts: ['__set'] } })).toBe(true);
    expect(matchesFilter(none, { customFields: { pts: ['__set'] } })).toBe(false);
    expect(matchesFilter(hi, { customFields: { ok: [false] } })).toBe(false);
    expect(matchesFilter(none, { customFields: { sev: [] } })).toBe(true);
  });
});

describe('applyCustomValues', () => {
  it('validates against definitions, merges, and clears with null', async () => {
    const { applyCustomValues } = await import('./fields.js');
    const def = (id: string, type: string, extra: object = {}) =>
      ({ id, name: id, type, options: [], teamIds: [], archivedAt: null, description: '', position: 'a', createdAt: 0, updatedAt: 0, ...extra }) as never;
    const defs = [def('pts', 'number'), def('sev', 'select', { options: [{ id: 'hi', name: 'High', color: '#ff0000' }] }), def('eng', 'checkbox', { teamIds: ['eng'] }), def('old', 'text', { archivedAt: 1 })];
    expect(applyCustomValues(defs, 't', { pts: 1, sev: 'hi' }, { pts: 3 })).toEqual({ ok: true, value: { pts: 3, sev: 'hi' } });
    expect(applyCustomValues(defs, 't', { pts: 1, sev: 'hi' }, { sev: null })).toEqual({ ok: true, value: { pts: 1 } });
    expect(applyCustomValues(defs, 't', {}, { sev: 'nope' }).ok).toBe(false);
    expect(applyCustomValues(defs, 't', {}, { pts: 'many' }).ok).toBe(false);
    expect(applyCustomValues(defs, 't', {}, { bogus: 1 }).ok).toBe(false);
    expect(applyCustomValues(defs, 't', {}, { eng: true }).ok).toBe(false);
    expect(applyCustomValues(defs, 'eng', {}, { eng: true })).toEqual({ ok: true, value: { eng: true } });
    expect(applyCustomValues(defs, 't', { old: 'kept' }, { old: 'x' }).ok).toBe(false);
    expect(applyCustomValues(defs, 't', { old: 'kept' }, {})).toEqual({ ok: true, value: { old: 'kept' } });
  });
});

describe('saved views with custom fields survive backup validation', () => {
  it('keeps customFields filters and field grouping', async () => {
    const { backupRecord } = await import('./workspace-backup.js');
    const view = {
      id: 'v1', name: 'By severity', ownerId: 'u1', shared: true, createdAt: 1, updatedAt: 1,
      filters: { customFields: { sev: ['hi', null], ok: [true] } },
      display: { layout: 'board', groupBy: 'field:sev', orderBy: 'manual', showSubIssues: true, showCompleted: 'all' },
    };
    const parsed = backupRecord.views.parse(view);
    expect(parsed.filters.customFields).toEqual({ sev: ['hi', null], ok: [true] });
    expect(parsed.display.groupBy).toBe('field:sev');
    expect(backupRecord.views.safeParse({ ...view, display: { ...view.display, groupBy: 'field:../x' } }).success).toBe(false);
  });
});

describe('ordering by a custom field', () => {
  it('sorts numbers, select options and unset values last', async () => {
    const { compareIssues } = await import('./logic.js');
    const mk = (n: number, v?: unknown) => ({ number: n, sortOrder: `a${n}`, customFields: v === undefined ? {} : { f: v } }) as never;
    const ids = (xs: { number: number }[]) => xs.map((x) => x.number);
    const num = [{ id: 'f', type: 'number', options: [] }] as never;
    expect(ids([mk(1), mk(2, 10), mk(3, 2), mk(4, 10)].sort(compareIssues('field:f', num)))).toEqual([3, 2, 4, 1]);
    const sel = [{ id: 'f', type: 'select', options: [{ id: 'lo' }, { id: 'hi' }] }] as never;
    expect(ids([mk(1, 'hi'), mk(2), mk(3, 'lo'), mk(4, 'gone')].sort(compareIssues('field:f', sel)))).toEqual([3, 1, 2, 4]);
    expect(ids([mk(2), mk(1)].sort(compareIssues('field:missing', num)))).toEqual([1, 2]);
  });
});

describe('custom values from text', () => {
  it('converts CSV cells and resolves headers', async () => {
    const { customValueFromText, fieldForHeader } = await import('./fields.js');
    const sel = { type: 'select', options: [{ id: 'hi', name: 'High' }] } as never;
    expect(customValueFromText(sel, ' high ')).toBe('hi');
    expect(customValueFromText(sel, 'hi')).toBe('hi');
    expect(customValueFromText(sel, 'Other')).toBe('Other');
    expect(customValueFromText({ type: 'checkbox', options: [] }, 'Yes')).toBe(true);
    expect(customValueFromText({ type: 'checkbox', options: [] }, 'no')).toBe(false);
    expect(customValueFromText({ type: 'number', options: [] }, '-2.5')).toBe(-2.5);
    expect(customValueFromText({ type: 'number', options: [] }, '')).toBeNull();
    const defs = [{ id: 'a', name: 'Size' }, { id: 'b', name: 'Size' }];
    expect(fieldForHeader(defs, 'size')?.id).toBe('a');
    expect(fieldForHeader(defs, 'Size (b)')?.id).toBe('b');
    expect(fieldForHeader(defs, 'Missing')).toBeUndefined();
  });

  it('mapIssueCsv collects Custom: columns', async () => {
    const { mapIssueCsv } = await import('./csv.js');
    const [row] = mapIssueCsv('title,Custom: Points\r\nA,5\r\n', 'csv');
    expect(row && 'values' in row && row.values.custom).toEqual({ Points: '5' });
    expect(() => mapIssueCsv('title,Custom: P,custom: p\r\nA,1,2\r\n', 'csv')).toThrow();
  });
});

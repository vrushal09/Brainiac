import { describe, expect, it } from 'vitest';
import { CsvError, encodeCsvRow, mapIssueCsv, parseCsv } from './csv.js';

describe('issue CSV', () => {
  it('reads a BOM, CRLF, commas, escaped quotes, and multiline descriptions', () => {
    expect(parseCsv('\uFEFFtitle,description\r\n"a,b","first\r\n""second"""\r\n')).toEqual([
      ['title', 'description'],
      ['a,b', 'first\r\n"second"'],
    ]);
    expect(parseCsv('a,b\n1,')).toEqual([
      ['a', 'b'],
      ['1', ''],
    ]);
  });

  it('rejects malformed quoting, extra records, and ambiguous headers', () => {
    for (const raw of ['"open', 'mid"field', '"closed"junk'])
      expect(() => parseCsv(raw)).toThrow(CsvError);
    expect(() => parseCsv('a\na', 1)).toThrow(CsvError);
    expect(() => mapIssueCsv('title,TITLE\na,b', 'csv')).toThrow('Ambiguous');
    expect(() => mapIssueCsv('other\na', 'csv', JSON.parse('{"title":"__proto__"}'))).toThrow(
      'Missing',
    );
  });

  it('escapes spreadsheet formulas and round-trips them with explicit decoding', () => {
    for (const title of ['=2+2', '+cmd', '-1', '@SUM(1,2)', '  =2', "'=already literal"]) {
      const row = encodeCsvRow([title]);
      expect(parseCsv(row)[0]?.[0]).toBe("'" + title);
      expect(mapIssueCsv('title\r\n' + row, 'csv', {}, true)[0]).toMatchObject({
        values: { title: title.trim() },
      });
    }
  });

  it('maps vendor fields, overrides, repeated Jira labels, and dates', () => {
    expect(
      mapIssueCsv('Summary,Priority,Labels,Labels,Due Date\nA,Highest,one,two,9/Dec/26', 'jira')[0],
    ).toMatchObject({
      values: { title: 'A', priority: 1, labels: ['one', 'two'], dueDate: '2026-12-09' },
    });
    expect(
      mapIssueCsv('Name,Priority,Due Date,Estimate\nA,High,2026-12-09T00:00:00Z,2.5', 'linear', {
        title: 'Name',
      })[0],
    ).toMatchObject({ values: { title: 'A', priority: 2, dueDate: '2026-12-09', estimate: 2.5 } });
    expect(mapIssueCsv('title,dueDate,priority\nA,2026-02-31,=1+1', 'csv')[0]).toEqual({
      row: 2,
      errors: ['dueDate', 'priority'],
    });
  });
});

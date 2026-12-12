import { z } from 'zod';
import { keyBetween } from './logic.js';
import {
  dateOnlySchema,
  markdownSchema,
  PRIORITY_LABEL,
  PRIORITIES,
  titleSchema,
} from './model.js';

export const MAX_IMPORT_ROWS = 5_000;
export const ISSUE_CSV_FIELDS = [
  'title',
  'description',
  'status',
  'priority',
  'assigneeEmail',
  'labels',
  'dueDate',
  'estimate',
] as const;
export type IssueCsvField = (typeof ISSUE_CSV_FIELDS)[number];
export type CsvFormat = 'csv' | 'linear' | 'jira';

export class CsvError extends Error {
  constructor(
    public row: number,
    message: string,
  ) {
    super(message);
  }
}

/** Read RFC 4180 records, accepting both CRLF and LF separators and a UTF-8 BOM. */
export function parseCsv(raw: string, maxRecords = MAX_IMPORT_ROWS + 1): string[][] {
  const csv = raw.replace(/^\uFEFF/, '');
  const records: string[][] = [];
  let record: string[] = [];
  let start = 0;
  let state: 'field' | 'quoted' | 'closed' = 'field';
  const fail = (message: string): never => {
    throw new CsvError(records.length + 1, message);
  };
  const field = (end: number) => {
    const value = csv.slice(start, end);
    record.push(state === 'closed' ? value.slice(1, -1).replaceAll('""', '"') : value);
    if (record.length > 1_024) fail('Too many columns');
    state = 'field';
  };
  const row = () => {
    if (records.length === maxRecords) fail('CSV exceeds the record limit');
    records.push(record);
    record = [];
  };

  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (state === 'quoted') {
      if (char === '"') {
        if (csv[i + 1] === '"') i++;
        else state = 'closed';
      }
      continue;
    }
    if (char === ',' || char === '\r' || char === '\n') {
      field(i);
      if (char !== ',') {
        row();
        if (char === '\r' && csv[i + 1] === '\n') i++;
      }
      start = i + 1;
    } else if (state === 'closed') {
      fail('Unexpected character after closing quote');
    } else if (char === '"') {
      if (i !== start) fail('Unexpected quote in unquoted field');
      state = 'quoted';
    }
  }
  if (state === 'quoted') fail('Unclosed quoted field');
  if (start < csv.length || record.length) {
    field(csv.length);
    row();
  }
  return records;
}

const dangerous = /^[\s\uFEFF]*[=+\-@]/;
const needsCsvEscape = (cell: string) => {
  const content = cell.replace(/^'+/, '');
  return dangerous.test(content) || /^[\t\r\n]/.test(content);
};

export function encodeCsvRow(fields: readonly (string | number | null)[]): string {
  return (
    fields
      .map((cell) => {
        let value = cell == null ? '' : String(cell);
        if (needsCsvEscape(value)) value = "'" + value;
        return /[",\r\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value;
      })
      .join(',') + '\r\n'
  );
}

const unescapeCell = (cell: string) =>
  cell.startsWith("'") && needsCsvEscape(cell.slice(1)) ? cell.slice(1) : cell;

/** Reserve a prefix above existing manual order, with room for every row in the import. */
export const issueImportOrderPrefix = (lastOrder: string | null) =>
  keyBetween(lastOrder, null) + '1';
export const issueImportOrder = (prefix: string, offset: number) =>
  prefix + offset.toString(36).padStart(4, '0') + 'V';

const headers: Record<CsvFormat, Record<IssueCsvField, readonly string[]>> = {
  csv: {
    title: ['title'],
    description: ['description'],
    status: ['status'],
    priority: ['priority'],
    assigneeEmail: ['assigneeEmail', 'assignee email', 'assignee'],
    labels: ['labels'],
    dueDate: ['dueDate', 'due date'],
    estimate: ['estimate'],
  },
  linear: {
    title: ['title'],
    description: ['description'],
    status: ['status'],
    priority: ['priority'],
    assigneeEmail: ['assignee email', 'assignee'],
    labels: ['labels'],
    dueDate: ['due date'],
    estimate: ['estimate', 'points'],
  },
  jira: {
    title: ['summary'],
    description: ['description'],
    status: ['status'],
    priority: ['priority'],
    assigneeEmail: ['assignee email', 'assignee'],
    labels: ['labels'],
    dueDate: ['due date', 'duedate'],
    estimate: [
      'story points',
      'custom field (story points)',
      'custom field (story point estimate)',
      'estimate',
    ],
  },
};
const normalize = (value: string) => value.trim().toLowerCase();
const rowSchema = z.object({
  title: titleSchema,
  description: markdownSchema,
  status: z.string().max(100),
  assigneeEmails: z.array(z.string().max(320)).max(10),
  labels: z.array(z.string().min(1).max(60)).max(30),
  dueDate: dateOnlySchema
    .refine((date) => {
      const time = new Date(date);
      return Number.isFinite(time.valueOf()) && time.toISOString().slice(0, 10) === date;
    })
    .nullable(),
  estimate: z.number().min(0).max(1000).nullable(),
});
export type IssueCsvValues = z.infer<typeof rowSchema> & {
  priority: (typeof PRIORITIES)[number];
  /** Raw `Custom: <name>` cells keyed by the text after the prefix (resolved against field definitions on import). */
  custom: Record<string, string>;
};
export const CUSTOM_CSV_PREFIX = /^custom:\s*(.+)$/i;
export type IssueCsvRow =
  { row: number; values: IssueCsvValues } | { row: number; errors: string[] };
export type HeaderMapping = Partial<Record<IssueCsvField, string>>;

function list(value: string): string[] {
  if (value.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === 'string')) return parsed;
    } catch {
      /* A literal label may begin with an opening bracket. */
    }
  }
  return value
    .split(/[,;]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function date(value: string, format: CsvFormat) {
  if (!value) return null;
  if (format === 'linear' && /^\d{4}-\d{2}-\d{2}T/.test(value)) return value.slice(0, 10);
  if (format === 'jira') {
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return value.slice(0, 10);
    const match = /^(\d{1,2})\/([A-Za-z]{3})\/(\d{2}|\d{4})$/.exec(value);
    if (match) {
      const month =
        [
          'jan',
          'feb',
          'mar',
          'apr',
          'may',
          'jun',
          'jul',
          'aug',
          'sep',
          'oct',
          'nov',
          'dec',
        ].indexOf(match[2]!.toLowerCase()) + 1;
      return `${match[3]!.length === 2 ? '20' : ''}${match[3]}-${String(month).padStart(2, '0')}-${match[1]!.padStart(2, '0')}`;
    }
  }
  return value;
}

export function mapIssueCsv(
  raw: string,
  format: CsvFormat,
  mapping: HeaderMapping = {},
  escapedFormulas = false,
): IssueCsvRow[] {
  const [header, ...records] = parseCsv(raw);
  if (!header) throw new CsvError(1, 'CSV header is required');
  const columns = Object.fromEntries(
    ISSUE_CSV_FIELDS.map((field) => {
      const names = mapping[field] === undefined ? headers[format][field] : [mapping[field]];
      for (const name of names) {
        const matches = header.flatMap((entry, i) =>
          normalize(entry) === normalize(name) ? [i] : [],
        );
        if (!matches.length) continue;
        if (matches.length > 1 && field !== 'labels')
          throw new CsvError(1, `Ambiguous ${field} header`);
        return [field, matches] as const;
      }
      if (field === 'title' || mapping[field] !== undefined)
        throw new CsvError(1, `Missing ${field} header`);
      return [field, []] as const;
    }),
  ) as Record<IssueCsvField, number[]>;

  const customColumns = header.flatMap((entry, i) => {
    const m = CUSTOM_CSV_PREFIX.exec(entry.trim());
    return m ? [[m[1]!.trim(), i] as const] : [];
  });
  if (new Set(customColumns.map(([n]) => n.toLowerCase())).size !== customColumns.length)
    throw new CsvError(1, 'Duplicate custom field header');

  return records.map((record, index) => {
    const row = index + 2;
    if (record.length !== header.length) return { row, errors: ['columnCount'] };
    const cells = (field: IssueCsvField) =>
      columns[field]!.map((col) => {
        const value = record[col]!;
        return escapedFormulas ? unescapeCell(value) : value;
      });
    const cell = (field: IssueCsvField) => cells(field)[0] ?? '';
    const rawPriority = normalize(cell('priority'));
    const jiraPriority = ['none', 'highest', 'high', 'medium', 'low', 'lowest'].indexOf(
      rawPriority,
    );
    const priority =
      format === 'jira' && jiraPriority >= 0
        ? Math.min(jiraPriority, 4)
        : PRIORITIES.find(
            (p) =>
              String(p) === rawPriority ||
              normalize(PRIORITY_LABEL[p]) === rawPriority ||
              (!p && !rawPriority),
          );
    const rawEstimate = cell('estimate').trim();
    const result = rowSchema.safeParse({
      title: cell('title'),
      description: cell('description'),
      status: cell('status').trim(),
      assigneeEmails: list(cell('assigneeEmail')),
      labels: [
        ...new Set(
          cells('labels').flatMap((value) =>
            format === 'jira' && columns.labels!.length > 1
              ? value.trim()
                ? [value.trim()]
                : []
              : list(value),
          ),
        ),
      ],
      dueDate: date(cell('dueDate').trim(), format),
      estimate:
        rawEstimate === '' ? null : /^\d+(?:\.\d+)?$/.test(rawEstimate) ? Number(rawEstimate) : NaN,
    });
    if (!result.success || priority === undefined) {
      return {
        row,
        errors: [
          ...(result.error?.issues.map((issue) => String(issue.path[0])) ?? []),
          ...(priority === undefined ? ['priority'] : []),
        ],
      };
    }
    const custom = Object.fromEntries(
      customColumns.map(([name, col]) => [name, escapedFormulas ? unescapeCell(record[col]!) : record[col]!]),
    );
    return { row, values: { ...result.data, priority: priority as IssueCsvValues['priority'], custom } };
  });
}

import { teamKeySchema } from './model.js';
import { compareByCustomField, type CustomFieldDef } from './fields.js';
import type {
  Activity,
  Issue,
  IssueFilter,
  Priority,
  StatusCategory,
  WorkflowStatus,
} from './model.js';

// ---------------------------------------------------------------------------
// Issue identifiers
// ---------------------------------------------------------------------------
export function formatIdentifier(teamKey: string, number: number): string {
  return `${teamKey}-${number}`;
}

const IDENT_RE = /^([A-Z][A-Z0-9]{1,5})-(\d{1,9})$/;
export function parseIdentifier(s: string): { teamKey: string; number: number } | null {
  const m = IDENT_RE.exec(s.trim().toUpperCase());
  if (!m) return null;
  return { teamKey: m[1]!, number: Number(m[2]) };
}

/** Finds issue identifiers (e.g. in branch names / commit messages): "eng-12-fix-x" → ENG-12. */
export function extractIdentifiers(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/\b([A-Za-z][A-Za-z0-9]{1,5})-(\d{1,9})\b/g)) {
    out.add(`${m[1]!.toUpperCase()}-${m[2]}`);
  }
  return [...out];
}

// ---------------------------------------------------------------------------
// Fractional indexing (base-62 midpoint keys) for persistent manual ordering.
// Keys compare correctly with plain string comparison (database orderBy).
// ---------------------------------------------------------------------------
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const BASE = DIGITS.length;

/**
 * Returns a key strictly between `a` and `b` (null = open bound). Keys never end in '0',
 * so a midpoint always exists. Algorithm: midpoint of base-62 fractions (well-known
 * approach, cf. "fractional indexing" by David Greenspan; independently implemented).
 */
export function keyBetween(a: string | null, b: string | null): string {
  const lo = a ?? '';
  if (b !== null && lo >= b) throw new Error(`keyBetween: ${lo} >= ${b}`);
  if (lo.endsWith('0') || (b !== null && b.endsWith('0'))) throw new Error('keyBetween: trailing zero');
  return midpoint(lo, b);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // Shared prefix (treating missing digits of a as '0').
    let n = 0;
    while ((a[n] ?? '0') === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const da = a ? DIGITS.indexOf(a[0]!) : 0;
  const db = b !== null ? DIGITS.indexOf(b[0]!) : BASE;
  if (db - da > 1) return DIGITS[Math.round((da + db) / 2)]!;
  // Adjacent digits.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return DIGITS[da]! + midpoint(a.slice(1), null);
}

/** Generates n evenly spread keys between a and b. */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  const out: string[] = [];
  let prev = a;
  for (let i = 0; i < n; i++) {
    const k = keyBetween(prev, b);
    out.push(k);
    prev = k;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Search tokens: lowercase prefixes of words (bounded) for database array-contains
// prefix search. Full-text ranking happens client-side / via search provider.
// ---------------------------------------------------------------------------
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
}

export function buildSearchTokens(...parts: (string | null | undefined)[]): string[] {
  const tokens = new Set<string>();
  for (const part of parts) {
    if (!part) continue;
    for (const w of tokenize(part)) {
      // prefixes of length 2..min(len,10)
      for (let i = 2; i <= Math.min(w.length, 10); i++) tokens.add(w.slice(0, i));
      if (tokens.size >= 200) break;
    }
  }
  return [...tokens].slice(0, 200);
}

// ---------------------------------------------------------------------------
// Default workflow
// ---------------------------------------------------------------------------
export const DEFAULT_STATUSES: Omit<WorkflowStatus, 'id' | 'teamId'>[] = [
  { name: 'Backlog', category: 'backlog', color: '#94A3B8', position: 1, description: '' },
  { name: 'Todo', category: 'unstarted', color: '#64748B', position: 2, description: '' },
  { name: 'In Progress', category: 'started', color: '#EAB308', position: 3, description: '' },
  { name: 'In Review', category: 'started', color: '#22C55E', position: 4, description: '' },
  { name: 'Blocked', category: 'blocked', color: '#EF4444', position: 5, description: 'The agent could not do the task, or needs an answer' },
  { name: 'Done', category: 'completed', color: '#FD5F8E', position: 6, description: '' },
  { name: 'Canceled', category: 'canceled', color: '#6B7280', position: 7, description: '' },
];

/** The Blocked status for a team made before it existed: it sits between the in-progress and done states. */
export const blockedStatus = (id: string, teamId: string): WorkflowStatus => ({
  ...DEFAULT_STATUSES.find((s) => s.category === 'blocked')!, id, teamId, position: 4.5,
});

export const DEFAULT_LABELS = [
  { name: 'Bug', color: '#EF4444' },
  { name: 'Feature', color: '#38BDF8' },
  { name: 'Improvement', color: '#3B82F6' },
  { name: 'Documentation', color: '#14B8A6' },
];

export const CATEGORY_ORDER: Record<StatusCategory, number> = {
  triage: 0,
  backlog: 1,
  unstarted: 2,
  started: 3,
  blocked: 4,
  completed: 5,
  canceled: 6,
};

export interface StatusTransitionOptions {
  statusName?: string | null;
  isReview?: boolean;
}

/** Whether a workflow status represents "In Review" (by name, e.g. "In Review", "Review"). */
export function isReviewStatusName(name: string | null | undefined): boolean {
  return typeof name === 'string' && /review/i.test(name);
}

/** Timestamp and date side-effects of moving to a status. */
export function statusTransitionPatch(
  prev: Pick<Issue, 'statusCategory' | 'startedAt' | 'completedAt' | 'canceledAt'> & { dueDate?: string | null; startDate?: string | null },
  next: StatusCategory,
  now: number,
  options?: StatusTransitionOptions,
): Pick<Issue, 'statusCategory' | 'startedAt' | 'completedAt' | 'canceledAt'> & { dueDate?: string } {
  const enteringReview = options?.isReview ?? isReviewStatusName(options?.statusName);
  const base = {
    statusCategory: next,
    startedAt: next === 'started' ? (prev.startedAt ?? now) : next === 'completed' ? (prev.startedAt ?? now) : prev.startedAt,
    completedAt: next === 'completed' ? (prev.statusCategory === 'completed' ? prev.completedAt : now) : null,
    canceledAt: next === 'canceled' ? (prev.statusCategory === 'canceled' ? prev.canceledAt : now) : null,
  };
  if (enteringReview && !prev.dueDate) {
    const day = toLocalDateOnly(now);
    const dueDate = prev.startDate && prev.startDate > day ? prev.startDate : day;
    return { ...base, dueDate };
  }
  return base;
}

/**
 * A Todo task whose due date has passed, or that has no due date, goes back to the backlog.
 * `today` is a local `YYYY-MM-DD`; a task due today is still current.
 */
export function shouldMoveTodoToBacklog(
  issue: Pick<Issue, 'statusCategory' | 'dueDate' | 'archivedAt' | 'deletedAt'>,
  today: string,
): boolean {
  if (issue.statusCategory !== 'unstarted' || issue.archivedAt || issue.deletedAt) return false;
  return !issue.dueDate || issue.dueDate < today;
}

export interface ReviewDateInput {
  issue: Pick<Issue, 'statusId' | 'dueDate' | 'startDate' | 'createdAt' | 'startedAt' | 'updatedAt' | 'deletedAt'>;
  activities: readonly Pick<Activity, 'field' | 'to' | 'createdAt'>[];
  runs?: readonly { status: string; finishedAt?: number | null; updatedAt?: number }[];
  isReviewStatusId: (statusId: string) => boolean;
}

/**
 * Determines the YYYY-MM-DD dueDate to backfill for an existing issue that has no dueDate.
 * Uses the earliest timestamp when the task moved to an In Review status (from activity log,
 * then agent runs in review, then the issue's own timestamp if it is currently in In Review).
 */
export function resolveBackfillReviewDate(input: ReviewDateInput): string | null {
  const { issue, activities, runs = [], isReviewStatusId } = input;
  if (issue.dueDate || issue.deletedAt) return null;

  let movedAt: number | null = null;
  for (const a of activities) {
    if (a.field !== 'statusId' || typeof a.to !== 'string' || !isReviewStatusId(a.to)) continue;
    if (typeof a.createdAt === 'number' && Number.isFinite(a.createdAt)) {
      if (movedAt === null || a.createdAt < movedAt) movedAt = a.createdAt;
    }
  }
  if (movedAt === null) {
    for (const r of runs) {
      if (r.status !== 'review') continue;
      const at = r.finishedAt ?? r.updatedAt ?? null;
      if (typeof at === 'number' && Number.isFinite(at)) {
        if (movedAt === null || at < movedAt) movedAt = at;
      }
    }
  }
  if (movedAt === null && isReviewStatusId(issue.statusId)) {
    movedAt = issue.updatedAt ?? issue.startedAt ?? issue.createdAt;
  }
  if (movedAt === null) return null;

  const day = toLocalDateOnly(movedAt);
  return issue.startDate && issue.startDate > day ? issue.startDate : day;
}

export function isClosed(c: StatusCategory): boolean {
  return c === 'completed' || c === 'canceled';
}

// ---------------------------------------------------------------------------
// Filtering / sorting / grouping (client-side over bounded, already-authorized sets)
// ---------------------------------------------------------------------------
export function matchesFilter(issue: Issue, f: IssueFilter): boolean {
  if (!f.includeArchived && (issue.archivedAt || issue.deletedAt)) return false;
  if (f.teamIds?.length && !f.teamIds.includes(issue.teamId)) return false;
  if (f.statusIds?.length && !f.statusIds.includes(issue.statusId)) return false;
  if (f.statusCategories?.length && !f.statusCategories.includes(issue.statusCategory)) return false;
  if (f.priorities?.length && !f.priorities.includes(issue.priority)) return false;
  if (f.assigneeIds?.length) {
    const ok = f.assigneeIds.some((a) => (a === null ? issue.assigneeIds.length === 0 : issue.assigneeIds.includes(a)));
    if (!ok) return false;
  }
  if (f.labelIds?.length && !f.labelIds.some((l) => issue.labelIds.includes(l))) return false;
  if (f.projectIds?.length && !f.projectIds.includes(issue.projectId)) return false;
  if (f.cycleIds?.length && !f.cycleIds.includes(issue.cycleId)) return false;
  if (f.creatorIds?.length && !f.creatorIds.includes(issue.creatorId)) return false;
  if (f.customFields) {
    for (const [fieldId, wanted] of Object.entries(f.customFields)) {
      if (!wanted.length) continue;
      const v = issue.customFields?.[fieldId] ?? null;
      if (!wanted.some((w) => (w === null ? v === null : w === '__set' ? v !== null : v === w))) return false;
    }
  }
  if (f.dueBefore && (!issue.dueDate || issue.dueDate > f.dueBefore)) return false;
  if (f.dueAfter && (!issue.dueDate || issue.dueDate < f.dueAfter)) return false;
  if (f.text) {
    const q = f.text.trim().toLowerCase();
    if (q && !issue.title.toLowerCase().includes(q) && issue.identifier.toLowerCase() !== q && !issue.identifier.toLowerCase().startsWith(q)) {
      return false;
    }
  }
  return true;
}

const PRIORITY_SORT: Record<Priority, number> = { 1: 0, 2: 1, 3: 2, 4: 3, 0: 4 };

/** `field:<id>` orders by a custom field (needs the definitions passed to compareIssues). */
export type IssueOrder = 'manual' | 'priority' | 'updatedAt' | 'createdAt' | 'dueDate' | `field:${string}`;

export function compareIssues(order: IssueOrder, fields: readonly Pick<CustomFieldDef, 'id' | 'type' | 'options'>[] = []): (a: Issue, b: Issue) => number {
  if (order.startsWith('field:')) {
    const def = fields.find((d) => `field:${d.id}` === order);
    return def ? compareByCustomField(def, compareIssues('manual')) : compareIssues('manual');
  }
  return (a: Issue, b: Issue): number => {
    switch (order) {
      case 'priority':
        return PRIORITY_SORT[a.priority] - PRIORITY_SORT[b.priority] || b.updatedAt - a.updatedAt;
      case 'updatedAt':
        return b.updatedAt - a.updatedAt;
      case 'createdAt':
        return b.createdAt - a.createdAt;
      case 'dueDate':
        return (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999') || a.number - b.number;
      case 'manual':
      default:
        return a.sortOrder < b.sortOrder ? -1 : a.sortOrder > b.sortOrder ? 1 : a.number - b.number;
    }
  };
}

export function sortPriority(p: Priority): number {
  return PRIORITY_SORT[p];
}

// ---------------------------------------------------------------------------
// Relations: blocked-by cycle detection
// ---------------------------------------------------------------------------
/** Returns true if adding edge from→to to the "blocks" graph would create a cycle. */
export function wouldCreateCycle(edges: { from: string; to: string }[], from: string, to: string): boolean {
  if (from === to) return true;
  const adj = new Map<string, string[]>();
  for (const e of edges) adj.set(e.from, [...(adj.get(e.from) ?? []), e.to]);
  const stack = [to];
  const seen = new Set<string>();
  while (stack.length) {
    const n = stack.pop()!;
    if (n === from) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    stack.push(...(adj.get(n) ?? []));
  }
  return false;
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------
export function toDateOnly(d: Date): string {
  return d.toISOString().slice(0, 10);
}

/** Local calendar date YYYY-MM-DD for an epoch-ms timestamp (matches UI today()). */
export function toLocalDateOnly(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return toDateOnly(d);
}

export function isOverdue(issue: Pick<Issue, 'dueDate' | 'statusCategory'>, today: string): boolean {
  return !!issue.dueDate && issue.dueDate < today && !isClosed(issue.statusCategory);
}

/** Simple recurrence: FREQ=DAILY|WEEKLY|MONTHLY;INTERVAL=n → next date after `from`. */
export function nextRecurrence(rule: string, from: string): string | null {
  const parts = Object.fromEntries(rule.split(';').map((kv) => kv.split('=') as [string, string]));
  const interval = Math.max(1, Math.min(365, Number(parts.INTERVAL ?? 1) || 1));
  const d = new Date(`${from}T00:00:00Z`);
  switch (parts.FREQ) {
    case 'DAILY':
      d.setUTCDate(d.getUTCDate() + interval);
      break;
    case 'WEEKLY':
      d.setUTCDate(d.getUTCDate() + 7 * interval);
      break;
    case 'MONTHLY':
      d.setUTCMonth(d.getUTCMonth() + interval);
      break;
    default:
      return null;
  }
  return toDateOnly(d);
}

/** Suggests a free project key for a name, e.g. "Mobile App" → "MOBILE". */
export function suggestTeamKey(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = name.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/^[0-9]+/, '').slice(0, 6);
  const candidates = [base, `P${base}`.slice(0, 6), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => base.slice(0, 5) + n)];
  for (const c of candidates) if (teamKeySchema.safeParse(c).success && !used.has(c)) return c;
  let n = 2;
  while (used.has(`PX${n}`)) n++;
  return `PX${n}`;
}

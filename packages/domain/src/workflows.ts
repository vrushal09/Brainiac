/**
 * Workflows: a task, written in plain words, that belongs to a project and can run on a schedule (cron) or by hand.
 * An agent on this PC does the task and its report becomes a project document. Pure logic only; the server runs it.
 */
import { z } from 'zod';
import { idSchema } from './model.js';
import type { Issue } from './model.js';

export const MAX_PROJECT_WORKFLOWS = 20;
/** Most issues shown to the agent in one run's project snapshot. */
export const MAX_SNAPSHOT_ISSUES = 300;
export const MAX_TASK_LENGTH = 4000;
export const MAX_SECRETS = 20;
export const MAX_PACKAGES = 20;
export const MAX_SEND_TO = 10;
/** Where a run's report is posted: `workspace`, a project's chat (`team_<id>`) or a person (`user_<id>`, a direct message). */
export const SEND_TARGET = /^(workspace|(team|user)_[A-Za-z0-9_-]{1,128})$/;

/** A secret's name is the environment variable the agent reads it from. */
export const SECRET_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

const NPM_SPEC = /^(@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(@[A-Za-z0-9._^~-]+)?$/;
const PIP_SPEC = /^[A-Za-z0-9][A-Za-z0-9._-]*((==|>=|<=|~=)[A-Za-z0-9.*+!-]+)?$/;

/**
 * A dependency, written `npm:name` or `pip:name` (a version may follow: `npm:left-pad@1.3.0`, `pip:requests==2.31.0`).
 * The pattern is strict on purpose: the text ends up as an argument to an installer on every PC that runs the workflow.
 */
export function parsePackage(text: string): { manager: 'npm' | 'pip'; spec: string } | { error: string } {
  const [, manager, spec = ''] = /^(npm|pip):(.+)$/.exec(text.trim()) ?? [];
  if (manager === 'npm' && NPM_SPEC.test(spec)) return { manager, spec };
  if (manager === 'pip' && PIP_SPEC.test(spec)) return { manager, spec };
  return { error: `“${text.trim().slice(0, 60)}” is not a package. Write npm:name or pip:name, for example npm:left-pad or pip:requests==2.31.0.` };
}

// ---------------------------------------------------------------------------------------------- cron

interface Field { min: number; max: number; values: Set<number>; any: boolean }
export interface CronSchedule { minute: Field; hour: Field; dom: Field; month: Field; dow: Field }

function parseField(text: string, min: number, max: number, name: string): Field {
  const values = new Set<number>();
  for (const part of text.split(',')) {
    const [range = '', stepText] = part.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Bad step in ${name}`);
    let from: number; let to: number;
    if (range === '*') { from = min; to = max; }
    else if (/^\d+$/.test(range)) { from = Number(range); to = stepText === undefined ? from : max; }
    else if (/^\d+-\d+$/.test(range)) { [from, to] = range.split('-').map(Number) as [number, number]; }
    else throw new Error(`Bad ${name}`);
    if (from < min || to > max || from > to) throw new Error(`${name} must be ${min}–${max}`);
    for (let v = from; v <= to; v += step) values.add(v);
  }
  return { min, max, values, any: text === '*' };
}

/** Five fields: minute hour day-of-month month day-of-week (0 or 7 = Sunday). Throws a readable error. */
export function parseCron(expr: string): CronSchedule {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) throw new Error('Use five fields: minute hour day month weekday');
  const [m, h, d, mo, w] = parts as [string, string, string, string, string];
  const dow = parseField(w, 0, 7, 'weekday');
  if (dow.values.has(7)) { dow.values.add(0); dow.values.delete(7); }
  return { minute: parseField(m, 0, 59, 'minute'), hour: parseField(h, 0, 23, 'hour'), dom: parseField(d, 1, 31, 'day'), month: parseField(mo, 1, 12, 'month'), dow };
}

export function isValidCron(expr: string): boolean {
  try { parseCron(expr); return true; } catch { return false; }
}

function dayMatches(s: CronSchedule, date: Date): boolean {
  if (!s.month.values.has(date.getMonth() + 1)) return false;
  const dom = s.dom.values.has(date.getDate());
  const dow = s.dow.values.has(date.getDay());
  // Standard cron: when both day fields are restricted, either one is enough.
  if (!s.dom.any && !s.dow.any) return dom || dow;
  return dom && dow;
}

/** The first run time strictly after `after`, in the PC's local time zone. Null when none in the next 5 years. */
export function nextCronRun(expr: string, after: number): number | null {
  const s = parseCron(expr);
  const cursor = new Date(after);
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  const limit = after + 5 * 366 * 86_400_000;
  while (cursor.getTime() <= limit) {
    if (!dayMatches(s, cursor)) { cursor.setHours(0, 0, 0, 0); cursor.setDate(cursor.getDate() + 1); continue; }
    if (!s.hour.values.has(cursor.getHours())) { cursor.setMinutes(0, 0, 0); cursor.setHours(cursor.getHours() + 1); continue; }
    if (!s.minute.values.has(cursor.getMinutes())) { cursor.setMinutes(cursor.getMinutes() + 1); continue; }
    return cursor.getTime();
  }
  return null;
}


// ---------------------------------------------------------------------------------------------- plain English

const DAYS: Record<string, number> = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const pad2 = (n: number) => String(n).padStart(2, '0');
const clock = (h: number, m: number) => `${h % 12 === 0 ? 12 : h % 12}:${pad2(m)} ${h < 12 ? 'AM' : 'PM'}`;

/** "9", "9am", "9:30 pm", "21:00", "noon", "midnight" → hour and minute, or null. */
function parseTime(text: string): { h: number; m: number } | null {
  if (/\bnoon\b/.test(text)) return { h: 12, m: 0 };
  if (/\bmidnight\b/.test(text)) return { h: 0, m: 0 };
  const found = /\b(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?(?!\d)/.exec(text.replace(/\b\d{1,2}(st|nd|rd|th)\b/g, ''));
  if (!found) return null;
  let h = Number(found[1]);
  const m = found[2] ? Number(found[2]) : 0;
  const mer = found[3]?.[0];
  if (m > 59) return null;
  if (mer) { if (h < 1 || h > 12) return null; h = (h % 12) + (mer === 'p' ? 12 : 0); }
  else if (h > 23) return null;
  return { h, m };
}

export type ParsedSchedule = { cron: string; label: string } | { error: string };

/**
 * Reads a schedule written in plain English ("every weekday at 9am", "every 15 minutes", "monthly on the 1st at 8:30")
 * or as a five-field cron expression. Anything it does not understand is an error, never a guess.
 */
export function parseSchedule(input: string): ParsedSchedule {
  const text = input.trim().toLowerCase().replace(/[,.]+(?=\s|$)/g, ' ').replace(/\s+/g, ' ');
  if (!text) return { error: 'Write when it should run' };
  if (/^[\d*/,-]+( [\d*/,-]+){4}$/.test(text)) {
    return isValidCron(text) ? { cron: text, label: describeCron(text) } : { error: 'That cron expression is not valid' };
  }
  const bad: ParsedSchedule = { error: 'I did not understand that. Try “every day at 9am”, “every Monday at 8:30”, “weekdays at 6pm” or “every 15 minutes”.' };
  let m = /^(?:every|each) (\d+) (minute|minutes|min|mins)$/.exec(text);
  if (m) { const n = Number(m[1]); return n >= 1 && n <= 59 ? { cron: `*/${n} * * * *`, label: `Every ${n} minute${n === 1 ? '' : 's'}` } : bad; }
  if (/^(?:every|each) minute$/.test(text)) return { cron: '* * * * *', label: 'Every minute' };
  m = /^(?:every|each) (\d+) (hour|hours|hr|hrs)$/.exec(text);
  if (m) { const n = Number(m[1]); return n >= 1 && n <= 23 ? { cron: `0 */${n} * * *`, label: `Every ${n} hour${n === 1 ? '' : 's'}` } : bad; }
  if (/^(?:hourly|every hour|each hour)$/.test(text)) return { cron: '0 * * * *', label: 'Every hour' };

  const time = parseTime(text) ?? { h: 9, m: 0 };
  const at = clock(time.h, time.m);
  const rest = text.replace(/\b(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?/g, ' ').replace(/\b(noon|midnight)\b/g, ' ').replace(/\s+/g, ' ').trim();
  const hm = `${time.m} ${time.h}`;

  // Day of month: "monthly", "on the 15th", "1st of the month".
  const dom = /\b(\d{1,2})(?:st|nd|rd|th)\b/.exec(text);
  if (/\b(monthly|month)\b/.test(rest) || dom) {
    const day = dom ? Number(dom[1]) : 1;
    if (day < 1 || day > 31) return bad;
    return { cron: `${hm} ${day} * *`, label: `Monthly on day ${day} at ${at}` };
  }
  if (/\b(?:weekdays?|mon(?:day)?\s*(?:to|-|through)\s*fri(?:day)?|workdays?)\b/.test(rest)) return { cron: `${hm} * * 1-5`, label: `Weekdays at ${at}` };
  if (/\bweekends?\b/.test(rest)) return { cron: `${hm} * * 0,6`, label: `Weekends at ${at}` };
  const days = [...new Set([...rest.matchAll(/\b(sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?)\b/g)].map((d) => DAYS[d[1]!]!))].sort((a, b) => a - b);
  if (days.length) return { cron: `${hm} * * ${days.join(',')}`, label: `${days.map((d) => DAY_NAMES[d]).join(', ')} at ${at}` };
  if (/\b(weekly|week)\b/.test(rest)) return { cron: `${hm} * * 1`, label: `Mondays at ${at}` };
  if (/^(?:(?:every|each) day|daily|everyday|every day)?$/.test(rest) && (rest || /\bat\b|\d|noon|midnight/.test(text))) return { cron: `${hm} * * *`, label: `Every day at ${at}` };
  return bad;
}

export function describeCron(expr: string): string {
  return expr.trim().replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------------------------- definition

export const workflowFields = {
  name: z.string().trim().min(1).max(80),
  /** What to do, in the author's own words. The agent gets this text as its job. */
  task: z.string().trim().min(10, 'Describe the task in a sentence or more').max(MAX_TASK_LENGTH),
  /** When to run, in plain English or cron. Empty: runs only by hand. */
  schedule: z.string().trim().max(200),
  /** Lets the agent run shell commands (for example to query a database). Off unless chosen. */
  allowCommands: z.boolean(),
  /**
   * Secrets the task needs, such as a database key. Each becomes an environment variable for the agent. They are kept
   * encrypted on this PC and never sent back to the page; on an edit, an empty value keeps the saved one.
   */
  secrets: z.array(z.strictObject({ name: z.string().regex(SECRET_NAME, 'Use capital letters, digits and _ (for example SUPABASE_KEY)'), value: z.string().max(4000) })).max(MAX_SECRETS)
    .refine((list) => new Set(list.map((x) => x.name)).size === list.length, 'Each secret needs its own name'),
  /** Tools the task needs; installed on the PC that runs it, only for this workflow. */
  packages: z.array(z.string().trim().max(120).refine((p) => !('error' in parsePackage(p)), 'Write npm:name or pip:name')).max(MAX_PACKAGES),
  enabled: z.boolean(),
  /** Chats that get each run's report. */
  sendTo: z.array(z.string().regex(SEND_TARGET)).max(MAX_SEND_TO),
};

/** A new workflow fills in what was left out. An update (below) must not: it changes only what it sends. */
export const workflowCreateSchema = z.strictObject({
  ...workflowFields,
  schedule: workflowFields.schedule.default(''),
  allowCommands: workflowFields.allowCommands.default(false),
  secrets: workflowFields.secrets.default([]),
  packages: workflowFields.packages.default([]),
  enabled: workflowFields.enabled.default(true),
  sendTo: workflowFields.sendTo.default([]),
});
export const workflowUpdateSchema = z.strictObject(Object.fromEntries(Object.entries(workflowFields).map(([k, v]) => [k, v.optional()])) as {
  [K in keyof typeof workflowFields]: z.ZodOptional<(typeof workflowFields)[K]>;
});

export interface Workflow {
  id: string;
  teamId: string;
  /** Copied from the project so a private project's workflows stay hidden from people outside it. */
  teamPrivate: boolean;
  name: string;
  task: string;
  /** As the author wrote it; '' when it runs by hand only. */
  schedule: string;
  /** The same schedule as cron, worked out by the server. Null when there is none. */
  cron: string | null;
  allowCommands: boolean;
  /** Names only: the values are encrypted and stay on the server. */
  secretNames: string[];
  packages: string[];
  /** Chats that get each run's report (SEND_TARGET). Absent on older workflows. */
  sendTo?: string[];
  /** The schedule is on. Ignored when there is no schedule. */
  enabled: boolean;
  /** 'testing' while the first check run is going, 'failed' when it did not work, 'passed' once it is a real workflow. */
  test: 'testing' | 'failed' | 'passed';
  testError: string | null;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  nextRunAt: number | null;
  lastRunAt: number | null;
  lastStatus: 'ok' | 'error' | null;
  lastError: string | null;
  lastSummary: string | null;
  runCount: number;
  /** The report document, once one has been written. */
  documentId?: string | null;
  /** Other documents the agent wrote, by file name. */
  extraDocuments?: Record<string, string>;
  /** Run in progress right now. */
  runningSince?: number | null;
}

export interface WorkflowRun {
  id: string;
  at: number;
  manual: boolean;
  test: boolean;
  status: 'ok' | 'error';
  /** The first line of the agent's report. */
  summary: string;
  error: string | null;
  /** Titles of the documents this run wrote or updated. */
  documents: string[];
  /** Ids of those documents, in the same order: the Docs page shows them. Absent on older runs. */
  documentIds?: string[];
  /** What the agent answered in this run (the report as it was then), cut at MAX_RUN_OUTPUT. Absent on older runs. */
  output?: string;
  /** Why the report did not reach some of the chats it should have gone to. */
  sendError?: string | null;
  durationMs: number;
}

export const MAX_RUN_OUTPUT = 20_000;

export interface WorkflowChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export const workflowChatUpdateSchema = z.strictObject({
  name: workflowFields.name.optional(),
  task: workflowFields.task.optional(),
  schedule: workflowFields.schedule.optional(),
  allowCommands: workflowFields.allowCommands.optional(),
  packages: workflowFields.packages.optional(),
  enabled: workflowFields.enabled.optional(),
});

export type WorkflowChatPatch = z.infer<typeof workflowChatUpdateSchema>;

export interface WorkflowChatResult {
  reply: string;
  updated: boolean;
  changes?: WorkflowChatPatch;
  updateError?: string;
}

export const workflowActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('create'), workspaceId: idSchema, teamId: idSchema, workflow: workflowCreateSchema }),
  z.strictObject({ action: z.literal('update'), workspaceId: idSchema, workflowId: idSchema, workflow: workflowUpdateSchema }),
  z.strictObject({ action: z.literal('delete'), workspaceId: idSchema, workflowId: idSchema }),
  z.strictObject({ action: z.literal('run'), workspaceId: idSchema, workflowId: idSchema }),
  z.strictObject({ action: z.literal('chat'), workspaceId: idSchema, workflowId: idSchema, message: z.string().trim().min(1).max(4000), history: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().max(4000) })).max(12) }),
]);
export type WorkflowAction = z.input<typeof workflowActionSchema>;

// ---------------------------------------------------------------------------------------------- what the agent is given

export type SnapshotIssue = Pick<Issue, 'identifier' | 'title' | 'statusId' | 'statusCategory' | 'priority' | 'assigneeIds' | 'dueDate' | 'updatedAt' | 'completedAt'>;
const PRIORITY_NAME: Record<number, string> = { 0: 'none', 1: 'urgent', 2: 'high', 3: 'medium', 4: 'low' };
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The agent's whole job: the task, the project it belongs to and a compact list of the project's issues. */
export function buildWorkflowPrompt(o: {
  name: string; task: string; project: string; now: number; manual: boolean; allowCommands: boolean;
  issues: readonly SnapshotIssue[]; total: number; statusName: (id: string) => string; personName: (id: string) => string;
  secretNames?: readonly string[]; packages?: readonly string[];
  /** The folder on this PC with the project's code, when one is chosen: the agent works there, and `outputs` is where its notes go. */
  folder?: string; outputs?: string;
}): string {
  const shown = [...o.issues].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SNAPSHOT_ISSUES);
  const rows = shown.map((i) => [i.identifier, i.title.replace(/\s+/g, ' ').slice(0, 120), o.statusName(i.statusId), PRIORITY_NAME[i.priority] ?? 'none',
    i.assigneeIds.map(o.personName).join('+') || '-', i.dueDate ?? '-', isoDay(i.updatedAt), i.completedAt ? isoDay(i.completedAt) : '-'].join(' | '));
  const where = o.folder ? [
    `- You are in the project’s own folder on this PC: ${o.folder}. Work here. Do not clone the repository or make another copy or worktree of it.`,
    '- Change the project’s files only when the task asks for it. Leave changes that are already there as they are, and do not commit, push, reset or stash unless the task says so.',
    `- For longer research or extra notes, write Markdown files into ${o.outputs}; each file is saved as its own document. Where the task says \`outputs/\` or “run folder”, it means that folder, not one in the project.`,
  ] : ['- For longer research or extra notes, write Markdown files into the `outputs/` folder here; each file is saved as its own document.'];
  return [
    `You are running the workflow “${o.name}” for the project “${o.project}” in Brainiac, a project manager. It was started ${o.manual ? 'by hand' : 'by its schedule'} on ${isoDay(o.now)}.`,
    '', '## The task', '', o.task, '',
    '## How to answer', '',
    '- Do the task, then write the result as a clear Markdown report. Your final message is the report; it is saved as a document on the project’s Docs page.',
    '- Start with a one-line summary. Be specific; cite issue identifiers.',
    ...where,
    `- You ${o.allowCommands ? 'may run shell commands when the task needs them' : 'cannot run shell commands'}. You cannot change Brainiac’s own data. Do not change files outside ${o.folder ? 'these two folders' : 'this folder'}.`,
    '- If the task cannot be done, say plainly why and finish with a line starting `FAILED:`.',
    ...(o.secretNames?.length ? [`- Secrets are set as environment variables: ${o.secretNames.join(', ')}. Use them by name (for example $${o.secretNames[0]}). Never print, quote or save their values, not even in a report or a file.`] : []),
    ...(o.packages?.length ? [`- Installed for this workflow and ready to use: ${o.packages.join(', ')}.`] : []),
    '', `## The project’s issues (${shown.length} of ${o.total}, newest update first)`, '',
    'identifier | title | status | priority | assignees | due | updated | completed', ...rows,
  ].join('\n');
}

/** A short title for a document from a file name: "market-research.md" → "market research". */
export const docTitleFromFile = (file: string) => file.replace(/\.md$/i, '').replace(/[-_]+/g, ' ').trim().slice(0, 80) || 'Notes';

// ---------------------------------------------------------------------------------------------- edit chat

const MAX_CHAT_REPORT_CHARS = 6000;
const MAX_CHAT_RUN_OUTPUT_CHARS = 2500;
const MAX_CHAT_FILE_CHARS = 3000;

/** Prompt for the workflow edit/debug chat: gives the agent full workflow context, errors, files and conversation history. */
export function buildWorkflowChatPrompt(o: {
  workflow: Pick<Workflow, 'name' | 'task' | 'schedule' | 'cron' | 'allowCommands' | 'secretNames' | 'packages' | 'enabled' | 'test' | 'testError' | 'lastStatus' | 'lastError' | 'lastSummary' | 'runCount'>;
  project: string;
  /** The project's folder on this PC, where runs work. */
  folder?: string | null;
  recentRuns: readonly Pick<WorkflowRun, 'at' | 'manual' | 'test' | 'status' | 'summary' | 'error' | 'output' | 'documents' | 'durationMs'>[];
  report?: { title: string; content: string } | null;
  files?: readonly { name: string; content: string }[];
  history: readonly WorkflowChatMessage[];
  message: string;
}): string {
  const { workflow: w } = o;
  const lines: string[] = [
    `You are helping the user inspect, debug, and modify the Brainiac workflow “${w.name}” in the project “${o.project}”.`,
    'A copy of this workflow definition (`workflow.json`) and its latest report/output files are also in the current working directory if you want to inspect them.',
    '',
    '## Current workflow definition',
    `- Name: ${w.name}`,
    `- Schedule: ${w.schedule || '(manual only)'}${w.cron ? ` (cron: ${w.cron})` : ''}`,
    `- Enabled: ${w.enabled ? 'yes' : 'no'}`,
    `- Allow commands: ${w.allowCommands ? 'yes' : 'no'}`,
    `- Packages: ${w.packages?.length ? w.packages.join(', ') : '(none)'}`,
    `- Runs work in: ${o.folder ?? 'an empty folder of their own (no folder is chosen for this project’s code on this PC)'}. Brainiac sets this from the project’s settings; the task cannot change it.`,
    `- Secrets configured (names only): ${w.secretNames?.length ? w.secretNames.join(', ') : '(none)'}`,
    `- Status: check=${w.test}${w.testError ? ` (${w.testError})` : ''}, lastStatus=${w.lastStatus ?? 'none'}${w.lastError ? ` (${w.lastError})` : ''}, runs=${w.runCount}`,
    '',
    '### Task',
    w.task,
  ];

  if (o.recentRuns.length > 0) {
    lines.push('', '## Recent runs (newest first)');
    o.recentRuns.slice(0, 3).forEach((r, idx) => {
      const kind = r.test ? 'test' : r.manual ? 'manual' : 'scheduled';
      lines.push(`### Run ${idx + 1} (${isoDay(r.at)}, ${kind}, ${r.status}, ${Math.round(r.durationMs / 1000)}s)`);
      if (r.error) lines.push(`Error: ${r.error}`);
      if (r.summary) lines.push(`Summary: ${r.summary}`);
      if (r.documents.length) lines.push(`Documents: ${r.documents.join(', ')}`);
      if (idx === 0 && r.output) {
        lines.push('Output:', r.output.slice(0, MAX_CHAT_RUN_OUTPUT_CHARS));
      }
    });
  }

  if (o.report?.content) {
    lines.push('', `## Latest report document (${o.report.title})`, o.report.content.slice(0, MAX_CHAT_REPORT_CHARS));
  }

  if (o.files?.length) {
    lines.push('', '## Workflow output files');
    for (const f of o.files.slice(0, 5)) {
      lines.push(`### ${f.name}`, f.content.slice(0, MAX_CHAT_FILE_CHARS));
    }
  }

  lines.push(
    '',
    '## How to answer',
    '- Explain clearly what is wrong or what you recommend.',
    '- When the user asks to fix or modify the workflow (task instructions, name, schedule, allowCommands, packages, or enabled), include ONE fenced JSON block labeled `workflow-update` at the end of your reply containing ONLY the fields to change:',
    '```workflow-update',
    '{"task": "Updated task instructions...", "schedule": "every Monday at 9am"}',
    '```',
    '- Valid keys for `workflow-update`: `name` (1-80 chars), `task` (10-4000 chars), `schedule` (plain English like "every weekday at 9am", 5-field cron, or "" for manual only), `allowCommands` (boolean), `packages` (array of "npm:name" or "pip:name"), `enabled` (boolean).',
    '- If the workflow needs `packages` or `secrets`, `allowCommands` must be `true`. Never ask for or invent secret values in chat; tell the user to set secret values in the workflow settings dialog.',
    '- If the user is only asking a question or wants diagnosis without editing yet, answer without a `workflow-update` block.',
  );

  if (o.history.length > 0) {
    lines.push('', '## Conversation so far');
    for (const turn of o.history.slice(-12)) {
      lines.push(`${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`);
    }
  }

  lines.push('', '## User message', o.message);
  return lines.join('\n');
}

const UPDATE_BLOCK = /```workflow-update\s*([\s\S]*?)```/i;

/** Extracts an optional `workflow-update` JSON block from the agent's chat reply and validates it. */
export function parseWorkflowChatReply(raw: string): { reply: string; patch: WorkflowChatPatch | null; error?: string } {
  const match = UPDATE_BLOCK.exec(raw);
  const cleaned = raw.replace(UPDATE_BLOCK, '').trim();
  if (!match) return { reply: cleaned || raw.trim(), patch: null };
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(match[1]!.trim());
  } catch {
    return { reply: cleaned || 'Could not apply the suggested workflow change.', patch: null, error: 'The suggested update was not valid JSON' };
  }
  const res = workflowChatUpdateSchema.safeParse(parsedJson);
  if (!res.success) {
    return { reply: cleaned || 'Could not apply the suggested workflow change.', patch: null, error: res.error.issues[0]?.message ?? 'Invalid workflow update' };
  }
  const patch = Object.fromEntries(Object.entries(res.data).filter(([, v]) => v !== undefined)) as WorkflowChatPatch;
  if (Object.keys(patch).length === 0) return { reply: cleaned, patch: null };
  if (patch.schedule && patch.schedule.trim()) {
    const sched = parseSchedule(patch.schedule);
    if ('error' in sched) return { reply: cleaned || 'Could not apply the suggested workflow change.', patch: null, error: sched.error };
  }
  return { reply: cleaned || 'Workflow updated.', patch };
}

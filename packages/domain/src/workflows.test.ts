import { describe, expect, it } from 'vitest';
import { buildWorkflowChatPrompt, buildWorkflowPrompt, docTitleFromFile, isValidCron, nextCronRun, parsePackage, parseSchedule, parseWorkflowChatReply, SECRET_NAME, workflowCreateSchema, workflowUpdateSchema, type SnapshotIssue } from './workflows.js';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe('cron', () => {
  it('accepts and rejects expressions', () => {
    for (const ok of ['* * * * *', '0 9 * * 1-5', '*/15 * * * *', '0 0 1,15 * *', '30 8 * * 7']) expect(isValidCron(ok)).toBe(true);
    for (const bad of ['', '* * * *', '60 * * * *', '* 24 * * *', '*/0 * * * *', 'a b c d e', '5-1 * * * *']) expect(isValidCron(bad)).toBe(false);
  });
  it('finds the next run after a time', () => {
    expect(nextCronRun('0 9 * * *', at(2026, 12, 15, 8, 30))).toBe(at(2026, 12, 15, 9));
    expect(nextCronRun('0 9 * * *', at(2026, 12, 15, 9, 0))).toBe(at(2026, 12, 16, 9));
    expect(nextCronRun('*/15 * * * *', at(2026, 12, 15, 10, 7))).toBe(at(2026, 12, 15, 10, 15));
  });
  it('handles weekdays, month days and either-day rule', () => {
    // 2026-12-15 is a Tuesday; the next Monday is the 21st.
    expect(nextCronRun('0 9 * * 1', at(2026, 12, 15, 10))).toBe(at(2026, 12, 21, 9));
    expect(nextCronRun('0 9 * * 1-5', at(2026, 12, 18, 10))).toBe(at(2026, 12, 21, 9));
    expect(nextCronRun('0 9 1 * *', at(2026, 12, 15))).toBe(at(2027, 1, 1, 9));
    // day 20 OR Monday: the 20th is a Sunday, Monday the 21st comes after.
    expect(nextCronRun('0 9 20 * 1', at(2026, 12, 15, 10))).toBe(at(2026, 12, 20, 9));
  });
  it('returns null for a date that never happens', () => {
    expect(nextCronRun('0 0 31 2 *', at(2026, 1, 1))).toBeNull();
  });
});


describe('parseSchedule', () => {
  const cron = (t: string) => { const r = parseSchedule(t); return 'cron' in r ? r.cron : r.error; };
  it('reads plain English', () => {
    expect(cron('every day at 9am')).toBe('0 9 * * *');
    expect(cron('Every day')).toBe('0 9 * * *');
    expect(cron('daily at 6:30 pm')).toBe('30 18 * * *');
    expect(cron('every weekday at 8:15')).toBe('15 8 * * 1-5');
    expect(cron('weekdays at 6pm')).toBe('0 18 * * 1-5');
    expect(cron('every Monday at 8:30')).toBe('30 8 * * 1');
    expect(cron('every monday and thursday at noon')).toBe('0 12 * * 1,4');
    expect(cron('mon, wed, fri at 7am')).toBe('0 7 * * 1,3,5');
    expect(cron('weekends at 10')).toBe('0 10 * * 0,6');
    expect(cron('every 15 minutes')).toBe('*/15 * * * *');
    expect(cron('hourly')).toBe('0 * * * *');
    expect(cron('every 2 hours')).toBe('0 */2 * * *');
    expect(cron('monthly on the 1st at 8:30')).toBe('30 8 1 * *');
    expect(cron('on the 15th')).toBe('0 9 15 * *');
    expect(cron('every night at midnight')).toMatch(/did not understand/);
    expect(cron('weekly')).toBe('0 9 * * 1');
  });
  it('accepts cron and rejects nonsense', () => {
    expect(cron('*/5 * * * *')).toBe('*/5 * * * *');
    expect(cron('99 * * * *')).toMatch(/not valid/);
    expect(cron('')).toMatch(/Write when/);
    expect(cron('whenever you like')).toMatch(/did not understand/);
    expect(cron('every 90 minutes')).toMatch(/did not understand/);
    expect(cron('at 25:00 every day')).toMatch(/did not understand|9 \* \* \*/);
  });
  it('every parsed schedule has a next run', () => {
    for (const t of ['every day at 9am', 'weekdays at 6pm', 'monthly', 'every 15 minutes']) expect(nextCronRun(cron(t), at(2026, 12, 15, 10))).not.toBeNull();
  });
});

describe('workflow schema', () => {
  const base = { name: 'Weekly check', task: 'List every overdue issue and who owns it.' };
  it('fills defaults', () => {
    expect(workflowCreateSchema.parse(base)).toMatchObject({ enabled: true, schedule: '', allowCommands: false });
  });
  it('rejects bad input', () => {
    expect(workflowCreateSchema.safeParse({ ...base, task: 'short' }).success).toBe(false);
    expect(workflowCreateSchema.safeParse({ ...base, name: ' ' }).success).toBe(false);
    expect(workflowCreateSchema.safeParse({ ...base, emails: ['a@b.co'] }).success).toBe(false);
  });
});

describe('buildWorkflowPrompt', () => {
  const issue = (o: Partial<SnapshotIssue>): SnapshotIssue => ({ identifier: 'P-1', title: 'Fix | it', statusId: 's', statusCategory: 'started', priority: 2, assigneeIds: ['u'], dueDate: '2026-12-01', updatedAt: at(2026, 12, 10), completedAt: null, ...o });
  it('contains the task, the project and the issues', () => {
    const p = buildWorkflowPrompt({ name: 'Weekly', task: 'Check the database for stale rows.', project: 'Alpha', now: at(2026, 12, 15), manual: false, allowCommands: false,
      issues: [issue({}), issue({ identifier: 'P-2', updatedAt: at(2026, 12, 14) })], total: 2, statusName: () => 'Doing', personName: () => 'Sam' });
    expect(p).toContain('Check the database for stale rows.');
    expect(p).toContain('“Alpha”');
    expect(p.indexOf('P-2 |')).toBeLessThan(p.indexOf('P-1 |'));
    expect(p).toContain('P-1 | Fix | it | Doing | high | Sam | 2026-12-01');
    expect(p).toContain('cannot run shell commands');
  });
  it('sends the agent to the project’s folder when one is chosen', () => {
    const o = { name: 'n', task: 'Fix the bugs you find.', project: 'P', now: 0, manual: true, allowCommands: true, issues: [], total: 0, statusName: () => '', personName: () => '' };
    const p = buildWorkflowPrompt({ ...o, folder: 'D:\\code\\web', outputs: 'C:\\data\\outputs' });
    expect(p).toContain('D:\\code\\web. Work here. Do not clone');
    expect(p).toContain('C:\\data\\outputs');
    expect(p).toContain('outside these two folders');
    expect(buildWorkflowPrompt(o)).toContain('outside this folder');
  });
  it('titles documents from file names', () => {
    expect(docTitleFromFile('market-research_v2.md')).toBe('market research v2');
    expect(docTitleFromFile('.md')).toBe('Notes');
  });
});

describe('secrets and packages', () => {
  it('accepts npm and pip packages with a version and nothing that could be an option or a command', () => {
    expect(parsePackage('npm:left-pad@1.3.0')).toEqual({ manager: 'npm', spec: 'left-pad@1.3.0' });
    expect(parsePackage('npm:@supabase/supabase-js')).toEqual({ manager: 'npm', spec: '@supabase/supabase-js' });
    expect(parsePackage('pip:requests==2.31.0')).toEqual({ manager: 'pip', spec: 'requests==2.31.0' });
    for (const bad of ['requests', 'npm:--registry=http://evil', 'npm:a b', 'pip:x;whoami', 'pip:-r reqs.txt', 'npm:git+https://x/y', 'pip:http://x/y.whl', 'npm:']) expect('error' in parsePackage(bad), bad).toBe(true);
  });

  it('names secrets like environment variables', () => {
    expect(SECRET_NAME.test('SUPABASE_KEY')).toBe(true);
    for (const bad of ['supabase', '1KEY', 'A-B', '', 'A'.repeat(65)]) expect(SECRET_NAME.test(bad), bad).toBe(false);
  });

  it('tells the agent the names of the secrets, never their values', () => {
    const prompt = buildWorkflowPrompt({
      name: 'n', task: 'do it please now', project: 'P', now: 0, manual: true, allowCommands: true, issues: [], total: 0,
      statusName: () => '', personName: () => '', secretNames: ['SUPABASE_KEY'], packages: ['npm:left-pad'],
    });
    expect(prompt).toContain('SUPABASE_KEY');
    expect(prompt).toContain('npm:left-pad');
    expect(prompt).toContain('Never print');
  });
});

describe('updating a workflow', () => {
  it('changes only what it sends, so pausing keeps the schedule and the permission to run commands', () => {
    expect(workflowUpdateSchema.parse({ enabled: false })).toEqual({ enabled: false });
  });
  it('a new workflow fills in what was left out', () => {
    expect(workflowCreateSchema.parse({ name: 'n', task: 'do the thing now' })).toMatchObject({ schedule: '', allowCommands: false, secrets: [], packages: [], enabled: true });
  });
});

describe('workflow edit chat', () => {
  it('builds a prompt with workflow context, errors, runs, report and history', () => {
    const prompt = buildWorkflowChatPrompt({
      workflow: {
        name: 'Weekly check', task: 'List overdue issues.', schedule: 'every Monday at 9am', cron: '0 9 * * 1',
        allowCommands: false, secretNames: ['API_KEY'], packages: [], enabled: true, test: 'failed', testError: 'Missing filter',
        lastStatus: 'error', lastError: 'Timeout', lastSummary: null, runCount: 2,
      },
      project: 'Alpha',
      recentRuns: [{ at: at(2026, 12, 15, 9), manual: false, test: false, status: 'error', summary: '', error: 'Timeout', output: 'partial', documents: [], durationMs: 5000 }],
      report: { title: 'Weekly check', content: '# Old report' },
      files: [{ name: 'notes.md', content: 'Extra notes' }],
      history: [{ role: 'user', text: 'Why did it fail?' }, { role: 'assistant', text: 'It timed out.' }],
      message: 'Fix the task and run it on Tuesdays at 10am',
    });
    expect(prompt).toContain('Weekly check');
    expect(prompt).toContain('Alpha');
    expect(prompt).toContain('Missing filter');
    expect(prompt).toContain('Timeout');
    expect(prompt).toContain('# Old report');
    expect(prompt).toContain('Extra notes');
    expect(prompt).toContain('API_KEY');
    expect(prompt).toContain('Why did it fail?');
    expect(prompt).toContain('Fix the task and run it on Tuesdays at 10am');
    expect(prompt).toContain('workflow-update');
  });

  it('parses a clean reply without update block', () => {
    expect(parseWorkflowChatReply('It failed because commands were off.')).toEqual({
      reply: 'It failed because commands were off.',
      patch: null,
    });
  });

  it('extracts and validates a workflow-update block', () => {
    const raw = 'I updated the schedule and task.\n\n```workflow-update\n{"task":"List overdue issues sorted by priority.","schedule":"every Tuesday at 10am"}\n```';
    expect(parseWorkflowChatReply(raw)).toEqual({
      reply: 'I updated the schedule and task.',
      patch: { task: 'List overdue issues sorted by priority.', schedule: 'every Tuesday at 10am' },
    });
  });

  it('reports invalid JSON or invalid schedule without crashing', () => {
    const badJson = parseWorkflowChatReply('Here you go:\n```workflow-update\n{not json}\n```');
    expect(badJson.patch).toBeNull();
    expect(badJson.error).toMatch(/JSON/);

    const badSchedule = parseWorkflowChatReply('Updated:\n```workflow-update\n{"schedule":"whenever"}\n```');
    expect(badSchedule.patch).toBeNull();
    expect(badSchedule.error).toMatch(/did not understand/);

    const unknownField = parseWorkflowChatReply('Updated:\n```workflow-update\n{"secrets":[{"name":"X","value":"1"}]}\n```');
    expect(unknownField.patch).toBeNull();
    expect(unknownField.error).toBeTruthy();
  });
});

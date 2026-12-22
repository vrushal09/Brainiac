import { describe, expect, it } from 'vitest';
import { assignmentMessage, MAX_CHAT_REPORT, workflowReportMessage } from './auto-messages.js';

const task = { workspaceId: 'w1', identifier: 'OPS-1', title: 'Pay the\ninvoice', description: '', project: 'Ops', status: 'Todo', priority: 0, dueDate: null };

describe('assignmentMessage', () => {
  it('links the task and gives its details, leaving out what is not set', () => {
    expect(assignmentMessage(task)).toBe('I assigned you [OPS-1](/w1/issue/OPS-1): Pay the invoice\nProject: Ops · Status: Todo');
  });
  it('adds priority, due date and a short plain description', () => {
    const text = assignmentMessage({ ...task, priority: 1, dueDate: '2026-12-20', description: `## Steps\n**Now** ${'x'.repeat(500)}` });
    expect(text).toContain('Priority: Urgent · Due: 2026-12-20');
    expect(text).toContain('\n\nSteps\nNow x');
    expect(text.endsWith('…')).toBe(true);
  });
});

describe('workflowReportMessage', () => {
  it('quotes the report and links its document', () => {
    expect(workflowReportMessage({ name: 'Daily', project: 'Ops', failed: false, text: '# Summary\n\nAll good.', documentPath: '/w1/team/t/docs/d' }))
      .toBe('Workflow “Daily” (Ops) finished\n\nSummary\n\nAll good.\n\n[Open the full report](/w1/team/t/docs/d)');
  });
  it('cuts a long report and says when a run failed', () => {
    const text = workflowReportMessage({ name: 'Daily', project: 'Ops', failed: true, text: 'y'.repeat(9000), documentPath: null });
    expect(text).toContain('failed');
    expect(text.length).toBeLessThan(MAX_CHAT_REPORT + 100);
  });
});

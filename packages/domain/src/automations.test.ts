import { describe, expect, it } from 'vitest';
import {
  automationChainCanRun, automationCreateSchema, automationDayAfter, automationTestSchema, automationUpdateSchema,
  evaluateAutomation, type Automation, type AutomationEvent, type AutomationTrigger,
} from './automations.js';
import type { Issue } from './model.js';
import { can } from './roles.js';

const current = {
  teamId: 'eng', type: 'bug', title: 'Fix Login', description: 'User saw ERR_NETWORK', statusId: 'doing',
  statusCategory: 'started', priority: 2, assigneeIds: ['a'], labelIds: ['bug'], projectId: null,
  dueDate: '2026-12-11', archivedAt: null, deletedAt: null, draft: false,
} as Issue;
const previous = { ...current, statusId: 'todo', statusCategory: 'unstarted', priority: 0, assigneeIds: [], labelIds: [] } as Issue;
const definition = {
  name: 'Triage', enabled: true, trigger: { type: 'issue.created' },
  conditions: [], actions: [{ type: 'set_priority', priority: 1 }],
} satisfies Pick<Automation, 'name' | 'enabled' | 'trigger' | 'conditions' | 'actions'>;
const written = { type: 'issue.written' } as const;

describe('automation evaluation', () => {
  it.each<{
    trigger: AutomationTrigger; event: AutomationEvent; before?: Issue;
  }>([
    { trigger: { type: 'issue.created' }, event: written },
    { trigger: { type: 'issue.created' }, event: written, before: { ...current, draft: true } },
    { trigger: { type: 'issue.status_changed', from: { statusCategory: 'unstarted' }, to: { statusId: 'doing' } }, event: written, before: previous },
    { trigger: { type: 'issue.assigned' }, event: written, before: previous },
    { trigger: { type: 'issue.priority_changed' }, event: written, before: previous },
    { trigger: { type: 'issue.label_added' }, event: written, before: previous },
    { trigger: { type: 'comment.created' }, event: { type: 'comment.created' } },
    { trigger: { type: 'issue.due_soon', days: 2 }, event: { type: 'issue.due_soon', day: '2026-12-09' } },
    { trigger: { type: 'issue.due_soon', days: 0 }, event: { type: 'issue.due_soon', day: '2026-12-11' } },
  ])('matches $trigger.type', ({ trigger, event, before }) => {
    expect(evaluateAutomation({ ...definition, trigger }, event, before, current)).toEqual(definition.actions);
  });

  it('ignores removals, unchanged fields, mismatched status selectors, overdue issues and unrelated events', () => {
    for (const trigger of [
      { type: 'issue.assigned' }, { type: 'issue.label_added' }, { type: 'issue.priority_changed' },
    ] satisfies AutomationTrigger[]) {
      expect(evaluateAutomation({ ...definition, trigger }, written, current, { ...previous, priority: current.priority })).toEqual([]);
    }
    const status = { type: 'issue.status_changed', from: { statusCategory: 'backlog' }, to: { statusId: 'doing' } } as const;
    expect(evaluateAutomation({ ...definition, trigger: status }, written, previous, current)).toEqual([]);
    expect(evaluateAutomation({ ...definition, trigger: { type: 'comment.created' } }, written, previous, current)).toEqual([]);
    const due = { ...definition, trigger: { type: 'issue.due_soon', days: 2 } } as const;
    expect(evaluateAutomation(due, { type: 'issue.due_soon', day: '2026-12-12' }, undefined, current)).toEqual([]);
    expect(automationDayAfter('2026-12-31', 2)).toBe('2027-01-02');
  });

  it('ANDs conditions and uses case-insensitive text matching', () => {
    const conditions: Automation['conditions'] = [
      { field: 'teamId', op: 'equals', value: 'eng' },
      { field: 'statusCategory', op: 'in', value: ['unstarted', 'started'] },
      { field: 'statusId', op: 'not-in', value: ['done'] },
      { field: 'priority', op: 'equals', value: 2 },
      { field: 'labelIds', op: 'contains', value: 'bug' },
      { field: 'assigneeIds', op: 'contains', value: 'a' },
      { field: 'projectId', op: 'in', value: [null, 'test'] },
      { field: 'title', op: 'contains', value: 'LOGIN' },
      { field: 'description', op: 'contains', value: 'err_network' },
      { field: 'type', op: 'equals', value: 'bug' },
    ];
    expect(evaluateAutomation({ ...definition, conditions }, written, undefined, current)).toEqual(definition.actions);
    expect(evaluateAutomation({ ...definition, conditions }, written, undefined, { ...current, type: 'task' })).toEqual([]);
    const unassigned = { ...definition, conditions: [{ field: 'assigneeIds', op: 'empty' }] } as const;
    expect(evaluateAutomation({ ...unassigned, conditions: [...unassigned.conditions] }, written, undefined, previous)).toEqual(definition.actions);
  });

  it('checks enabled, scope and current issue eligibility', () => {
    for (const issue of [undefined, { ...current, draft: true }, { ...current, archivedAt: 1 }, { ...current, deletedAt: 1 }]) {
      expect(evaluateAutomation(definition, written, undefined, issue)).toEqual([]);
    }
    expect(evaluateAutomation({ ...definition, teamIds: ['private'] }, written, undefined, current)).toEqual([]);
    expect(evaluateAutomation({ ...definition, enabled: false }, written, undefined, current)).toEqual([]);
  });
});

describe('automation validation and loop guards', () => {
  it('validates strict inputs, operators, limits, dates, and transition selectors', () => {
    expect(automationCreateSchema.parse({ name: 'Test', trigger: definition.trigger, actions: definition.actions }))
      .toMatchObject({ enabled: true, conditions: [] });
    expect(automationUpdateSchema.parse({ teamIds: null })).toEqual({ teamIds: null });
    expect(automationUpdateSchema.safeParse({}).success).toBe(false);
    for (const patch of [
      { actions: Array(11).fill(definition.actions[0]) },
      { conditions: Array(11).fill({ field: 'assigneeIds', op: 'empty' }) },
      { conditions: [{ field: 'labelIds', op: 'equals', value: 'one' }] },
      { actions: [{ type: 'set_priority', priority: 8 }] },
      { actions: [{ type: 'send_webhook', url: 'https://example.test' }] },
      { trigger: { type: 'issue.status_changed', to: {} } },
      { trigger: { type: 'issue.due_soon', days: -1 } },
      { teamIds: ['a', 'a'] },
      { runCount: 99 },
    ]) expect(automationCreateSchema.safeParse({ ...definition, ...patch }).success).toBe(false);
    expect(automationTestSchema.safeParse({ issueId: 'issue', day: '2026-02-30' }).success).toBe(false);
    expect(can('admin', 'automations.manage')).toBe(true);
    expect(can('owner', 'automations.manage')).toBe(true);
    expect(can('member', 'automations.manage')).toBe(false);
  });

  it('permits at most three distinct automations along a chain', () => {
    expect(automationChainCanRun([], 'A')).toBe(true);
    expect(automationChainCanRun(['A'], 'B')).toBe(true);
    expect(automationChainCanRun(['A', 'B'], 'C')).toBe(true);
    expect(automationChainCanRun(['A', 'B'], 'A')).toBe(false);
    expect(automationChainCanRun(['A', 'B', 'C'], 'D')).toBe(false);
  });
});

import { z } from 'zod';
import { idSchema, PRIORITIES, STATUS_CATEGORIES, type Issue } from './model.js';

export const MAX_WORKSPACE_AUTOMATIONS = 50;
export const MAX_AUTOMATION_DEPTH = 3;
export const MAX_AUTOMATION_RUNS_PER_HOUR = 500;
export const AUTOMATION_ACTOR_ID = 'brainiac-automation';

const category = z.enum(STATUS_CATEGORIES);
const priority = z.literal(PRIORITIES);
const issueType = z.string().trim().min(1).max(40);
const ids = z.array(idSchema).max(100)
  .refine((values) => new Set(values).size === values.length, 'Duplicate IDs');

const statusSelector = z.strictObject({
  statusId: idSchema.optional(),
  statusCategory: category.optional(),
}).refine((selector) => selector.statusId !== undefined || selector.statusCategory !== undefined, 'Supply a status ID or category');

export const automationTriggerSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('issue.created') }),
  z.strictObject({ type: z.literal('issue.status_changed'), from: statusSelector.optional(), to: statusSelector.optional() }),
  z.strictObject({ type: z.literal('issue.assigned') }),
  z.strictObject({ type: z.literal('issue.priority_changed') }),
  z.strictObject({ type: z.literal('issue.label_added') }),
  z.strictObject({ type: z.literal('comment.created') }),
  z.strictObject({ type: z.literal('issue.due_soon'), days: z.number().int().min(0).max(30) }),
]);

function scalarCondition<F extends string, T extends z.ZodType>(field: F, value: T) {
  return z.discriminatedUnion('op', [
    z.strictObject({ field: z.literal(field), op: z.literal('equals'), value }),
    z.strictObject({ field: z.literal(field), op: z.enum(['in', 'not-in']), value: z.array(value).min(1).max(100) }),
  ]);
}

export const automationConditionSchema = z.union([
  scalarCondition('teamId', idSchema),
  scalarCondition('statusCategory', category),
  scalarCondition('statusId', idSchema),
  scalarCondition('priority', priority),
  scalarCondition('projectId', idSchema.nullable()),
  scalarCondition('type', issueType),
  z.strictObject({ field: z.enum(['labelIds', 'assigneeIds']), op: z.literal('contains'), value: idSchema }),
  z.strictObject({ field: z.literal('assigneeIds'), op: z.literal('empty') }),
  z.strictObject({ field: z.enum(['title', 'description']), op: z.literal('contains'), value: z.string().trim().min(1).max(255) }),
]);

export const automationActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('set_status'), statusId: idSchema }),
  z.strictObject({ type: z.literal('set_priority'), priority }),
  z.strictObject({ type: z.enum(['add_label', 'remove_label']), labelId: idSchema }),
  z.strictObject({ type: z.enum(['assign_user', 'unassign_user']), userId: idSchema }),
  z.strictObject({ type: z.literal('set_project'), projectId: idSchema.nullable() }),
  z.strictObject({ type: z.literal('add_comment'), body: z.string().trim().min(1).max(20_000) }),
  z.strictObject({ type: z.literal('notify_users'), userIds: z.array(idSchema).min(1).max(20) }),
  z.strictObject({ type: z.literal('send_webhook'), webhookId: idSchema }),
  /** Sends the issue to a coding agent (docs/AGENT_RUNS.md). Issues in a project with no code set up are skipped. */
  z.strictObject({ type: z.literal('start_agent_run'), deviceId: idSchema.nullable().default(null) }),
]);

const definition = z.strictObject({
  name: z.string().trim().min(1).max(80),
  enabled: z.boolean(),
  teamIds: ids.optional(),
  trigger: automationTriggerSchema,
  conditions: z.array(automationConditionSchema).max(10),
  actions: z.array(automationActionSchema).min(1).max(10),
});

export const automationSchema = definition.extend({
  id: idSchema,
  createdBy: idSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  runCount: z.number().int().nonnegative(),
  lastRunAt: z.number().int().nonnegative().nullable(),
  lastError: z.string().optional(),
});

export const automationCreateSchema = definition.extend({ enabled: z.boolean().default(true), conditions: definition.shape.conditions.default([]) });
export const automationUpdateSchema = definition.partial().extend({ teamIds: ids.nullable().optional() })
  .refine((input) => Object.keys(input).length > 0, 'Supply at least one field to update');

export const automationTestSchema = z.strictObject({
  issueId: idSchema,
  before: z.strictObject({
    statusId: idSchema.optional(),
    statusCategory: category.optional(),
    priority: priority.optional(),
    assigneeIds: z.array(idSchema).max(10).optional(),
    labelIds: z.array(idSchema).max(30).optional(),
  }).optional(),
  day: z.iso.date().optional(),
});

export type Automation = z.infer<typeof automationSchema>;
export type AutomationAction = z.infer<typeof automationActionSchema>;
export type AutomationTrigger = z.infer<typeof automationTriggerSchema>;
type Condition = z.infer<typeof automationConditionSchema>;
type StatusSelector = z.infer<typeof statusSelector>;
export type AutomationEvent =
  | { type: 'issue.written' }
  | { type: 'comment.created' }
  | { type: 'issue.due_soon'; day: string }
  | { type: 'preview'; day: string };

export function automationChainCanRun(ancestors: readonly string[], automationId: string): boolean {
  return ancestors.length < MAX_AUTOMATION_DEPTH && !ancestors.includes(automationId);
}

export function automationDayAfter(day: string, days: number): string {
  return new Date(Date.parse(day + 'T00:00:00Z') + days * 86_400_000).toISOString().slice(0, 10);
}

export function automationInScope(automation: Pick<Automation, 'teamIds'>, issue: Pick<Issue, 'teamId' | 'draft' | 'archivedAt' | 'deletedAt'>): boolean {
  return !issue.draft && issue.archivedAt == null && issue.deletedAt == null
    && (!automation.teamIds?.length || automation.teamIds.includes(issue.teamId));
}

function matchesStatus(selector: StatusSelector | undefined, issue: Issue): boolean {
  return (!selector?.statusId || selector.statusId === issue.statusId)
    && (!selector?.statusCategory || selector.statusCategory === issue.statusCategory);
}

function added(before: readonly string[] = [], after: readonly string[] = []): boolean {
  return after.some((id) => !before.includes(id));
}

export function automationIssueChanged(before: Issue | undefined, after: Issue | undefined): boolean {
  if (!after || !automationInScope({}, after)) return false;
  return !before || before.draft || before.statusId !== after.statusId
    || before.statusCategory !== after.statusCategory || before.priority !== after.priority
    || added(before.assigneeIds, after.assigneeIds) || added(before.labelIds, after.labelIds);
}

function triggerMatches(trigger: AutomationTrigger, event: AutomationEvent, before: Issue | undefined, after: Issue): boolean {
  if (trigger.type === 'issue.due_soon') {
    return (event.type === trigger.type || event.type === 'preview') && after.dueDate != null
      && after.dueDate >= event.day && after.dueDate <= automationDayAfter(event.day, trigger.days);
  }
  if (event.type === 'preview') return trigger.type !== 'issue.status_changed' || matchesStatus(trigger.to, after);
  if (trigger.type === 'comment.created') return event.type === trigger.type;
  if (event.type !== 'issue.written') return false;
  if (trigger.type === 'issue.created') return !before || before.draft;
  if (!before || before.draft) return false;
  switch (trigger.type) {
    case 'issue.status_changed':
      return (before.statusId !== after.statusId || before.statusCategory !== after.statusCategory)
        && matchesStatus(trigger.from, before) && matchesStatus(trigger.to, after);
    case 'issue.assigned': return added(before.assigneeIds, after.assigneeIds);
    case 'issue.priority_changed': return before.priority !== after.priority;
    case 'issue.label_added': return added(before.labelIds, after.labelIds);
  }
}

function conditionMatches(condition: Condition, issue: Issue): boolean {
  if (condition.op === 'empty') return !issue.assigneeIds?.length;
  if (condition.op === 'contains') {
    const value = issue[condition.field];
    return typeof value === 'string'
      ? value.toLowerCase().includes(condition.value.toLowerCase())
      : (value ?? []).includes(condition.value);
  }
  const value = issue[condition.field] ?? null;
  if (condition.op === 'equals') return value === condition.value;
  const includesValue = condition.value.some((candidate) => candidate === value);
  return condition.op === 'in' ? includesValue : !includesValue;
}

export function evaluateAutomation(
  automation: Pick<Automation, 'enabled' | 'teamIds' | 'conditions' | 'trigger' | 'actions'>,
  event: AutomationEvent,
  before: Issue | undefined,
  after: Issue | undefined,
): AutomationAction[] {
  if (!automation.enabled || !after || !automationInScope(automation, after)
    || !triggerMatches(automation.trigger, event, before, after)
    || !automation.conditions.every((condition) => conditionMatches(condition, after))) return [];
  return [...automation.actions];
}

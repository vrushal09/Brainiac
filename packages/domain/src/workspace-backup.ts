import { z } from 'zod';
import { attachmentSchema } from './attachments.js';
import {
  colorSchema,
  createIssueInput,
  dateOnlySchema,
  idSchema,
  PRIORITIES,
  PROJECT_HEALTH,
  PROJECT_STATES,
  RELATION_TYPES,
  roleSchema,
  STATUS_CATEGORIES,
  teamKeySchema,
} from './model.js';

export const BACKUP_COLLECTIONS = [
  'teams',
  'statuses',
  'labels',
  'members',
  'projects',
  'milestones',
  'cycles',
  'issues',
  'comments',
  'relations',
  'documents',
  'views',
] as const;
export const EXPORT_COLLECTIONS = [...BACKUP_COLLECTIONS, 'attachments'] as const;
export const BACKUP_NESTED = { milestones: 'projects', comments: 'issues', attachments: 'issues' } as const;
export const backupAttachment = attachmentSchema.extend({ parentId: idSchema });

const positive = z.number().int().positive();
const nonnegative = z.number().int().nonnegative();
const time = nonnegative.nullable();
const nullableId = idSchema.nullable();
const nullableDate = dateOnlySchema.nullable();
const ids = (max: number) => z.array(idSchema).max(max);
const text = (max: number) => z.string().max(max);
const name = (max: number) => text(max).min(1);
const icon = text(256).nullable();
const id = { id: idSchema };
const timestamps = { createdAt: nonnegative, updatedAt: nonnegative };
const category = z.enum(STATUS_CATEGORIES);

export const backupWorkspace = z.object({
  name: name(80),
  kind: z.enum(['personal', 'organization']),
  schemaVersion: z.literal(1),
  settings: z.object({
    joinPolicy: z.enum(['invite_only', 'domain']).optional(),
    allowedDomains: z.array(text(253)).max(100).optional(),
    defaultRole: z.enum(['member', 'guest', 'viewer']).optional(),
    brandColor: colorSchema.nullable().optional(),
    logoUrl: z
      .url({ protocol: /^https?$/ })
      .max(2_048)
      .nullable()
      .optional(),
    terminology: z
      .partialRecord(z.enum(['issue', 'project', 'cycle', 'team']), text(80))
      .optional(),
    features: z
      .partialRecord(
        z.enum(['cycles', 'documents', 'ai', 'timeTracking', 'automations']),
        z.boolean(),
      )
      .optional(),
    trashRetentionDays: positive.max(365).optional(),
  }),
});

export const backupRecord = {
  teams: z.object({
    ...id,
    key: teamKeySchema,
    name: name(80),
    description: text(10_000),
    color: colorSchema,
    // Holds an uploaded logo as a data URL.
    icon: text(100_000).nullable(),
    private: z.boolean(),
    startDate: z.string().nullable().optional(),
    targetDate: z.string().nullable().optional(),
    issueCounter: nonnegative,
    cyclesEnabled: z.boolean(),
    cycleDurationWeeks: positive,
    memberIds: ids(200),
    ...timestamps,
    archivedAt: time,
  }),
  statuses: z.object({
    ...id,
    teamId: idSchema,
    name: name(60),
    category,
    color: colorSchema,
    position: z.number(),
    description: text(10_000).default(''),
  }),
  labels: z.object({
    ...id,
    name: name(60),
    color: colorSchema,
    teamId: nullableId,
    parentId: nullableId,
    createdAt: nonnegative,
  }),
  members: z.object({
    ...id,
    userId: idSchema,
    role: roleSchema,
    customRoleId: nullableId,
    displayName: text(256),
    email: text(320),
    photoURL: text(2_048).nullable(),
    joinedAt: nonnegative,
    teamIds: ids(100),
    deactivated: z.boolean(),
  }),
  projects: z.object({
    ...id,
    name: name(120),
    key: text(40).nullable(),
    description: text(100_000),
    icon,
    color: colorSchema,
    state: z.enum(PROJECT_STATES),
    health: z.enum(PROJECT_HEALTH),
    leadId: nullableId,
    memberIds: ids(200),
    teamIds: ids(200),
    startDate: nullableDate,
    targetDate: nullableDate,
    private: z.boolean(),
    ...timestamps,
    archivedAt: time,
  }),
  milestones: z.object({
    ...id,
    parentId: idSchema,
    projectId: idSchema.optional(),
    name: name(120),
    targetDate: nullableDate,
    position: z.number(),
  }),
  cycles: z
    .object({
      ...id,
      teamId: idSchema,
      number: positive,
      name: name(80),
      startDate: dateOnlySchema,
      endDate: dateOnlySchema,
      completedAt: time,
      history: z
        .array(z.object({ date: dateOnlySchema, scope: nonnegative, completed: nonnegative }))
        .max(60),
    })
    .refine((cycle) => cycle.startDate < cycle.endDate),
  issues: createIssueInput
    .extend({
      ...id,
      number: positive,
      statusId: idSchema,
      cycleId: idSchema.nullable().default(null),
      sortOrder: text(1_500).regex(/^[0-9A-Za-z]*[1-9A-Za-z]$/),
      subscriberIds: ids(100),
      creatorId: idSchema,
      ...timestamps,
      startedAt: time,
      completedAt: time,
      canceledAt: time,
      archivedAt: time,
      deletedAt: time,
      recurrence: z
        .object({ rule: text(256), nextAt: time })
        .nullable()
        .default(null),
      schemaVersion: z.literal(1),
    })
    .refine((issue) => Object.keys(issue.customFields).length <= 50),
  comments: z
    .object({
      ...id,
      parentId: idSchema,
      issueId: idSchema.optional(),
      authorId: idSchema,
      body: text(20_000),
      mentions: ids(50),
      reactions: z.record(text(64), ids(100)),
      ...timestamps,
      editedAt: time,
      deletedAt: time,
    })
    .refine((comment) => Object.keys(comment.reactions).length <= 100),
  relations: z.object({
    ...id,
    type: z.enum(RELATION_TYPES),
    fromIssueId: idSchema,
    toIssueId: idSchema,
    createdBy: idSchema,
    createdAt: nonnegative,
  }),
  documents: z.object({
    ...id,
    title: text(255),
    content: text(500_000),
    parentId: nullableId,
    projectId: nullableId,
    teamId: nullableId.optional(),
    issueIds: ids(20).default([]),
    icon,
    authorId: idSchema,
    lastEditedBy: idSchema,
    version: positive,
    ...timestamps,
    archivedAt: time,
  }),
  views: z.object({
    ...id,
    name: name(120),
    ownerId: idSchema,
    shared: z.boolean(),
    ...timestamps,
    filters: z.object({
      teamIds: ids(200).optional(),
      statusIds: ids(200).optional(),
      statusCategories: z.array(category).max(6).optional(),
      assigneeIds: z.array(nullableId).max(200).optional(),
      labelIds: ids(200).optional(),
      priorities: z.array(z.literal(PRIORITIES)).max(5).optional(),
      projectIds: z.array(nullableId).max(200).optional(),
      cycleIds: z.array(nullableId).max(200).optional(),
      creatorIds: ids(200).optional(),
      dueBefore: dateOnlySchema.optional(),
      dueAfter: dateOnlySchema.optional(),
      text: text(255).optional(),
      includeArchived: z.boolean().optional(),
      customFields: z.record(idSchema, z.array(z.union([z.string().max(2000), z.number(), z.boolean(), z.null()])).max(60))
        .refine((r) => Object.keys(r).length <= 200, 'Too many custom field filters').optional(),
    }),
    display: z.object({
      layout: z.enum(['list', 'board', 'table', 'calendar', 'timeline']),
      groupBy: z.union([
        z.enum(['status', 'assignee', 'priority', 'project', 'label', 'cycle', 'none']),
        z.custom<`field:${string}`>((v) => typeof v === 'string' && /^field:[A-Za-z0-9_-]{1,128}$/.test(v)),
      ]),
      orderBy: z.union([
        z.enum(['manual', 'priority', 'updatedAt', 'createdAt', 'dueDate']),
        z.custom<`field:${string}`>((v) => typeof v === 'string' && /^field:[A-Za-z0-9_-]{1,128}$/.test(v)),
      ]),
      showSubIssues: z.boolean(),
      showCompleted: z.enum(['all', 'week', 'none']),
    }),
  }),
};

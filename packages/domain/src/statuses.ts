import { z } from 'zod';
import { ACTIVE_STATUS_CATEGORIES, idSchema, type StatusCategory } from './model.js';

/** The one name and color of each category, for every screen that shows a category rather than a status. */
export const STATUS_CATEGORY_LABEL: Record<StatusCategory, string> = {
  triage: 'Triage', backlog: 'Backlog', unstarted: 'Todo', started: 'In Progress', blocked: 'Blocked', completed: 'Done', canceled: 'Canceled',
};
export const STATUS_CATEGORY_COLOR: Record<StatusCategory, string> = {
  triage: '#F97316', backlog: '#94A3B8', unstarted: '#64748B', started: '#EAB308', blocked: '#EF4444', completed: '#FD5F8E', canceled: '#6B7280',
};

/** Earlier default colors are stored in existing workspaces; they show in the logo's pinks. */
const OLD_COLORS: Record<string, string> = { '#6366F1': '#FD5F8E', '#8B5CF6': '#FF9BB8', '#2D72BD': '#FD5F8E' };
export function recolor<T extends { color?: string | null }>(item: T): T {
  const next = OLD_COLORS[item.color?.toUpperCase() ?? ''];
  return next ? { ...item, color: next } : item;
}

/** Statuses belong to the workspace. Each project holds its own copy; copies with the same key are one status. */
export const statusKey = (s: { category: StatusCategory | string; name: string }) => `${s.category}|${s.name.trim().toLowerCase()}`;

/** One entry per workspace status, in workflow order. */
export function workspaceStatuses<T extends { category: StatusCategory; name: string; position: number }>(statuses: readonly T[]): T[] {
  const seen = new Map<string, T>();
  for (const s of [...statuses].sort((a, b) => a.position - b.position)) {
    const key = statusKey(s);
    if (!seen.has(key)) seen.set(key, s);
  }
  return [...seen.values()];
}

const workspaceId = idSchema;
const name = z.string().trim().min(1).max(60);
const color = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** Changes to the workspace's statuses. A status is named by the id of any project's copy of it. */
export const statusActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), workspaceId, name, category: z.enum(ACTIVE_STATUS_CATEGORIES), color }),
  z.strictObject({ action: z.literal('update'), workspaceId, statusId: idSchema, name: name.optional(), color: color.optional() }),
  z.strictObject({ action: z.literal('order'), workspaceId, statusIds: z.array(idSchema).min(1).max(100) }),
  z.strictObject({ action: z.literal('delete'), workspaceId, statusId: idSchema, replacementId: idSchema }),
]);
export type StatusAction = z.input<typeof statusActionSchema>;

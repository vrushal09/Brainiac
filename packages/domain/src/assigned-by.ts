import type { Activity } from './model.js';

/**
 * Who put this person on a task: whoever last added them in its history. Someone who was on it from the start
 * has no such entry, so it is whoever created the task.
 */
export function assignedBy(history: readonly Pick<Activity, 'actorId' | 'field' | 'from' | 'to' | 'createdAt'>[], userId: string, creatorId: string): string {
  const has = (value: unknown) => Array.isArray(value) && value.includes(userId);
  const added = history.filter((a) => a.field === 'assigneeIds' && has(a.to) && !has(a.from)).sort((a, b) => b.createdAt - a.createdAt)[0];
  return added?.actorId ?? creatorId;
}

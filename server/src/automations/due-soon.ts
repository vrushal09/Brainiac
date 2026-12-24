import type { QueryDocumentSnapshot } from '@brainiac/localdb/admin';
import { onSchedule } from '../platform/events.js';
import { automationDayAfter, evaluateAutomation } from '@brainiac/domain';
import { db, now, REGION } from '../core/admin.js';
import { storedAutomation } from '../services/automations.js';
import { runAutomation, type AutomationIssue } from './engine.js';

const PAGE_SIZE = 100;

async function scanAutomation(doc: QueryDocumentSnapshot, day: string, at: number) {
  const config = storedAutomation(doc);
  if (config?.trigger.type !== 'issue.due_soon') return;
  const workspace = doc.ref.parent.parent;
  if (!workspace || workspace.parent.path !== 'workspaces') return;
  const query = workspace.collection('issues').where('archivedAt', '==', null)
    .where('dueDate', '>=', day).where('dueDate', '<=', automationDayAfter(day, config.trigger.days))
    .orderBy('dueDate').limit(PAGE_SIZE);
  // database supports up to 30 disjunctions for an "in" filter.
  const teams = config.teamIds ?? [];
  const queryCount = Math.max(1, Math.ceil(teams.length / 30));
  const event = { type: 'issue.due_soon', day } as const;
  for (let i = 0; i < queryCount; i++) {
    const scoped = teams.length ? query.where('teamId', 'in', teams.slice(i * 30, (i + 1) * 30)) : query;
    let cursor: QueryDocumentSnapshot | undefined;
    do {
      const page = await (cursor ? scoped.startAfter(cursor) : scoped).get();
      for (const issue of page.docs) {
        const after = issue.data() as AutomationIssue;
        if (!evaluateAutomation(config, event, undefined, after).length) continue;
        const result = await runAutomation(doc.ref, issue.id, { id: `due-soon:${day}`, at, after, event });
        if (result === 'capped') return;
      }
      cursor = page.size === PAGE_SIZE ? page.docs.at(-1) : undefined;
    } while (cursor);
  }
}

export async function runDueSoonAutomations(day: string) {
  const at = now();
  const query = db.collectionGroup('automations').where('enabled', '==', true)
    .where('trigger.type', '==', 'issue.due_soon').limit(PAGE_SIZE);
  let cursor: QueryDocumentSnapshot | undefined;
  do {
    const page = await (cursor ? query.startAfter(cursor) : query).get();
    for (const doc of page.docs) await scanAutomation(doc, day, at);
    cursor = page.size === PAGE_SIZE ? page.docs.at(-1) : undefined;
  } while (cursor);
}

export const runDueSoon = onSchedule(
  { schedule: '0 0 * * *', timeZone: 'UTC', region: REGION, maxInstances: 1, timeoutSeconds: 540, retryCount: 2 },
  async ({ scheduleTime }) => runDueSoonAutomations(new Date(scheduleTime).toISOString().slice(0, 10)),
);

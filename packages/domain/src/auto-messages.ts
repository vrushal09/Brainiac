/**
 * Messages Brainiac writes into chat for someone: a task assigned to a person, and the report of a workflow run.
 * Chat shows plain text and links, so Markdown decoration is taken out. Pure logic only.
 */
import { MAX_CHAT_BODY } from './chat.js';

/** Ids of chat messages Brainiac wrote start with this: their text is never read as issue commands. */
export const AUTO_MESSAGE_PREFIX = 'auto-';
/** Most of a report quoted in chat; the rest is read in its document. */
export const MAX_CHAT_REPORT = 3000;
const MAX_DESCRIPTION = 300;
const PRIORITY: Record<number, string> = { 1: 'Urgent', 2: 'High', 3: 'Medium', 4: 'Low' };

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();
const link = (label: string, href: string) => `[${oneLine(label).replace(/[[\]]/g, '')}](${href})`;
const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);
const plain = (markdown: string) => markdown.replace(/^#{1,6}\s+/gm, '').replace(/\*\*|__/g, '').replace(/\n{3,}/g, '\n\n').trim();

export function assignmentMessage(o: {
  workspaceId: string; identifier: string; title: string; description: string; project: string; status: string; priority: number; dueDate: string | null;
}): string {
  const facts = [
    o.project && `Project: ${o.project}`, o.status && `Status: ${o.status}`,
    PRIORITY[o.priority] && `Priority: ${PRIORITY[o.priority]}`, o.dueDate && `Due: ${o.dueDate}`,
  ].filter(Boolean).join(' · ');
  const about = cut(plain(o.description), MAX_DESCRIPTION);
  return [
    `I assigned you ${link(o.identifier, `/${o.workspaceId}/issue/${o.identifier}`)}: ${oneLine(o.title)}`,
    facts, ...(about ? ['', about] : []),
  ].join('\n').slice(0, MAX_CHAT_BODY);
}

type Changed = { workspaceId: string; identifier: string; title: string };
const about = (o: Changed) => `${link(o.identifier, `/${o.workspaceId}/issue/${o.identifier}`)}: ${oneLine(o.title)}`;

/** What someone changed on a task, one line per change. Only the fields given are listed. */
export function changeMessage(o: Changed & {
  status?: { from: string; to: string }; priority?: number; dueDate?: string | null; renamedFrom?: string; description?: boolean;
}): string {
  const lines = [
    o.status && `Status: ${o.status.from} → ${o.status.to}`,
    o.priority !== undefined && `Priority: ${PRIORITY[o.priority] ?? 'None'}`,
    o.dueDate !== undefined && `Due: ${o.dueDate ?? 'removed'}`,
    o.renamedFrom !== undefined && `Renamed from “${oneLine(o.renamedFrom)}”`,
    o.description && 'Description updated',
  ].filter(Boolean);
  return [`I updated ${about(o)}`, ...lines].join('\n').slice(0, MAX_CHAT_BODY);
}

export function commentMessage(o: Changed & { body: string }): string {
  const said = cut(plain(o.body.replace(/@\[([^\]]+)\]\([^)]*\)/g, '@$1')), MAX_DESCRIPTION);
  return [`I commented on ${about(o)}`, ...(said ? ['', said] : [])].join('\n').slice(0, MAX_CHAT_BODY);
}

export function workflowReportMessage(o: {
  name: string; project: string; failed: boolean; text: string; documentPath: string | null;
}): string {
  const head = `Workflow “${o.name}” (${o.project}) ${o.failed ? 'failed' : 'finished'}`;
  const body = cut(plain(o.text), MAX_CHAT_REPORT);
  return [head, '', body, ...(o.documentPath ? ['', link('Open the full report', o.documentPath)] : [])].join('\n').slice(0, MAX_CHAT_BODY);
}

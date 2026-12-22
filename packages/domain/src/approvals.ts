/**
 * Agent-initiated actions that need an independent human approval (YG-14). A model connected over
 * MCP can be steered by untrusted content it reads, so a model-supplied `confirm: true` is not
 * consent. These operations are held until the token's user approves the exact change from a
 * signed-in Brainiac session.
 */
export const APPROVAL_TTL_MS = 10 * 60_000;

export interface ApprovalRequest {
  action: 'milestone.delete' | 'project.visibility' | 'document.link_project' | 'agent.run';
  resourceType: 'milestone' | 'project' | 'document' | 'issue';
  resourceId: string;
  summary: string;
}

type Input = Record<string, unknown>;
const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function approvalRequired(operation: string, input: Input | undefined): ApprovalRequest | null {
  const i = input ?? {};
  switch (operation) {
    case 'deleteMilestone':
      return { action: 'milestone.delete', resourceType: 'milestone', resourceId: str(i.milestoneId), summary: 'Delete a project milestone' };
    case 'updateProject':
      if (!('private' in i)) return null;
      return {
        action: 'project.visibility', resourceType: 'project', resourceId: str(i.projectId),
        summary: i.private === true ? 'Make a project private' : 'Make a project visible to the whole workspace',
      };
    case 'linkDocument':
      if (i.targetType !== 'project') return null;
      return { action: 'document.link_project', resourceType: 'document', resourceId: str(i.documentId), summary: 'Link a document to a project (its visibility follows the project)' };
    case 'startAgentRun':
      // Starting a coding agent runs code on a team device: a model's own decision is never enough.
      return { action: 'agent.run', resourceType: 'issue', resourceId: str(i.issueId), summary: 'Start a coding agent on a device for an issue' };
    default:
      return null;
  }
}

/** Stable, order-independent serialization of the proposed change, for binding an approval to it. */
export function canonicalChange(operation: string, input: Input | undefined): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort)
      : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Input)[k])]))
        : v;
  return JSON.stringify([operation, sort(input ?? {})]);
}

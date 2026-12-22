import { z } from 'zod';
import { idSchema, type GithubIssueRef, type StatusCategory, type WorkflowStatus } from './model.js';

const action = <A extends string>(name: A) => z.object({ action: z.literal(name), workspaceId: idSchema });

/** Whether the signed-in GitHub account may push to a repository. `unknown`: it could not be checked. */
export type RepoAccess = 'push' | 'read' | 'none' | 'unknown';

/** The person's own GitHub connection on this PC (Profile → Integrations) and what it may do in a workspace. */
export const githubActionSchema = z.union([
  action('status'), action('connect').extend({ token: z.string().min(1).max(500).optional() }), action('repos'), action('disconnect'),
  action('access').extend({ repoUrls: z.array(z.string().max(300)).max(50) }),
  action('syncIssues').extend({ teamId: idSchema.optional() }),
]);
export type GithubAction = z.input<typeof githubActionSchema>;

/** How GitHub issue states and labels map to a project's workflow statuses. */
export const githubIssueStatusMapSchema = z.strictObject({
  /** Status ID for open GitHub issues. Null/undefined = team's default unstarted (Todo) status. */
  openStatusId: idSchema.nullable().optional(),
  /** Status ID for closed (completed) GitHub issues. Null/undefined = team's first completed (Done) status. */
  closedStatusId: idSchema.nullable().optional(),
  /** Status ID for closed (not_planned) GitHub issues. Null/undefined = team's first canceled status, else completed. */
  notPlannedStatusId: idSchema.nullable().optional(),
  /** Optional GitHub label name -> Brainiac status ID overrides. */
  labelStatusMap: z.record(z.string().trim().min(1).max(80), idSchema)
    .refine((m) => Object.keys(m).length <= 30, 'Too many label mappings')
    .optional(),
});
export type GithubIssueStatusMap = z.output<typeof githubIssueStatusMapSchema>;

/** Per-repository GitHub Issues sync configuration stored on `AgentRepo`. */
export const githubIssueSyncConfigSchema = z.strictObject({
  enabled: z.boolean().default(true),
  statusMap: githubIssueStatusMapSchema.default({}),
  lastSyncedAt: z.number().int().nonnegative().nullable().optional(),
});
export type GithubIssueSyncConfig = z.output<typeof githubIssueSyncConfigSchema>;

/** Normalizes a status or GitHub label name for matching ("in-progress", "in_progress", "In Progress" -> "in progress"). */
export function normalizeStatusKey(value: string): string {
  return value.trim().toLowerCase().replace(/[-_\s]+/g, ' ');
}

export interface GithubIssueStateInput {
  state: 'open' | 'closed';
  stateReason?: string | null;
  labels?: readonly string[];
}

const OPEN_LABEL_CATEGORY_ALIASES: Record<string, StatusCategory> = {
  wip: 'started',
  'in progress': 'started',
  doing: 'started',
  blocked: 'blocked',
  todo: 'unstarted',
  'to do': 'unstarted',
  backlog: 'backlog',
};

/**
 * Maps a GitHub issue's state, state_reason, and labels to a workflow status in the target project.
 *
 * Precedence:
 * 1. When open: explicit `labelStatusMap` match, then exact normalized status name match (preferring open statuses),
 *    then common label aliases (e.g. "wip", "in-progress", "blocked", "backlog").
 * 2. Explicit configured status ID for the GitHub state (`openStatusId`, `closedStatusId`, `notPlannedStatusId`).
 * 3. Default category fallback (open -> unstarted/backlog, closed -> completed, closed+not_planned -> canceled/completed).
 */
export function mapGithubIssueStatus(
  gh: GithubIssueStateInput,
  statuses: readonly WorkflowStatus[],
  map?: GithubIssueStatusMap | null,
): WorkflowStatus | null {
  if (!statuses.length) return null;
  const ordered = [...statuses].sort((a, b) => a.position - b.position);
  const byId = new Map(ordered.map((s) => [s.id, s]));
  const firstByCategory = (cat: StatusCategory) => ordered.find((s) => s.category === cat) ?? null;

  if (gh.state === 'open' && gh.labels?.length) {
    const normalizedLabels = gh.labels.map(normalizeStatusKey).filter(Boolean);

    // 1a. Explicit label -> status mapping
    if (map?.labelStatusMap) {
      const normalizedMap = new Map<string, string>();
      for (const [label, statusId] of Object.entries(map.labelStatusMap)) {
        normalizedMap.set(normalizeStatusKey(label), statusId);
      }
      for (const label of normalizedLabels) {
        const mappedId = normalizedMap.get(label);
        const found = mappedId ? byId.get(mappedId) : undefined;
        if (found) return found;
      }
    }

    // 1b. Label matches a workflow status name directly (e.g. "in-progress" -> "In Progress", "in review" -> "In Review")
    const openStatuses = ordered.filter((s) => s.category !== 'completed' && s.category !== 'canceled');
    for (const label of normalizedLabels) {
      const exactOpen = openStatuses.find((s) => normalizeStatusKey(s.name) === label);
      if (exactOpen) return exactOpen;
    }

    // 1c. Common label aliases
    for (const label of normalizedLabels) {
      const aliasCat = OPEN_LABEL_CATEGORY_ALIASES[label];
      if (aliasCat) {
        const match = firstByCategory(aliasCat);
        if (match) return match;
      }
    }
  }

  if (gh.state === 'closed') {
    if (gh.stateReason === 'not_planned') {
      if (map?.notPlannedStatusId && byId.has(map.notPlannedStatusId)) return byId.get(map.notPlannedStatusId)!;
      const canceled = firstByCategory('canceled');
      if (canceled) return canceled;
    }
    if (map?.closedStatusId && byId.has(map.closedStatusId)) return byId.get(map.closedStatusId)!;
    return firstByCategory('completed') ?? firstByCategory('canceled') ?? ordered[ordered.length - 1] ?? null;
  }

  if (map?.openStatusId && byId.has(map.openStatusId)) return byId.get(map.openStatusId)!;
  return firstByCategory('unstarted') ?? firstByCategory('backlog') ?? ordered[0] ?? null;
}

/** Maps a Brainiac workflow status category back to the GitHub issue state for two-way sync. */
export function githubStateForCategory(category: StatusCategory): { state: 'open' | 'closed'; state_reason: 'completed' | 'not_planned' | 'reopened' } {
  if (category === 'completed') return { state: 'closed', state_reason: 'completed' };
  if (category === 'canceled') return { state: 'closed', state_reason: 'not_planned' };
  return { state: 'open', state_reason: 'reopened' };
}

/**
 * Whether a GitHub sync update should overwrite the Brainiac task's status.
 * Returns true for newly imported issues or when GitHub's state, stateReason, or labels actually changed,
 * so local Brainiac status transitions (e.g. Todo -> In Progress) are preserved while the GitHub issue stays open.
 */
export function shouldSyncGithubStatusToBrainiac(
  prev: Pick<GithubIssueRef, 'state' | 'stateReason' | 'labels'> | null | undefined,
  next: GithubIssueStateInput,
): boolean {
  if (!prev) return true;
  if (prev.state !== next.state) return true;
  if ((prev.stateReason ?? null) !== (next.stateReason ?? null)) return true;
  const prevLabels = [...(prev.labels ?? [])].map(normalizeStatusKey).sort();
  const nextLabels = [...(next.labels ?? [])].map(normalizeStatusKey).sort();
  if (prevLabels.length !== nextLabels.length) return true;
  return prevLabels.some((l, i) => l !== nextLabels[i]);
}

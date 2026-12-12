/**
 * Linear adapter (GraphQL, personal API key). Descriptions and comments are Markdown on both sides.
 * Issue and comment ids are chosen by vBot before creation (Linear accepts a client UUID), so a create that
 * times out can be retried without duplicates and a concurrent poll can never import our own write twice.
 */
import { randomUUID } from 'node:crypto';
import { linearPriorityToLocal, linearStateCategory, localEstimateToLinear, type FieldValues, type SyncField } from '@yg/domain';
import { downloadName, publicDownload, type Downloader, type Http } from '../http.js';
import { asAuth, ProviderError, type CommentAuthor, type IssuePage, type Provider, type ProviderAuth, type ProviderLink, type RemoteComment, type RemoteIssue, type RemoteProject, type RemoteRelationType } from './types.js';

/** Linear shows these as "Name (via vBot)" on comments made with an app-actor OAuth token. */
function attribution(a: CommentAuthor): { createAsUser: string; displayIconUrl?: string } {
  const name = a.name.trim().slice(0, 80) || 'vBot user';
  return a.avatarUrl && /^https:\/\//i.test(a.avatarUrl) ? { createAsUser: name, displayIconUrl: a.avatarUrl } : { createAsUser: name };
}

const ENDPOINT = 'https://api.linear.app/graphql';
const FIELDS: SyncField[] = ['title', 'description', 'status', 'priority', 'assignees', 'labels', 'dueDate', 'estimate', 'parent', 'archived', 'project'];
const UUIDISH = /^[A-Za-z0-9-]{1,64}$/;

/** Files uploaded to Linear (images in descriptions/comments, file attachments) need the API credentials. */
export function isLinearFile(url: string): boolean {
  try { const u = new URL(url); return u.protocol === 'https:' && u.hostname === 'uploads.linear.app'; } catch { return false; }
}

const COMMENT = 'id body createdAt updatedAt user { id name } botActor { name }';
const ISSUE = `id identifier url title description priority estimate dueDate createdAt updatedAt archivedAt
  state { id } assignee { id } labels(first: 50) { nodes { id } } parent { id } creator { id } project { id }
  comments(first: 50) { nodes { ${COMMENT} } pageInfo { hasNextPage } }`;

interface LinearComment { id: string; body: string; createdAt: string; updatedAt: string; user: { id: string; name: string } | null; botActor: { name: string } | null }
interface LinearIssue {
  id: string; identifier: string; url: string; title: string; description: string | null; priority: number; estimate: number | null;
  dueDate: string | null; createdAt: string; updatedAt: string; archivedAt: string | null;
  state: { id: string } | null; assignee: { id: string } | null; labels: { nodes: { id: string }[] }; parent: { id: string } | null;
  project?: { id: string } | null;
  creator: { id: string } | null; comments?: { nodes: LinearComment[]; pageInfo: { hasNextPage: boolean } };
}

const lit = (v: string) => {
  if (!UUIDISH.test(v)) throw new ProviderError('Invalid remote id', 400);
  return JSON.stringify(v);
};

function toComment(c: LinearComment): RemoteComment {
  return {
    id: c.id, body: c.body ?? '', authorId: c.user?.id ?? null, authorName: c.user?.name ?? c.botActor?.name ?? 'Linear',
    createdAt: Date.parse(c.createdAt), updatedAt: Date.parse(c.updatedAt),
  };
}

function toIssue(i: LinearIssue): RemoteIssue {
  return {
    id: i.id, identifier: i.identifier, url: i.url,
    fields: {
      title: i.title, description: i.description ?? '', status: i.state?.id ?? null, priority: linearPriorityToLocal(i.priority),
      assignees: i.assignee ? [i.assignee.id] : [], labels: i.labels.nodes.map((l) => l.id).sort(), dueDate: i.dueDate ?? null,
      estimate: i.estimate ?? null, parent: i.parent?.id ?? null, archived: i.archivedAt != null,
      ...(i.project !== undefined ? { project: i.project?.id ?? null } : {}),
    },
    creatorId: i.creator?.id ?? null, createdAt: Date.parse(i.createdAt), updatedAt: Date.parse(i.updatedAt),
    ygIssueId: null,
    comments: i.comments ? i.comments.nodes.map(toComment) : null,
    commentsComplete: i.comments ? !i.comments.pageInfo.hasNextPage : false,
  };
}

/** Remote-space field values → IssueCreateInput / IssueUpdateInput. */
function issueInput(fields: FieldValues): Record<string, unknown> {
  const input: Record<string, unknown> = {};
  if (fields.title !== undefined) input.title = fields.title;
  if (fields.description !== undefined) input.description = fields.description;
  if (fields.status !== undefined && fields.status !== null) input.stateId = fields.status;
  if (fields.priority !== undefined) input.priority = fields.priority;
  if (fields.assignees !== undefined) input.assigneeId = (fields.assignees as string[])[0] ?? null;
  if (fields.labels !== undefined) input.labelIds = fields.labels;
  if (fields.dueDate !== undefined) input.dueDate = fields.dueDate;
  if (fields.estimate !== undefined) input.estimate = localEstimateToLinear(fields.estimate as number | null);
  if (fields.parent !== undefined) input.parentId = fields.parent;
  if (fields.project !== undefined) input.projectId = fields.project;
  return input;
}

const PROJECT = `id name description content url updatedAt archivedAt trashed startDate targetDate
  status { type } lead { id } teams(first: 50) { nodes { id } }`;
interface LinearProject {
  id: string; name: string; description: string | null; content: string | null; url: string; updatedAt: string;
  archivedAt: string | null; trashed: boolean | null; startDate: string | null; targetDate: string | null;
  status: { type: string } | null; lead: { id: string } | null; teams: { nodes: { id: string }[] };
}

function toProject(p: LinearProject): RemoteProject {
  return {
    id: p.id, url: p.url, updatedAt: Date.parse(p.updatedAt), archived: p.archivedAt != null || p.trashed === true,
    fields: {
      name: p.name, description: p.content || p.description || '', projectState: p.status?.type ?? 'planned', lead: p.lead?.id ?? null,
      startDate: p.startDate ?? null, targetDate: p.targetDate ?? null, teams: p.teams.nodes.map((t) => t.id).sort(),
    },
  };
}

/** Fallbacks when a workspace has no status of the wanted type (e.g. Linear retired "paused"). */
const STATUS_FALLBACK: Record<string, string[]> = { paused: ['paused', 'started'], planned: ['planned', 'backlog'], backlog: ['backlog', 'planned'] };

export function linearProvider(credential: string | ProviderAuth, http: Http, download: Downloader = publicDownload): Provider {
  const auth = asAuth(credential);
  // Personal API keys go in raw; OAuth tokens (app actor) as Bearer.
  const authorization = auth.oauth ? `Bearer ${auth.token}` : auth.token;
  async function gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await http({ url: ENDPOINT, method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }) });
    let json: { data?: T; errors?: { message?: string; extensions?: { code?: string; type?: string } }[] } = {};
    try { json = JSON.parse(res.text) as typeof json; } catch { /* non-JSON error page */ }
    const err = json.errors?.[0];
    const code = err?.extensions?.code ?? '';
    const retry = Number(res.headers['retry-after']);
    if (res.status === 429 || code === 'RATELIMITED') throw new ProviderError('Linear rate limit reached', 429, Number.isFinite(retry) ? retry * 1000 : 60_000);
    if (res.status === 401 || code === 'AUTHENTICATION_ERROR') throw new ProviderError('Linear rejected the API key', 401);
    if (res.status === 403 || code === 'FORBIDDEN') throw new ProviderError('The Linear API key lacks permission for this action', 403);
    if (err) {
      const message = (err.message ?? 'Linear request failed').slice(0, 200);
      throw new ProviderError(`Linear: ${message}`, /not found|could not find/i.test(message) ? 404 : res.status >= 400 ? res.status : 400);
    }
    if (res.status >= 400 || !json.data) throw new ProviderError(`Linear request failed (${res.status})`, res.status || 502);
    return json.data;
  }

  async function paged<N>(fetchPage: (after: string | null) => Promise<{ nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }>, max = 20) {
    const out: N[] = [];
    let after: string | null = null;
    for (let i = 0; i < max; i++) {
      const page = await fetchPage(after);
      out.push(...page.nodes);
      if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) break;
      after = page.pageInfo.endCursor;
    }
    return out;
  }

  let statuses: Promise<{ id: string; type: string; position: number }[]> | null = null;
  /** Remote-space project fields → ProjectCreateInput / ProjectUpdateInput. */
  async function projectInput(fields: FieldValues): Promise<Record<string, unknown>> {
    const input: Record<string, unknown> = {};
    if (fields.name !== undefined) input.name = fields.name;
    if (fields.description !== undefined) input.content = fields.description;
    if (fields.lead !== undefined) input.leadId = fields.lead;
    if (fields.startDate !== undefined) input.startDate = fields.startDate;
    if (fields.targetDate !== undefined) input.targetDate = fields.targetDate;
    if (fields.teams !== undefined && (fields.teams as string[]).length) input.teamIds = fields.teams;
    if (typeof fields.projectState === 'string') {
      statuses ??= gql<{ projectStatuses: { nodes: { id: string; type: string; position: number }[] } }>(
        'query { projectStatuses(first: 50) { nodes { id type position } } }').then((d) => d.projectStatuses.nodes.sort((a, b) => a.position - b.position));
      const all = await statuses;
      for (const type of STATUS_FALLBACK[fields.projectState] ?? [fields.projectState]) {
        const s = all.find((x) => x.type === type);
        if (s) { input.statusId = s.id; break; }
      }
    }
    return input;
  }

  const provider: Provider = {
    kind: 'linear',
    fields: FIELDS,
    webhookScope: 'link',
    nativeAttribution: auth.oauth,
    toMarkdown: (raw) => raw,
    fromMarkdown: (md) => md,

    async whoami() {
      const d = await gql<{ viewer: { id: string; name: string; email: string | null }; organization: { id: string; name: string } }>('query { viewer { id name email } organization { id name } }');
      return { id: d.viewer.id, name: d.viewer.name, email: d.viewer.email?.toLowerCase() ?? null, orgName: d.organization.name, orgId: d.organization.id };
    },

    async createTeam(name, key) {
      const d = await gql<{ teamCreate: { team: { id: string; key: string; name: string } | null } }>(
        'mutation($input: TeamCreateInput!) { teamCreate(input: $input) { success team { id key name } } }', { input: { name, key } });
      if (!d.teamCreate.team) throw new ProviderError('Linear did not create the team', 502);
      return d.teamCreate.team;
    },

    async listTeams() {
      const d = await gql<{ teams: { nodes: { id: string; key: string; name: string }[] } }>('query { teams(first: 100) { nodes { id key name } } }');
      return d.teams.nodes;
    },

    async teamMeta(link) {
      const d = await gql<{
        team: { states: { nodes: { id: string; name: string; type: string; color: string; position: number }[] } };
        issueLabels: { nodes: { id: string; name: string; color: string; team: { id: string } | null }[] };
      }>(`query { team(id: ${lit(link.remoteId)}) { states(first: 100) { nodes { id name type color position } } }
        issueLabels(first: 250) { nodes { id name color team { id } } } }`);
      return {
        states: d.team.states.nodes.map((s) => ({ id: s.id, name: s.name, category: linearStateCategory(s.type), color: s.color, position: s.position })),
        labels: d.issueLabels.nodes.filter((l) => !l.team || l.team.id === link.remoteId).map((l) => ({ id: l.id, name: l.name, color: l.color })),
      };
    },

    async listUsers() {
      const users = await paged<{ id: string; name: string; email: string | null }>(async (after) =>
        (await gql<{ users: { nodes: { id: string; name: string; email: string | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
          'query($after: String) { users(first: 250, after: $after) { nodes { id name email } pageInfo { hasNextPage endCursor } } }', { after })).users, 8);
      return users.map((u) => ({ id: u.id, name: u.name, email: u.email?.toLowerCase() ?? null }));
    },

    async listIssues(link, since, page): Promise<IssuePage> {
      const d = await gql<{ issues: { nodes: LinearIssue[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
        `query($after: String) { issues(first: 25, after: $after, includeArchived: true, orderBy: updatedAt,
          filter: { team: { id: { eq: ${lit(link.remoteId)} } }, updatedAt: { gte: ${JSON.stringify(new Date(since).toISOString())} } }) {
          nodes { ${ISSUE} } pageInfo { hasNextPage endCursor } } }`, { after: page });
      return { issues: d.issues.nodes.map(toIssue), next: d.issues.pageInfo.hasNextPage ? d.issues.pageInfo.endCursor : null };
    },

    async getIssue(_link, remoteId) {
      try {
        const d = await gql<{ issue: LinearIssue | null }>(`query { issue(id: ${lit(remoteId)}) { ${ISSUE} } }`);
        return d.issue ? toIssue(d.issue) : null;
      } catch (e) {
        if (e instanceof ProviderError && e.notFound) return null;
        throw e;
      }
    },

    newRemoteId: () => randomUUID(),

    async createIssue(link, fields, _localId, preId) {
      const id = preId ?? randomUUID();
      const input = { ...issueInput(fields), id, teamId: link.remoteId };
      let issue: LinearIssue | null;
      try {
        const d = await gql<{ issueCreate: { success: boolean; issue: LinearIssue | null } }>(
          `mutation($input: IssueCreateInput!) { issueCreate(input: $input) { success issue { ${ISSUE} } } }`, { input });
        issue = d.issueCreate.issue;
      } catch (e) {
        // A retried create whose first attempt landed: adopt it instead of failing.
        const existing = await provider.getIssue(link, id).catch(() => null);
        if (!existing) throw e;
        return existing;
      }
      if (!issue) throw new ProviderError('Linear did not create the issue', 502);
      if (fields.archived === true) await provider.updateIssue(link, issue.id, { archived: true });
      return toIssue(issue);
    },

    async updateIssue(link, remoteId, fields) {
      const input = issueInput(fields);
      let issue: LinearIssue | null = null;
      if (Object.keys(input).length) {
        const d = await gql<{ issueUpdate: { issue: LinearIssue | null } }>(
          `mutation($input: IssueUpdateInput!) { issueUpdate(id: ${lit(remoteId)}, input: $input) { success issue { ${ISSUE} } } }`, { input });
        issue = d.issueUpdate.issue;
      }
      if (fields.archived !== undefined) {
        await gql(`mutation { ${fields.archived ? 'issueArchive' : 'issueUnarchive'}(id: ${lit(remoteId)}) { success } }`).catch((e: unknown) => {
          // Archiving an archived issue (or the reverse) is not an error for sync purposes.
          if (!(e instanceof ProviderError) || e.status >= 500 || e.auth || e.rateLimited) throw e;
        });
        issue = null;
      }
      const fresh = issue ? toIssue(issue) : await provider.getIssue(link, remoteId);
      if (!fresh) throw new ProviderError('Linear issue not found', 404);
      return fresh;
    },

    async listComments(_link, remoteIssueId) {
      let complete = false;
      const all = await paged<LinearComment>(async (after) => {
        const d = await gql<{ issue: { comments: { nodes: LinearComment[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null }>(
          `query($after: String) { issue(id: ${lit(remoteIssueId)}) { comments(first: 100, after: $after) { nodes { ${COMMENT} } pageInfo { hasNextPage endCursor } } } }`, { after });
        if (!d.issue) throw new ProviderError('Linear issue not found', 404);
        if (!d.issue.comments.pageInfo.hasNextPage) complete = true;
        return d.issue.comments;
      }, 10);
      return { comments: all.map(toComment), complete };
    },

    async createComment(_link, remoteIssueId, body, _localId, preId, author) {
      const id = preId ?? randomUUID();
      try {
        const d = await gql<{ commentCreate: { comment: LinearComment | null } }>(
          `mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success comment { ${COMMENT} } } }`,
          { input: { id, issueId: remoteIssueId, body, ...(auth.oauth && author ? attribution(author) : {}) } });
        if (!d.commentCreate.comment) throw new ProviderError('Linear did not create the comment', 502);
        return toComment(d.commentCreate.comment);
      } catch (e) {
        const existing = await gql<{ comment: LinearComment | null }>(`query { comment(id: ${lit(id)}) { ${COMMENT} } }`).catch(() => null);
        if (!existing?.comment) throw e;
        return toComment(existing.comment);
      }
    },

    async updateComment(_link, _issue, remoteId, body) {
      const d = await gql<{ commentUpdate: { comment: LinearComment | null } }>(
        `mutation($input: CommentUpdateInput!) { commentUpdate(id: ${lit(remoteId)}, input: $input) { success comment { ${COMMENT} } } }`, { input: { body } });
      if (!d.commentUpdate.comment) throw new ProviderError('Linear comment not found', 404);
      return toComment(d.commentUpdate.comment);
    },

    async deleteComment(_link, _issue, remoteId) {
      await gql(`mutation { commentDelete(id: ${lit(remoteId)}) { success } }`).catch((e: unknown) => {
        if (!(e instanceof ProviderError && e.notFound)) throw e;
      });
    },

    migration: {
      documentScope: 'integration',
      async listIssueExtras(link, page) {
        type N = { id: string; attachments: { nodes: { url: string; title: string | null }[] }; relations: { nodes: { type: string; relatedIssue: { id: string } | null }[] } };
        const d = await gql<{ issues: { nodes: N[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
          `query($after: String) { issues(first: 50, after: $after, includeArchived: true, filter: { team: { id: { eq: ${lit(link.remoteId)} } } }) {
            nodes { id attachments(first: 50) { nodes { url title } } relations(first: 50) { nodes { type relatedIssue { id } } } }
            pageInfo { hasNextPage endCursor } } }`, { after: page });
        const kind: Record<string, RemoteRelationType> = { blocks: 'blocks', duplicate: 'duplicates', related: 'relates', similar: 'relates' };
        return {
          items: d.issues.nodes.map((n) => ({
            remoteIssueId: n.id,
            links: n.attachments.nodes.filter((a) => !isLinearFile(a.url)).map((a) => ({ url: a.url, title: a.title || a.url })),
            files: n.attachments.nodes.filter((a) => isLinearFile(a.url)).map((a) => ({ url: a.url, name: a.title || '' })),
            relations: n.relations.nodes.filter((r) => r.relatedIssue && kind[r.type]).map((r) => ({ type: kind[r.type]!, from: n.id, to: r.relatedIssue!.id })),
          })),
          next: d.issues.pageInfo.hasNextPage ? d.issues.pageInfo.endCursor : null,
        };
      },
      async projectHistory(remoteProjectId) {
        const d = await gql<{ project: {
          projectMilestones: { nodes: { id: string; name: string; targetDate: string | null; sortOrder: number; issues: { nodes: { id: string }[] } }[] };
          projectUpdates: { nodes: { id: string; body: string; health: string | null; createdAt: string; user: { id: string; name: string } | null }[] };
        } | null }>(`query { project(id: ${lit(remoteProjectId)}) {
          projectMilestones(first: 100) { nodes { id name targetDate sortOrder issues(first: 250, includeArchived: true) { nodes { id } } } }
          projectUpdates(first: 100) { nodes { id body health createdAt user { id name } } } } }`);
        if (!d.project) return { milestones: [], updates: [] };
        const health: Record<string, 'on_track' | 'at_risk' | 'off_track'> = { onTrack: 'on_track', atRisk: 'at_risk', offTrack: 'off_track' };
        return {
          milestones: d.project.projectMilestones.nodes.map((m) => ({ id: m.id, name: m.name, targetDate: m.targetDate, position: m.sortOrder, issueIds: m.issues.nodes.map((i) => i.id) })),
          updates: d.project.projectUpdates.nodes.map((u) => ({
            id: u.id, body: u.body ?? '', health: health[u.health ?? ''] ?? 'on_track', authorId: u.user?.id ?? null, authorName: u.user?.name ?? 'Linear', createdAt: Date.parse(u.createdAt),
          })),
        };
      },
      async listDocuments() {
        type D = { id: string; title: string; content: string | null; project: { id: string } | null; creator: { id: string } | null; createdAt: string; updatedAt: string; archivedAt: string | null };
        const docs = await paged<D>(async (after) => (await gql<{ documents: { nodes: D[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
          `query($after: String) { documents(first: 50, after: $after, includeArchived: true) {
            nodes { id title content project { id } creator { id } createdAt updatedAt archivedAt } pageInfo { hasNextPage endCursor } } }`, { after })).documents, 40);
        return docs.map((x) => ({
          id: x.id, title: x.title || 'Untitled', content: x.content ?? '', remoteProjectId: x.project?.id ?? null, authorId: x.creator?.id ?? null,
          createdAt: Date.parse(x.createdAt), updatedAt: Date.parse(x.updatedAt), archived: x.archivedAt != null,
        }));
      },
      isFileUrl: isLinearFile,
      async download(url) {
        if (!isLinearFile(url)) throw new ProviderError('Not a Linear file', 400);
        const res = await download(url, { Authorization: authorization });
        if (res.status === 401 || res.status === 403) throw new ProviderError('Linear refused the file download', res.status);
        if (res.status === 404) throw new ProviderError('Linear file not found', 404);
        if (res.status >= 400) throw new ProviderError(`Linear file download failed (${res.status})`, res.status);
        return { bytes: res.bytes, name: downloadName(url, res.headers) };
      },
    },

    projects: {
      async listProjects(since, page) {
        const d = await gql<{ projects: { nodes: LinearProject[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }>(
          `query($after: String) { projects(first: 50, after: $after, includeArchived: true, orderBy: updatedAt,
            filter: { updatedAt: { gte: ${JSON.stringify(new Date(since).toISOString())} } }) { nodes { ${PROJECT} } pageInfo { hasNextPage endCursor } } }`, { after: page });
        return { projects: d.projects.nodes.map(toProject), next: d.projects.pageInfo.hasNextPage ? d.projects.pageInfo.endCursor : null };
      },
      async getProject(remoteId) {
        try {
          const d = await gql<{ project: LinearProject | null }>(`query { project(id: ${lit(remoteId)}) { ${PROJECT} } }`);
          return d.project ? toProject(d.project) : null;
        } catch (e) {
          if (e instanceof ProviderError && e.notFound) return null;
          throw e;
        }
      },
      async createProject(fields, preId) {
        const input = { ...(await projectInput(fields)), id: preId };
        try {
          const d = await gql<{ projectCreate: { project: LinearProject | null } }>(
            `mutation($input: ProjectCreateInput!) { projectCreate(input: $input) { success project { ${PROJECT} } } }`, { input });
          if (!d.projectCreate.project) throw new ProviderError('Linear did not create the project', 502);
          return toProject(d.projectCreate.project);
        } catch (e) {
          const existing = await provider.projects!.getProject(preId).catch(() => null);
          if (!existing) throw e;
          return existing;
        }
      },
      async updateProject(remoteId, fields) {
        const input = await projectInput(fields);
        if (Object.keys(input).length) {
          const d = await gql<{ projectUpdate: { project: LinearProject | null } }>(
            `mutation($input: ProjectUpdateInput!) { projectUpdate(id: ${lit(remoteId)}, input: $input) { success project { ${PROJECT} } } }`, { input });
          if (d.projectUpdate.project) return toProject(d.projectUpdate.project);
        }
        const fresh = await provider.projects!.getProject(remoteId);
        if (!fresh) throw new ProviderError('Linear project not found', 404);
        return fresh;
      },
    },

    async createWebhook(link, url) {
      if (!link) return null;
      const d = await gql<{ webhookCreate: { webhook: { id: string; secret: string | null } | null } }>(
        'mutation($input: WebhookCreateInput!) { webhookCreate(input: $input) { success webhook { id secret } } }',
        { input: { url, teamId: link.remoteId, resourceTypes: ['Issue', 'Comment', 'Project'] } });
      const w = d.webhookCreate.webhook;
      return w?.secret ? { id: w.id, secret: w.secret } : null;
    },

    async deleteWebhook(id) {
      await gql(`mutation { webhookDelete(id: ${lit(id)}) { success } }`).catch((e: unknown) => {
        if (!(e instanceof ProviderError && e.notFound)) throw e;
      });
    },
  };
  return provider;
}

export type { ProviderLink };

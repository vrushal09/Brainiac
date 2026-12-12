import type { FieldValues, IntegrationProvider, StatusCategory, SyncField } from '@yg/domain';

export interface RemoteAccount { id: string; name: string; email: string | null; orgName: string; /** Linear organization id (routes app-level webhooks). */ orgId?: string }

/** A pasted API key, or an OAuth access token (`Authorization: Bearer`). */
export interface ProviderAuth { token: string; oauth: boolean }
export const asAuth = (a: string | ProviderAuth): ProviderAuth => (typeof a === 'string' ? { token: a, oauth: false } : a);

/** Who wrote a vBot comment, for providers that can show it natively (Linear app actor: "Name (via vBot)"). */
export interface CommentAuthor { name: string; avatarUrl: string | null }
export interface RemoteTeam { id: string; key: string; name: string }
export interface RemoteState { id: string; name: string; category: StatusCategory; color: string; position: number }
export interface RemoteLabel { id: string; name: string; color: string }
export interface RemoteUser { id: string; name: string; email: string | null }

export interface RemoteComment {
  id: string;
  /** Raw body as the provider stores it (Markdown for Linear, HTML for Plane). */
  body: string;
  authorId: string | null;
  authorName: string;
  createdAt: number;
  updatedAt: number;
}

export interface RemoteIssue {
  id: string;
  identifier: string | null;
  url: string | null;
  /** Remote representation of the synced fields (ids are remote ids). Unsupported fields are absent. */
  fields: FieldValues;
  creatorId: string | null;
  createdAt: number;
  updatedAt: number;
  /** Set when this item was created by vBot (Plane `external_id`); maps straight to the local issue id. */
  ygIssueId: string | null;
  /** Comments when the provider returns them with the issue; null means "fetch separately". */
  comments: RemoteComment[] | null;
  /** True when `comments` is the complete list (so missing ids were deleted remotely). */
  commentsComplete: boolean;
}

export interface IssuePage { issues: RemoteIssue[]; next: string | null }

/** A Linear project (Projects tab). `fields` uses PROJECT_SYNC_FIELDS with remote ids; projectState is the status type. */
export interface RemoteProject {
  id: string;
  url: string | null;
  fields: FieldValues;
  updatedAt: number;
  /** Archived or trashed on the remote side. */
  archived: boolean;
}

export interface ProjectApi {
  /** Projects updated at or after `since` (epoch ms). */
  listProjects(since: number, page: string | null): Promise<{ projects: RemoteProject[]; next: string | null }>;
  getProject(remoteId: string): Promise<RemoteProject | null>;
  createProject(fields: FieldValues, preId: string): Promise<RemoteProject>;
  updateProject(remoteId: string, fields: FieldValues): Promise<RemoteProject>;
}

// ---------------------------------------------------------------- full import ("Import everything")

/** A sprint. Dates are YYYY-MM-DD; `issueIds` are remote issue ids. */
export type RemoteRelationType = 'blocks' | 'relates' | 'duplicates';
/** `from` blocks / duplicates / relates to `to` (remote issue ids). */
export interface RemoteRelation { type: RemoteRelationType; from: string; to: string }
export interface RemoteLink { url: string; title: string }
/** Per-issue extras for a page of a link's issues. */
export interface RemoteIssueExtras { remoteIssueId: string; links: RemoteLink[]; files: { url: string; name: string }[]; relations: RemoteRelation[] }
export interface RemoteMilestone { id: string; name: string; targetDate: string | null; position: number; issueIds: string[] }
export interface RemoteProjectUpdate { id: string; body: string; health: 'on_track' | 'at_risk' | 'off_track'; authorId: string | null; authorName: string; createdAt: number }
/** Plane module → vBot project. */
export interface RemoteModule { id: string; name: string; description: string; state: string; startDate: string | null; targetDate: string | null; leadId: string | null; issueIds: string[]; archived: boolean }
/** `content` is the provider's raw format (Markdown for Linear, HTML for Plane). */
export interface RemoteDocument { id: string; title: string; content: string; remoteProjectId: string | null; authorId: string | null; createdAt: number; updatedAt: number; archived: boolean }

/** Thrown by a migration call the remote instance doesn't support (old self-hosted Plane, missing API). */
export class UnsupportedError extends Error {}

export interface MigrationApi {
  /** One page of per-issue extras for a link. `page` is opaque. */
  listIssueExtras(link: ProviderLink, page: string | null): Promise<{ items: RemoteIssueExtras[]; next: string | null }>;
  /** Linear project milestones + status updates. */
  projectHistory?(remoteProjectId: string): Promise<{ milestones: RemoteMilestone[]; updates: RemoteProjectUpdate[] }>;
  /** Plane modules for a link. */
  listModules?(link: ProviderLink): Promise<RemoteModule[]>;
  /** Linear: workspace-wide (link ignored, called once). Plane: per project. */
  readonly documentScope: 'integration' | 'link';
  listDocuments(link: ProviderLink | null): Promise<RemoteDocument[]>;
  /** True for URLs of files hosted by the provider (copied into vBot). */
  isFileUrl(url: string): boolean;
  /** Downloads a provider-hosted file with the integration's credentials (≤ 25 MB). */
  download(url: string): Promise<{ bytes: Buffer; name: string | null }>;
}

export interface ProviderLink { remoteId: string; remoteKey: string }

/** Thrown for HTTP-level failures; `status` drives retry vs. "needs attention" handling. */
export class ProviderError extends Error {
  constructor(message: string, public status: number, public retryAfterMs: number | null = null) {
    super(message);
  }
  get auth() { return this.status === 401 || this.status === 403; }
  get rateLimited() { return this.status === 429; }
  get notFound() { return this.status === 404; }
}

export interface Provider {
  readonly kind: IntegrationProvider;
  /** Which sync fields this provider represents. */
  readonly fields: readonly SyncField[];
  /** Description and comment bodies: remote raw ↔ local Markdown. */
  toMarkdown(raw: string): string;
  fromMarkdown(md: string): string;

  whoami(): Promise<RemoteAccount>;
  listTeams(): Promise<RemoteTeam[]>;
  /** Creates a remote team (Linear) or project (Plane). */
  createTeam(name: string, key: string): Promise<RemoteTeam>;
  teamMeta(link: ProviderLink): Promise<{ states: RemoteState[]; labels: RemoteLabel[] }>;
  listUsers(): Promise<RemoteUser[]>;

  /** Issues updated at or after `since` (epoch ms). `page` is an opaque continuation token. */
  listIssues(link: ProviderLink, since: number, page: string | null): Promise<IssuePage>;
  getIssue(link: ProviderLink, remoteId: string): Promise<RemoteIssue | null>;
  /**
   * A remote id vBot can choose before creating (Linear accepts client UUIDs), or null. The engine stores it
   * before calling create so a retried create adopts the first attempt instead of duplicating it.
   */
  newRemoteId(): string | null;
  /** `localId` tags the remote item (Plane: external_id) so a retry or a concurrent poll maps it back. */
  createIssue(link: ProviderLink, fields: FieldValues, localId: string, preId: string | null): Promise<RemoteIssue>;
  updateIssue(link: ProviderLink, remoteId: string, fields: FieldValues): Promise<RemoteIssue>;

  listComments(link: ProviderLink, remoteIssueId: string): Promise<{ comments: RemoteComment[]; complete: boolean }>;
  createComment(link: ProviderLink, remoteIssueId: string, body: string, localId: string, preId: string | null, author?: CommentAuthor): Promise<RemoteComment>;
  updateComment(link: ProviderLink, remoteIssueId: string, remoteId: string, body: string): Promise<RemoteComment>;
  deleteComment(link: ProviderLink, remoteIssueId: string, remoteId: string): Promise<void>;

  /** Registers a webhook for a link (Linear: per team) or the whole workspace (Plane). Null = unsupported. */
  createWebhook(link: ProviderLink | null, url: string): Promise<{ id: string; secret: string } | null>;
  deleteWebhook(id: string): Promise<void>;
  /** Whether webhooks are per link (Linear) or per integration (Plane). */
  readonly webhookScope: 'link' | 'integration';
  /** True when comments carry the vBot author natively (no "**Name** (via vBot):" line in the body). */
  readonly nativeAttribution: boolean;
  /** Project sync (Linear Projects tab); absent when the provider has no equivalent. */
  readonly projects?: ProjectApi;
  /** Full import of history beyond issues and comments. */
  readonly migration?: MigrationApi;
}

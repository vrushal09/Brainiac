/**
 * Plane adapter (REST API v2, `X-API-Key`). Descriptions and comments are HTML in Plane and Markdown in vBot.
 * Items vBot creates carry `external_source: "yg"` and `external_id: <vBot id>`, so retries adopt the first
 * attempt and polls map our own writes back to the right vBot issue. Plane allows ~60 requests/minute per
 * key, so calls are spaced and a 429 stops the run until the next one.
 */
import {
  htmlToMarkdown, localPriorityToPlane, markdownToHtml, PLANE_CLOUD_API, planePriorityToLocal, planeStateCategory,
  type FieldValues, type Priority, type SyncField,
} from '@yg/domain';
import { downloadName, publicDownload, type Downloader, type Http } from '../http.js';
import { asAuth, ProviderError, UnsupportedError, type IssuePage, type RemoteIssueExtras, type RemoteRelation, type Provider, type ProviderAuth, type ProviderLink, type RemoteComment, type RemoteIssue } from './types.js';

const FIELDS: SyncField[] = ['title', 'description', 'status', 'priority', 'assignees', 'labels', 'dueDate', 'startDate', 'parent', 'archived'];
const SOURCE = 'yg';
const ID = /^[A-Za-z0-9-]{1,64}$/;
const ITEM_FIELDS = 'id,name,description_html,priority,state_id,assignee_ids,label_ids,parent_id,sequence_id,start_date,target_date,created_at,updated_at,archived_at,external_id,external_source,created_by_id';
const MIN_INTERVAL_MS = 1_050;

interface PlaneItem {
  id: string; name: string; description_html?: string | null; priority?: string | null; state_id?: string | null; state?: string | null;
  assignee_ids?: string[] | null; assignees?: string[] | null; label_ids?: string[] | null; labels?: string[] | null;
  parent_id?: string | null; parent?: string | null; sequence_id?: number | null; start_date?: string | null; target_date?: string | null;
  created_at?: string; updated_at?: string; archived_at?: string | null; external_id?: string | null; external_source?: string | null;
  created_by_id?: string | null; created_by?: string | null;
}
interface PlaneComment {
  id: string; comment_html?: string | null; actor_id?: string | null; actor?: string | { id?: string; display_name?: string; first_name?: string } | null;
  created_at?: string; updated_at?: string; external_id?: string | null; external_source?: string | null;
}
interface Page<T> { data?: T[]; results?: T[]; next?: number | string | null; next_cursor?: string | null; next_page_results?: boolean; has_more?: boolean }

const seg = (v: string) => {
  if (!ID.test(v)) throw new ProviderError('Invalid remote id', 400);
  return v;
};
const rows = <T>(p: Page<T> | T[]): T[] => (Array.isArray(p) ? p : p.data ?? p.results ?? []);
const time = (s: string | null | undefined) => (s ? Date.parse(s) || 0 : 0);
const day = (s: string | null | undefined) => (s ? s.slice(0, 10) : null);

/** Where people open Plane in a browser (Cloud API host → app host; self-hosted → same origin). */
export function planeWebOrigin(baseUrl: string): string {
  return baseUrl === PLANE_CLOUD_API ? 'https://app.plane.so' : baseUrl;
}

export function planeProvider(credential: string | ProviderAuth, http: Http, opts: { baseUrl: string; workspaceSlug: string; spacing?: number; download?: Downloader }): Provider {
  const download = opts.download ?? publicDownload;
  const auth = asAuth(credential);
  const authHeader: Record<string, string> = auth.oauth ? { Authorization: `Bearer ${auth.token}` } : { 'X-API-Key': auth.token };
  const root = `${opts.baseUrl}/api/v2/workspaces/${encodeURIComponent(opts.workspaceSlug)}`;
  const spacing = opts.spacing ?? MIN_INTERVAL_MS;
  let nextSlot = 0;

  async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, body?: unknown, absolute = false): Promise<T> {
    const wait = nextSlot - Date.now();
    nextSlot = Math.max(Date.now(), nextSlot) + spacing;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const res = await http({
      url: absolute ? path : root + path, method,
      headers: { ...authHeader, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 429) {
      const retry = Number(res.headers['retry-after']);
      throw new ProviderError('Plane rate limit reached', 429, Number.isFinite(retry) ? retry * 1000 : 60_000);
    }
    if (res.status === 401) throw new ProviderError('Plane rejected the API key', 401);
    if (res.status === 403) throw new ProviderError('The Plane API key lacks permission for this action', 403);
    if (res.status === 404) throw new ProviderError('Plane resource not found', 404);
    if (res.status >= 400) {
      let detail = '';
      try {
        const j = JSON.parse(res.text) as { error?: { message?: string } | string; detail?: string; message?: string };
        detail = typeof j.error === 'string' ? j.error : j.error?.message ?? j.detail ?? j.message ?? '';
      } catch { /* not JSON */ }
      throw new ProviderError(`Plane: ${(detail || `request failed (${res.status})`).slice(0, 200)}`, res.status);
    }
    if (res.status === 204 || !res.text) return undefined as T;
    try {
      return JSON.parse(res.text) as T;
    } catch {
      throw new ProviderError('Plane returned an unexpected response', 502);
    }
  }

  const toComment = (c: PlaneComment): RemoteComment => {
    const actor = typeof c.actor === 'object' && c.actor ? c.actor : null;
    return {
      id: c.id, body: c.comment_html ?? '', authorId: c.actor_id ?? (typeof c.actor === 'string' ? c.actor : actor?.id ?? null),
      authorName: actor?.display_name || actor?.first_name || 'Plane user', createdAt: time(c.created_at), updatedAt: time(c.updated_at),
    };
  };

  const toIssue = (link: ProviderLink, i: PlaneItem): RemoteIssue => {
    const identifier = i.sequence_id != null ? `${link.remoteKey}-${i.sequence_id}` : null;
    return {
      id: i.id, identifier,
      url: identifier ? `${planeWebOrigin(opts.baseUrl)}/${opts.workspaceSlug}/browse/${identifier}/` : null,
      fields: {
        title: i.name, description: i.description_html ?? '', status: i.state_id ?? i.state ?? null,
        priority: planePriorityToLocal(i.priority), assignees: [...(i.assignee_ids ?? i.assignees ?? [])].sort(),
        labels: [...(i.label_ids ?? i.labels ?? [])].sort(), dueDate: day(i.target_date), startDate: day(i.start_date),
        parent: i.parent_id ?? i.parent ?? null, archived: i.archived_at != null,
      },
      creatorId: i.created_by_id ?? i.created_by ?? null, createdAt: time(i.created_at), updatedAt: time(i.updated_at),
      ygIssueId: i.external_source === SOURCE && i.external_id ? i.external_id : null,
      comments: null, commentsComplete: false,
    };
  };

  const itemBody = (fields: FieldValues): Record<string, unknown> => {
    const b: Record<string, unknown> = {};
    if (fields.title !== undefined) b.name = fields.title;
    if (fields.description !== undefined) b.description_html = fields.description || '<p></p>';
    if (fields.status !== undefined && fields.status !== null) b.state_id = fields.status;
    if (fields.priority !== undefined) b.priority = localPriorityToPlane(fields.priority as Priority);
    if (fields.assignees !== undefined) b.assignee_ids = fields.assignees;
    if (fields.labels !== undefined) b.label_ids = fields.labels;
    if (fields.dueDate !== undefined) b.target_date = fields.dueDate;
    if (fields.startDate !== undefined) b.start_date = fields.startDate;
    if (fields.parent !== undefined) b.parent_id = fields.parent;
    return b;
  };

  const itemPath = (link: ProviderLink, id?: string) => `/projects/${seg(link.remoteId)}/work-items/${id ? `${seg(id)}/` : ''}`;

  async function setArchived(link: ProviderLink, id: string, archived: boolean) {
    await call('POST', `${itemPath(link, id)}${archived ? 'archive' : 'unarchive'}/`).catch((e: unknown) => {
      // Archiving twice returns 404; Plane also requires a completed/cancelled state to archive.
      if (!(e instanceof ProviderError) || e.auth || e.rateLimited || e.status >= 500) throw e;
    });
  }

  async function allPages<T>(path: string, max = 5): Promise<{ items: T[]; complete: boolean }> {
    const items: T[] = [];
    let offset = 0;
    for (let i = 0; i < max; i++) {
      const sep = path.includes('?') ? '&' : '?';
      const page = await call<Page<T> | T[]>('GET', `${path}${sep}per_page=100&offset=${offset}`);
      const got = rows(page);
      items.push(...got);
      const next = Array.isArray(page) ? null : page.next;
      if (next == null || !got.length) return { items, complete: true };
      offset = Number(next) || offset + got.length;
    }
    return { items, complete: false };
  }

  /** A 404/405 on a whole feature means this Plane instance's API doesn't offer it. */
  async function optional<T>(fn: () => Promise<T>, what: string): Promise<T> {
    try { return await fn(); } catch (e) {
      if (e instanceof ProviderError && (e.notFound || e.status === 405)) throw new UnsupportedError(`This Plane instance's API doesn't provide ${what}`);
      throw e;
    }
  }

  /** Files stored by this Plane instance (attachments and images in descriptions). */
  function isPlaneFile(url: string): boolean {
    try {
      const u = new URL(url);
      if (u.protocol !== 'https:') return false;
      const origins = [new URL(opts.baseUrl).origin, new URL(planeWebOrigin(opts.baseUrl)).origin];
      if (origins.includes(u.origin)) return /\/(api\/(v\d\/)?)?(assets|attachments|workspaces\/[^/]+\/projects\/[^/]+\/(issues|work-items)\/[^/]+\/attachments)\//.test(u.pathname) || u.pathname.includes('/attachments/');
      return opts.baseUrl === PLANE_CLOUD_API && /(^|\.)plane\.so$/.test(u.hostname) && /\/(assets|attachments|uploads)\//.test(u.pathname);
    } catch { return false; }
  }

  const provider: Provider = {
    kind: 'plane',
    fields: FIELDS,
    webhookScope: 'integration',
    nativeAttribution: false, // OAuth acts as the connecting user; others get a "Name (via vBot)" line
    toMarkdown: htmlToMarkdown,
    fromMarkdown: markdownToHtml,
    newRemoteId: () => null,

    async whoami() {
      // Validates the key and the workspace slug together.
      await call<Page<unknown>>('GET', '/projects/?per_page=1');
      const me = await call<{ id?: string; display_name?: string; first_name?: string; email?: string }>('GET', `${opts.baseUrl}/api/v1/users/me/`, undefined, true)
        .catch(() => null);
      return {
        id: me?.id ?? '', name: me?.display_name || me?.first_name || 'Plane API key', email: me?.email?.toLowerCase() ?? null,
        orgName: opts.workspaceSlug,
      };
    },

    async createTeam(name, key) {
      const p = await call<{ id: string; name: string; identifier: string }>('POST', '/projects/', { name, identifier: key.slice(0, 12) });
      return { id: p.id, key: p.identifier, name: p.name };
    },

    async listTeams() {
      const { items } = await allPages<{ id: string; name: string; identifier: string; archived_at?: string | null }>('/projects/', 2);
      return items.filter((p) => !p.archived_at).map((p) => ({ id: p.id, key: p.identifier, name: p.name }));
    },

    async teamMeta(link) {
      const states = (await allPages<{ id: string; name: string; color?: string; group: string; sequence?: number }>(`/projects/${seg(link.remoteId)}/states/`, 2)).items;
      const labels = (await allPages<{ id: string; name: string; color?: string }>(`/projects/${seg(link.remoteId)}/labels/`, 3)).items;
      const color = (c: string | undefined) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : '#8B8D98');
      return {
        states: states.map((s, i) => ({ id: s.id, name: s.name, category: planeStateCategory(s.group), color: color(s.color), position: s.sequence ?? i })),
        labels: labels.map((l) => ({ id: l.id, name: l.name, color: color(l.color) })),
      };
    },

    async listUsers() {
      const { items } = await allPages<{ member_id?: string; member?: { id?: string; display_name?: string; first_name?: string; email?: string } }>('/members/?expand=member', 3);
      return items.map((m) => ({
        id: m.member_id ?? m.member?.id ?? '', name: m.member?.display_name || m.member?.first_name || 'Plane user', email: m.member?.email?.toLowerCase() ?? null,
      })).filter((u) => u.id);
    },

    async listIssues(link, since, page): Promise<IssuePage> {
      const offset = Number(page ?? 0) || 0;
      const q = new URLSearchParams({ updated_at__gte: new Date(since).toISOString(), order_by: 'updated_at', per_page: '50', offset: String(offset), fields: ITEM_FIELDS });
      const res = await call<Page<PlaneItem>>('GET', `${itemPath(link)}?${q}`);
      const items = rows(res);
      const next = res.next != null && items.length ? String(Number(res.next) || offset + items.length) : null;
      return { issues: items.map((i) => toIssue(link, i)), next };
    },

    async getIssue(link, remoteId) {
      try {
        return toIssue(link, await call<PlaneItem>('GET', itemPath(link, remoteId)));
      } catch (e) {
        if (e instanceof ProviderError && e.notFound) return null; // deleted or archived
        throw e;
      }
    },

    async createIssue(link, fields, localId) {
      const q = new URLSearchParams({ external_source: SOURCE, external_id: localId, fields: ITEM_FIELDS });
      const existing = rows(await call<Page<PlaneItem>>('GET', `${itemPath(link)}?${q}`)).find((i) => i.external_id === localId);
      const item = existing ?? await call<PlaneItem>('POST', itemPath(link), { ...itemBody(fields), external_source: SOURCE, external_id: localId });
      if (fields.archived === true) await setArchived(link, item.id, true);
      return toIssue(link, fields.archived === true ? { ...item, archived_at: new Date().toISOString() } : item);
    },

    async updateIssue(link, remoteId, fields) {
      const body = itemBody(fields);
      let item: PlaneItem | null = null;
      if (fields.archived === false) await setArchived(link, remoteId, false);
      if (Object.keys(body).length) item = await call<PlaneItem>('PATCH', itemPath(link, remoteId), body);
      if (fields.archived === true) {
        await setArchived(link, remoteId, true);
        item = null;
      }
      if (item) return toIssue(link, item);
      const fresh = await provider.getIssue(link, remoteId);
      // Archived items aren't readable; report what we just did.
      if (!fresh && fields.archived === true) return { ...toIssue(link, { id: remoteId, name: '' }), fields: { archived: true } };
      if (!fresh) throw new ProviderError('Plane work item not found', 404);
      return fresh;
    },

    async listComments(link, remoteIssueId) {
      const { items, complete } = await allPages<PlaneComment>(`${itemPath(link, remoteIssueId)}comments/?expand=actor`, 3);
      return { comments: items.map(toComment), complete };
    },

    async createComment(link, remoteIssueId, body, localId) {
      // A retried create adopts the first attempt (comments carry our id as external_id).
      const raw = await allPages<PlaneComment>(`${itemPath(link, remoteIssueId)}comments/`, 3).catch(() => ({ items: [] as PlaneComment[] }));
      const existing = raw.items.find((c) => c.external_source === SOURCE && c.external_id === localId);
      if (existing) return toComment(existing);
      return toComment(await call<PlaneComment>('POST', `${itemPath(link, remoteIssueId)}comments/`, { comment_html: body, external_source: SOURCE, external_id: localId }));
    },

    async updateComment(link, remoteIssueId, remoteId, body) {
      return toComment(await call<PlaneComment>('PATCH', `${itemPath(link, remoteIssueId)}comments/${seg(remoteId)}/`, { comment_html: body }));
    },

    async deleteComment(link, remoteIssueId, remoteId) {
      await call('DELETE', `${itemPath(link, remoteIssueId)}comments/${seg(remoteId)}/`).catch((e: unknown) => {
        if (!(e instanceof ProviderError && e.notFound)) throw e;
      });
    },

    migration: {
      documentScope: 'link',
      async listIssueExtras(link, page) {
        const offset = Number(page ?? 0) || 0;
        const q = new URLSearchParams({ per_page: '20', offset: String(offset), fields: 'id' });
        const res = await call<Page<{ id: string }>>('GET', `${itemPath(link)}?${q}`);
        const ids = rows(res).map((r) => r.id);
        const items: RemoteIssueExtras[] = [];
        const none = <T>(e: unknown): T[] => { if (e instanceof ProviderError && (e.notFound || e.status === 405)) return []; throw e; };
        for (const id of ids) {
          const links = await allPages<{ url: string; title?: string | null }>(`${itemPath(link, id)}links/`, 2).then((r) => r.items).catch(none<{ url: string; title?: string | null }>);
          const attachments = await allPages<{ id: string; asset_url?: string | null; attributes?: { name?: string } }>(`${itemPath(link, id)}attachments/`, 2).then((r) => r.items).catch(none<{ id: string; asset_url?: string | null; attributes?: { name?: string } }>);
          const rel: Record<string, unknown> = await call<Record<string, unknown>>('GET', `${itemPath(link, id)}relations/`).catch((e: unknown) => { none(e); return {}; });
          const relations: RemoteRelation[] = [];
          const list = (k: string) => (Array.isArray(rel[k]) ? (rel[k] as unknown[]).map((x) => (typeof x === 'string' ? x : (x as { id?: string })?.id)).filter((x): x is string => !!x && ID.test(x)) : []);
          for (const to of list('blocking')) relations.push({ type: 'blocks', from: id, to });
          for (const from of list('blocked_by')) relations.push({ type: 'blocks', from, to: id });
          for (const to of list('duplicate')) relations.push({ type: 'duplicates', from: id, to });
          for (const to of list('relates_to')) relations.push({ type: 'relates', from: id, to });
          items.push({
            remoteIssueId: id,
            links: links.filter((l) => /^https?:\/\//i.test(l.url)).map((l) => ({ url: l.url, title: l.title || l.url })),
            files: attachments.map((a) => ({
              url: a.asset_url && /^https:\/\//i.test(a.asset_url) ? a.asset_url : `${root}${itemPath(link, id)}attachments/${seg(a.id)}/`,
              name: a.attributes?.name ?? '',
            })),
            relations,
          });
        }
        const next = res.next != null && ids.length ? String(Number(res.next) || offset + ids.length) : null;
        return { items, next };
      },
      async listModules(link) {
        type M = { id: string; name: string; description?: string | null; description_html?: string | null; status?: string | null; start_date?: string | null; target_date?: string | null; lead?: string | null; lead_id?: string | null; archived_at?: string | null };
        const modules = (await optional(() => allPages<M>(`/projects/${seg(link.remoteId)}/modules/`, 10), 'modules')).items;
        const out = [];
        for (const m of modules) {
          const items = (await allPages<{ id?: string; issue?: string; issue_id?: string }>(`/projects/${seg(link.remoteId)}/modules/${seg(m.id)}/module-issues/`, 10)).items;
          out.push({
            id: m.id, name: m.name, description: m.description_html ? htmlToMarkdown(m.description_html) : m.description ?? '', state: m.status ?? 'planned',
            startDate: day(m.start_date), targetDate: day(m.target_date), leadId: m.lead_id ?? m.lead ?? null, archived: m.archived_at != null,
            issueIds: items.map((i) => i.issue_id ?? i.issue ?? i.id).filter((x): x is string => !!x),
          });
        }
        return out;
      },
      async listDocuments(link) {
        if (!link) return [];
        type P = { id: string; name?: string; description_html?: string | null; owned_by?: string | null; created_at?: string; updated_at?: string; archived_at?: string | null };
        const pages = (await optional(() => allPages<P>(`/projects/${seg(link.remoteId)}/pages/`, 10), 'pages')).items;
        const out = [];
        for (const p of pages) {
          // List responses may omit the body; fetch each page for its content.
          const full = p.description_html != null ? p : await call<P>('GET', `/projects/${seg(link.remoteId)}/pages/${seg(p.id)}/`).catch(() => p);
          out.push({
            id: p.id, title: p.name || 'Untitled', content: full.description_html ?? '', remoteProjectId: null, authorId: p.owned_by ?? null,
            createdAt: time(p.created_at), updatedAt: time(p.updated_at), archived: p.archived_at != null,
          });
        }
        return out;
      },
      isFileUrl: (url) => isPlaneFile(url),
      async download(url) {
        if (!isPlaneFile(url)) throw new ProviderError('Not a Plane file', 400);
        const sameOrigin = [new URL(opts.baseUrl).origin, new URL(planeWebOrigin(opts.baseUrl)).origin].includes(new URL(url).origin);
        const res = await download(url, sameOrigin ? authHeader : {});
        if (res.status === 401 || res.status === 403) throw new ProviderError('Plane refused the file download', res.status);
        if (res.status >= 400) throw new ProviderError(`Plane file download failed (${res.status})`, res.status);
        return { bytes: res.bytes, name: downloadName(url, res.headers) };
      },
    },

    async createWebhook(_link, url) {
      const w = await call<{ id: string; secret_key?: string }>('POST', '/webhooks/', {
        url, name: 'vBot sync', content_type: 'application/json',
        scopes: ['workitem.created', 'workitem.updated', 'workitem.archived', 'workitem.deleted', 'workitem.comment.created', 'workitem.comment.updated', 'workitem.comment.deleted'],
      });
      return w.secret_key ? { id: w.id, secret: w.secret_key } : null;
    },

    async deleteWebhook(id) {
      await call('DELETE', `/webhooks/${seg(id)}/`).catch((e: unknown) => {
        if (!(e instanceof ProviderError && e.notFound)) throw e;
      });
    },
  };
  return provider;
}

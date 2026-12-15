/**
 * Team mode: this PC keeps a copy of what its person may see. Local commits are uploaded one by one, as that person;
 * what others change is found through each workspace's `changes` feed, so checking costs one query, not a reload.
 */
import { autoId, Timestamp, type DocumentData } from '@yg/localdb/values';
import type { Engine, Op } from '@yg/localdb/engine';
import { RemoteError, type Filter, type Rest } from './rest.js';

type Doc = { path: string; data: DocumentData };
const workspaceOf = (path: string) => /^workspaces\/([^/]+)(\/|$)/.exec(path)?.[1];
/** How far back the feed is re-read, for entries that became visible late. */
const OVERLAP = 60_000;

export function createTeamSync(engine: Engine, remote: Rest, uid: string, log: (m: string, e?: unknown) => void = console.error) {
  engine.logCommits = true;
  let running: Promise<void> = Promise.resolve();
  const inTurn = (work: () => Promise<void>) => (running = running.then(work, work));

  /** A query the rules allow only for some people: nothing, when not for this one. */
  const allowed = (collection: string, filters?: Filter[]) => remote.query(collection, filters).catch((e: unknown) => {
    if (e instanceof RemoteError && e.status === 403) return [] as Doc[];
    throw e;
  });
  const one = (path: string) => remote.get(path).catch((e: unknown) => {
    if (e instanceof RemoteError && e.status === 403) return null;
    throw e;
  });

  function apply(docs: { path: string; data: DocumentData | null }[]) {
    const mine = engine.unsent();
    engine.applyRemote(docs.filter((d) => !mine.has(d.path)));
  }

  function forget(ws: string) {
    apply([`workspaces/${ws}`, `users/${uid}/memberships/${ws}`].flatMap((p) => engine.under(p)).map((path) => ({ path, data: null })));
    engine.setMeta(`feed:${ws}`, '');
  }

  // ---------------------------------------------------------------- upload

  /** Another PC took the issue number: take the next one, as the rules require. */
  async function renumber(ops: Op[]): Promise<boolean> {
    const issue = ops.find((o) => o.kind === 'create' && /^workspaces\/[^/]+\/issues\/[^/]+$/.test(o.path));
    const team = issue && ops.find((o) => o.path === `workspaces/${workspaceOf(issue.path)}/teams/${String(issue.data!.teamId)}`);
    if (!issue || !team) return false;
    const current = await one(team.path);
    const number = Number(current?.issueCounter) + 1;
    if (!current || !Number.isInteger(number) || number === issue.data!.number) return false;
    issue.data = { ...issue.data, number, identifier: `${String(current.key)}-${number}` };
    team.data = { ...team.data, issueCounter: number };
    engine.applyRemote([{ path: issue.path, data: issue.data }, { path: team.path, data: { ...current, issueCounter: number } }]);
    return true;
  }

  const isNotice = (o: Op) => /^users\/[^/]+\/notifications\//.test(o.path);

  /**
   * Removing a workspace: the owner marks it as being deleted, which is what the rules need to allow the deletes, then
   * the memberships, the documents and last the workspace itself go, in batches Firestore accepts.
   */
  async function sendDeletion(ws: string, all: Op[]) {
    const base = `workspaces/${ws}`;
    const deletes = all.filter((o) => o.kind === 'delete' && !isNotice(o));
    const last = new Set([base, `${base}/members/${uid}`]);
    const inBatches = async (ops: Op[]) => { for (let i = 0; i < ops.length; i += 450) await remote.commit(ops.slice(i, i + 450)); };
    await remote.commit([{ path: base, kind: 'set', data: { deleting: true }, fields: ['deleting'] }]);
    await inBatches(deletes.filter((o) => /^users\/[^/]+\/memberships\//.test(o.path)));
    await inBatches(deletes.filter((o) => o.path.startsWith(`${base}/`) && !last.has(o.path)));
    await inBatches(deletes.filter((o) => last.has(o.path)).sort((a, b) => b.path.length - a.path.length));
  }

  async function send(all: Op[]) {
    const deleted = all.find((o) => o.kind === 'delete' && /^workspaces\/[^/]+$/.test(o.path));
    if (deleted) return sendDeletion(deleted.path.split('/')[1]!, all);
    const ops = all.filter((o) => !isNotice(o));
    const byWorkspace = new Map<string, string[]>();
    for (const { path } of ops) {
      const ws = workspaceOf(path);
      if (ws) byWorkspace.set(ws, [...(byWorkspace.get(ws) ?? []), path]);
    }
    const feed = [...byWorkspace].map(([ws, paths]) => ({ path: `workspaces/${ws}/changes/${autoId()}`, data: { by: uid, paths: paths.slice(0, 500) } }));
    // Firestore takes 500 writes at once; only a very large change is split.
    for (let i = 0; i < ops.length; i += 450) await remote.commit(ops.slice(i, i + 450), i + 450 >= ops.length ? feed : []);
    // Notifications go one by one: the rules look up each recipient (Firestore limits that per write), and one
    // that is refused must not take the change itself with it.
    for (const notice of all.filter(isNotice)) {
      await remote.commit([notice]).catch((e: unknown) => {
        if (!(e instanceof RemoteError && e.refused)) throw e;
        log(`A notification was not delivered: ${notice.path}`, e);
      });
    }
  }

  async function upload() {
    for (let next = engine.nextCommit(); next; next = engine.nextCommit()) {
      for (let attempt = 1; ; attempt++) {
        try {
          await send(next.ops);
          engine.commitDone(next.seq);
        } catch (e) {
          if (!(e instanceof RemoteError && e.refused)) throw e;
          if (attempt < 4 && await renumber(next.ops)) continue;
          log(`Firestore refused a change to ${next.ops.map((o) => o.path).join(', ')}`, e);
          engine.commitRejected(next.seq, next.ops, e.message);
          // Show what is really there again.
          apply(await Promise.all(next.ops.map(async (o) => ({ path: o.path, data: await one(o.path) }))));
        }
        break;
      }
    }
  }

  // ---------------------------------------------------------------- download

  /** Everything in a workspace that the rules let this person read, asked for the way the rules can check. */
  async function load(ws: string) {
    const base = `workspaces/${ws}`;
    const [workspace, me] = await Promise.all([one(base), one(`${base}/members/${uid}`)]);
    if (!workspace || !me || me.deactivated === true) return forget(ws);
    const admin = me.role === 'owner' || me.role === 'admin';
    const myTeams = (me.teamIds as string[] | undefined) ?? [];
    const found: Doc[] = [{ path: base, data: workspace }];
    const take = async (q: Promise<Doc[]>) => { const docs = await q; found.push(...docs); return docs; };

    const members = await take(allowed(`${base}/members`));
    for (const name of ['statuses', 'labels', 'fields', 'templates', 'customRoles', 'initiatives']) await take(allowed(`${base}/${name}`));
    let teams: Doc[];
    if (admin) teams = await take(allowed(`${base}/teams`));
    else {
      teams = me.role === 'member' ? await take(allowed(`${base}/teams`, [['private', 'EQUAL', false]])) : [];
      for (const id of myTeams.filter((t) => !teams.some((d) => d.path.endsWith(`/${t}`)))) {
        const data = await one(`${base}/teams/${id}`);
        if (data) { teams.push({ path: `${base}/teams/${id}`, data }); found.push(teams.at(-1)!); }
      }
    }

    const issues: Doc[] = [];
    if (admin) issues.push(...await take(allowed(`${base}/issues`)));
    else {
      for (const team of teams) {
        const id = team.path.split('/').at(-1)!;
        issues.push(...await take(allowed(`${base}/issues`, [['teamId', 'EQUAL', id], ...(myTeams.includes(id) ? [] : [['teamPrivate', 'EQUAL', false] as Filter])])));
      }
    }
    for (const issue of issues) for (const name of ['comments', 'activity', 'attachments']) await take(allowed(`${issue.path}/${name}`));
    await take(allowed(`${base}/relations`));
    if (admin) for (const name of ['auditLogs', 'invites']) await take(allowed(`${base}/${name}`));

    const projects = admin ? await take(allowed(`${base}/projects`))
      : [...await take(allowed(`${base}/projects`, [['private', 'EQUAL', false]])), ...await take(allowed(`${base}/projects`, [['memberIds', 'ARRAY_CONTAINS', uid]]))];
    for (const project of projects) for (const name of ['milestones', 'updates']) await take(allowed(`${project.path}/${name}`));

    await take(allowed(`${base}/documents`, admin ? [] : [['restricted', 'EQUAL', false]]));
    await take(allowed(`${base}/views`, [['ownerId', 'EQUAL', uid]]));
    await take(allowed(`${base}/views`, [['shared', 'EQUAL', true]]));
    const ids = (docs: Doc[]) => docs.map((d) => d.path.split('/').at(-1)!);
    const chats = ['workspace', ...ids(teams).map((t) => `team_${t}`), ...ids(projects).map((p) => `project_${p}`),
      ...ids(members).filter((m) => m !== uid).map((m) => `dm_${[uid, m].sort().join('~')}`)];
    for (const chat of chats) await take(allowed(`${base}/chats/${chat}/messages`));
    apply(found);
  }

  /** What others changed since the last look. */
  async function follow(ws: string, since: number) {
    let entries: Doc[];
    try {
      entries = await remote.query(`workspaces/${ws}/changes`, [['at', 'GREATER_THAN', Timestamp.fromMillis(since - OVERLAP)]]);
    } catch (e) {
      if (e instanceof RemoteError && e.status === 403) return forget(ws);
      throw e;
    }
    const seen = new Set(JSON.parse(engine.meta(`seen:${ws}`) || '[]') as string[]);
    const fresh = entries.filter((e) => !seen.has(e.path));
    const others = fresh.filter((e) => e.data.by !== uid);
    const paths = [...new Set(others.flatMap((e) => e.data.paths as string[]))].filter((p) => workspaceOf(p) === ws);
    apply(await Promise.all(paths.map(async (path) => ({ path, data: await one(path) }))));
    engine.setMeta(`seen:${ws}`, JSON.stringify(entries.map((e) => e.path).slice(-500)));
    engine.setMeta(`feed:${ws}`, String(Math.max(since, ...entries.map((e) => (e.data.at as Timestamp).toMillis()))));
    // A change to one's own membership changes what may be seen.
    if (paths.includes(`workspaces/${ws}/members/${uid}`)) await load(ws);
  }

  let loaded = false;

  /** The person's own records: everything once, then only what others add (each returned document is a paid read). */
  async function own(): Promise<Doc[]> {
    const since = loaded ? Number(engine.meta('noticed') || 0) : 0;
    const memberships = await allowed(`users/${uid}/memberships`);
    const notices = await allowed(`users/${uid}/notifications`, since ? [['createdAt', 'GREATER_THAN', since - OVERLAP]] : []);
    const found = [...memberships, ...notices];
    if (!loaded) {
      for (const name of ['preferences', 'favorites', 'recents']) found.push(...await allowed(`users/${uid}/${name}`));
      const profile = await one(`users/${uid}`);
      if (profile) found.push({ path: `users/${uid}`, data: profile });
    }
    apply(found);
    engine.setMeta('noticed', String(Math.max(since, ...notices.map((n) => Number(n.data.createdAt) || 0))));
    loaded = true;
    return memberships;
  }

  async function download() {
    const mine = (await own()).map((d) => d.path.split('/').at(-1)!);
    for (const ws of mine) {
      const since = Number(engine.meta(`feed:${ws}`));
      if (since) await follow(ws, since);
      else {
        const started = Date.now();
        await load(ws);
        if (engine.get(`workspaces/${ws}`)) engine.setMeta(`feed:${ws}`, String(started));
      }
    }
    const unsent = engine.unsent();
    for (const path of engine.under(`users/${uid}/memberships`)) {
      const ws = path.split('/').at(-1)!;
      if (!mine.includes(ws) && !unsent.has(path)) forget(ws);
    }
  }

  const sync = () => inTurn(async () => {
    try {
      await upload();
      await download();
    } catch (e) {
      log('Cannot reach Firestore; it will be tried again', e);
    }
  });

  function watch(every = 15_000) {
    let soon: NodeJS.Timeout | null = null;
    const stop = engine.onChange(() => {
      soon ??= setTimeout(() => { soon = null; void inTurn(() => upload().catch((e: unknown) => log('Upload failed; it will be tried again', e))); }, 500);
    });
    const timer = setInterval(() => void sync(), every);
    timer.unref();
    return () => { stop(); clearInterval(timer); if (soon) clearTimeout(soon); };
  }

  return { sync, watch };
}

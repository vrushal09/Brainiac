/**
 * Backfills `dueDate` on existing tasks across all workspaces/projects that have no `dueDate`
 * set, using the date they moved to an In Review status.
 *
 * Usage:
 *   npm run backfill:review-dates              # auto-detects running server, else opens local DB
 *   npm run backfill:review-dates -- --dry-run # preview changes without writing
 *   npm run backfill:review-dates -- --db /path/to/team.db
 */
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  isReviewStatusName,
  resolveBackfillReviewDate,
  type Activity,
  type AgentRepo,
  type AgentRun,
  type Issue,
  type WorkflowStatus,
} from '@brainiac/domain';
import { databaseFile, dataDir, LocalDatabase } from '@brainiac/localdb/admin';
import { Engine } from '@brainiac/localdb/engine';
import { decode as decodeValue, encode as encodeValue, type DocumentData, type QuerySpec } from '@brainiac/localdb/values';

const ACTOR_ID = 'brainiac-agent';
const ACTOR_VIA = 'agent';
const BATCH_LIMIT = 400;
const QUERY_LIMIT = 10_000;

export interface BackfillUpdate {
  workspaceId: string;
  workspaceName: string;
  issueId: string;
  identifier: string;
  dueDate: string;
}

export interface BackfillResult {
  workspaces: number;
  scanned: number;
  updated: BackfillUpdate[];
  dryRun: boolean;
}

export interface BackfillOptions {
  dryRun?: boolean;
  now?: number;
}

interface DataStore {
  query(spec: QuerySpec): Promise<{ id: string; path: string; data: DocumentData }[]>;
  updateDueDates(items: { path: string; dueDate: string }[], at: number): Promise<void>;
}

async function runBackfill(store: DataStore, options: BackfillOptions = {}): Promise<BackfillResult> {
  const dryRun = options.dryRun === true;
  const at = options.now ?? Date.now();

  const wsRows = await store.query({ path: 'workspaces', filters: [], order: [], limit: 1000 });
  const workspaces = wsRows.map((w) => ({ id: w.id, name: String(w.data.name ?? w.id) }));

  // Collect review status ids across ALL workspaces so transferred issues whose activity log
  // still references the source workspace's statusId still resolve cleanly.
  const reviewStatusIds = new Set<string>();
  for (const ws of workspaces) {
    const [statusRows, repoRows] = await Promise.all([
      store.query({ path: `workspaces/${ws.id}/statuses`, filters: [], order: [], limit: QUERY_LIMIT }),
      store.query({ path: `workspaces/${ws.id}/agentRepos`, filters: [], order: [], limit: 1000 }),
    ]);
    const customReviewNames = new Set(
      repoRows
        .map((r) => (r.data as unknown as AgentRepo).reviewStatusName?.trim().toLowerCase())
        .filter((n): n is string => Boolean(n)),
    );
    for (const s of statusRows) {
      const status = s.data as unknown as WorkflowStatus;
      const name = typeof status.name === 'string' ? status.name : '';
      if (isReviewStatusName(name) || customReviewNames.has(name.trim().toLowerCase())) {
        reviewStatusIds.add(s.id);
      }
    }
  }

  let scanned = 0;
  const updated: BackfillUpdate[] = [];
  const pendingWrites: { path: string; dueDate: string }[] = [];

  for (const ws of workspaces) {
    const [issueRows, runRows] = await Promise.all([
      store.query({ path: `workspaces/${ws.id}/issues`, filters: [], order: [], limit: QUERY_LIMIT }),
      store.query({ path: `workspaces/${ws.id}/agentRuns`, filters: [], order: [], limit: QUERY_LIMIT }),
    ]);

    const runsByIssue = new Map<string, Pick<AgentRun, 'status' | 'finishedAt' | 'updatedAt'>[]>();
    for (const r of runRows) {
      const run = r.data as unknown as AgentRun;
      if (!run.issueId) continue;
      const list = runsByIssue.get(run.issueId);
      if (list) list.push(run);
      else runsByIssue.set(run.issueId, [run]);
    }

    for (const row of issueRows) {
      scanned++;
      const issue = { ...(row.data as unknown as Issue), id: row.id };
      if (issue.dueDate || issue.deletedAt) continue;

      const activityRows = await store.query({
        path: `workspaces/${ws.id}/issues/${issue.id}/activity`,
        filters: [],
        order: [],
        limit: 500,
      });
      const activities = activityRows.map((a) => a.data as unknown as Activity);
      const dueDate = resolveBackfillReviewDate({
        issue,
        activities,
        runs: runsByIssue.get(issue.id) ?? [],
        isReviewStatusId: (id) => reviewStatusIds.has(id),
      });
      if (!dueDate) continue;

      updated.push({
        workspaceId: ws.id,
        workspaceName: ws.name,
        issueId: issue.id,
        identifier: issue.identifier ?? issue.id,
        dueDate,
      });
      pendingWrites.push({ path: `workspaces/${ws.id}/issues/${issue.id}`, dueDate });
    }
  }

  if (!dryRun && pendingWrites.length > 0) {
    for (let i = 0; i < pendingWrites.length; i += BATCH_LIMIT) {
      await store.updateDueDates(pendingWrites.slice(i, i + BATCH_LIMIT), at);
    }
  }

  return { workspaces: workspaces.length, scanned, updated, dryRun };
}

/** Backfills directly against a LocalDatabase instance (offline mode and tests). */
export async function backfillReviewDatesOnDb(db: LocalDatabase, options: BackfillOptions = {}): Promise<BackfillResult> {
  const store: DataStore = {
    async query(spec) {
      return db.engine.query(spec).map((r) => ({ id: r.id, path: r.path, data: r.data }));
    },
    async updateDueDates(items, at) {
      const batch = db.batch();
      for (const item of items) {
        batch.update(db.doc(item.path), {
          dueDate: item.dueDate,
          updatedAt: at,
          lastActorId: ACTOR_ID,
          lastVia: ACTOR_VIA,
        });
      }
      await batch.commit();
    },
  };
  return runBackfill(store, options);
}

/** Backfills through a running Brainiac server so live UI and team sync pick up updates immediately. */
export async function backfillReviewDatesViaServer(
  origin: string,
  token: string,
  options: BackfillOptions = {},
): Promise<BackfillResult> {
  const base = origin.replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

  const store: DataStore = {
    async query(spec) {
      const res = await fetch(`${base}/db/query`, {
        method: 'POST',
        headers,
        body: JSON.stringify(encodeValue(spec)),
      });
      if (!res.ok) throw new Error(`Server query failed (${res.status}): ${await res.text()}`);
      const rows = (await res.json()) as { path: string; data: unknown }[];
      return rows.map((r) => ({
        id: r.path.slice(r.path.lastIndexOf('/') + 1),
        path: r.path,
        data: decodeValue(r.data) as DocumentData,
      }));
    },
    async updateDueDates(items, at) {
      const writes = items.map((item) => ({
        type: 'update' as const,
        path: item.path,
        fields: [
          [['dueDate'], encodeValue(item.dueDate)],
          [['updatedAt'], encodeValue(at)],
          [['lastActorId'], encodeValue(ACTOR_ID)],
          [['lastVia'], encodeValue(ACTOR_VIA)],
        ],
      }));
      const res = await fetch(`${base}/db/commit`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ writes }),
      });
      if (!res.ok) throw new Error(`Server commit failed (${res.status}): ${await res.text()}`);
    },
  };
  return runBackfill(store, options);
}

async function isServerReachable(origin: string): Promise<boolean> {
  try {
    const res = await fetch(`${origin.replace(/\/+$/, '')}/local/config`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const dbArgIdx = args.indexOf('--db');
  const dbArg = dbArgIdx >= 0 ? args[dbArgIdx + 1] : undefined;
  const serverArgIdx = args.indexOf('--server');
  const serverArg = serverArgIdx >= 0 ? args[serverArgIdx + 1] : undefined;

  const defaultOrigin = `http://127.0.0.1:${Number(process.env.BRAINIAC_PORT) || 47100}`;
  let result: BackfillResult;

  if (dbArg) {
    const engine = new Engine(dbArg);
    if (basename(dbArg) === 'team.db') engine.logCommits = true;
    const db = new LocalDatabase(engine);
    try {
      result = await backfillReviewDatesOnDb(db, { dryRun });
    } finally {
      engine.close();
    }
  } else {
    const origin = serverArg ?? defaultOrigin;
    if (serverArg || (await isServerReachable(origin))) {
      const tokenPath = join(dataDir(), 'session-token');
      const token = readFileSync(tokenPath, 'utf8').trim();
      result = await backfillReviewDatesViaServer(origin, token, { dryRun });
    } else {
      const dir = dataDir();
      const teamFile = join(dir, 'team.db');
      const localFile = databaseFile(dir);
      const file = existsSync(teamFile) ? teamFile : localFile;
      if (!existsSync(file)) {
        console.log(`No Brainiac database found in ${dir}.`);
        return;
      }
      const engine = new Engine(file);
      if (basename(file) === 'team.db') engine.logCommits = true;
      const db = new LocalDatabase(engine);
      try {
        result = await backfillReviewDatesOnDb(db, { dryRun });
      } finally {
        engine.close();
      }
    }
  }

  const mode = result.dryRun ? '[dry-run] ' : '';
  console.log(`${mode}Scanned ${result.scanned} tasks across ${result.workspaces} workspace(s); ${result.dryRun ? 'would update' : 'updated'} ${result.updated.length}.`);
  for (const u of result.updated) {
    console.log(`  ${u.workspaceName} · ${u.identifier} -> dueDate=${u.dueDate}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}

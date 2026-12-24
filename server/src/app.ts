/**
 * The Brainiac server: the web app, its data, actions and files, plus the REST and MCP APIs, all on this PC.
 * It listens on the loopback address only and refuses requests from other web pages.
 */
// First: it chooses the database file, before any other import opens one.
import './cloud/database.js';
import express, { type NextFunction } from 'express';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { DbError, getDatabase, type DocumentData } from '@brainiac/localdb/admin';
import type { Write } from '@brainiac/localdb/engine';
import { allowedOrigins } from './api/auth.js';
import { cloudConfig } from './cloud/config.js';
import { browserSignIn } from './cloud/browser-signin.js';
import { teamMode } from './cloud/team.js';
import { addBlockedStatuses, unifyAllStatuses } from './services/workflow.js';
import { setCodeFolderLookup, type CodeFolderLookup } from './workflows/folder.js';
import * as exported from './index.js';
import { auth, owner, ownerToken } from './platform/auth.js';
import { startSchedules, startTriggers, sweepExpired } from './platform/events.js';
import { HttpsError, type Callable, type Request, type Response } from './platform/https.js';
import { BUCKET, bucket, syncFiles } from './platform/storage.js';
import { decode as decodeValue, encode as encodeValue, type QuerySpec } from '@brainiac/localdb/values';

export { cloudConfig, cloudFromEnv, needsChoice } from './cloud/config.js';

export interface ServerOptions {
  /** The built web app (apps/web/dist); leave out when something else serves the page. */
  webDir?: string;
  port?: number;
  /** Called when a sign-in in the browser succeeded, so a desktop window can come to the front. */
  onSignedIn?(): void;
  /** The folder chosen on this PC for a repository's code: workflows work there. */
  codeFolder?: CodeFolderLookup;
}

export { workflowsBusy } from './services/workflows.js';

export interface BrainiacServer { origin: string; close(): void }

const MAX_UPLOAD = 100 * 1024 * 1024;
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.googleusercontent.com; media-src 'self' blob:; font-src 'self' data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};

/** Records only the server itself may touch, whatever the page asks for. */
const internal = (path: string) => path.startsWith('_');

export async function startServer(options: ServerOptions = {}): Promise<BrainiacServer> {
  const port = options.port ?? (Number(process.env.BRAINIAC_PORT) || 47100);
  setCodeFolderLookup(options.codeFolder ?? null);
  const { firebase } = cloudConfig();
  const db = getDatabase();
  const team = firebase ? teamMode(firebase, db) : null;
  const stopTriggers = startTriggers(exported, db);
  // Scheduled jobs would run once on every member's PC, so team mode leaves them off. Workflows, agent run checks
  // and GitHub issue sync are the exception: each PC only touches its own or uses deterministic IDs.
  const stopSchedules = startSchedules(team ? { runWorkflows: exported.runWorkflows, agentRunsSweep: exported.agentRunsSweep, agentPrChecks: exported.agentPrChecks, githubIssuesSync: exported.githubIssuesSync } : exported, db);
  sweepExpired(db);
  // Team members can't edit workflows through sync, so there it is added when a task is first blocked.
  if (!team) { await addBlockedStatuses(); await unifyAllStatuses(); }
  const sweep = setInterval(() => sweepExpired(db), 3_600_000);
  sweep.unref();
  void syncFiles().catch((e: unknown) => console.error('ImageKit copy failed; it will be retried at the next start', e));
  team?.resume();
  if (!team) await db.doc(`users/${owner().uid}`).get().then((snap) => (snap.exists ? undefined : snap.ref.set({
    id: owner().uid, displayName: owner().displayName, email: owner().email, photoURL: null,
    createdAt: Date.now(), updatedAt: Date.now(), defaultWorkspaceId: null,
  })));

  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    // Only this address: a web page that points its own domain at 127.0.0.1, or posts across origins, gets nothing.
    const host = req.headers.host?.replace(/:\d+$/, '');
    const origin = req.headers.origin;
    const external = req.path.startsWith('/hooks/');
    if (!external && host !== 'localhost' && host !== '127.0.0.1') return void res.status(403).send('Forbidden');
    // The hosted sign-in page posts its result here from another origin; its one-time `state` is what is checked.
    if (origin && !allowedOrigins.has(origin) && req.path !== '/local/signin/callback' && /^\/(local|db|callable|files)\b/.test(req.path)) return void res.status(403).send('Forbidden');
    res.set(SECURITY_HEADERS);
    next();
  });

  const session = async (req: Request) => {
    const token = /^Bearer ([^\s,]+)$/i.exec(req.get('Authorization') ?? '')?.[1] ?? (typeof req.query.token === 'string' ? req.query.token : '');
    return auth.verifyIdToken(token, true).catch(() => null);
  };
  const signedIn = (req: Request, res: Response, next: NextFunction) => {
    void session(req).then((user) => (user ? next() : res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in required' } })));
  };

  /** Whether sign-in (Firebase) is on. */
  app.get('/local/config', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ signIn: !!firebase });
  });

  app.get('/local/session', (_req, res) => {
    if (firebase) return void res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in with Google' } });
    res.set('Cache-Control', 'no-store').json({ ...owner(), token: ownerToken() });
  });

  // Sign-in happens in the system browser, on the Firebase Hosting page in `hosting/`.
  const flow = firebase && team && browserSignIn(firebase, port, team);
  const off = (res: Response) => void res.status(404).json({ error: { code: 'not-found', message: 'Sign-in is off' } });

  app.post('/local/signin/start', express.json(), (req, res) => {
    if (!flow) return off(res);
    res.json(flow.start(req.body?.provider === 'github' ? 'github' : 'google'));
  });

  app.post('/local/signin/callback', express.urlencoded({ extended: false, limit: '20kb' }), async (req, res) => {
    if (!flow) return off(res);
    const problem = await flow.finish((req.body ?? {}) as Record<string, unknown>);
    if (!problem) options.onSignedIn?.();
    res.status(problem ? 403 : 200).type('text/plain; charset=utf-8').set('Cache-Control', 'no-store')
      .send(problem ?? 'Done. You can close this tab and return to Brainiac.');
  });

  app.get('/local/signin/result', (req, res) => {
    if (!flow) return off(res);
    res.set('Cache-Control', 'no-store').json(flow.collect(String(req.query.state)) ?? { waiting: true });
  });

  /** Lets the page check a session it kept. */
  app.get('/local/me', async (req, res) => {
    const user = await session(req);
    if (!user || team?.signInNeeded()) return void res.status(401).json({ error: { code: 'unauthenticated', message: 'Sign in again' } });
    const { uid, email, displayName, photoURL } = await auth.getUser(user.uid);
    res.set('Cache-Control', 'no-store').json({ uid, email, displayName, photoURL });
  });

  app.post('/local/signout', signedIn, async (req, res) => {
    const token = /^Bearer (\S+)$/i.exec(req.get('Authorization') ?? '')?.[1];
    if (token) await auth.revokeToken(token);
    team?.signOut();
    res.json({});
  });

  // ---------------------------------------------------------------- data
  const json = express.json({ limit: '10mb' });

  app.post('/db/get', signedIn, json, (req, res) => {
    const path = String(req.body?.path);
    const rec = internal(path) ? null : db.engine.get(path);
    res.json(rec && { path: rec.path, data: encodeValue(rec.data), version: rec.version });
  });

  app.post('/db/query', signedIn, json, (req, res) => {
    const spec = decodeValue(req.body) as QuerySpec;
    const rows = internal(spec.path) ? [] : db.engine.query(spec);
    res.json(rows.map((r) => ({ path: r.path, data: encodeValue(r.data), version: r.version })));
  });

  app.post('/db/commit', signedIn, json, (req, res) => {
    const { writes, reads } = req.body as { writes: Write[]; reads?: { doc: string; version: number }[] };
    if (writes.some((w) => internal(w.path)) || reads?.some((r) => internal(r.doc))) return void res.status(403).json({ error: { code: 'permission-denied', message: 'Not allowed' } });
    try {
      db.engine.commit(writes.map((w) => (w.type === 'update'
        ? { ...w, fields: w.fields.map(([k, v]) => [k, decodeValue(v)] as [string[], unknown]) }
        : w.type === 'delete' ? w : { ...w, data: decodeValue(w.data) as DocumentData })), reads);
      res.json({});
    } catch (error) {
      if (!(error instanceof DbError)) throw error;
      const code = error.code === 10 ? 'aborted' : error.code === 5 ? 'not-found' : 'already-exists';
      res.status(error.code === 5 ? 404 : 409).json({ error: { code, message: error.message } });
    }
  });

  /** Which collections changed, as server-sent events; the page re-reads the ones it is showing. */
  app.get('/db/changes', signedIn, (req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    res.write('retry: 1000\n\n');
    const stop = db.engine.onChange((changes) => {
      const names = new Set<string>();
      for (const { path } of changes) {
        if (internal(path)) continue;
        const collection = path.slice(0, path.lastIndexOf('/'));
        names.add(collection).add(collection.slice(collection.lastIndexOf('/') + 1));
      }
      if (names.size) res.write(`data: ${JSON.stringify([...names])}\n\n`);
    }, { remote: true });
    const keepAlive = setInterval(() => res.write(': ping\n\n'), 25_000);
    res.on('close', () => { stop(); clearInterval(keepAlive); });
  });

  // ---------------------------------------------------------------- actions
  app.post('/callable/:name', json, async (req: Request, res: Response) => {
    const handler = (exported as Record<string, unknown>)[String(req.params.name)] as Callable | undefined;
    if (typeof handler !== 'function' || !('callable' in handler)) return void res.status(404).json({ error: { code: 'not-found', message: 'Unknown action' } });
    const user = await session(req);
    try {
      const remote = user && await team?.action(String(req.params.name), user.uid, req.body?.data);
      if (remote) {
        if (remote.result === null) throw new HttpsError('not-found', 'Invite not found or expired');
        return void res.json(remote);
      }
      let result = await handler({ data: req.body?.data, auth: user ? { uid: user.uid } : undefined, rawRequest: req });
      if (team && req.params.name === 'createInvite') {
        result = { ...(result as object), emailed: await team.invited(String(req.body.data.email)) };
      }
      res.json({ result: result ?? null });
    } catch (error) {
      const failure = error instanceof HttpsError ? error : new HttpsError('internal', 'Internal error');
      if (!(error instanceof HttpsError)) console.error(req.params.name, error);
      res.status(failure.httpStatus).json({ error: { code: failure.code, message: failure.message, details: failure.details ?? null } });
    }
  });

  // ---------------------------------------------------------------- files
  const rawBytes = express.raw({ type: () => true, limit: MAX_UPLOAD });

  app.put('/files', signedIn, rawBytes, async (req, res) => {
    const name = String(req.query.path ?? '');
    if (!/^workspaces\/[A-Za-z0-9_-]+\/(issues|chats)\//.test(name) || name.includes('..')) return void res.status(400).send('Bad path');
    await bucket.file(name).save(Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), {
      metadata: { contentType: req.get('Content-Type') ?? 'application/octet-stream', contentDisposition: 'attachment' },
    });
    res.json({ bucket: BUCKET, name });
  });

  // ---------------------------------------------------------------- APIs
  const raw = express.raw({ type: () => true, limit: '10mb' });
  /** Keeps the exact bytes (webhook signatures) and hands handlers the parsed body. */
  const body = (req: Request, _res: Response, next: NextFunction) => {
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    req.rawBody = bytes;
    const type = req.get('Content-Type') ?? '';
    if (type.includes('application/x-www-form-urlencoded')) req.body = Object.fromEntries(new URLSearchParams(bytes.toString('utf8')));
    else if (type.includes('json')) {
      try { req.body = bytes.length ? JSON.parse(bytes.toString('utf8')) : {}; } catch { req.body = bytes; }
    }
    next();
  };
  app.all(/^\/api\//, raw, body, (req, res) => exported.api(req as Request, res));
  app.all(/^\/(mcp|oauth\/(authorize|token|revoke)|\.well-known\/oauth-)/, raw, body, (req, res) => exported.mcp(req as Request, res));

  // ---------------------------------------------------------------- the app itself
  const webDir = options.webDir;
  if (webDir && existsSync(webDir)) {
    app.use(express.static(webDir, { index: false }));
    app.get(/^(?!\/assets\/)/, (_req, res) => res.sendFile(join(webDir, 'index.html')));
  }

  const server = createServer(app);
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(port, '127.0.0.1', done); });
  const address = server.address();
  return {
    origin: `http://localhost:${typeof address === 'object' && address ? address.port : port}`,
    close: () => {
      team?.close();
      stopTriggers();
      stopSchedules();
      clearInterval(sweep);
      server.closeAllConnections();
      server.close();
    },
  };
}

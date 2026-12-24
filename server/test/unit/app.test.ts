/** The whole path the app takes: the browser client against the real server, with a throwaway database. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { collection, doc, getDoc, limit, onSnapshot, query, setDoc, type Database } from '../../../packages/localdb/src/client.js';
import { startServer, type BrainiacServer } from '../../src/app.js';

let server: BrainiacServer;
let token: string;
let db: Database;
const send = async (path: string, body: unknown) => {
  const res = await fetch(server.origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const out = await res.json() as { result?: unknown; error?: { code: string; message: string } };
  if (!res.ok) throw Object.assign(new Error(out.error?.message), { code: out.error?.code });
  return out;
};
const listeners = new Set<(c: string[] | null) => void>();

beforeAll(async () => {
  server = await startServer({ port: 0 });
  token = (await (await fetch(`${server.origin}/local/session`)).json() as { token: string }).token;
  db = { request: send, subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); } };
});
afterAll(() => server.close());

describe('local server', () => {
  it('refuses other origins and missing sessions, and hides internal records', async () => {
    expect((await fetch(`${server.origin}/local/session`, { headers: { Origin: 'https://evil.example' } })).status).toBe(403);
    expect((await fetch(`${server.origin}/db/query`, { method: 'POST' })).status).toBe(401);
    await expect(setDoc(doc(db, '_server/x/y/z'), {})).rejects.toMatchObject({ code: 'permission-denied' });
    expect((await getDoc(doc(db, '_server/localAuth/users/local-owner'))).exists()).toBe(false);
  });

  it('creates a workspace and an issue through actions and the REST API, and reports changes', async () => {
    const created = (await send('/callable/createWorkspace', { data: { name: 'Home', slug: 'home', kind: 'organization' } })).result as { workspaceId: string; teamId: string };
    expect((await getDoc(doc(db, `workspaces/${created.workspaceId}`))).get('name')).toBe('Home');

    const stream = await fetch(`${server.origin}/db/changes?token=${encodeURIComponent(token)}`);
    const reader = stream.body!.getReader();
    await reader.read(); // the opening retry hint

    let titles: string[] = [];
    const stop = onSnapshot(query(collection(db, `workspaces/${created.workspaceId}/issues`), limit(10)), (s) => { titles = s.docs.map((d) => String(d.get('title'))); });
    const res = await fetch(`${server.origin}/api/v1/workspaces/${created.workspaceId}/issues`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: created.teamId, title: 'First' }),
    });
    expect(res.status).toBe(201);

    const changed = new TextDecoder().decode((await reader.read()).value);
    expect(changed).toContain('issues');
    listeners.forEach((l) => l(null));
    await expect.poll(() => titles).toEqual(['First']);
    stop();
    await reader.cancel();
  });

  it('stores an uploaded file and verifies it', async () => {
    const workspaceId = ((await send('/callable/createWorkspace', { data: { name: 'Files', slug: 'files', kind: 'organization' } })).result as { workspaceId: string; teamId: string });
    const issue = await (await fetch(`${server.origin}/api/v1/workspaces/${workspaceId.workspaceId}/issues`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ teamId: workspaceId.teamId, title: 'With file' }),
    })).json() as { data: { id: string } };
    const bytes = Buffer.from('notes for review');
    const slot = (await send('/callable/createAttachmentUpload', { data: { workspaceId: workspaceId.workspaceId, issueId: issue.data.id, name: 'notes.txt', size: bytes.length } })).result as { path: string; attachment: { id: string } };
    const put = await fetch(`${server.origin}/files?path=${encodeURIComponent(slot.path)}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/octet-stream' }, body: bytes });
    expect(put.status).toBe(200);
    const record = doc(db, `workspaces/${workspaceId.workspaceId}/issues/${issue.data.id}/attachments/${slot.attachment.id}`);
    await expect.poll(async () => (await getDoc(record)).get('state'), { timeout: 5000 }).toBe('ready');
    const content = await fetch(`${server.origin}/api/v1/workspaces/${workspaceId.workspaceId}/issues/${issue.data.id}/attachments/${slot.attachment.id}/content`, { headers: { Authorization: `Bearer ${token}` } });
    expect(await content.text()).toBe('notes for review');
  });
});

import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { Engine } from '@yg/localdb/engine';
import { Timestamp } from '@yg/localdb/values';
import { parseCloudConfig } from '../../src/cloud/config.js';
import { fromRemote, toRemote } from '../../src/cloud/firestore.js';
import { ikSignedUrl } from '../../src/cloud/imagekit.js';
import { createSync, type Remote, type RemoteDoc } from '../../src/cloud/sync.js';

function fakeRemote(docs = new Map<string, RemoteDoc>()) {
  const state = { docs, offline: false };
  const remote: Remote = {
    id: 'demo',
    async write(changes) {
      if (state.offline) throw new Error('offline');
      for (const { path, data } of changes) {
        if (data) docs.set(path, { path, data, ctime: 1, mtime: 1 });
        else docs.delete(path);
      }
      return [];
    },
    async readAll() { return [...docs.values()]; },
  };
  return { remote, state };
}
const set = (path: string, data: object) => ({ type: 'set' as const, path, data });
const quiet = () => {};

describe('cloud copy', () => {
  it('uploads existing data on first start, but never this PC’s own records', async () => {
    const engine = new Engine(':memory:');
    engine.commit([set('workspaces/a', { name: 'A' }), set('_server/localAuth/tokens/t', { uid: 'x' })]);
    const { remote, state } = fakeRemote();
    await createSync(engine, remote, quiet).start();
    expect([...state.docs.keys()]).toEqual(['workspaces/a']);
    expect(engine.get('_server/localAuth/tokens/t')).not.toBeNull();
  });

  it('keeps changes made while offline and copies them later, deletes included', async () => {
    const engine = new Engine(':memory:');
    const { remote, state } = fakeRemote();
    const sync = createSync(engine, remote, quiet);
    await sync.start();
    engine.commit([set('workspaces/a', { name: 'A' })]);
    state.offline = true;
    expect(await sync.push()).toBe(false);
    state.offline = false;
    expect(await sync.push()).toBe(true);
    expect(state.docs.has('workspaces/a')).toBe(true);
    engine.commit([{ type: 'delete', path: 'workspaces/a' }]);
    await sync.push();
    expect(state.docs.size).toBe(0);
  });

  it('takes the cloud copy at start, and an empty cloud never empties this PC', async () => {
    const engine = new Engine(':memory:');
    const { remote, state } = fakeRemote(new Map([['workspaces/b', { path: 'workspaces/b', data: { name: 'B' }, ctime: 1, mtime: 1 }]]));
    await createSync(engine, remote, quiet).start();
    expect(engine.get('workspaces/b')?.data).toEqual({ name: 'B' });
    state.docs.clear();
    await createSync(engine, remote, quiet).start();
    expect(engine.get('workspaces/b')).not.toBeNull();
  });

  it('round-trips timestamps and nested arrays', () => {
    const data = { at: Timestamp.fromMillis(1000), grid: [[1, 2], [3]], none: null };
    expect(fromRemote(toRemote(data))).toEqual(data);
  });
});

describe('cloud settings', () => {
  it('treats placeholders as not set', () => {
    const env = { FIREBASE_API_KEY: 'replace_me', IMAGEKIT_PUBLIC_KEY: 'p', IMAGEKIT_PRIVATE_KEY: 'replace_me', IMAGEKIT_URL_ENDPOINT: 'https://ik.imagekit.io/x' };
    expect(parseCloudConfig(env, '.')).toEqual({ firebase: null, imagekit: null });
  });

  it('signs private ImageKit links', () => {
    const url = ikSignedUrl({ publicKey: 'p', privateKey: 'secret', urlEndpoint: 'https://ik.imagekit.io/x/' }, '/vbot/file', 1_000_000);
    const signature = createHmac('sha1', 'secret').update('vbot/file1300').digest('hex');
    expect(url).toBe(`https://ik.imagekit.io/x/vbot/file?ik-t=1300&ik-s=${signature}`);
  });
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { spawnLogged } from './exec.js';
import { startPreview } from './preview.js';

const freePort = () => new Promise<number>((resolve) => {
  const server = createServer().listen(0, () => { const { port } = server.address() as { port: number }; server.close(() => resolve(port)); });
});

let dir = '';
afterEach(async () => { await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

it('starts the server, says where it is, and stops it', async () => {
  dir = await mkdtemp(join(tmpdir(), 'brainiac-preview-'));
  await writeFile(join(dir, 'app.js'), "require('node:http').createServer((q, r) => r.end('ok')).listen(process.env.PORT);");
  const url = `http://localhost:${await freePort()}`;
  const { preview, ready } = await startPreview('r1', { url, folder: '.', command: ['node', 'app.js'] }, { worktree: dir, runDir: dir, spawn: spawnLogged, env: process.env, waitMs: 20_000 });
  expect(await ready).toBe(`Preview ready: ${url}`);
  preview.stop();
  await expect.poll(() => fetch(url).then(() => 'up', () => 'down'), { timeout: 10_000 }).toBe('down');
}, 40_000);

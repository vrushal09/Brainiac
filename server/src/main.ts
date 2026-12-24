import './legacy-env.js';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '@brainiac/localdb/admin';
import { startServer } from './app.js';

// --dev: the Vite dev server serves the page and forwards to this process.
const dev = process.argv.includes('--dev');
const webDir = dev ? undefined : join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', 'apps', 'web', 'dist');
const server = await startServer({ webDir });
console.log(`Brainiac is running at ${server.origin} (data in ${dataDir()})`);

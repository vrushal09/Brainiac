import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node22', external: ['electron'], logLevel: 'info' };
await build({
  ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.js', format: 'esm',
  define: { __UPDATE_REPO__: JSON.stringify(process.env.YG_UPDATE_REPO ?? '') },
  // electron-updater and firebase-admin are CommonJS and use require() and __dirname at run time.
  banner: { js: "import { createRequire } from 'node:module';\nimport { fileURLToPath as __toPath } from 'node:url';\nconst require = createRequire(import.meta.url);\nconst __filename = __toPath(import.meta.url);\nconst __dirname = __toPath(new URL('.', import.meta.url));" },
});
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', format: 'cjs' });

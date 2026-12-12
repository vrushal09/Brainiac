import { build } from 'esbuild';

const common = { bundle: true, platform: 'node', target: 'node22', external: ['electron'], logLevel: 'info' };
await build({
  ...common, entryPoints: ['src/main.ts'], outfile: 'dist/main.js', format: 'esm',
  define: { __UPDATE_REPO__: JSON.stringify(process.env.YG_UPDATE_REPO ?? '') },
  // electron-updater is CommonJS and calls require() at run time.
  banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
});
await build({ ...common, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', format: 'cjs' });

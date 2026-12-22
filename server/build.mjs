// Bundles the server with the workspace packages into lib/main.js; npm dependencies stay external.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url)));
const shared = {
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  external: Object.keys(pkg.dependencies),
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  logLevel: 'info',
};

await Promise.all([
  build({ ...shared, entryPoints: ['src/main.ts'], outfile: 'lib/main.js' }),
  build({ ...shared, entryPoints: ['src/scripts/backfill-review-dates.ts'], outfile: 'lib/backfill-review-dates.js' }),
]);

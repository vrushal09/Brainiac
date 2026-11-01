import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { detect_app } from "../../assistant_web/features/pr/preview_runner.ts";
import { as_build_settings } from "../../assistant_web/features/projects/build_settings.ts";

test("build settings drop empty lines and refuse a bad port", () => {
  assert.deepEqual(as_build_settings({ guide: " run it ", setup: ["npm ci", "  "], services: ["npm start"], port: "4000" }), { guide: "run it", setup: ["npm ci"], services: ["npm start"], port: 4000 });
  assert.throws(() => as_build_settings({ port: "abc" }));
  assert.throws(() => as_build_settings({ setup: "npm ci" }));
});

function repo(files: Record<string, object>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "preview-"));
  for (const [folder, manifest] of Object.entries(files)) {
    mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, folder, "package.json"), JSON.stringify(manifest));
  }
  return root;
}

test("a Next.js app in a subfolder beats a plain server beside it, and is told its port", () => {
  const root = repo({
    server: { scripts: { start: "node main.js" } },
    web: { scripts: { build: "next build", start: "node start_server.mjs" }, dependencies: { next: "16" } },
  });
  const app = detect_app(root);
  assert.equal(app?.dir, path.join(root, "web"));
  assert.equal(app?.build, "npm run build");
  assert.equal(app?.serve(4000), "npx next start -p 4000 -H 127.0.0.1");
  rmSync(root, { recursive: true });
});

test("a plain start script is used when no framework is found", () => {
  const root = repo({ ".": { scripts: { start: "node main.js" } } });
  assert.equal(detect_app(root)?.serve(4000), "npm run start");
  rmSync(root, { recursive: true });
});

test("a repository without a runnable package has nothing to preview", () => {
  const root = repo({ lib: { scripts: { test: "node --test" } } });
  assert.equal(detect_app(root), null);
  rmSync(root, { recursive: true });
});

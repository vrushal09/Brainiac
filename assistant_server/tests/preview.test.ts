import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { detect_app } from "../../assistant_web/features/pr/preview_runner.ts";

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

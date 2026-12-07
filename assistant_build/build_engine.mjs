import { copyFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const web_root = path.join(root, "assistant_web");
const dist_dir = path.join(here, "dist");
const assets_dir = path.join(here, "assets");

mkdirSync(dist_dir, { recursive: true });
mkdirSync(assets_dir, { recursive: true });

// Copy brand icons into assistant_build/assets so electron-builder works standalone on Windows & macOS.
const ico_src = path.join(root, "assistant_app", "assistant.ico");
const png_src = path.join(root, "assistant_assets", "brand", "icon_1024.png");
if (existsSync(ico_src)) copyFileSync(ico_src, path.join(assets_dir, "assistant.ico"));
if (existsSync(png_src)) copyFileSync(png_src, path.join(assets_dir, "icon_1024.png"));

const is_file = (candidate) => existsSync(candidate) && statSync(candidate).isFile();

function resolve_ts(base) {
  if (is_file(base)) return base;
  for (const ext of [".ts", ".tsx", ".mjs", ".js", "/index.ts", "/index.js"]) {
    if (is_file(base + ext)) return base + ext;
  }
  return null;
}

const alias_plugin = {
  name: "assistant-alias",
  setup(build) {
    build.onResolve({ filter: /^@\// }, (args) => {
      const target = resolve_ts(path.join(web_root, args.path.slice(2)));
      if (!target) return { errors: [{ text: `Could not resolve alias ${args.path}` }] };
      return { path: target };
    });
  },
};

await esbuild.build({
  entryPoints: [path.join(here, "src", "engine.ts")],
  outfile: path.join(dist_dir, "engine.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: true,
  plugins: [alias_plugin],
  banner: {
    js: 'import { createRequire as __assistant_createRequire } from "node:module"; const require = __assistant_createRequire(import.meta.url);',
  },
});

console.log("Built assistant_build/dist/engine.mjs");

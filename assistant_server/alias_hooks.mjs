import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// The server reuses the web app's modules (Plane, Claude, git, the data store), which import each other with "@/" paths and
// without file extensions. Node needs both spelled out, so this hook resolves them to the real .ts files.
const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "assistant_web");
const EXTENSIONS = [".ts", ".tsx", "/index.ts"];

const is_file = (candidate) => existsSync(candidate) && statSync(candidate).isFile();

function to_file(base) {
  if (is_file(base)) return base;
  for (const extension of EXTENSIONS) if (is_file(base + extension)) return base + extension;
  return null;
}

export async function resolve(specifier, context, next) {
  let target = null;
  if (specifier.startsWith("@/")) target = to_file(path.join(WEB_ROOT, specifier.slice(2)));
  else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    target = to_file(path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier));
  }
  return next(target ? pathToFileURL(target).href : specifier, context);
}

import { register } from "node:module";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

// Same settings the web app reads from .env.local (PLANE_API_KEY, CLAUDE_BIN, ASSISTANT_DATA_DIR ...); real environment wins.
const env_file = path.join(here, "..", "assistant_web", ".env.local");
if (existsSync(env_file)) process.loadEnvFile(env_file);
if (!process.env.ASSISTANT_DATA_DIR) process.env.ASSISTANT_DATA_DIR = path.join(here, "..", "assistant_db");

register("./alias_hooks.mjs", import.meta.url);

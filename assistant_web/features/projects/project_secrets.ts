import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { http_error } from "@/shared/route_helpers";
import { delete_secret, load_secret, save_secret } from "@/shared/secret_store";
import { mask_secret_hint, normalize_env_key, normalize_secret_file_path, parse_env_text, type project_secret_kind } from "./project_secrets_parse";

export type { project_secret_kind };
export { mask_secret_hint, normalize_env_key, normalize_secret_file_path, parse_env_text };

type stored_secret = {
  id: string;
  kind: project_secret_kind;
  name: string; // ENV_KEY or relative path like "serviceAccountKey.json"
  value: string;
  updated_at: string;
};

export type project_secret_meta = {
  id: string;
  kind: project_secret_kind;
  name: string;
  hint: string;
  updated_at: string;
};

export type project_secret_values = {
  env: Record<string, string>;
  files: { path: string; content: string }[];
};

const MAX_VALUE_CHARS = 200_000; // supports large service account JSONs / certificates
const MAX_SECRETS_PER_PROJECT = 100;

const store_key = (project_id: string) => `project_secrets:${project_id}`;

async function read_all(project_id: string): Promise<stored_secret[]> {
  const raw = await load_secret(store_key(project_id));
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as stored_secret[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function write_all(project_id: string, items: stored_secret[]): Promise<void> {
  if (items.length === 0) {
    await delete_secret(store_key(project_id));
    return;
  }
  await save_secret(store_key(project_id), JSON.stringify(items));
}

const to_meta = (item: stored_secret): project_secret_meta => ({
  id: item.id,
  kind: item.kind,
  name: item.name,
  hint: mask_secret_hint(item.kind, item.value),
  updated_at: item.updated_at,
});

export async function list_project_secrets(project_id: string): Promise<project_secret_meta[]> {
  return (await read_all(project_id)).map(to_meta);
}

export async function load_project_secret_values(project_id: string): Promise<project_secret_values> {
  const items = await read_all(project_id);
  const env: Record<string, string> = {};
  const files: { path: string; content: string }[] = [];
  for (const item of items) {
    if (item.kind === "env") env[item.name] = item.value;
    else files.push({ path: item.name, content: item.value });
  }
  return { env, files };
}

export async function upsert_project_secret(
  project_id: string,
  input: { kind: project_secret_kind; name: string; value: string },
): Promise<project_secret_meta[]> {
  const kind: project_secret_kind = input.kind === "file" ? "file" : "env";
  let name: string;
  try {
    name = kind === "env" ? normalize_env_key(input.name) : normalize_secret_file_path(input.name);
  } catch (err) {
    throw new http_error((err as Error).message, 400);
  }
  if (typeof input.value !== "string" || !input.value.length) throw new http_error("Secret value cannot be empty.", 400);
  if (input.value.length > MAX_VALUE_CHARS) throw new http_error("Secret value is too large (max 200 KB).", 400);

  const items = await read_all(project_id);
  const now = new Date().toISOString();
  const idx = items.findIndex((entry) => entry.kind === kind && entry.name === name);
  if (idx >= 0) {
    items[idx] = { ...items[idx], value: input.value, updated_at: now };
  } else {
    if (items.length >= MAX_SECRETS_PER_PROJECT) throw new http_error(`At most ${MAX_SECRETS_PER_PROJECT} secrets per project.`, 400);
    items.push({ id: `sec_${randomBytes(6).toString("hex")}`, kind, name, value: input.value, updated_at: now });
  }
  await write_all(project_id, items);
  return items.map(to_meta);
}

export async function import_project_env_text(project_id: string, raw: string): Promise<project_secret_meta[]> {
  const entries = parse_env_text(raw);
  if (!entries.length) throw new http_error("No valid KEY=VALUE lines found.", 400);
  const items = await read_all(project_id);
  const now = new Date().toISOString();
  for (const { name, value } of entries) {
    if (value.length > MAX_VALUE_CHARS) continue;
    const idx = items.findIndex((entry) => entry.kind === "env" && entry.name === name);
    if (idx >= 0) {
      items[idx] = { ...items[idx], value, updated_at: now };
    } else if (items.length < MAX_SECRETS_PER_PROJECT) {
      items.push({ id: `sec_${randomBytes(6).toString("hex")}`, kind: "env", name, value, updated_at: now });
    }
  }
  await write_all(project_id, items);
  return items.map(to_meta);
}

export async function delete_project_secret(project_id: string, secret_id: string): Promise<project_secret_meta[]> {
  const items = (await read_all(project_id)).filter((entry) => entry.id !== secret_id);
  await write_all(project_id, items);
  return items.map(to_meta);
}

export async function delete_all_project_secrets(project_id: string): Promise<void> {
  await delete_secret(store_key(project_id));
}

// Writes project secret files into a worktree before running tests/builds and returns a cleanup callback
// that removes any newly written secret files before `git add -A` so secrets can never be committed.
export async function materialize_secret_files(worktree: string, files: { path: string; content: string }[]): Promise<() => Promise<void>> {
  const written: string[] = [];
  const root = path.resolve(worktree);
  for (const file of files) {
    const target = path.resolve(root, file.path);
    if (!target.startsWith(root + path.sep)) continue;
    const existed = existsSync(target);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, file.content, { encoding: "utf8", mode: 0o600 });
    if (!existed) written.push(target);
  }
  return async () => {
    for (const target of written) {
      await rm(target, { force: true }).catch(() => undefined);
    }
  };
}

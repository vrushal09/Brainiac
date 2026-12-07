import assert from "node:assert/strict";
import { test } from "node:test";
import { mask_secret_hint, normalize_env_key, normalize_secret_file_path, parse_env_text } from "../features/projects/project_secrets_parse.ts";

test("parse_env_text reads KEY=VALUE lines, comments, exports, quotes, and embedded equals", () => {
  const parsed = parse_env_text(`
    # comment
    API_KEY="abc=123="
    export DB_URL='postgres://user:pass@host/db'
    PLAIN=hello
    BAD-KEY=ignored
  `);
  assert.deepEqual(parsed, [
    { name: "API_KEY", value: "abc=123=" },
    { name: "DB_URL", value: "postgres://user:pass@host/db" },
    { name: "PLAIN", value: "hello" },
  ]);
});

test("normalize_secret_file_path accepts repo-relative paths and blocks traversal or .git", () => {
  assert.equal(normalize_secret_file_path("./config\\serviceAccountKey.json"), "config/serviceAccountKey.json");
  assert.throws(() => normalize_secret_file_path("../outside.json"));
  assert.throws(() => normalize_secret_file_path("C:\\secret.json"));
  assert.throws(() => normalize_secret_file_path(".git/config"));
});

test("normalize_env_key and mask_secret_hint validate and mask values safely", () => {
  assert.equal(normalize_env_key(" SUPABASE_KEY_1 "), "SUPABASE_KEY_1");
  assert.throws(() => normalize_env_key("123_BAD"));
  assert.equal(mask_secret_hint("env", "super_secret_token_9876"), "ends …9876");
  assert.equal(mask_secret_hint("env", "short"), "••••");
  assert.match(mask_secret_hint("file", "a".repeat(2048)), /2\.0 KB/);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { count_new_tests, is_test_file, parse_counts } from "../features/pr/test_stats.ts";

test("counts are read from each common runner's summary", () => {
  assert.deepEqual(parse_counts("# tests 21\n# pass 20\n# fail 1\n# skipped 0"), { passed: 20, failed: 1, skipped: 0 });
  assert.deepEqual(parse_counts("Tests:       1 failed, 2 skipped, 5 passed, 8 total\nTime: 1s"), { passed: 5, failed: 1, skipped: 2 });
  assert.deepEqual(parse_counts(" Test Files  1 passed (1)\n      Tests  1 failed | 4 passed (5)"), { passed: 4, failed: 1, skipped: 0 });
  assert.deepEqual(parse_counts("============ 1 failed, 5 passed, 2 skipped in 0.12s ============"), { passed: 5, failed: 1, skipped: 2 });
  assert.deepEqual(parse_counts("5 passed in 0.10s"), { passed: 5, failed: 0, skipped: 0 });
  assert.deepEqual(parse_counts("Passed!  - Failed:     0, Passed:     5, Skipped:     1, Total:     6"), { passed: 5, failed: 0, skipped: 1 });
  assert.deepEqual(parse_counts("test result: ok. 3 passed; 0 failed; 1 ignored;\ntest result: FAILED. 2 passed; 1 failed; 0 ignored;"), { passed: 5, failed: 1, skipped: 1 });
  assert.deepEqual(parse_counts("  5 passing (20ms)\n  1 failing\n  2 pending"), { passed: 5, failed: 1, skipped: 2 });
  assert.deepEqual(parse_counts("--- PASS: TestA (0.00s)\n--- FAIL: TestB (0.00s)\n--- SKIP: TestC"), { passed: 1, failed: 1, skipped: 1 });
});

test("output that is not a summary gives no counts, never a made-up one", () => {
  assert.equal(parse_counts("ok  \texample.com/pkg\t0.2s"), null);
  assert.equal(parse_counts(""), null);
});

test("test files are recognised by each language's naming", () => {
  for (const file of ["tests/a.ts", "src/__tests__/x.js", "web/app.test.tsx", "api/test_users.py", "svc/users_test.go", "Core/UserTests.cs", "src/lib.rs"]) assert.equal(is_test_file(file), true, file);
  for (const file of ["src/app.ts", "README.md", "lib/users.py"]) assert.equal(is_test_file(file), false, file);
});

test("new tests are counted from added lines in test files only", () => {
  const diff = [
    "diff --git a/tests/login.test.ts b/tests/login.test.ts",
    "--- a/tests/login.test.ts",
    "+++ b/tests/login.test.ts",
    "@@ -1,0 +1,6 @@",
    "+test(\"logs in\", () => {",
    "+  assert.ok(true);",
    "+});",
    "+  it.skip(\"later\", () => {});",
    "+describe(\"group\", () => {",
    "diff --git a/src/login.ts b/src/login.ts",
    "--- a/src/login.ts",
    "+++ b/src/login.ts",
    "+test(\"this is not a test file\", () => {})",
    "diff --git a/api/test_users.py b/api/test_users.py",
    "--- a/api/test_users.py",
    "+++ b/api/test_users.py",
    "+def test_create():",
    "+async def test_delete():",
    "-def test_removed():",
  ].join("\n");
  assert.deepEqual(count_new_tests(diff), { created: 4, files: ["tests/login.test.ts", "api/test_users.py"] });
});

// Reading test results and test files without running anything: pure functions, no imports, so they are quick to test.

export type counts = { passed: number; failed: number; skipped: number };

const num = (value: string | undefined) => (value === undefined ? 0 : Number(value));
const found = (output: string, pattern: RegExp) => pattern.exec(output);

// Pass, fail and skip counts out of a runner's summary. Null when the output is not a summary this knows.
export function parse_counts(output: string): counts | null {
  // node --test: "# pass 20", "# fail 0", "# skipped 1"
  const pass = found(output, /^# pass (\d+)/m);
  if (pass) return { passed: num(pass[1]), failed: num(found(output, /^# fail (\d+)/m)?.[1]), skipped: num(found(output, /^# skipped (\d+)/m)?.[1]) };

  // jest: "Tests:       1 failed, 2 skipped, 5 passed, 8 total"
  const jest = found(output, /^Tests:\s+(?:(\d+) failed, )?(?:(\d+) skipped, )?(?:(\d+) todo, )?(?:(\d+) passed, )?\d+ total/m);
  if (jest) return { passed: num(jest[4]), failed: num(jest[1]), skipped: num(jest[2]) + num(jest[3]) };

  // vitest: "Tests  1 failed | 2 skipped | 5 passed (8)"
  const vitest = found(output, /^\s*Tests\s+(?:(\d+) failed \| )?(?:(\d+) skipped \| )?(?:(\d+) todo \| )?(?:(\d+) passed)(?: \| (\d+) skipped)?/m);
  if (vitest) return { passed: num(vitest[4]), failed: num(vitest[1]), skipped: num(vitest[2]) + num(vitest[3]) + num(vitest[5]) };

  // pytest: "=== 1 failed, 5 passed, 2 skipped in 0.12s ===" or "5 passed in 0.10s"
  const pytest = [...output.matchAll(/^=*\s*((?:\d+ (?:failed|passed|skipped|errors?|xfailed|xpassed|deselected|warnings?)(?:, )?)+) in [\d.]+s/gim)].pop();
  if (pytest) {
    const line = pytest[1];
    return { passed: num(found(line, /(\d+) passed/)?.[1]), failed: num(found(line, /(\d+) failed/)?.[1]) + num(found(line, /(\d+) errors?/)?.[1]), skipped: num(found(line, /(\d+) skipped/)?.[1]) };
  }

  // dotnet: "Passed!  - Failed:     0, Passed:     5, Skipped:     0, Total:     5"
  const dotnet = found(output, /Failed:\s*(\d+),\s*Passed:\s*(\d+),\s*Skipped:\s*(\d+)/);
  if (dotnet) return { passed: num(dotnet[2]), failed: num(dotnet[1]), skipped: num(dotnet[3]) };

  // cargo: "test result: ok. 5 passed; 0 failed; 1 ignored" (once per test binary)
  const cargo = [...output.matchAll(/test result: \w+\. (\d+) passed; (\d+) failed; (\d+) ignored/g)];
  if (cargo.length) return { passed: cargo.reduce((sum, m) => sum + num(m[1]), 0), failed: cargo.reduce((sum, m) => sum + num(m[2]), 0), skipped: cargo.reduce((sum, m) => sum + num(m[3]), 0) };

  // mocha: "5 passing", "1 failing", "2 pending"
  const mocha = found(output, /(\d+) passing/);
  if (mocha) return { passed: num(mocha[1]), failed: num(found(output, /(\d+) failing/)?.[1]), skipped: num(found(output, /(\d+) pending/)?.[1]) };

  // go test -v: one "--- PASS" / "--- FAIL" / "--- SKIP" line per test
  const go_pass = (output.match(/^\s*--- PASS/gm) ?? []).length;
  const go_fail = (output.match(/^\s*--- FAIL/gm) ?? []).length;
  const go_skip = (output.match(/^\s*--- SKIP/gm) ?? []).length;
  if (go_pass + go_fail + go_skip > 0) return { passed: go_pass, failed: go_fail, skipped: go_skip };
  return null;
}

// Files that are tests, by the usual naming of each language. Rust keeps tests inside source files, so any .rs file can count.
export function is_test_file(file: string): boolean {
  const name = file.replace(/\\/g, "/");
  return (
    /(^|\/)(tests?|__tests__|specs?|e2e|cypress)\//i.test(name) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(name) ||
    /(^|\/)test_[^/]*\.py$/.test(name) || /_test\.(py|go)$/.test(name) ||
    /Tests?\.(cs|java|kt|scala)$/.test(name) ||
    /\.rs$/.test(name)
  );
}

const TEST_LINE = [
  /^\s*(?:it|test)(?:\.\w+)*\s*\(/, // jest, vitest, mocha, node:test
  /^\s*(?:async\s+)?def test_\w+/, // pytest
  /^func Test\w+\(/, // go
  /^\s*#\[(?:tokio::)?test\]/, // rust
  /^\s*\[(?:Fact|Theory|Test|TestMethod)\b/, // C#
  /^\s*@Test\b/, // java, kotlin
];

// New test cases found in a unified diff: test-looking lines that were added, in test files only. This is a detection by
// reading the diff, so it is labelled "detected": a reworded test counts as new, a test built in a loop counts once.
export function count_new_tests(diff: string): { created: number; files: string[] } {
  const per_file = new Map<string, number>();
  let file = "";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      file = line.slice(4).replace(/^b\//, "").trim();
      continue;
    }
    if (!file || !is_test_file(file) || !line.startsWith("+") || line.startsWith("+++")) continue;
    if (TEST_LINE.some((pattern) => pattern.test(line.slice(1)))) per_file.set(file, (per_file.get(file) ?? 0) + 1);
  }
  return { created: [...per_file.values()].reduce((sum, n) => sum + n, 0), files: [...per_file.keys()] };
}

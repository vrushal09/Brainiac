// A report as a file or a message. Pure formatting: it only turns the report data into text, so it is quick to test.
// The same report data is used by the page, the download, the email body and the Slack post, so they never disagree.

export type export_report = {
  task: { title: string; summary: string; origin: string; url: string | null; status: string };
  assigned: { to: string; at: string | null; why: string };
  timeline: { started_at: string; raised_at: string | null; merged_at: string | null };
  pr: { url: string | null; branch: string | null; merged: boolean };
  solution: string;
  remaining: string | null;
  files: string[];
  rounds: number;
  tests: { name: string; status: string; summary: string }[];
  stats: { created: number; passed: number; failed: number; skipped: number; counted: boolean; suites_passed: number; suites_failed: number; created_files: string[] } | null;
};

const STATUS: Record<string, string> = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Completed" };

export const stamp = (iso: string | null | undefined): string => {
  if (!iso) return "Not recorded";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "Not recorded" : date.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
};

// One line a person can read at a glance: where the work stands and what the tests say.
export function headline(report: export_report): string {
  const state = report.pr.merged ? "Merged" : report.pr.url ? "Pull request ready" : "Not raised yet";
  return `${state}. ${test_line(report)}`;
}

export function test_line(report: export_report): string {
  const stats = report.stats;
  if (!stats) return "Test numbers were not recorded.";
  const created = `${stats.created} new ${stats.created === 1 ? "test" : "tests"} (detected)`;
  if (!stats.counted) return `${created}; ${stats.suites_passed} passing and ${stats.suites_failed} failing test suites.`;
  return `${created}; ${stats.passed} passed, ${stats.failed} failed${stats.skipped ? `, ${stats.skipped} skipped` : ""}.`;
}

export const subject = (report: export_report): string => `Report: ${report.task.title}`;

export function to_markdown(report: export_report): string {
  const lines: string[] = [`# ${report.task.title}`, "", `${STATUS[report.task.status] ?? report.task.status} · ${report.task.origin}`, "", `**Result:** ${headline(report)}`, ""];
  if (report.pr.url) lines.push(`- Pull request: ${report.pr.url}`);
  if (report.task.url) lines.push(`- Task: ${report.task.url}`);
  if (report.pr.branch) lines.push(`- Branch: \`${report.pr.branch}\``);
  lines.push("", "## The issue", "", report.task.summary || "No description on the task.", "");
  lines.push("## Assigned to", "", `${report.assigned.to}${report.assigned.at ? ` · ${stamp(report.assigned.at)}` : ""}`);
  if (report.assigned.why) lines.push("", report.assigned.why);
  lines.push("", "## Timeline", "", `- Work started: ${stamp(report.timeline.started_at)}`, `- Pull request raised: ${stamp(report.timeline.raised_at)}${report.rounds > 1 ? ` (reworked ${report.rounds - 1} ${report.rounds === 2 ? "time" : "times"})` : ""}`);
  if (report.timeline.merged_at) lines.push(`- Merged: ${stamp(report.timeline.merged_at)}`);
  lines.push("", "## How it was solved", "", report.solution || "No explanation was recorded.", "");
  lines.push("## What is remaining", "", report.remaining === null ? "Not recorded for this pull request." : report.remaining || "Nothing. Claude reported nothing left to do.", "");
  if (report.stats || report.tests.length) {
    lines.push("## Tests", "");
    if (report.stats) lines.push(test_line(report), "");
    for (const result of report.tests) lines.push(`- ${result.status === "failed" ? "FAIL" : result.status === "passed" ? "PASS" : "SKIP"} ${result.name}: ${result.summary}`);
    if (report.stats?.created_files.length) lines.push("", "New test files:", ...report.stats.created_files.map((file) => `- \`${file}\``));
    lines.push("");
  }
  if (report.files.length) lines.push(`## Files changed (${report.files.length})`, "", ...report.files.map((file) => `- \`${file}\``), "");
  return lines.join("\n");
}

const escape_html = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// A single self-contained page: opens in any browser and prints to PDF. The text is escaped, so nothing in a report can run.
export function to_html(report: export_report): string {
  const section = (title: string, body: string) => `<h2>${escape_html(title)}</h2>${body}`;
  const para = (text: string) => `<p>${escape_html(text).replace(/\n/g, "<br>")}</p>`;
  const list = (items: string[]) => `<ul>${items.map((item) => `<li>${escape_html(item)}</li>`).join("")}</ul>`;
  const parts = [
    `<h1>${escape_html(report.task.title)}</h1>`,
    `<p class="meta">${escape_html(STATUS[report.task.status] ?? report.task.status)} · ${escape_html(report.task.origin)}</p>`,
    `<p class="result">${escape_html(headline(report))}</p>`,
    report.pr.url ? `<p><a href="${escape_html(report.pr.url)}">Open the pull request</a></p>` : "",
    section("The issue", para(report.task.summary || "No description on the task.")),
    section("Assigned to", para(`${report.assigned.to}${report.assigned.at ? ` · ${stamp(report.assigned.at)}` : ""}${report.assigned.why ? `\n${report.assigned.why}` : ""}`)),
    section("Timeline", list([`Work started: ${stamp(report.timeline.started_at)}`, `Pull request raised: ${stamp(report.timeline.raised_at)}`, ...(report.timeline.merged_at ? [`Merged: ${stamp(report.timeline.merged_at)}`] : [])])),
    section("How it was solved", para(report.solution || "No explanation was recorded.")),
    section("What is remaining", para(report.remaining === null ? "Not recorded for this pull request." : report.remaining || "Nothing. Claude reported nothing left to do.")),
    report.stats || report.tests.length ? section("Tests", (report.stats ? para(test_line(report)) : "") + list(report.tests.map((result) => `${result.status.toUpperCase()} ${result.name}: ${result.summary}`))) : "",
    report.files.length ? section(`Files changed (${report.files.length})`, list(report.files)) : "",
  ];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape_html(subject(report))}</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:720px;margin:32px auto;padding:0 16px;color:#111}h1{font-size:22px;margin-bottom:4px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.04em;color:#666;margin:24px 0 6px}.meta{color:#666;margin:0 0 12px}.result{background:#f1f1ee;padding:10px 12px;border-radius:10px;font-weight:600}ul{padding-left:20px}a{color:#0b7a4e}</style></head><body>${parts.join("")}</body></html>`;
}

// Slack's own mark-up: short, with the link and the numbers that matter.
export function to_slack_text(report: export_report): string {
  const lines = [`*${report.task.title}*`, headline(report)];
  if (report.pr.url) lines.push(`<${report.pr.url}|Open the pull request>`);
  if (report.solution) lines.push("", `*How it was solved*\n${report.solution.slice(0, 900)}`);
  lines.push("", `*Remaining:* ${report.remaining === null ? "not recorded" : report.remaining || "nothing"}`);
  return lines.join("\n").slice(0, 3500);
}

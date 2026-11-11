// The pull requests of a repository as the apps show them. Pure: turns what `gh pr list --json` prints into small rows.

export type gh_check = { conclusion?: string | null; status?: string | null; state?: string | null };
export type gh_pr = {
  number: number; title: string; state: string; isDraft: boolean; headRefName: string; baseRefName: string;
  author?: { login?: string; name?: string; is_bot?: boolean } | null; url: string; createdAt: string; updatedAt: string;
  mergedAt?: string | null; closedAt?: string | null; mergeable?: string; mergeStateStatus?: string; reviewDecision?: string;
  statusCheckRollup?: gh_check[] | null; additions?: number; deletions?: number; changedFiles?: number;
};

export type checks = "passing" | "failing" | "pending" | "none";
export type pr_state = "open" | "draft" | "merged" | "closed";

export type repo_pr = {
  number: number; title: string; state: pr_state; branch: string; base: string; author: string; url: string;
  created_at: string; updated_at: string; merged_at: string | null;
  checks: checks; mergeable: "yes" | "no" | "unknown"; review: string; additions: number; deletions: number; files: number;
  mine: boolean; // raised by this Assistant (has a task)
  task_id: string | null;
};

const FAILED = new Set(["FAILURE", "CANCELLED", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);

// Failing wins over pending, pending over passing. No checks at all is "none", which is not the same as passing.
export function summarize_checks(rollup: gh_check[] | null | undefined): checks {
  if (!rollup?.length) return "none";
  let pending = false;
  for (const check of rollup) {
    const outcome = (check.conclusion || check.state || "").toUpperCase();
    if (FAILED.has(outcome)) return "failing";
    const status = (check.status || "").toUpperCase();
    if ((status && status !== "COMPLETED") || outcome === "PENDING" || outcome === "EXPECTED") pending = true;
  }
  return pending ? "pending" : "passing";
}

export function shape_pr(pr: gh_pr, task_id: string | null = null): repo_pr {
  const state: pr_state = pr.state === "MERGED" ? "merged" : pr.state === "CLOSED" ? "closed" : pr.isDraft ? "draft" : "open";
  const mergeable = pr.mergeable === "MERGEABLE" ? "yes" : pr.mergeable === "CONFLICTING" ? "no" : "unknown";
  return {
    number: pr.number, title: pr.title, state, branch: pr.headRefName, base: pr.baseRefName,
    author: pr.author?.login || pr.author?.name || "unknown", url: pr.url, created_at: pr.createdAt, updated_at: pr.updatedAt, merged_at: pr.mergedAt ?? null,
    checks: summarize_checks(pr.statusCheckRollup), mergeable, review: (pr.reviewDecision || "").toLowerCase(),
    additions: pr.additions ?? 0, deletions: pr.deletions ?? 0, files: pr.changedFiles ?? 0,
    mine: task_id !== null, task_id,
  };
}

// Open first (waiting ones on top), then merged and closed by date.
export function order_prs(prs: repo_pr[]): repo_pr[] {
  const rank = (pr: repo_pr) => (pr.state === "open" ? 0 : pr.state === "draft" ? 1 : 2);
  return [...prs].sort((a, b) => rank(a) - rank(b) || b.updated_at.localeCompare(a.updated_at));
}

// The number at the end of a pull request address, to tell which Assistant task raised it.
export const number_of = (url: string | null | undefined): number | null => {
  const match = /\/pull\/(\d+)(?:$|[/?#])/.exec(url ?? "");
  return match ? Number(match[1]) : null;
};

export type merge_method = "merge" | "squash" | "rebase";
export const as_merge_method = (value: unknown): merge_method => (value === "squash" || value === "rebase" ? value : "merge");

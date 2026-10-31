import type { pr_step } from "../../shared/types.ts";

// Order matters: the UI shows these left to right.
export const PR_STEPS: { key: pr_step; label: string }[] = [
  { key: "preparing", label: "Preparing" },
  { key: "analyzing", label: "Analyzing" },
  { key: "coding", label: "Coding" },
  { key: "testing", label: "Testing" },
  { key: "committing", label: "Committing" },
  { key: "pushing", label: "Pushing" },
  { key: "opening_pr", label: "Opening PR" },
];

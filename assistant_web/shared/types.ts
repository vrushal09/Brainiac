export type oauth_source = "slack" | "plane";

export type oauth_tokens = {
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
};

export type task_source = "slack" | "plane" | "sessions";
export type task_priority = "high" | "medium" | "low";
export type task_owner = "me" | "unassigned";
export type task_status = "todo" | "in_progress" | "blocked" | "done";

// What the user changed by hand. Kept apart from the fetched tasks so a refresh never wipes it.
export type task_edit = {
  owner?: task_owner;
  status?: task_status;
  state_id?: string; // a Plane state, picked from the project's own list
  due_at?: string | null;
  completed_at?: string | null;
  synced_at?: string; // when Plane accepted these values; the next refresh after this drops the local copy
};
export type task_edits = Record<string, task_edit>;

export type task_item = {
  id: string;
  source: task_source;
  title: string;
  summary: string;
  priority: task_priority;
  owner: task_owner;
  status: task_status;
  stage: string | null; // the source's own state, e.g. Plane's "Backlog" or "In Progress"
  state_id?: string; // the Plane state the task is in, one of source_result.states
  plane_ref?: { slug: string; project_id: string }; // where a Plane task lives, so edits can be pushed back
  due_at: string | null; // YYYY-MM-DD, found in the source or in the text
  created_at?: string | null; // when the source created it (ISO)
  assigned_at?: string | null; // when it first became yours, as seen by the Assistant (ISO)
  in_progress_at?: string | null; // when it entered In Progress while assigned to you (ISO)
  completed_at: string | null; // YYYY-MM-DD
  origin: string;
  reason: string;
  url: string | null;
  updated_at: string | null;
};

export type slack_connection = {
  user_id: string;
  user_name: string;
  team: string;
  channels: string[];
};

export type plane_connection = {
  workspace_slugs: string[];
  user_id: string;
  user_name: string;
  projects: string[];
  project_name?: string | null;
};

export type github_connection = {
  repo: string; // owner/repo
  url: string;
  default_branch: string;
};

export type project = {
  id: string;
  name: string;
  description: string;
  folder_path: string;
  created_at: string;
  setup_done: boolean;
  logo?: string | null; // small image as a data URL, kept in projects.json
  slack: slack_connection | null;
  plane: plane_connection | null;
  github?: github_connection | null;
  build?: build_settings | null;
  tests?: test_settings | null;
  slack_webhook?: string | null; // a Slack incoming webhook, a secret: never sent back in full
  auto_pr?: auto_pr_setting | null;
};

// Start a pull request by itself for Plane tasks assigned to you and put on In Progress after `since`. Off unless switched on.
export type auto_pr_setting = { enabled: boolean; since: string };

// How Preview builds and runs a project. With no services, a Node web app is detected instead.
export type build_settings = {
  guide: string; // your own words, only used when asking Claude to suggest the commands
  setup: string[]; // run in order from the repository root
  services: string[]; // kept running together; the first is the app you open
  port: number | null; // the first service's port, when it cannot be told one
};

// What must be true before anything is committed, pushed or raised, and what Claude must test.
export type test_settings = {
  rules: string; // your own words (typed or spoken), given to Claude as instructions
  commands: string[]; // extra checks that must pass, run from the repository root with the detected test suites
  gate: "block" | "warn"; // block: nothing is pushed until every check passes. warn: you may open the pull request anyway
  require_new_tests: boolean; // Claude must write tests for what it builds
};

// One of a Plane project's own states, exactly as Plane names and groups it.
export type plane_state_option = { id: string; name: string; group: string; color: string | null };

export type source_result = {
  fetched_at: string;
  items: task_item[];
  error: string | null;
  states?: Record<string, plane_state_option[]>; // Plane only: each project's states, by Plane project id
};

export type task_cache = Partial<Record<task_source, source_result>>;

export type pr_step = "preparing" | "analyzing" | "coding" | "testing" | "committing" | "pushing" | "opening_pr";
export type pr_status = "queued" | "running" | "needs_input" | "done" | "failed";
// Why a running job is paused: Claude asked something, Claude is blocked, or tests still fail and you decide.
export type pr_wait = "input" | "blocked" | "tests";

export type test_result = {
  name: string; // e.g. "assistant_web" or "root"
  command: string;
  status: "passed" | "failed" | "skipped";
  summary: string; // one line: "12 passed, 1 failed" or why it was skipped
  output: string; // the tail of the output
  duration_ms: number;
  counts?: { passed: number; failed: number; skipped: number } | null; // test cases, when the runner's summary could be read
};

export type test_report = { ran_at: string; results: test_result[] };

export type pr_preview = {
  status: "building" | "ready" | "failed" | "stopped"; // stopped: it was ready, but no longer answers (a restart or reboot)
  message: string | null; // the current step while building, the reason when it fails
  url: string | null;
  public_url?: string | null; // the same preview through a free tunnel, so a phone can open it
  port: number | null;
  pid: number | null;
  helper_pids?: number[]; // the other services of the build settings
  sha: string | null;
  built_sha: string | null; // the commit already built in the worktree, so starting it again skips the build
  built_settings?: string | null; // the build settings it was built with: changing them builds again
  worktree: string | null;
  outdated: boolean; // a follow-up pushed after this was built
};

// What the Report button shows about the finished work, written when the change is pushed.
// Test numbers for the Report. created is detected from the diff; the rest come from the runners' own summaries.
export type pr_test_stats = {
  created: number; // new test cases found in the diff of test files
  created_files: string[];
  passed: number;
  failed: number;
  skipped: number;
  counted: boolean; // false when no runner summary could be read, so passed and failed are not known
  suites_passed: number;
  suites_failed: number;
};

export type pr_report = {
  solution: string; // what Claude changed and why, in its own words
  remaining: string; // what is not done or could not be checked; empty when nothing is left
  files: string[]; // the files the pull request changes
  tests?: pr_test_stats | null;
  rounds: number; // 1 for the first push, +1 for each rework pushed after it
  updated_at: string;
};

export type pr_job = {
  task_id: string;
  status: pr_status;
  step: pr_step | null;
  message: string | null; // the plan while running, the reason when it fails or waits
  waiting_for?: pr_wait | null;
  pr_url: string | null;
  branch: string | null;
  tests?: test_report | null;
  merged_at?: string | null;
  report?: pr_report | null;
  gate?: "block" | "warn" | null; // the project's test gate when this run started
  preview?: pr_preview | null;
  started_at: string;
  finished_at: string | null;
};

export type event_kind = "task_assigned" | "pr_new" | "working" | "pr_raised" | "blocked" | "needs_input" | "done" | "merged" | "failed" | "claude_down" | "claude_up";

// One thing worth telling you about. Shown as a desktop toast and sent to the phone.
export type app_event = {
  id: number;
  at: string;
  kind: event_kind;
  title: string;
  body: string;
  project_id: string | null;
  task_id: string | null;
  url: string | null; // a pull request or task page the phone can open
};

export type claude_state = {
  status: "ok" | "down";
  checked_at: string;
  since: string; // when it last changed between ok and down
  reason: string | null;
  fix: "login" | "install" | "retry" | null;
  account: string | null;
};

export type chat_role = "user" | "assistant";
export type chat_kind = "text" | "tool" | "status" | "tests";

export type chat_message = {
  id: string;
  role: chat_role;
  kind: chat_kind;
  text: string;
  at: string;
  delivered?: boolean; // user messages: false until the server has passed them to Claude
};

// A click on a button in the chat, handled by the server: stop the job, or open the PR although tests fail.
export type chat_action = "stop" | "open_anyway";

export type chat_thread = { messages: chat_message[]; actions: chat_action[] };

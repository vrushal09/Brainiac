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

export type pr_step = "preparing" | "analyzing" | "coding" | "committing" | "pushing" | "opening_pr";
export type pr_status = "queued" | "running" | "done" | "failed";

export type pr_job = {
  task_id: string;
  status: pr_status;
  step: pr_step | null;
  message: string | null; // the plan while running, the reason when it fails
  pr_url: string | null;
  branch: string | null;
  started_at: string;
  finished_at: string | null;
};

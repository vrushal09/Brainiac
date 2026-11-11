# Plan: automation, filters, undo, phone app

Nine requests, grouped by where they live. Order = build order.

## 0. Findings (why things are the way they are)

- **Claude "disconnects"**: every Claude call spawns the local `claude` CLI with the subscription login. When the login expires, the binary moves, or a long session dies, the next call fails with an opaque error and nothing in the UI says so. There is no health check and no retry.
- **Two colours for "In progress"**: the status select shows the *Plane state name* ("In Progress") but is coloured by the task's *local* status. A task locally marked `blocked` (orange) whose Plane state is still "In Progress" shows an orange "In Progress". Fix: colour follows what the label says; blocked becomes its own badge.
- **"Assigned today" has no data**: tasks only carry `updated_at`. We need `created_at` (Plane) and a locally recorded first-seen day.
- **Nothing runs unless the page is open**: refresh happens when you visit a project. New-assignment detection, PR watching and notifications need a timer in the Assistant server.
- **Phone can't reach `localhost`**: the app is bound to `127.0.0.1` and rejects non-local Host headers. The phone needs an authenticated door, reached over a tunnel.

## 1. Server-side core (assistant_web/shared + features, run by assistant_server)

| # | Piece | Files |
|---|---|---|
| 1.1 | **Event log**: `emit_event(kind, ...)` appends to `assistant_db/events.json` (capped, numbered) and fires the desktop toast. Kinds: `task_assigned`, `pr_new`, `working`, `pr_raised`, `blocked`, `done`, `merged`, `claude_down`, `claude_up`. | `shared/events.ts`, `shared/notify.ts` |
| 1.2 | **Claude health + reconnect**: probe = tiny headless prompt, classify failure (not signed in / binary missing / timeout). `GET/POST /api/claude_status`. Server probes at start and every 5 min, re-probes with back-off while down, emits `claude_down`/`claude_up`. Header chip with a **Reconnect** button. | `shared/claude_health.ts`, `app/api/claude_status`, `shell/claude_status.tsx`, server `main.ts` |
| 1.3 | **Edit history + undo**: every status/state/due/done change stores the previous values (`task_history/<project>.json`, last 30 per task). `POST /api/tasks?undo=1` restores the last one and pushes it back to Plane. Auto-changes are recorded too, so they can be undone. | `tasks/task_history.ts`, `task_service.ts` |
| 1.4 | **Auto progress**: forward-only (`todo → in_progress → done`, never overwrites a manual `done`). Triggers: Assistant PR started → in progress; Assistant blocked → blocked; PR opened by anyone whose title/branch contains the task key → in progress; PR merged (Assistant's or any) → done. A watcher polls `gh pr list` per project every 2 min. | `pr/pr_watcher.ts`, `tasks/auto_status.ts` |
| 1.5 | **First-seen tracking + new-assignment detection** during refresh; `assigned_at` on every task; emits `task_assigned`. First load of a project is a baseline (no flood of notifications). | `tasks/task_seen.ts`, `task_service.ts`, `plane_tasks.ts` |
| 1.6 | **Periodic refresh**: server enqueues a refresh for every connected source every 15 min (`ASSISTANT_SYNC_MINUTES`). | server `main.ts` |
| 1.7 | **Auto PR** (per-project switch, off by default, applies only to tasks assigned *after* it is turned on, max 2 started per sweep). | `tasks/auto_pr.ts`, `project.auto_pr`, switch in the task header |

## 2. Web UI

- 2.1 **Date filters** (second pill row): Any time · Today · Yesterday · Assigned today · Assigned yesterday · This week · Remaining · Overdue. Pure function in `tasks/task_filters.ts` with tests.
- 2.2 **Colour fix** + Blocked toggle (task_row, css).
- 2.3 **Undo**: a toast after every status change ("Marked Completed · Undo") plus an Undo button in the task detail while history exists.
- 2.4 **Claude chip** in the header with Reconnect.
- 2.5 **Auto PR switch** and "Phone" settings hint.

## 3. Phone API (`/api/mobile/*`)

Bearer token (`ASSISTANT_PHONE_TOKEN` in `.env.local`), constant-time compare, failure throttle, disabled when unset. The local-only host check stays for everything else.

`GET state` (projects, tasks with edits applied, PR jobs, Claude status) · `GET events?since=<id>&wait=25` (long-poll) · `POST task` (status/due) · `POST undo` · `POST pr/start` · `POST pr/merge` · `POST claude/reconnect`.

Reach: a tunnel to `https://localhost:3210` (Cloudflare named tunnel gives a stable hostname; Tailscale Serve also works). The URL and token are **baked into the APK at build time**; nothing to type on the phone.

## 4. Flutter app (`assistant_mobile/`)

- Config from `--dart-define=ASSISTANT_URL / ASSISTANT_TOKEN`.
- Screens: Tasks (project + status + date filters, pull-to-refresh), Task detail (status, due, undo, start PR, merge), Activity (event feed), Claude status/reconnect.
- Notifications: foreground service long-polls `events`, shows a local notification per event (new task, working, PR raised, blocked, done, merged, Claude down). Survives app close and restarts on boot. No Firebase, no Google account needed. (FCM is the upgrade path if you want delivery while the phone is in deep doze.)
- Build: `assistant_extra/build_phone_app.ps1` reads the token from `.env.local` and runs `flutter build apk`.

## 5. Verification

Typecheck + unit tests for web and server (filters, history, auto-status rules, phone auth). `flutter analyze`. UI checked by reading, not by starting the server (standing rule: you start/restart servers). Nothing committed: committing triggers the local CI hook that restarts the running app.

## Known limits (stated up front)

- Plane has no "blocked" state, so blocked stays local (as today).
- Detecting "I started working" outside the Assistant is limited to PRs and branches `gh` can see for the project's repo; edits sitting uncommitted on your disk are invisible.
- Phone delivery is near-real-time while the phone has network and the foreground service is allowed to run (Android battery optimisation can throttle it; exempt the app).

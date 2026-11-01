# Assistant

One overview of every task you own for a project: Slack, Plane, and your past Claude / Codex / OpenCode sessions.
Claude does the thinking, using the Claude you are already signed in to (your subscription, no API key).

## Run

```
assistant_extra\start_assistant.cmd
```

It installs, makes a local https certificate on first run, starts the dev server (hot reload, no build) and opens `https://localhost:3210`.
Your browser warns once about the certificate: choose Advanced, then continue to localhost.
Manual, in a terminal: `npm install`, then `npm run dev`. Both dev and start serve https when the certificate exists.

## Taskbar / Start menu app

Run `assistant_extra\install_app.cmd` once (it also rebuilds, so run it again after code changes). It adds **Assistant** to the Start menu.
Right-click it there and choose **Pin to taskbar** or **Pin to Start** (Windows does not let scripts pin).
Opening it starts the server and web app if they are not running, then shows the Assistant in its own window with the brand icon, using Edge or Chrome. Add `-Desktop` to also make a desktop shortcut; `install_app.ps1 -Remove` undoes it.

## Local CI (auto build and install)

Run `assistant_extra\install_ci.cmd` once. After that every commit, merge (pull) and push runs `assistant_extra\local_ci.ps1` in the background: typecheck and tests (web and server), then a production build, then a restart of the web app and Assistant server **only if they were running**. If a step fails the old build keeps running.
Each good build gets a version: `<major.minor from package.json>.<build number>`, for example `0.1.7`, written to `assistant_web/public/version.json` (served at `/version.json`) with the commit and time. If the web app is in dev mode (hot reload) the build is skipped. Log: `assistant_db/logs/local_ci.log`. Turn off with `install_ci.cmd -Remove`.

## Flow

- `/projects`: create, rename and delete projects. Blank page with **Create project** when there are none.
- `/projects/<project>`: **Connect Slack**, **Connect Plane**, **Use sessions**, then the task overview.

Connect is a normal sign-in: the button opens Slack's or Plane's own page, you approve, and you land back here connected. Nothing to paste.

## Assistant server

Slow work does not run in the web app. `assistant_server` (a separate process, same repo) works through a queue, so closing or refreshing the page never stops anything.

- **Queue**: a folder of job files in `assistant_db/queue/jobs`. The web app only adds jobs; the server runs them. A job added while the server is off waits and runs when it starts.
- **Workers**: up to 5 at once for pull requests and analyses (`ASSISTANT_WORKERS`), 4 for updates sent to Plane (`ASSISTANT_SYNC_WORKERS`). Set them in `.env.local`. 15 pull requests means 5 run, the rest wait their turn. One repository gets one pull request at a time.
- **Edits**: a status, due date or assignee change is saved at once, then sent to Plane in the background and retried if Plane is unreachable. Plane tasks show Plane's own states and use them as the options.
- **Start**: `assistant_extraun_server.cmd` (or `start_assistant.cmd`, which starts both). Log: `assistant_db/logs/server.log`.
- **Start with Windows**: run `assistant_extra\install_startup.cmd` once. `remove_startup.cmd` undoes it. Web runs in production mode there; run `npm run build` in `assistant_web` after code changes.

## Create PR

Every task has a **Create PR** button. It is queued for the Assistant server, runs in the background and shows each step: Preparing, Analyzing, Coding, Committing, Pushing, Opening PR. When done it becomes **Review PR** and opens the pull request on GitHub.

- Needs the [GitHub CLI](https://cli.github.com) signed in (`gh auth login`) and a project folder that is a git repo with an `origin` remote.
- Work happens in a separate git worktree on a new `assistant/...` branch, so your own folder and branch are never touched.
- Claude can read and edit files only. It cannot run commands. The commit, push and PR are done by the app.
- The PR opens as a **draft**. Read the diff before merging: task text comes from Slack and Plane, so treat it as untrusted.
- Commits that touch `.env`, `.pem`, `.key` or `secrets/` are blocked.
- **Preview** builds the latest push in its own worktree and serves it on a free local port. By default it detects a Node web app in the repository root or one folder below it; **Build settings** in the sidebar sets a project's own build commands and the services it needs, and Claude can suggest them from your guide. Your `.env` files are copied in, and it runs code from the branch on your PC, like the tests do. Stopping the preview or merging the PR deletes the worktree.

## One-time setup: register the sign-in apps

Sign-in needs an app registered under your account with each service. You do this once; it gives a client id and secret.
Copy `.env.example` to `.env.local` and fill in. Redirect URL for both: `https://localhost:3210/api/oauth_callback`.

- **Slack**: api.slack.com/apps, create an app, OAuth & Permissions. Add the redirect URL and the **user** scope `search:read`. Copy Client ID and Client Secret into `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET`. Slack requires https redirects, which is why the app serves https.
- **Plane**: Workspace settings, Integrations, Build your own (OAuth app). Add the redirect URL. Copy the client id and secret into `PLANE_CLIENT_ID` / `PLANE_CLIENT_SECRET`. If sign-in says it cannot tell which workspace, set `PLANE_WORKSPACE_SLUG` (the `<slug>` in `app.plane.so/<slug>`). If your Plane app asks for scopes, set `PLANE_OAUTH_SCOPE`.

Restart the server after changing `.env.local`. Plane's OAuth is documented for Plane Cloud; self-hosted Community Edition may not offer it.

## Data

Everything lives in `../assistant_db` as JSON (see its readme): projects, cached tasks per project, and encrypted tokens (Windows DPAPI). Nothing there is committed to git. Tokens are only saved after the sign-in is verified, and Plane tokens renew themselves.

## How Claude is used

The server runs `claude -p` headless, with no tools, from a scratch folder, so analysis never shows up in your own session history.
`ANTHROPIC_API_KEY` is removed from its environment so it always uses your subscription login.
Claude is found automatically (Claude desktop app, PATH, `~/.local/bin`) or set `CLAUDE_BIN` in `.env.local`.
Session text from the chosen folder is sent to Claude to find unfinished work.

## Security

- The server listens on 127.0.0.1 only and rejects any request whose Host or Origin is not local.
- Each sign-in uses a one-time `state`, so a forged callback is rejected.
- Client secrets live in `.env.local`, never in code. `.env`, keys and `secrets/` are git-ignored.

## Layout

```
app/        routes only (pages and api)
features/   projects, tasks, sessions, slack, plane, oauth
shared/     reused parts (store, claude runner, icons)
config/     named constants
tests/      npm test
```

Naming is `custom_case` everywhere, per `../assistant_docs/assistant.html`. React component names start with a capital because JSX requires it.

## Not included

Tauri. The app is a local Next server today. Wrapping it in Tauri later means running this server as a sidecar, because Tauri's static export cannot host the API routes.

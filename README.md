<img src=".github/readme/banner.jpg" width="100%" alt="Brainiac">

## <img src=".github/readme/i-brain.svg" width="20" alt=""> Brainiac. AI automation workflows.

<p>
  <b>An advanced AI automation tool for Windows that is easy to use.</b><br>
  Write a task, move it to In Progress, and an AI coding agent picks it up, works on its own branch and opens a pull request.
  Schedule other jobs in plain English. It uses the Claude Code, Codex or Antigravity account you already have.
</p>

<p>
  <a href="https://github.com/vrushal09/Brainiac/releases/latest"><b>Download for Windows</b></a> &nbsp;&nbsp; Free and open source
</p>

<p align="center">
  <img src=".github/readme/demo.webp" width="100%" alt="Animation: by hand, starting an agent, making a branch, opening a pull request and writing a scheduled report are all on you. With Brainiac they are done and ready to merge.">
  <br><sub>Illustration, not a screen recording.</sub>
</p>

<p align="center">
  <picture><source media="(prefers-color-scheme: dark)" srcset=".github/readme/bento-dark.svg"><img src=".github/readme/bento-light.svg" alt="AI agents: Claude Code, Codex and Antigravity take tasks on their own branch. From task to merge: Todo, In Progress starts an agent, In Review has a pull request, Done once merged. Scheduled workflows: write a task in plain words, set a schedule such as every weekday at 9am, and Claude Code saves a report to project docs. Connect: MCP server at /mcp and REST API at /api/v1, with scoped tokens." width="100%"></picture>
</p>

<br>

<a id="start"></a>

## <img src=".github/readme/i-download.svg" width="20" alt=""> Start in four steps

1. Download the installer from [Releases](https://github.com/vrushal09/Brainiac/releases/latest) and run it. It is not code signed yet, so Windows may warn you: choose **More info**, then **Run anyway**.
2. Choose **Local host**. No account or cloud is needed.
3. Install [Git](https://git-scm.com/), the [GitHub CLI](https://cli.github.com/) and at least one agent ([Claude Code](https://claude.com/claude-code), [Codex](https://github.com/openai/codex) or Antigravity), then sign in to them.
4. Create a project, connect its GitHub repository, write a task and move it to **In Progress**.

The first workspace you make opens a [short tour](docs/TOUR.md) that shows where all of this is.

<br>

## <img src=".github/readme/i-bot.svg" width="20" alt=""> No extra AI purchase

<p>
  Brainiac has no subscription and sells no AI credits. Agents run on your PC with your own sign-in, so their use counts
  against the plan you already pay for, within its limits. Scheduled workflows run on Claude Code.
</p>

<br>

## <img src=".github/readme/i-shield.svg" width="20" alt=""> Your data stays yours

<p>
  Your copy of Brainiac is separate from everyone else's. Local host keeps your work on your PC. If you want to share with a
  team, you create your own Firebase project; nothing goes to the author's.
</p>

<br>

<a id="features"></a>

## <img src=".github/readme/i-inbox.svg" width="20" alt=""> Also in the app

<p>
  <b>Automations.</b> Rules with a trigger, conditions and actions, including starting a coding agent. <a href="docs/AUTOMATIONS.md">Automations</a>
</p>

<p>
  <b>Issues, roadmap and docs.</b> Teams, labels, statuses and your own workflow, saved views, and Markdown docs with images and videos.
</p>

<p>
  <b>Inbox and command palette.</b> Catch up and jump anywhere.<br>
  <kbd>Ctrl</kbd> <kbd>K</kbd> command palette &nbsp; <kbd>C</kbd> new issue &nbsp; <kbd>/</kbd> search &nbsp; <kbd>?</kbd> shortcuts
</p>

<p>
  <b>GitHub pull requests.</b> Opened from agent work and linked to the issue.
</p>

<p>
  <b>AI agents.</b> Claude Code, Codex and Antigravity pick up tasks assigned to them.
  <a href="docs/AGENT_RUNS.md">How agent runs work</a>
</p>

<br>

<a id="hosting"></a>

## <img src=".github/readme/i-monitor.svg" width="20" alt=""> Local or cloud, chosen on first run

<p>
  <b>Local host.</b> Everything stays on this PC. No account, no cloud.
</p>

<p>
  <b>Cloud host.</b> Connect your own Firebase project to sign in with Google
  and share a workspace with your team. <a href="docs/TEAM_MODE.md">Team mode</a>
</p>

<br>

<a id="setup"></a>

## <img src=".github/readme/i-terminal.svg" width="20" alt=""> Setup

<p>
  <b>To build from source</b> you need Node.js 24.
</p>

```bash
npm install
npm run dev                    # http://localhost:5173
```

<p>
  The built app: <code>npm run build</code> then <code>npm start</code> (http://localhost:47100), or <code>npm run desktop</code>.<br>
  Checks: <code>npm test</code>, <code>npm run test:integration</code>, <code>npm run typecheck</code>, <code>npm run lint</code>.
</p>

<br>

<a id="technical"></a>

## <img src=".github/readme/i-layers.svg" width="20" alt=""> Technical details

| Folder | What it is |
|---|---|
| `packages/domain` | Pure TypeScript domain: types, input schemas, roles and logic |
| `packages/localdb` | The database: documents in memory, written through to SQLite (`node:sqlite`) |
| `server` | Local server for the web app, its data and files, REST `/api/v1` and MCP `/mcp` |
| `apps/web` | React 19, Vite 8 and Tailwind CSS 4 app |
| `apps/desktop` | Electron app for Windows ([docs/DESKTOP.md](docs/DESKTOP.md)) |
| `packages/mcp` | MCP server over stdio (`yg-mcp`), using a scoped API token |
| `packages/runner` | `yg-runner` device agent ([docs/AGENT_RUNS.md](docs/AGENT_RUNS.md)) |

<p>
  <b>Local first.</b> The app and its server run on your PC. The server listens on the loopback address
  and checks Host, Origin and the session token. In Local host mode, nothing leaves your machine;
  in Cloud host mode, sign-in and sharing go through Firebase,
  and ImageKit file backup is optional (<a href="docs/FIREBASE.md">Firebase</a>).
</p>

<p>
  <b>Your data</b> is a SQLite file plus uploaded files in <code>%LOCALAPPDATA%\YG</code>.
  Brainiac copies the database into <code>backups\</code> there once a day and keeps the last 30.
  To restore one, close the app, copy it over <code>yg.db</code> and delete <code>yg.db-wal</code> and <code>yg.db-shm</code>.
  Uploaded files are copied to <code>backups\files</code> too.
  Updates replace the app, not this folder. Run one copy of the app at a time.
</p>

<p>
  <b>Updates.</b> Every push to <code>main</code> publishes a Windows installer,
  and the installed app picks updates up automatically. No GitHub sign-in is needed.
</p>

<p>
  <a href="docs/ARCHITECTURE.md">Architecture</a> &nbsp;&nbsp; <a href="docs/PROGRESS.md">Backlog</a>
</p>

<br>

<a id="license"></a>

## <img src=".github/readme/i-scale.svg" width="20" alt=""> License

<p>
  Brainiac is open source under <a href="LICENSE">AGPL-3.0</a>. Copyright (c) 2026 Mehta Vrushal.
</p>

<p>
  You may use, change and share it. If you share a changed version, or let people use one over a network,
  you must offer them its source under the same license.
</p>

<p>
  Keep the credit: copies and changed versions must show "Based on Brainiac by Mehta Vrushal"
  with a link to this repository.
</p>

<p>
  The license does not let you use the Brainiac name or logo for your own product.
</p>

<p>
  The exact terms are in <a href="NOTICE.md">NOTICE.md</a>. Libraries keep their own licenses:
  <a href="THIRD_PARTY_NOTICES.md">THIRD_PARTY_NOTICES.md</a>.
</p>

<br>

<p>
  <b>Overview</b> &nbsp;&nbsp;&nbsp;&nbsp; <a href="CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="RULES.md">Rules</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="CODE_OF_CONDUCT.md">Code of conduct</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="NOTICE.md">Notice</a>
</p>

<p>
  <img src=".github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

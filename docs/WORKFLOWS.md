<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Workflows (cron)

<p>
  Brainiac documentation.
</p>

<br>

A workflow is a task written in plain words that belongs to a project. An agent on this PC (Claude Code, `claude -p`, using the person's own sign-in) does the task, and its report is saved as a document on the project's Docs page.

- **Where**: *Workflows (cron)* in the workspace sidebar lists every workflow you can see, read only (project logo on each; a clock means it runs by itself). Inside a project, *Workflows* is where you create, edit, run now, pause the schedule and delete them (needs `projects.update`).
- **Fields**: name, task (the whole job, up to 4000 characters), schedule (optional), and "Let the agent run commands" (off by default; needed to query a database, since the agent then works unattended with the PC's access).
- **Schedule**: plain English (`every weekday at 9am`, `every Monday at 8:30`, `weekends at 10`, `monthly on the 1st`, `every 15 minutes`, `hourly`) or five-field cron. The server works out the cron (`parseSchedule` in `packages/domain/src/workflows.ts`); words it does not understand are an error, never a guess. Empty schedule = manual only (Run now). Times use the PC's clock.
- **Test before create**: "Test and create" closes the dialog and saves the workflow as a card marked "Checking…" while one real run happens. If the run produces a report the card says "Ready" for a few seconds, then shows its last and next run. If not, the card says "Check failed" with the reason, and **Check again** or **Edit** retries; nothing runs on its own until a check passes. Editing a passed workflow does not re-test.
- **What the agent gets**: the task, the project name and a compact list of up to 300 issues (newest update first). It works in the folder chosen for the project’s code (project settings → *Folder on this PC*), in the checkout itself: no clone and no worktree. If that folder is gone the run fails and says so. A project with no chosen folder, or a server started without the desktop app, uses the run’s own empty folder, `<data folder>/workflow-runs/<workspace>/<workflow>/runs/<run>/`. Its final message is the report (one document per workflow, updated in place). Markdown files it writes into the run’s `outputs/` (always in the data folder, never in the project) become extra documents. Every run gets a new folder and clears earlier ones where it can: Windows will not delete a folder that a leftover program has open, and that must not stop the next run. It can read, search, write in those folders and use web search/fetch; `Bash` only if allowed. A last line `FAILED: reason` marks the run failed. A run is stopped after 15 minutes, with everything it started.
- **Running**: `server/src/services/workflows.ts`; a job ticks every minute (`server/src/workflows/schedule.ts`) and starts due runs in the background. Only while Brainiac is running; a run missed while the PC was off happens once at the next start. A workflow whose owner left the workspace turns itself off. Run history is kept 30 days.
- **Data**: `workspaces/{ws}/workflows/{id}` with `runs/{runId}`. Changes go through the `workflows` action; the page only reads.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> The pack: secrets and dependencies
When allowed to run commands, a workflow can carry what it needs to run:
- **Secrets** (`SUPABASE_KEY`, …): each becomes an environment variable for the agent. Saved encrypted (AES-256-GCM) in `_server/workflowSecrets/packs/{ws}_{id}`, with a key generated into the data folder (`workflow-pack.key`). The page can never read them (a `_` path); it only gets the names (`secretNames`). An empty value on edit keeps the saved one. Any secret value that appears in the report, an `outputs/` file, a run's output or an error is replaced with `[secret]` before it is saved. The agent is told the names, never the values.
- **Packages** (`npm:name`, `pip:name`, optional version): installed on the PC that runs the workflow, into `<data folder>/workflow-deps/{ws}/{id}` only, the first time they are needed (and again only if the list changes). npm runs with `--ignore-scripts`, pip with wheels only (`--only-binary=:all:`); names are validated (`parsePackage`) so a list cannot become a command. The installed tools are put on the agent's `PATH`, `NODE_PATH` and `PYTHONPATH`. Deleting the workflow removes its secrets and installed packages.
- Secrets and packages need "Let the agent run commands".

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Running on another member's PC (design, not built)
Goal: the creator's PC runs a workflow; if it is unreachable, another member's PC runs it, with the same secrets and packages.
1. **Share the workflow** across a team workspace: take `workflows` out of the device-only list (`LOCAL` in `packages/localdb/src/engine.ts`), add Firestore rules and `team-sync` loading for `workflows` and `runs`.
2. **Share the pack**: secrets are encrypted with a per-workspace key instead of the device key (`kid` on the record says which). Every member's app obtains the workspace key when it joins; removing a member rotates it and re-encrypts the packs. This protects against the cloud and outsiders, not against members, who can all run (and so read) the secrets. Needs rules so only members can read the packs.
3. **Who runs it**: each PC writes a heartbeat. The creator's PC claims an occurrence; if it has not within a few minutes of the due time, the next member in a fixed order may. A claim is a document created with "must not exist" (`create` op), so only one PC wins each occurrence. Each PC runs only what it claimed.
4. **Dependencies on the other PC**: the same installer runs there (automatically, as chosen); `python`/`npm` must be present or the run fails with that message.
Not testable without a real Firebase project; build and verify with one.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Agent notes from ordinary tasks
When a coding agent finishes a task and reports a summary, the summary is also saved as a project document ("ID: title — agent notes", linked to the issue), so research and findings show on the Docs page. Not covered: files the agent leaves in the worktree (they go with the pull request).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Not done
- No email (removed; planned differently).
- Shared (team) workspaces: workflows and their runs are in the shared database, so every member who can see the project sees them. Only the PC of the admin who made one edits and runs it (while Brainiac is open); secrets and installed packages stay on that PC. The Firestore rules in `firestore.rules` must be deployed for this.
- **Running on another member's PC, with the creator's PC first: not built** (see the design above). Today a workflow runs only on the PC that made it, and its secrets are encrypted with a key that never leaves that PC, so they cannot yet move to another PC.
- Needs Claude Code installed and signed in on the PC; no Codex option for workflows.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Sending reports to chat

A workflow can post each run's report to the workspace chat, project chats or people (`sendTo`; New or Edit workflow). The message comes from the workflow's owner; a failed run says so (a failed first check does not). Assigning a task also sends the assignee a direct message from whoever assigned it; imports and restores send none. Chat messages with ids starting `auto-` are never read as issue commands.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Agent runs: Brainiac controls coding devices

<p>
  Brainiac documentation.
</p>

<br>

Brainiac is where the team writes a task, and where that task is sent to a coding agent on one of the team's own machines. The agent works on a branch; a person raises and merges the pull request from the issue. Paradev is one way a device runs work (see Adapters).

```
 Issue title + description ──Start agent / automation──▶ agentRuns/{id} (queued, prompt rendered)
                                                        │  device polls (outbound HTTPS only)
                                    brainiac-runner on Mac mini ◀─┘ claim (10-min lease)
                                        │ adapter: paradev workspace │ command in a git worktree
                                        ▼
                         agent works → brainiac-runner report (running, PR, preview, review/failed)
                                        ▼
                 issue → "In Review", comment + PR/preview links, inbox notification
```

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Moving a task to In progress (desktop app)

1. Moving your own (or an unassigned) task to In progress opens **Start the agent on this task?**
2. The project's code is set once in its Settings: a GitHub repository, or a folder on this PC that is a checkout of one.
3. The branch to merge into and the agent are also set in the project's Settings. The dialog only asks **Start** or **Cancel**; Cancel, and cancelling a run, put the task back where it was.
4. The desktop app runs the runner itself (no terminal). The agent gets the task and its files, and works in a new worktree from the branch on GitHub; uncommitted edits in your folder are not touched or included.
5. When it finishes, Brainiac pushes the branch and raises the pull request. The task moves to In Review once the Merge button is on (checks done, no conflicts, nothing GitHub still waits for). **Merge** is on the task; merging moves it to Done and removes the worktree.

A task moved from somewhere else (chat, API, another person's app) or from the home page's list does not ask. A failed run keeps its worktree, moves the task to Blocked and shows why on the task; a reply in its chat makes the agent try again. A run fails when the agent errors, changes nothing, or ends with a `FAILED:` line. An agent that stops without ending in `DONE` is sent back once to finish; without `DONE` the second time, the run fails. A pull request that GitHub refuses to open, that is closed without merging or whose checks fail also moves the task to Blocked; Brainiac looks every 5 minutes, and passing checks move it back to review. After a merge it also watches the build of the merge commit: if that fails, the task goes to the Backlog, unless the branch was already failing before the merge.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Goal mode and previews

Every run is told to finish the whole task, test it, and fix and retest until it passes; it stops early only to ask a `QUESTION:`. These are instructions to the agent, not something Brainiac verifies.

**Preview** in a finished run's chat asks the agent how to start the build; it ends with a `PREVIEW:` line. The desktop app runs that command (npm, npx, pnpm, yarn or node only) in the task's worktree, restored from the pushed branch, and posts the localhost address in the chat. It also works after the merge. One preview runs at a time and closing Brainiac stops it. Claude Code only, on the PC that ran the task.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Concepts

| Thing | Where | What |
|---|---|---|
| Device | Settings → Device settings; `workspaces/{ws}/devices/{id}` | A machine running `brainiac-runner`. Name, adapter, runs at the same time (1–8), paused, allowed developers, repository mapping. Its status (online, agents found, Paradev projects, developer identities) comes from the runner's check-ins. |
| Device token | shown once; hash in `deviceSecrets/{id}` (no client access) | `brd_<workspace>.<device>.<secret>`. Lets the device take and update runs in this workspace only. Rotate or delete the device to revoke. |
| Repository | Project settings → Agent; `agentRepos/{id}` | Where code goes: repo URL, default branch, branch prefix (`brainiac/`), team limits, instructions for the agent, setup/test commands, preview URL pattern, the status to move the issue to on review (default "In Review"). |
| Run | `agentRuns/{id}` (+ `events`, `prompt/current`) | One attempt. Status: queued → starting → running → review, or failed / canceled. |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Starting a run

- **By hand**: the Start agent button on the issue (permission `agents.run`, members and up). Run again starts a new run from the task as it is now.
- **Automation**: action "Start coding agent" (`start_agent_run`, optional device). Issues in a project with no code set up are skipped.
- **API / MCP**: `POST /api/v1/issues/{id}/agent-runs`; MCP `start_agent_run`. From an MCP agent it needs a human approval in the inbox (approval action `agent.run`).

One active run per issue. On dispatch the server picks devices that can take it, and stores them as the run's candidates. A device can take the run when it is not paused, has the repository mapped (a Paradev project for the Paradev adapter, or a checkout path for the command adapter), has the agent installed, allows the developer, and has an identity for the developer (or `allowAnyUser`). If the start or the automation names a device, only that device is a candidate. Online devices with free slots come first.

The prompt is rendered on the server at dispatch, from the issue title and description, the repository instructions and its setup/test commands. It ends with the exact `brainiac-runner report` commands the agent runs when the PR is open. Anyone who can see the issue can read the prompt under the run's details.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Assigned tasks (automatic start)

Each person chooses under **Settings → Linked accounts → AI agent**: *Off* (default), *Ask me first* or *Start automatically*, and Claude Code, Codex or Antigravity. It applies to tasks assigned to them afterwards.

- The agent works from the title and the description. The description is optional.
- Repository: the only candidate, else a repository URL, `owner/name` or `repo:name` label in the task, else its name and keywords. Still unclear: the person's own online PC is asked (no tools allowed); unsure, or no PC online, the issue shows "Which repository is this about?".
- Unassigning cancels a queued run. Imports, account linking and restores start nothing. At most 5 automatic runs wait in a person's queue, and one automatic attempt is made per task.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Workers (tasks worked on at once)

Each person sets how many of their own tasks work at the same time (Profile → Integrations → AI agent → "Tasks worked on at once", 1–8, default 2). The limit is per person, across all projects and all of their devices; the other tasks stay queued and start as running ones finish. A run waiting for an answer doesn't count. The device's own "max concurrent" still applies on top. Stored as `maxParallel` in `agentPrefs/{uid}`, enforced in `claim` (`server/src/services/agents.ts`).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Raise PR and Merge

Every run raises its pull request itself when the agent finishes (into the run's base branch). If GitHub refuses, the issue says why and shows **Raise PR** to try again: choose the branch to merge into, edit title and description. If that branch is not the one the agent started from, Brainiac lists the extra commits that would come along and offers **Redo on this branch** (the agent rebases). **Merge** (squash, merge or rebase) is disabled with a reason while checks fail or run, on conflicts or when GitHub blocks it; **Fix with agent** sends the branch back.

Permission `agents.merge`: the developer the run worked for, or an admin. Brainiac merges with its GitHub App token, so use branch protection where a repository needs more than that. A repository must have been listed with **Add from GitHub** by someone who can push to it.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Automations page and chat

**Automations** (workspace, and inside each project) lists the work going on now: tasks in an In progress status and agent runs, under *In progress*, *Ready for review* and *Finished*, filterable by person. Moving a task to In progress only shows it; it does not start an agent. Rules made earlier stay editable under **Rules**; the page has no button to add new ones (REST and MCP still can).

Each agent run has a chat: what the agent says, the files and commands it used (never tool output), and your replies. When it needs an answer it ends its turn with `QUESTION:` (or finishes without changes); the run waits, you are notified, and your reply resumes the same session on that PC. After review you can keep talking and it pushes more commits. Only the developer the run works for, or an admin, can reply. Waiting runs don't count against the PC's run limit.

When an agent hits its usage limit and another one (Claude Code, Codex or Antigravity) is signed in on that PC, it takes over in the same folder; each agent gets a run once. Otherwise the run waits for the reset. Running a failed task again keeps the work its last attempt never pushed.

If the agent stops on its own (the app or runner restarted, the connection dropped, a crash), the runner continues the same session ("continue where you stopped") instead of failing the run: up to 6 tries, 30 s apart doubling to 5 min. A failed push is retried the same way, and a finished run stays tracked until Brainiac has been told. Only after the tries are used up is the run reported failed. This needs the chat (built-in Claude Code) command, which keeps a session to continue.

Chat needs the runner's built-in Claude Code or Antigravity command (model, effort and plan pickers are Claude only). Codex, Paradev and custom `command` runs have no live chat.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Devices: installing the runner

A member connects their own PC under Settings → Linked accounts → **Connect my PC** (it only runs their tasks); admins can connect shared devices. A command device needs no repository mapping: it clones into `~/.brainiac-runner/repos` with this PC's git sign-in. Work happens in a new worktree per branch, the agent is not allowed to push, and `brainiac-runner` pushes the branch when the agent finishes.

To run from a checkout of this repository instead:

On the device:

```bash
npm install && npm run build -w packages/domain -w packages/runner
node packages/runner/bin/brainiac-runner.js login --url http://localhost:47100 --token brd_…
node packages/runner/bin/brainiac-runner.js status          # one check-in; the device shows Online in Settings
node packages/runner/bin/brainiac-runner.js install-service # macOS: launchd agent, keeps it running; prints the bootstrap command
```

Config lives in `~/.brainiac-runner/config.json` (mode 0600; `BRAINIAC_RUNNER_HOME` moves it). For example:

```json
{
  "apiUrl": "http://localhost:47100",
  "token": "brd_…",
  "pollSeconds": 30,
  "allowAnyUser": false,
  "identities": {
    "dev@example.com": { "paradevApiKeyEnv": "PARADEV_KEY_DEV", "gitName": "Dev Name", "gitEmail": "dev@example.com" }
  },
  "command": ["claude", "-p", "--permission-mode", "acceptEdits", "--allowedTools", "Read,Edit,Write,Grep,Glob,Bash(npm:*),Bash(npx:*),Bash(git:*),Bash(node:*)", "--disallowedTools", "Bash(git push:*)"],
  "worktreesDir": "~/brainiac-worktrees"
}
```

- `identities`: which Brainiac members this machine can work for, keyed by their Brainiac email. `paradevApiKeyEnv` names an environment variable holding that developer's Paradev API key (the key itself never goes in the file or to Brainiac). `gitName`/`gitEmail` set the commit author for the command adapter.
- `allowAnyUser`: work for any allowed member using the machine's own Paradev and git login.
- `command`, `worktreesDir`: command adapter only. Optional: by default Brainiac runs Claude Code (`claude -p`, the command above) or Codex (`codex exec`) with the run's agent. The prompt goes to stdin unless the command contains `{prompt}` or `{promptFile}`. The command runs unattended, so allow the tools the agent needs to test and commit. Its output goes to `~/.brainiac-runner/runs/<run>/agent.log`. Don't put `{model}` after a flag unless a model is set, since an empty value is passed as is.
- Placeholders: `{prompt}`, `{promptFile}`, `{worktree}`, `{branch}`, `{baseBranch}`, `{runId}`, `{model}`, `{effort}`. Arguments go to the program directly (no shell). The process also gets `BRAINIAC_RUN_ID`, `BRAINIAC_ISSUE`, `BRAINIAC_BRANCH`, `BRAINIAC_BASE_BRANCH` and `BRAINIAC_PROMPT_FILE`.

The runner reports which agents (`claude`, `codex`, `agy`) are on the PATH and, with the Paradev CLI, the local Paradev projects. Settings then offers those projects in each repository's dropdown.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> AI accounts

Profile → Integrations → AI integration → **Connect to Claude Code** / **Connect to Codex** (admins) chooses whose AI sign-in automations use, one per agent. Brainiac never signs in to Claude or Codex itself and never receives their credentials: the runner asks the CLIs on its machine (`claude auth status`, `codex login status`) and reports who is signed in. The choice is stored as `selectedAccounts` on that device. Automatic start uses the person's own PC.

**Device settings is turned off in the UI** (owner, 2026-12-11), so devices and repository mappings can't be edited and the setup steps below that use that page don't apply for now. To connect, the popup shows one command to run on your PC: `brainiac-runner connect --agent claude|codex|antigravity --url … --token …`. It signs in with the CLI's own page if needed, links the PC and keeps running; the popup then shows the connected account.

To offer more than one account from the same machine, sign in to another directory (`CLAUDE_CONFIG_DIR=~/.claude-work claude auth login`, or `CODEX_HOME`) and list it in the runner config:

```json
{ "accountDirs": { "claude": ["~/.claude-work"], "codex": ["~/.codex-work"] } }
```

**Antigravity** runs as `agy` with `--mode accept-edits` and, for that session only, permission to run any command (its rules only match whole command lines, so programs cannot be listed). Unlike Codex it is not sandboxed. Its git is given a push address that goes nowhere, so only the runner pushes. It signs in by running `agy` once; `agy usage` gives the limits shown in the desktop app (Gemini pool).

Codex does not report an email, so its accounts are told apart by device and directory. Update the app before runners: an older server rejects the `accounts` field.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Adapters

| Adapter | Starts work with | Finished when |
|---|---|---|
| `paradev` (default) | `paradev workspaces create --local --project <mapped project> --branch <branch> --skip-branch-prefix --base-branch <base> --agent <claude|codex> --prompt <prompt> --tag brainiac --json`, with the developer's `PARADEV_API_KEY` | The agent runs `brainiac-runner report --status review` (the prompt says how). The runner also finds the PR with `gh pr list --head <branch>` and reports it. |
| `command` | `git fetch`, `git worktree add -B <branch>` from the mapped checkout, then the configured command in that worktree | The command exits: `brainiac-runner` commits what is left, pushes the branch and reports review; failed if the command failed or changed nothing. |

Devices can use different adapters, so each machine can have its own flow. A new adapter goes in `packages/runner/src/adapters/` and `DEVICE_ADAPTERS` in the domain package.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Runner protocol

All calls are `POST /api/v1/runner/…` with `Authorization: Bearer brd_…`. Requests with an `Origin` header are rejected (no browser use), and each device is rate-limited to 240 calls a minute.

| Endpoint | Does |
|---|---|
| `heartbeat` | Saves status (version, host, platform, agents, Paradev projects, identities, active runs). Extends the lease of runs that are starting. Returns the device config and a `stop` list of runs that were canceled or reassigned. |
| `claim` | In a transaction: if the device has a free slot, takes the oldest queued run it is a candidate for, sets a 10-minute lease and returns the run and its prompt. If the repository isn't mapped on this device after all, the device is dropped from the run (or the run fails when no device is left). |
| `runs/{id}/report` | `status` (running / review / failed), `message`, `prUrl`, `previewUrl`, `summary`, `error`, `externalId`, `externalUrl`. Only allowed transitions are accepted. Reports for runs that are already canceled or failed are ignored. |

A run left in `starting` past its lease is queued again by `agentRunsSweep` (every 5 minutes), up to 3 attempts, then failed.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> On review

The run gets the PR and preview links. If the agent didn't report a preview, Brainiac builds one from the repository's preview URL pattern (`{branch}`, `{branchSlug}`, `{pr}`, `{identifier}`, `{identifierLower}`; https only). The issue moves to the repository's review status (matched by name in the issue's team); for a GitHub repository only once its pull request can be merged (checks done, no conflicts, no branch protection or out-of-date branch in the way; a commit with no checks counts after 2 minutes). "Brainiac Agent" comments with the summary and links. The person who started the run and the developer it worked for get an inbox notification. Failures comment and notify the same way.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Security

- Device tokens: 32 random bytes; only a SHA-256 hash is stored, in a collection no client can read; compared in constant time. A token only works for its own workspace and device, and only on the runner endpoints.
- The server checks every run, repository, device and developer against the workspace. Devices only see runs they are a candidate for. Developers must be active members, and the device must allow them.
- Firestore rules: devices are readable by members and up; repositories by members; runs, events and prompts only by people who can see the issue's team (private teams stay private). All client writes are denied, so everything goes through the server with the authz helpers.
- Permissions: `agents.manage` (admins: devices, repositories) and `agents.run` (members: start, cancel). API tokens need the `admin` scope for `agents.manage` and `issues:write` for `agents.run`. MCP agents need a human approval to start a run.
- The runner never uses a shell for commands, keeps its config at mode 0600, accepts only https (or http on localhost) API URLs, and keeps Paradev API keys in the device's environment.
- Links (PR, preview, workspace) are shown only when they are https.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Costs

Each online device checks in every `pollSeconds` (default 30 s, allowed 10–300), plus a claim call when it has a free slot: a few Firestore reads and one write each time. A run adds a few dozen reads and writes in total. One device costs well under the Blaze free tier. The sweeper runs a single bounded query every 5 minutes.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Not done yet

See [PROGRESS.md](PROGRESS.md) for current limitations.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Documents and media

New Markdown files on a run’s branch are listed on the project’s Documents page. Pictures and videos they point to in the worktree (png, jpg, gif, webp, mp4, webm, mov; up to 7 MB each, 10 per report) are uploaded as files of the task (`POST /api/v1/runner/runs/{runId}/files`) and shown in the document. A path may be relative to the document, relative to the repository root or absolute inside the worktree, written as a Markdown link, a reference link or an `<img>`/`<video>` tag. What could not be uploaded is logged by the runner with the reason, and the page says it was not uploaded. An older document with such a gap is filled in when its run finishes again (a reply in the task’s chat), as long as the branch is not yet merged.

A run’s worktree and agent session are kept until its pull request is merged.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

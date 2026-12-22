<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Plan: assigned task → AI agent → pull request → merge

<p>
  Brainiac documentation.
</p>

<br>

Status: **proposed**, 2026-12-12. Nothing here is built yet.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Status (2026-12-12)

All four phases are built and pass emulator tests on the branch `feat/agent-automation`; not deployed. Not yet tried against real GitHub or with a real Claude Code or Codex run.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Goal
1. Someone assigns you a task in Plane or Linear (or in YG). It shows up in YG.
2. If you have an AI agent connected, it starts on the task by itself.
3. YG works out which repository the task belongs to.
4. When the work is ready, you press **Raise PR** and pick the branch it merges into.
5. After the PR exists, you press **Merge**.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> What already works
| Piece | State |
|---|---|
| Plane / Linear assignments arrive in YG (webhook, or 5-minute poll), matched to you by email or linked account | Built |
| "Assigned to you" inbox notification | Built |
| Agent runs: queue, `yg-runner` on your PC, git worktree, Claude Code / Codex, progress on the issue | Built, **never run on a real device** |
| PR link back on the issue, issue → In Review, synced back to Plane / Linear | Built |
| Repository list, limited to chosen projects | Built |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> What is missing
| Gap | Why it blocks |
|---|---|
| Nothing starts a run on assignment | The only triggers are the button, an automation rule, API and MCP |
| Synced tasks have no agent brief | A run needs a goal, acceptance criteria and a repository |
| No repository detection | Someone has to pick it by hand |
| GitHub App can only read repository names | YG cannot list branches, open or merge a PR |
| Device settings page is turned off (2026-12-11) | No way to map a repository to a checkout |
| Checkout path must start with `/` or `~/` | Windows paths like `D:\code\app` are rejected |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Flow
```
Plane / Linear assign → YG issue → auto-start check → pick repository ─┬─ sure ──► queue run
                                                                      └─ unsure ► ask you (inbox)
queued run → yg-runner on your PC → agent codes, tests, pushes branch → "Ready"
  → [Raise PR ▾ base branch] → PR open → [Merge] → issue Done → synced to Plane / Linear
```

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Phases
Each phase is one pull request and can ship on its own.

### 1. Run one task end to end on a real PC
- `yg-runner connect` clones a repository itself when it has no checkout, so Device settings is not needed.
- Accept Windows paths; detect `claude.cmd` / `codex.cmd`.
- **Done when:** a hand-started run on Windows pushes a branch with a real change.

### 2. GitHub: Raise PR and Merge
- GitHub App permissions: Contents (write), Pull requests (write), Checks and Commit statuses (read), plus the pull request webhook. New secret for the app's private key. Short-lived installation tokens; nothing is stored in the browser.
- The agent now stops after pushing the branch. It no longer opens the PR.
- Issue page, **Raise PR**: base-branch dropdown (from GitHub, default preselected), editable title and description.
- If the chosen base differs from the branch the agent started from, YG shows the extra commits the PR would carry and offers **Redo on this branch** (the agent rebases and re-tests).
- **Merge** button with method (squash, merge, rebase). Disabled, with the reason shown, while checks fail, there are conflicts, or branch protection wants a review. YG never bypasses protection.
- **Fix with agent** on failed checks or conflicts.
- PR merged or closed on GitHub updates YG too.
- Who can merge: the developer the run worked for, and admins. New permission `agents.merge`, checked on the server and audited.
- **Done when:** run → Raise PR into a chosen branch → Merge → issue Done, also in Plane / Linear.

### 3. Pick the repository
Candidates are the repositories connected to the issue's project. First rule that gives exactly one wins:
1. Only one candidate.
2. The task names it: repository URL, `owner/name`, a `repo:name` label, or a PR / file link.
3. Its name or keywords (new field on the repository) appear in the title or description.
4. The agent on your PC reads the task and the repository descriptions and picks one, with a reason.
5. Still unsure: the issue shows **Which repository?** and you get an inbox notification.

The chosen repository and the reason are shown on the issue, and you can change it. YG never guesses silently.

### 4. Start automatically on assignment
- A per-person switch in the Connect agent popup: **Off**, **Ask me first**, **Start automatically**. Off until you choose.
- The brief is written from the task: title and description become the goal, checklists become acceptance criteria.
- A run starts only when the assignment is new, the task is open, has a description, and has no active run or open PR.
- Importing or first-linking a project never starts runs, so old assigned tasks don't all fire at once.
- Unassigning you cancels a queued run. If your PC is off, the run waits.
- **Done when:** assigning a task in Plane produces a pushed branch with no click in YG.

### Later
- One task that needs two repositories: one run and one PR for each. Version 1 picks one and tells you the other was mentioned.
- Run the agent from the desktop app, without a separate runner process.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Safety
- Task text comes from other people, and it drives an agent on your PC. Anyone who can write and assign a task in Plane or Linear can influence it. **Start automatically** should be used only where you trust everyone with that access.
- The agent keeps a limited command list, works on a new branch in its own worktree, and never opens or merges a PR.
- Merging is always a person's click.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Needs the owner
- Approve the new GitHub App permissions on GitHub, and re-approve each installation.
- Set the new Functions secret.
- Approve each production deploy (functions, rules, hosting).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Choices made here (change if wrong)
- The PR is opened when you press **Raise PR**, not automatically, so you choose the branch first.
- One agent run per task at a time.
- GitHub only; GitLab and Bitbucket are out of scope.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
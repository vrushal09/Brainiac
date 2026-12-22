<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Plan: projects replace teams

<p>
  Brainiac documentation.
</p>

<br>

Status: **approved by the owner** (2026-12-10). Stages 1 and 2 are in progress; no data has been changed. Stage 5 needs a separate approval.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Where things stand
- A **team** is the real container: issue key and counter, workflow statuses, cycles, privacy and members, and the Plane/Linear sync link.
- A **project** is a separate grouping across teams (state, lead, dates, milestones, updates).
- Linking a Plane project creates a YG team. Plane modules arrive as YG projects ("Import everything").
- `teamId` is used by rules, indexes, Functions, REST, MCP, webhooks, automations, import/export and the web app.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Target
One entity, **Project**, holding both sets of fields. Every issue belongs to exactly one project, as in Plane.

| Today | After |
|---|---|
| Team | Project (same id, same key, so `CIFFI-3` stays `CIFFI-3`) |
| YG project whose issues are all in one team | Milestone inside that project |
| YG project with no issues | Empty project with a new key |
| YG project spanning several teams | Each issue stays in its team's project; each gets a milestone of that name |
| `issue.teamId` | `issue.projectId` |
| `issue.projectId` (old grouping) | `issue.milestoneId` |
| Plane project / Linear team | Project |
| Plane module / Linear project | Milestone |
| Engineering team | Project "Engineering" |

An issue that already has a milestone and also moves into a grouping milestone keeps the grouping; the dry run lists these.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Stages
Each stage is its own pull request, deployable on its own.

1. **Screens.** One Projects list in the sidebar and on the Projects page, with "Import from Plane". No data change. Other settings still say "team" until stage 4, so two different "Project" filters never sit side by side.
2. **Dry run.** `scripts/projects-migration-report.mjs` reads a workspace and prints what would move and what would be lost. It writes nothing. The step that applies the plan, idempotent and reversible, comes with stage 3, once something reads the new shape.
3. **Server and rules.** Read and write the new shape. REST, MCP and the runner keep accepting `teamId` as an alias, so existing tokens and agents keep working. Rules tests rewritten.
4. **Web app.** Switch to the new shape; remove team pages and settings.
5. **Live migration** (needs explicit approval): Firestore export, pause the workspace, run the migration, deploy rules, indexes, functions and hosting together, verify counts, unpause.
6. **Cleanup.** Remove `teams`, aliases and old indexes after a week without problems.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Risks
- Rules, indexes and clients must change in one window; open browser tabs need a reload.
- Plane and Linear sync state refers to teams. Sync is stopped by the pause and must be re-checked afterwards.
- Outbound webhooks and automations filtered by team need their filters rewritten by the migration.
- Cloud Run CPU quota has made function deploys fail before, so stage 5 deploys in batches while the workspace stays paused.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Open questions
1. The dry run lists milestones, updates and Linear links held by old projects that would become milestones. Decide what happens to them before stage 3.
2. Whether a Plane project can also be imported once, without ongoing sync.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
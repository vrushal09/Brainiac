# Decisions I assumed (change any of them)

Each row: what I chose, why, and the other options. Tell me which to change.

| # | Decision | Chosen | Other options |
|---|---|---|---|
| 1 | Test gate default once test settings are saved | **Block**: nothing is committed, pushed or raised until every check passes. A project with no saved settings keeps the old behaviour. | Warn (you may open the PR anyway) |
| 2 | Block and failing checks | Claude gets 2 fix rounds, then asks you. "Open anyway" is hidden and ignored under Block. | Let you override with a confirm |
| 3 | Rework that still fails under Block | The round is not pushed and its changes are dropped, and you are told. | Keep the changes on a local branch |
| 4 | "Tests created" | Counted by reading the diff for new test lines in test files, labelled "detected". | Ask Claude to report a number (less reliable) |
| 5 | "Passed / failed" | Read from each runner's own summary (node, jest, vitest, pytest, dotnet, cargo, mocha, go). If a runner is unknown, the report shows passing and failing suites instead of invented counts. | Always show suites only |
| 6 | Task status vs PR | PR started = In progress. PR raised = Done. Rework = In progress, then Done after the push. Merge also marks Done. | Done only on merge (the old behaviour) |
| 7 | Report email | Opens your own mail app with the report as the body. No mail account stored. | SMTP on the PC for one-tap send |
| 8 | Report download | Markdown and HTML (prints to PDF). The phone opens a one-time five-minute link. | Real PDF generation |
| 9 | Slack | A Slack incoming webhook saved per project, shown only as "ends …xxxx". Your current Slack login can only read. | Add the chat:write scope and re-connect Slack |
| 10 | Merging other people's PRs | Allowed on open PRs. Drafts are refused (the author should mark them ready). Failing checks need "Merge anyway". Default method: merge commit, with squash and rebase as choices. | Allow draft merge, or default to squash |
| 11 | Pull request list size | Up to 100 open, plus the 30 latest merged and 30 latest closed, cached for 20 seconds. | Full history with paging |
| 12 | Phone lists at scale | The computer filters, sorts and pages; the phone gets 30 rows at a time (max 100). | Move task storage to SQLite for very large projects |
| 13 | PC screen safety | Off by default, starts view-only, control is a separate choice, ends by itself after 15 minutes (extendable), a toast shows on the PC, primary monitor only. | Always require approval on the PC; allow all monitors |
| 14 | PC screen transport | Pictures streamed through the existing tunnel at about 5 to 8 frames per second, no sound. | Chrome Remote Desktop, or WebRTC for smoother video |
| 15 | Build numbers | The dashboard and the app each count their own builds (0.1.N). The app menu shows both, the computer's read live. | One shared counter |
| 16 | Menus | The pull_down_button package for every menu in the app. | Material menus, or bottom sheets |
| 17 | Where the Gradle cache lives | Next to the project on D:, so the full C: drive no longer breaks builds. | Back on C: once there is space |

## Things that were not verified on a real pull request
The test gate, the report's test numbers, auto status and the rework flow ran only in unit tests and typechecks, not on a live Claude run.

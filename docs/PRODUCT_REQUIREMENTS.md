<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Product Requirements — YG

<p>
  Brainiac documentation.
</p>

<br>

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Vision
YG ("Your Work. Your Control.") is a fast, keyboard-first project management platform for software and business teams. The company owns its data on its own Firebase project, and AI agents are first-class collaborators through a scoped API and MCP server.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Users
| Persona | Needs |
|---|---|
| Individual contributor | See my work fast, triage, update by keyboard, never lose context |
| Team lead | Plan cycles, balance load, see blockers and progress |
| Workspace admin/owner | Control who gets in, roles, audit, costs, data export |
| Guest/client | See only the team or project they were invited to |
| AI agent (via MCP/API) | Read and act on issues within a tightly scoped token |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Functional requirements (status in FEATURE_MATRIX.md / PROGRESS.md)
1. **Access**: Google sign-in; invite-only workspaces; roles owner/admin/member/guest/viewer plus custom roles; private teams.
2. **Issues**: unique human-readable IDs per team under concurrency; status workflow per team; priority, assignees, labels, project, cycle, estimate, dates, sub-issues, relations, comments, mentions, history; archive (no hard delete from clients).
3. **Views**: list, board, table, calendar, timeline, roadmap; filters, grouping, ordering; saved and shared views.
4. **Planning**: projects (health, milestones, updates), cycles (burndown, rollover), roadmap.
5. **Knowledge**: Markdown docs/wiki with versions and conflict detection.
6. **Awareness**: real-time updates, inbox notifications, subscriptions.
7. **Speed**: command palette, keyboard shortcuts for every common action, virtualized lists.
8. **Admin**: members, invites, teams, labels, workflows, custom fields, audit log, API tokens.
9. **Automation and integration**: automations, webhooks, import (Linear, Jira, Plane, CSV), export (CSV, JSON), backup/restore.
10. **API/AI**: versioned REST API with OpenAPI; MCP server (stdio and remote) with scoped tokens and OAuth; optional AI provider (off by default; server-side keys).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Non-functional requirements
| Area | Target |
|---|---|
| Security | Deny-by-default rules; tests for isolation; no known open critical/high issues at release |
| Performance | Team list < 2 s at 1,000 issues; keyboard step < 50 ms |
| Cost | ≤ ~$20/month at 500 users (FIREBASE_COSTS.md) |
| Availability | Firebase SLA; offline-tolerant on trusted devices |
| Accessibility | WCAG 2.2 AA target; keyboard operable |
| Portability | Domain logic store-agnostic; full JSON export |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Out of scope (v1)
Native mobile apps, time-tracking invoicing, chat.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Release criteria
All P0 items in PROGRESS.md are done and verified. CI is green. The security review has no open critical/high issues. Docs are complete. The owner has approved the production deploy and it has passed the smoke test.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
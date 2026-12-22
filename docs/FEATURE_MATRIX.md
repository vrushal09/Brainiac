<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> YG — Feature Matrix

<p>
  Brainiac documentation.
</p>

<br>

_Date: 2026-12-08._

**Legend**
- ✅ supported (verified from an official pricing page, docs or README cited below)
- 🟡 partial / different model / paid add-on / beta
- ❌ not available
- ? not verified in this research pass

Some cells come from general product knowledge rather than a page fetched today. Those are marked 🟡 or `?` rather than ✅ unless the source below confirms them.

**Primary sources**
- Linear: [pricing](https://linear.app/pricing), [developers](https://linear.app/developers), [MCP](https://linear.app/docs/mcp)
- Plane: [pricing](https://plane.so/pricing), [README](https://github.com/makeplane/plane), [plane-mcp-server](https://github.com/makeplane/plane-mcp-server), [API](https://developers.plane.so/api-reference/introduction)
- Jira: [release](https://www.atlassian.com/software/jira/release), [Rovo MCP](https://www.atlassian.com/blog/announcements/atlassian-rovo-mcp-ga)
- ClickUp: [MCP](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server)
- Huly: [README](https://github.com/hcengineering/platform)
- OpenProject: [17.0 notes](https://www.openproject.org/docs/release-notes/17-0-0/)

**Column notes**
- "Plane CE" is the self-hosted AGPL Community Edition.
- "Plane Pro/Ent" is the union of Pro, Business and Enterprise; the plan is given where it matters.
- "YG target" uses **v1** (MVP), **v2** (post-MVP) or **Ent** (paid tier).

| Group | Feature | Linear | Plane CE | Plane Pro/Ent | Jira | ClickUp | Huly | OpenProject | YG target |
|---|---|---|---|---|---|---|---|---|---|
| **Workspace/Org** | Multiple workspaces/orgs | ✅ | ✅ | ✅ | ✅ (sites) | ✅ | ✅ | 🟡 (one instance, many projects) | ✅ v1 |
| | Teams / sub-teams | ✅ (sub-teams Business+) | ❌ | 🟡 Teamspaces (Pro basic, Business adv.) | ✅ | 🟡 (Spaces) | ? | 🟡 (groups) | ✅ v1 teams, v2 sub-teams |
| | Roles & permissions (admin/member/guest) | ✅ (guests Business+) | ✅ | ✅ (custom roles Ent) | ✅ | ✅ | ✅ | ✅ | ✅ v1 (owner/admin/member/guest) |
| | Private teams/projects | ✅ Business+ | ✅ (private projects) | ✅ | ✅ | ✅ | ? | ✅ | ✅ v1 |
| | Self-hosting | ❌ | ✅ | ✅ (commercial self-host) | 🟡 (Data Center) | ❌ | ✅ | ✅ | ❌ (Firebase project per customer possible later) |
| **Issues** | Issues with rich text, attachments | ✅ (Free 10 MB upload) | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ v1 |
| | Sub-issues / parent | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ v1 |
| | Relations (blocks/duplicate/related) | ✅ | ✅ | ✅ | ✅ | ✅ | ? | ✅ | ✅ v1 |
| | Custom work item types | ❌ | ❌ | ✅ Pro+ | ✅ | ✅ | ? | ✅ (types per project) | ✅ v1 (basic) |
| | Custom properties/fields | 🟡 (limited) | ❌ | ✅ Pro (project), Ent (workspace + roll-ups) | ✅ | ✅ | 🟡 | ✅ | ✅ v1 project-level, v2 workspace-level |
| | Labels, priority, estimates | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ v1 |
| | Triage / intake | ✅ (rules Business+) | ✅ (in-app) | ✅ (forms/email Business+) | 🟡 (JSM / forms) | 🟡 (forms) | ? | ❌ | ✅ v1 in-app, v2 email/form |
| | Issue SLAs | ✅ Business+ | ❌ | ? | ✅ (JSM) | 🟡 | ? | ❌ | Ent |
| | Keyboard-first + command palette | ✅ | 🟡 | 🟡 | 🟡 | 🟡 | ✅ | ❌ | ✅ v1 (core differentiator) |
| | Bulk edit | ✅ | ✅ | ✅ | ✅ | ✅ | ? | ✅ | ✅ v1 |
| | Workflow transitions/approvals | ❌ | ❌ | ✅ Business (single), Ent (multi + approvals) | ✅ | 🟡 | ? | ✅ | Ent |
| | Time tracking / worklogs | ❌ (integrations) | ❌ | ✅ Pro+ | ✅ | ✅ | ? | ✅ | v2 |
| **Projects/Planning** | Projects | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ v1 |
| | Modules (feature buckets) | ❌ | ✅ | ✅ | 🟡 (epics/components) | 🟡 (folders/lists) | ? | 🟡 | ✅ v1 |
| | Epics | 🟡 (projects/parent issues) | ? | ? | ✅ | 🟡 | ? | ✅ | 🟡 v1 via types |
| | Initiatives / portfolios | ✅ (sub-initiatives Ent) | ❌ | ✅ Pro+ | 🟡 (Plans/Advanced Roadmaps) | 🟡 (Goals) | ? | 🟡 (Programs/Portfolios, Enterprise add-on, 17.0) | v2 |
| | Project updates / health | ✅ | ? | ? | 🟡 | 🟡 | ? | ? | ✅ v1 |
| | Timeline / Gantt / dependencies | 🟡 (timeline) | ✅ (gantt layout) | ✅ | ✅ | ✅ | ? | ✅ (baselines) | v2 |
| | Releases | ✅ (Business 15 pipelines, Ent unlimited) | ? | ✅ (releases tool in MCP) | ✅ | 🟡 | ? | ✅ (versions) | v2 |
| **Cycles** | Time-boxed cycles/sprints | ✅ | ✅ | ✅ | ✅ (sprints) | ✅ (Sprints) | ? | 🟡 (backlogs/sprints module) | ✅ v1 |
| | Auto-create & rollover | ✅ | 🟡 (transfer issues) | ? | 🟡 (manual complete-sprint) | ✅ | ? | ? | ✅ v1 |
| | Burn-up/down charts | ✅ | ✅ | ✅ | ✅ | ✅ | ? | ✅ | ✅ v1 |
| **Views** | Saved/shared filtered views | ✅ | ✅ | ✅ | ✅ (filters, JQL) | ✅ | ✅ | ✅ | ✅ v1 |
| | List + board | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ v1 |
| | Calendar / spreadsheet | ? | ✅ | ✅ | 🟡 | ✅ | ? | ✅ | v2 |
| | Query language | ❌ (UI filters) | ❌ | ❌ | ✅ JQL | ❌ | ❌ | ❌ | v2 (text filter syntax) |
| | Insights / dashboards | ✅ Business (insights), Ent (dashboards) | ✅ (analytics) | ✅ (dashboards Pro basic, Business adv.) | ✅ | ✅ | ? | ✅ | v2 |
| **Docs** | Docs/pages | ✅ (project docs) | ✅ Pages | ✅ (+ wiki Pro, nested Business, databases Ent) | 🟡 (Confluence) | ✅ | ✅ | ✅ (Documents, real-time collab 17.0) | ✅ v1 pages linked to issues |
| | Real-time co-editing | ? | ✅ (live service) | ✅ | 🟡 (Confluence) | ✅ | ✅ | ✅ (17.0+) | v2 (Yjs/Hocuspocus) |
| **Premium/Enterprise** | SAML/OIDC SSO | ✅ Ent (Google SSO all plans) | ❌ | ✅ Business+ (Pro self-host) | ✅ (Atlassian Guard) | ✅ Ent | ? | ✅ (Enterprise ed.) | Ent (Identity Platform SAML/OIDC) |
| | SCIM | ✅ Ent | ❌ | ? | ✅ | ✅ | ? | ? | Ent v2 |
| | LDAP | ❌ | ❌ | ✅ Ent | ✅ (DC) | ❌ | ? | ✅ | ❌ |
| | Audit log | ✅ Ent | ❌ | ✅ Ent (API-enabled) | ✅ | ✅ Ent | ? | 🟡 | ✅ v1 (internal, MCP writes), Ent UI |
| | IP restrictions / data residency | ✅ Ent | n/a (self-host) | ? | ✅ | ? | n/a | n/a | Ent (Firestore region choice, e.g. asia-south1) |
| **AI/MCP** | Official MCP server | ✅ remote (`mcp.linear.app/mcp`) | ✅ (MIT server, API-key/self-host) | ✅ hosted OAuth (`mcp.plane.so`) | ✅ Rovo MCP GA | 🟡 (official, beta/GA status unclear) | ? | ? | ✅ v1 (core differentiator) |
| | MCP read-only endpoint | ✅ | ❌ | ❌ | ? | ? | ? | ? | ✅ v1 |
| | MCP OAuth 2.1 (remote) | ✅ (DCR) | ❌ (PAT) | ✅ | ✅ | ✅ | ? | ? | ✅ v1 (CIMD + pre-reg, DCR fallback) |
| | Built-in AI agent / automations | ✅ (credits) | 🟡 (Pages AI) | ✅ (AI credits, agents Ent) | ✅ (Rovo, Delivery Agent) | ✅ (Brain) | ? | ? | v2 (via MCP + scheduled functions) |
| | Semantic search / similar issues | ✅ (Triage Intelligence, Business+) | ❌ | ? | ✅ (Rovo search) | ✅ | ? | ? | v1.5 (Firestore vector search) |
| **Integrations** | Public API | ✅ GraphQL | ✅ REST (60 req/min/key) | ✅ | ✅ REST/GraphQL | ✅ REST | 🟡 | ✅ REST (APIv3) | ✅ v1 (REST via Functions + MCP) |
| | Webhooks | ✅ | ✅ | ✅ | ✅ | ✅ | ? | ✅ | ✅ v1 |
| | GitHub/GitLab | ✅ | ❌ | ✅ Pro+ | ✅ | ✅ | ✅ (GitHub) | ✅ (GitHub/GitLab) | ✅ v1 GitHub, v2 GitLab |
| | Slack | ✅ (intake Business+) | ❌ | ✅ Pro+ | ✅ | ✅ | ? | 🟡 | v2 |
| | Importers (Jira/Linear/etc.) | ✅ | ✅ | ✅ | ✅ | ✅ | ? | ✅ | v2 (Linear, Jira, Plane via APIs) |

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
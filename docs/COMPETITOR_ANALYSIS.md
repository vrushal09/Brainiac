<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> YG — Competitor Analysis

<p>
  Brainiac documentation.
</p>

<br>

_Date: 2026-12-08. Sources are cited inline. Facts about licenses and versions are in [RESEARCH.md](./RESEARCH.md). This document gives judgement and recommendations._

**YG's positioning:** a Linear-grade, keyboard-first and fast tracker, with Plane-style flexibility (work item types, custom properties, modules, pages). It runs entirely on Firebase, which means low ops, a generous free tier and realtime by default. It also ships a **first-class MCP server**, so agents are users too.

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Linear — the UX bar

- **Strengths**
  - Speed, from a local-first sync engine and optimistic UI.
  - Ruthless keyboard ergonomics: Cmd+K command menu, `G`-chords, `?` shortcut sheet ([guide](https://linear.app/enablement/guides/navigating-linear)).
  - An opinionated workflow: Triage → Backlog → Cycle → Done.
  - Cycles with auto-rollover. Projects/Initiatives with health updates. A great Inbox.
  - MCP on **every plan**, with a hosted remote server, read-only variant and OAuth ([pricing](https://linear.app/pricing), [MCP docs](https://linear.app/docs/mcp)).
  - An agents platform with agent sessions and interaction guidelines ([developers](https://linear.app/developers)).
- **Weaknesses**
  - Opinionated, with limited custom fields and no real per-type schemas.
  - Free tier capped at 250 issues and 2 teams.
  - SAML, SCIM and audit log are Enterprise-only.
  - Proprietary and not self-hostable.
  - Docs are basic compared with Notion/AppFlowy.
- **What YG should take (clean-room)**
  1. Command menu as the universal action surface, and **every action registered once** (command registry → menu, shortcuts and MCP tools).
  2. Chorded navigation and single-key actions on the focused issue. Multi-select with `X` and bulk edit.
  3. Triage as a distinct state with accept / decline / duplicate / snooze, plus "triage responsibility" rotation later.
  4. Cycles that auto-create and roll over, with scope-change tracking.
  5. Project updates with a health status.
  6. A read-only MCP endpoint, and MCP available on the free tier.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Plane (CE and paid) — the flexibility bar and closest open-source analogue

- **Strengths**
  - Feature breadth in the free CE: cycles, modules, views, pages, intake, analytics ([README](https://github.com/makeplane/plane)).
  - Multiple layouts (list/kanban/calendar/spreadsheet/gantt).
  - Paid tiers add work item types, custom properties, initiatives, wiki, workflows/approvals, worklogs and dashboards ([pricing](https://plane.so/pricing)).
  - An official MCP server (MIT) with OAuth and PAT endpoints, using a compact "one tool per resource + action" design.
- **Weaknesses**
  - **AGPL-3.0**, so YG cannot reuse any code.
  - Self-hosting is a heavy stack (Django + Postgres + Redis + MQ + object storage).
  - The API rate limit is a tight 60 req/min per key ([API docs](https://developers.plane.so/api-reference/introduction)).
  - CE vs commercial version numbering is confusing (CE v1.5.1 vs commercial v4.0.x).
  - Many "flexibility" features are paywalled.
  - The UX is Linear-inspired but less polished and keyboard-dense **[subjective]**.
- **What YG should take (clean-room)**
  1. **Modules** (a cross-cycle feature bucket) and **Intake**.
  2. **Work item types + custom properties** as the flexibility core. Model them as `workItemTypes/{id}` with a property schema, validated by Zod on the client, in functions and in the MCP server.
  3. Layout switcher per view, with display properties stored on the saved view.
  4. Pages linked to issues.
  5. MCP tool granularity (resource + action).
  6. Positioning: ship the types and custom properties that Plane charges for in YG's base tier, as a differentiator.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Jira — the enterprise incumbent

- **Strengths**
  - Infinite configurability: issue types, workflows with validators, schemes.
  - JQL.
  - Huge marketplace (Forge).
  - Enterprise compliance.
  - Rovo AI and the **Rovo MCP server GA** in 2026 ([Atlassian](https://www.atlassian.com/blog/announcements/atlassian-rovo-mcp-ga)).
  - Seasonal releases with agentic features such as the Delivery Agent ([release page](https://www.atlassian.com/software/jira/release)).
- **Weaknesses**
  - Admin burden and slowness.
  - Configuration sprawl.
  - The UI is improving but still heavy. Developers often actively dislike it.
- **What YG should take**
  1. A **query language** with URL-serializable filters. It can start as a structured filter AST and later gain a text syntax (`status:started assignee:me label:bug`).
  2. **Workflow transitions** with optional guards, as a premium feature.
  3. Agentic "standup digest / project health" summaries as MCP prompts and server-side scheduled functions.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> ClickUp — maximal flexibility

- **Strengths**
  - Everything in one app: docs, whiteboards, chat, goals, many view types, custom fields everywhere, automations.
  - Official MCP server with OAuth ([dev docs](https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server)).
- **Weaknesses**
  - Complexity and a steep learning curve.
  - Performance complaints **[community sentiment, not measured]**.
  - Deep hierarchy (Space → Folder → List).
  - MCP status and rate limits are inconsistent across ClickUp's own pages.
- **What YG should take**
  - Custom fields and multiple views over the same data.
  - **Avoid** the deep hierarchy and the feature sprawl. YG's guardrail: no feature ships unless it is keyboard-reachable, has a command-menu entry and stays inside the latency budget.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Asana — work management for non-engineers

- **Strengths**
  - Polished, approachable UI.
  - Portfolios and Goals.
  - Rules (automation).
  - Multi-homing: a task can live in many projects.
  - **V2 MCP server GA** ([forum](https://forum.asana.com/t/new-v2-mcp-server-now-generally-available/1122647)).
- **Weaknesses**
  - Weak for engineering workflows (no cycles/sprints in the Linear sense, weak Git integration **[general knowledge]**).
  - Its MCP server requires **pre-registration** (no DCR), which adds friction for clients.
- **What YG should take**
  - Multi-homing (an issue can appear in multiple projects/modules via an array field).
  - Goals linked to initiatives.
  - Simple "when X then Y" rules.
  - On MCP onboarding friction: support CIMD so clients do not have to pre-register.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Huly — open-source all-in-one with Linear-like tracker

- **Strengths**
  - Tracker, docs, chat, video, HR/CRM/ATS in one product.
  - Realtime everywhere.
  - Linear-style tracker UX.
  - Self-hostable ([repo](https://github.com/hcengineering/platform)).
- **Weaknesses**
  - **EPL-2.0**.
  - Very heavy self-host stack (MongoDB, Elastic, MinIO, Redis, many services).
  - Release cadence slowed: the last GitHub "latest" release is v0.7.426 from Jul 2026.
  - Breadth over depth.
- **What YG should take**
  - A unified inbox (notifications, mentions, assignments) with keyboard triage.
  - Do **not** chase all-in-one scope (chat/HR/CRM).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> OpenProject — classic PM / PMI

- **Strengths**
  - Gantt with dependencies and baselines, time and cost tracking, meetings, Programs/Portfolios.
  - Real-time collaborative documents since 17.0 ([release notes](https://www.openproject.org/docs/release-notes/17-0-0/)).
  - Strong in the public sector and in the EU sovereignty narrative.
- **Weaknesses**
  - **GPL-3.0**.
  - Rails monolith.
  - Dated interaction model and little keyboard focus.
- **What YG should take**
  - Dependencies (blocks / blocked-by) visualised on a timeline.
  - Baseline comparison as a premium planning feature, later.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Leantime & AppFlowy (adjacent)

- **Leantime** (AGPL-3.0):
  - Its "My Work" dashboard and approachable, neurodivergent-friendly framing are a good idea for YG's personal home and focus mode.
- **AppFlowy** (AGPL-3.0):
  - Notion-style docs and databases with grid/board/calendar views over the same rows, local-first (Flutter + Rust).
  - This validates "views as lenses over one record set" and offline-first.
- **No code reuse** from either.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Firebase-native competitors

- None of significance exist (RESEARCH.md §10). That is both the **opportunity** and the risk: there are no proven patterns for PM-scale Firestore modelling.
- Key risks to design for:
  - Listener fan-out cost.
  - Security-rules complexity for workspace/team/project permissions.
  - Search (Firestore has no FTS on Standard).
  - Counters/aggregations: use `count()` / `sum()` aggregation queries or function-maintained counters.

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Strategic summary for YG

| Axis | Leader | YG move |
|---|---|---|
| Speed & keyboard UX | Linear | Match it: command registry, optimistic writes, Firestore offline persistence, virtualised lists (TanStack Virtual), latency budgets in CI (Playwright traces) |
| Flexibility | Plane paid / ClickUp | Ship work item types + custom properties in the base tier, but cap complexity (no deep hierarchy) |
| Planning | Linear (cycles) + Plane (modules) | Both: cycles + modules + projects → initiatives |
| Docs | AppFlowy / OpenProject 17 | Tiptap pages linked to issues. Defer real-time co-editing |
| AI/MCP | Linear (all plans), Atlassian/Asana (GA) | Spec 2026-07-28, stateless Streamable HTTP, CIMD-first OAuth, read-only endpoint, the same authz layer as the UI, audit log, MCP on free tier |
| Ops cost | (none) | Firebase serverless: ~$0 up to tens of users (see FIREBASE_COSTS.md) |
| Licensing | — | 100% clean-room. No AGPL/GPL/EPL code. Only permissive dependencies (MIT/Apache/ISC) |

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
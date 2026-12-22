<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> YG — Research Notes

<p>
  Brainiac documentation.
</p>

<br>

_Research date: 2026-12-08. Every version, license and price below was checked against a live source (GitHub API, npm registry, official docs) on that date unless it is marked **[unverified]**. Re-check before you pin anything in a lockfile or contract._

**How it was verified**
- Licenses and latest releases: `api.github.com/repos/<owner>/<repo>` and `/releases/latest`, which give the SPDX id GitHub detects.
- npm versions: `registry.npmjs.org/<pkg>`, using the `dist-tags.latest`, `time`, `license`, `engines` and `peerDependencies` fields.
- Prices: the official pricing pages are linked in [FIREBASE_COSTS.md](./FIREBASE_COSTS.md).

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 0. TL;DR on licenses (clean-room rules)

| Project | SPDX (GitHub-detected) | Can YG (proprietary, Firebase) copy code? |
|---|---|---|
| Plane (makeplane/plane) | **AGPL-3.0** | **No.** If you copy code into a network service, AGPL §13 requires you to release YG's source. Study the UX only and re-implement it clean-room. |
| plane-mcp-server | MIT | Yes, with attribution. It is Python/FastMCP, though, so we would only borrow ideas for tool design. |
| Huly (hcengineering/platform) | **EPL-2.0** | Avoid. EPL is weak, file-level copyleft: any modified EPL file must stay EPL. Not worth the legal tracking; use clean-room. |
| OpenProject (opf/openproject) | **GPL-3.0** | **No.** |
| Leantime | **AGPL-3.0** | **No.** |
| AppFlowy | **AGPL-3.0** | **No.** |
| Linear app | Proprietary | **No.** Only the SDK repo `linear/linear` is MIT. |
| Jira / ClickUp / Asana | Proprietary | **No.** Do not reuse trademarks, icons, copy or screenshots. |

**Clean-room policy for YG.** Engineers may look at public product behaviour, public docs and screenshots to understand *what* a feature does. They must not open AGPL/GPL/EPL source files while implementing the equivalent feature, and must not paste snippets, schemas, migration files or i18n strings from them. Record the rationale for each feature in our own specs.

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 1. Linear (+ developer platform)

- **Sources:** https://linear.app, https://linear.app/pricing, https://linear.app/developers, https://linear.app/docs/mcp, https://github.com/linear/linear
- **License:** the product is proprietary SaaS. `linear/linear` (SDK, importer, codegen) is **MIT** (GitHub API). The latest tag seen is `@linear/import@4.0.11` (2026-12-02), and `@linear/sdk` is **104.1.0** on npm (2026-12-02, MIT).
- **Architecture (public info):**
  - Local-first sync engine: the client holds an object graph in IndexedDB and syncs deltas over WebSocket.
  - GraphQL API for third parties.
  - We have no source to verify the internals. **[architecture details unverified — from public talks/blogs]**
- **Plans (from https://linear.app/pricing):**

  | Plan | Price | Limits / what it adds |
  |---|---|---|
  | Free | $0 | 2 teams, 250 issues |
  | Basic | $10/user/mo (yearly) | |
  | Business | $16/user/mo (yearly) | Triage rules/responsibility, issue SLAs, Insights, Asks, private teams/guests, Slack/email intake |
  | Enterprise | Custom | SAML/SCIM, audit log, sub-initiatives, dashboards, IP restrictions, HIPAA |

  On **all plans**: issues, projects, cycles, initiatives, customer requests, the agent platform and **MCP**.
- **UX patterns worth emulating (clean-room):**
  - **Command menu (Cmd/Ctrl+K)** that runs every action. It is "one of the core components of Linear" ([changelog 2019-12-18](https://linear.app/changelog/2019-12-18-new-command-menu)).
  - **Single-key and chord shortcuts:** `G then I` for Inbox, `G then M` for My Issues, and `?` for a searchable shortcut sheet ([navigating Linear guide](https://linear.app/enablement/guides/navigating-linear), [changelog 2021-03-25](https://linear.app/changelog/2021-03-25-keyboard-shortcuts-help)). Other well-known keys (`C` create, `E` edit, `S` status, `A` assignee, `L` label, `P` priority, `X` select, `J/K` navigate) are **[from general product knowledge — verify with `?` in-app]**.
  - **Triage inbox:** new issues from integrations or non-members land in Triage and must be accepted, declined, merged or snoozed. Business adds triage rules and responsibility rotation.
  - **Cycles:** time-boxed and automatic. Unfinished issues roll over, and each cycle shows a burn-up/scope chart.
  - **Projects → Initiatives** hierarchy, project updates (health: on track / at risk / off track), and **Views** (saved filters, list/board, grouping, display options).
  - Optimistic UI everywhere, plus a sub-100 ms feel through local cache. Inbox/notifications are first-class.
- **API/MCP notes:**
  - The GraphQL API supports OAuth 2.0 (with "actor=app" authorization), personal API keys, webhooks and a TypeScript SDK. It also has an **Agents** platform with interaction guidelines and signals ([developers](https://linear.app/developers)).
  - The official **remote MCP server** is `https://mcp.linear.app/mcp` (Streamable HTTP + OAuth 2.1 with DCR). A `/mcp/readonly` variant exists. The SSE endpoint is deprecated ([docs](https://linear.app/docs/mcp)).
  - **Lessons for YG:** offer a read-only MCP endpoint and treat MCP as a first-class client of the same domain layer.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 2. Plane Community Edition (+ Pro/Business/Enterprise)

- **Sources:** https://github.com/makeplane/plane, https://plane.so/pricing, https://plane.so/changelog, https://developers.plane.so/api-reference/introduction, https://github.com/makeplane/plane-mcp-server
- **License:** **AGPL-3.0** (GitHub API; README: "licensed under the GNU Affero General Public License v3.0"). About 64k stars, and pushed today.
- **Latest release:** **v1.5.1** (2026-11-25, GitHub releases/latest). Plane's own changelog also shows separate commercial-edition numbering (e.g. "v4.0.3, Nov 10 2026" on https://plane.so/changelog/commercial), so **CE and Commercial version numbers are not comparable**.
- **Stack:**
  - Frontend: TypeScript monorepo. The README lists React Router; it moved from Next.js to React Router + Vite around v1.2 ([newreleases](https://newreleases.io/project/github/makeplane/plane/release/v1.2.0)).
  - Backend: Django REST API plus Node services (live/collab).
  - Infra: deployed with Docker/K8s. Postgres, Redis/Valkey, RabbitMQ and MinIO are the typical services **[infra components from docker-compose knowledge, not re-verified today]**.
- **Features (CE):**
  - Work items with rich text, sub-items, relations and estimates.
  - **Cycles** (burndown), **Modules**, **Views** (saved, shareable filters), **Pages** (rich-text with AI), **Intake** (in-app) and Analytics.
- **Pro/Business/Enterprise** (https://plane.so/pricing):

  | Plan | Price per seat |
  |---|---|
  | Free | $0 (12-user limit) |
  | Pro | $6 annual / $8 monthly |
  | Business | $13 / $15 |
  | Enterprise | Custom |

  Paid features include:
  - Wiki, initiatives, work item types, custom properties, worklogs/time tracking and dashboards.
  - GitHub/GitLab/Slack integrations and teamspaces.
  - Business+: intake via forms/email, workflows/approvals, SAML/OIDC.
  - Enterprise: LDAP, audit logs, databases, Plane AI credits and agents.
- **UX worth emulating:**
  - Modules (a cross-cycle feature grouping).
  - Intake with accept/decline/duplicate.
  - Pages linked to work items.
  - Display "layouts": list, kanban, calendar, spreadsheet, gantt.
  - Work item types with custom properties (the "flexibility" axis YG wants).
- **API/MCP notes:**
  - **REST** at `https://api.plane.so/`. Authenticate with an `X-API-Key` personal access token, or an OAuth app Bearer token with scopes.
  - Rate limit: **60 req/min per key**.
  - Pagination is cursor-based (`value:offset:is_prev`, `per_page` ≤ 100).
- **plane-mcp-server:**

  | Item | Detail |
  |---|---|
  | License | **MIT** |
  | Latest | **v0.3.7** (2026-11-24) |
  | Implementation | Python 3.11+ / FastMCP |
  | Transports | stdio, Streamable HTTP, SSE (deprecated) |
  | Hosted endpoints | OAuth: `https://mcp.plane.so/http/mcp`; PAT: `https://mcp.plane.so/http/api-key/mcp` |
  | Tool design | "33 tools, one per resource, covering 233 operations, each with an `action` parameter" |

  - **Design takeaway:** coarse "resource + action" tools keep the tool list small for LLM context. We can mimic the *idea* (an MIT repo, and not code-level anyway).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 3. Jira (Atlassian)

- **Sources:**
  - https://www.atlassian.com/software/jira/release
  - https://community.atlassian.com/forums/discussion/3227380/introducing-the-jira-2026-spring-release
  - https://www.atlassian.com/blog/announcements/atlassian-rovo-mcp-ga
- **License:** proprietary. Jira Data Center is source-available to licensees only.
- **Version:** Jira Cloud is continuously delivered. In 2026 Atlassian moved to **seasonal releases**:
  - **Spring 2026:** Rovo search in Jira, new reporting, "For You" page, Rovo Dev inside Jira.
  - **Summer 2026:** 15 capabilities, including a **Delivery Agent** for health checks, standups and stakeholder updates.
- **Architecture:** multi-tenant cloud on AWS. Platform: Forge (apps) and Atlassian Connect. APIs: REST v3 and GraphQL (AGG).
- **UX worth noting:**
  - JQL (power-user query language). This is the model for YG's filter DSL and URL-serializable filters.
  - Configurable workflows with transitions and validators.
  - Issue types and schemes, boards (Scrum/Kanban), sprints, and backlog grooming.
  - The command palette is now in Jira ([Atlassian docs](https://support.atlassian.com/jira-software-cloud/docs/what-is-the-command-palette)).
- **MCP:** the **Atlassian Rovo MCP Server** is GA. It is a remote server exposing Jira, Confluence and Compass, and it respects user permissions. GA was reported in Feb 2026 ([Futurum](https://futurumgroup.com/insights/rovo-mcp-server-formalizes-ai-access-to-enterprise-work-data/)).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 4. ClickUp

- **Sources:**
  - https://clickup.com
  - https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server
  - https://help.clickup.com/hc/en-us/articles/33335772678423-What-is-ClickUp-MCP
- **License:** proprietary.
- **Version:** continuous SaaS ("ClickUp 4.0" UI generation). **[exact current version unverified]**
- **UX worth noting:**
  - Hierarchy: Workspace → Space → Folder → List → Task.
  - 15+ view types.
  - Custom fields everywhere.
  - Docs, whiteboards, chat, goals and automations.
  - Lesson: flexibility at the cost of complexity and performance. YG should keep Linear-grade speed and add flexibility gradually.
- **MCP:** official hosted server at `https://mcp.clickup.com/mcp`, **OAuth only**.
  - Status conflicts across sources: the developer docs (Aug 2026) say "public beta", while some third parties say GA.
  - Rate limits differ by plan and also between sources (50 vs 100 calls/day on Free).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 5. Asana

- **Sources:**
  - https://developers.asana.com/docs/integrating-with-asanas-mcp-server
  - https://forum.asana.com/t/new-v2-mcp-server-now-generally-available/1122647
- **License:** proprietary.
- **UX worth noting:**
  - Portfolios and Goals.
  - Rules (automation).
  - Multi-homing: a task can live in several projects. This is a useful data-model idea, and YG can achieve it with an array of `projectIds` plus rules.
- **MCP:** **V2 server GA** at `https://mcp.asana.com/v2/mcp` (Streamable HTTP + OAuth). V1 shut down on 2026-05-11.
  - It **does not support DCR**: clients must pre-register an app.
  - This shows the ecosystem moving away from DCR, which matches the spec deprecation (§MCP below).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 6. Huly (hcengineering/platform)

- **Sources:** https://github.com/hcengineering/platform, https://raw.githubusercontent.com/hcengineering/platform/develop/README.md
- **License:** **EPL-2.0** (GitHub API).
- **Latest release:** **v0.7.426** (2026-07-05). The repo was last pushed on 2026-11-09.
- **Stack:**
  - TypeScript monorepo built with Rush. The frontend is Svelte (`svelte-check` in the build).
  - Node 20.11 per the README.
  - **MongoDB** (README), Elasticsearch plus a fulltext service, MinIO, Redis, and several Go/Rust microservices.
  - Note: newer self-host docs mention CockroachDB **[unverified]**.
- **Scope:** an "all-in-one" suite covering a Linear-like tracker, docs, chat, CRM, HRM, ATS and video meetings.
- **UX worth noting:**
  - Linear-like tracker shortcuts.
  - Real-time collaborative everything.
  - Unified inbox across chat and tasks.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 7. OpenProject

- **Sources:** https://github.com/opf/openproject, https://www.openproject.org/docs/release-notes/17-0-0/, https://www.openproject.org/blog/openproject-17-0-release/
- **License:** **GPL-3.0** (GitHub API).
- **Latest release:** **v18.0.1** (2026-12-03, GitHub releases/latest).
  - 17.0 (2026-01-14) added real-time collaborative Documents (BlockNote + Hocuspocus) and Programs/Portfolios (Enterprise add-on).
- **Stack:** Ruby on Rails monolith, PostgreSQL. The frontend mixes Angular with Hotwire/Primer ViewComponents **[frontend mix from general knowledge]**.
- **UX worth noting:**
  - Gantt with dependencies and baselines.
  - Work package types/statuses per project.
  - Time and cost tracking, meetings, BCF (construction).
  - Strong on "classic PM" features (traditional, non-agile). Its weakness is speed and keyboard ergonomics.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 8. Leantime

- **Sources:** https://github.com/Leantime/leantime
- **License:** **AGPL-3.0**.
- **Latest release:** **v3.17.0** (2026-11-23).
- **Stack:** PHP (Laravel components), MySQL.
- **UX worth noting:** aimed at non-PM users and neurodivergent-friendly design. It offers a "My Work" dashboard, goals/strategy canvases (Lean canvas, SWOT) and time tracking. YG could take the idea of a personal "My Work" home focused on focus and next actions.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 9. AppFlowy

- **Sources:** https://github.com/AppFlowy-IO/AppFlowy
- **License:** **AGPL-3.0**.
- **Latest release:** **0.15.2** (2026-12-07).
- **Stack:** Flutter UI with a Rust core. It uses CRDT (Yrs/Yjs-compatible) collab and AppFlowy Cloud (Rust, Postgres).
- **Relevance:** Notion-like docs and databases (grid/board/calendar views over the same rows). This is a good mental model for YG "Docs" plus "Views over the same records". Local-first/offline is a key differentiator.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 10. Firebase-based PM apps

- No notable, maintained, production-grade open-source PM app built on Firebase was found. GitHub search results are hobby projects, for example:
  - [binaryshrey/chronos](https://awesome.ecosyste.ms/projects/github.com%2Fbinaryshrey%2Fchronos) (~1 star)
  - [shadsvm/kanbox](https://awesome.ecosyste.ms/projects/github.com%2Fshadsvm%2Fkanbox)
  - [daveyhert/planify](https://awesome.ecosyste.ms/projects/github.com%2Fdaveyhert%2Fplanify)
  - [Upstash's SvelteKit + Firebase Jira clone tutorial](https://upstash.com/blog/opensource-jira-clone.md)
- **Implication:** YG has no reference architecture to lean on. Firestore data modelling for PM (fan-out, counters, permissions in rules, search) has to be designed from first principles. See §Firestore search and FIREBASE_COSTS.md.

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 11. Technology selection (verified 2026-12-08 on npm unless noted)

| Package | Latest stable | Published | License | Engines / notes |
|---|---|---|---|---|
| react / react-dom | **19.3.1** | 2026-10-14 | MIT | — |
| vite | **8.4.2** | 2026-12-08 | MIT | Node `^20.19 \|\| >=22.12`. Rolldown-based. `@vitejs/plugin-react` 6.3.1 peers `vite ^8` |
| typescript | **7.0.2** | 2026-07-08 | Apache-2.0 | ⚠️ see breaking concerns. 6.0.3 is the last 6.x |
| tailwindcss | **4.3.5** | 2026-11-06 | MIT | v4 CSS-first config. `v3-lts` = 3.4.19 |
| radix-ui (unified pkg) | **1.8.4** | 2026-12-07 | MIT | `@radix-ui/react-*` per-primitive packages also current (dialog 1.3.4) |
| shadcn (CLI) | **4.24.1** | 2026-12-04 | MIT | Copies components into the repo (code we own). Node ≥20.18.1 |
| @tanstack/react-query | **5.108.7** | 2026-12-08 | MIT | — |
| @tanstack/react-table | **9.3.1** | 2026-10-12 | MIT | ⚠️ v9 is a new major vs v8 tutorials |
| @tanstack/react-virtual | **3.14.32** | 2026-12-03 | MIT | — |
| @tanstack/react-router | **1.171.0** | 2026-12-05 | MIT | Node ≥20.19 |
| zustand | **5.1.0** | 2026-11-06 | MIT | — |
| @dnd-kit/core (+sortable) | 6.3.1 | **2024-12-05** | MIT | ⚠️ no release in 2 years |
| @dnd-kit/react | 0.5.3 | 2026-10-31 | MIT | ⚠️ pre-1.0 successor API |
| @tiptap/react, @tiptap/core | **3.35.2** | 2026-12-07 | MIT | Peers React 17–19. Collab via Yjs (Hocuspocus is MIT; Tiptap Cloud is paid) |
| lexical | 0.54.0 | 2026-12-02 | MIT | Still 0.x |
| lucide-react | **1.89.0** | 2026-12-08 | ISC | — |
| firebase (JS SDK) | **13.4.0** | 2026-11-16 | Apache-2.0 | ⚠️ major 13 |
| firebase-admin | **14.5.1** | 2026-11-12 | Apache-2.0 | **Node ≥22** |
| firebase-functions | **7.4.0** | 2026-09-15 | MIT | Peers firebase-admin `^11–^14` |
| firebase-tools (CLI) | 15.38.1 | 2026-12-03 | MIT | — |
| @firebase/rules-unit-testing | **6.0.0** | 2026-10-07 | Apache-2.0 | ⚠️ **Node ≥24.12**. Peer `firebase ^13` |
| @modelcontextprotocol/server (+client, node, express) | **2.5.0** (node 2.1.2, express 2.0.2) | 2026-12-08 | **Apache-2.0** | ⚠️ v2 split packages. Implements spec **2026-07-28** |
| @modelcontextprotocol/sdk (v1 line) | 1.32.2 | 2026-10-23 | MIT | Maintenance: fixes for ≥6 months after v2 (2026-07-27) |
| vitest | **5.1.2** | 2026-11-25 | MIT | Node `^22.12 \|\| ^24 \|\| >=26`. Peers vite 6–8 |
| @playwright/test | **1.65.2** | 2026-12-01 | Apache-2.0 | Node ≥20 |
| minisearch | 7.2.0 | 2025-09-16 | MIT | Tiny, stable, no deps |
| flexsearch | 0.8.212 | 2025-09-06 | Apache-2.0 | Fastest, but quirky API/typings |
| @orama/orama | 3.1.18 | 2025-12-19 | Apache-2.0 | Full-text + vector + facets. Node ≥20 |
| zod | **4.6.7** | 2026-10-12 | MIT | Standard Schema, accepted by MCP SDK v2 |

### Firebase Functions specifics

- **2nd gen is the default.** firebase-functions **v6.0.0** release notes say "**Breaking:** Change default entrypoint of the firebase-functions package to v2 instead of v1" ([release](https://github.com/firebase/firebase-functions/releases/tag/v6.0.0)).
- **v7.0.0** (2025-11-10) changes ([release](https://github.com/firebase/firebase-functions/releases)):
  - Dropped Node 16.
  - **Removed `functions.config()`**: use `params` / `defineSecret`.
  - Moved to TS 5 / ES2022.
  - Added ESM support.
- **v7.4.0** promoted 2nd-gen Auth triggers (`onUserCreated`/`onUserDeleted`) to GA.
- **Node runtimes** (Google Cloud runtime table, https://cloud.google.com/functions/docs/runtime-support):

  | Runtime | Supported generations | Deprecation | Decommission |
  |---|---|---|---|
  | `nodejs26` | Cloud Run functions (2nd gen) only | 2029-04-30 | — |
  | `nodejs24` | Cloud Run functions (2nd gen) only | 2028-04-30 | — |
  | `nodejs22` | 1st and 2nd gen | 2027-04-30 | 2027-10-31 |
  | `nodejs20` | 1st and 2nd gen | 2026-04-30 (**already deprecated**) | 2026-10-30 |

  - The Firebase docs page (https://firebase.google.com/docs/functions/manage-functions) still lists 22/20/18. The firebase-tools PR #9475 added `nodejs24` (labelled beta there).
- **Recommendation:** use **`nodejs24`** for functions, and Node 24 LTS for local dev/CI. That runtime satisfies firebase-admin 14 (≥22), rules-unit-testing 6 (≥24.12), vitest 5 and vite 8 all at once. Fall back to `nodejs22` only if `firebase deploy` rejects 24 with the CLI version we pin, and plan to move off 22 before 2027-04-30.

### Breaking-change concerns / decisions

1. **TypeScript 7.0 (native Go compiler, "tsgo").** `typescript-eslint` 8.75.0 peers `typescript >=4.8.4 <6.1.0`, so **typescript-eslint does not support TS 7 yet**. TS 7 also changes the programmatic compiler API, which affects tools that import `typescript`.
   - **Decision:** pin **`typescript@6.0.3`** as the project compiler (used by eslint, Vite type-aware plugins and the editor).
   - Optionally run `tsgo`/TS 7 as a fast CI type-check alongside.
   - Revisit when typescript-eslint supports 7.x.
2. **MCP TS SDK v2.** The package names changed (`@modelcontextprotocol/server`, `/client`, `/node`, `/express`, `/hono`), the license changed to Apache-2.0, and schemas use Standard Schema (Zod 4 works).
   - **Start on v2.** Do not start a new server on `@modelcontextprotocol/sdk` v1. A `codemod` package exists for migration ([README](https://github.com/modelcontextprotocol/typescript-sdk)).
3. **Firebase JS SDK 13 / admin 14 / rules-unit-testing 6.** Pin these together. rules-unit-testing 6 needs Node ≥24.12 and `firebase ^13`.
4. **dnd-kit.** `@dnd-kit/core` has had no release since Dec 2024, and `@dnd-kit/react` is still 0.x.
   - **Decision:** use `@dnd-kit/core` + `@dnd-kit/sortable` 6.x (stable, widely used) behind a thin `useSortableList` adapter so we can swap later.
   - Alternative: `@atlaskit/pragmatic-drag-and-drop` (Apache-2.0) **[version not checked]**.
5. **Editor: choose Tiptap 3.**
   - Tiptap is ≥3.x stable and MIT, with a rich extension ecosystem and markdown and Yjs collab support.
   - Lexical is still 0.x, has more churn and fewer ready-made PM-style extensions.
   - Avoid Tiptap Pro/Cloud-only extensions to keep the stack free. Self-host collab on Hocuspocus (MIT), or skip real-time co-editing in v1 and use doc-level locking/last-write-wins with Firestore.
6. **TanStack Table v9.** Most examples online are v8; budget time for the API differences.
7. **Vite 8 / Vitest 5.** Both need a modern Node (Vitest: 22.12+/24+). This fits with Node 24.
8. **Tailwind 4 + shadcn CLI 4.** shadcn components target Tailwind v4 and the unified `radix-ui` package. Since shadcn copies code into the repo, YG owns that code (MIT).

### MCP spec / auth recommendation

- **Current stable spec: `2026-07-28`** ([spec](https://modelcontextprotocol.io/specification/2026-07-28), [blog](https://blog.modelcontextprotocol.io/posts/2026-07-28/)). The previous revisions were 2025-11-25, 2025-06-18 and 2025-03-26.
- **Notable changes:**
  - **Stateless protocol:** the initialize/initialized handshake and the `Mcp-Session-Id` header are retired.
  - Each request carries `_meta` with `io.modelcontextprotocol/protocolVersion`, `clientInfo` and `clientCapabilities`, plus `MCP-Protocol-Version` and `Mcp-Method` HTTP headers (from the example request in the auth spec).
  - These details come partly from secondary sources ([Microsoft guide](https://microsoft.github.io/mcp-azure-security-guide/whats-new/), [Descope](https://www.descope.com/blog/post/july-2026-mcp-revision)), so verify them against the transport page when implementing.
- **Authorization** (verified on https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization):
  - OAuth 2.1 (draft-13), and the MCP server is a resource server.
  - The server **MUST** publish **RFC 9728 Protected Resource Metadata** (`/.well-known/oauth-protected-resource`). On 401 it returns `WWW-Authenticate: Bearer resource_metadata="…", scope="…"`.
  - Clients **MUST** send the RFC 8707 `resource` parameter. Servers **MUST** validate the token audience and **MUST NOT** pass through tokens.
  - Clients use PKCE. The `iss` response parameter (RFC 9207) is **SHOULD** for authorization servers and is expected to become MUST.
  - **Client ID Metadata Documents (CIMD)** are the SHOULD path. **Dynamic Client Registration is deprecated** (MAY, kept for backward compatibility). Pre-registration is allowed.
  - Insufficient scope returns 403 `error="insufficient_scope"` with a step-up flow.
  - Do not put `offline_access` in `scopes_supported`.
- **Recommendation for YG:**
  - **Transport:** Streamable HTTP only (no SSE), stateless, on a 2nd-gen HTTPS function or Cloud Run service at `https://mcp.<yg-domain>/mcp`, using `@modelcontextprotocol/server` + `@modelcontextprotocol/node` (or `express`) v2.5. Also ship a **read-only endpoint** (`/mcp/readonly`), as Linear does, and a **stdio** build for local power users that uses a personal access token.
  - **Auth (two options):**
    - **(a)** YG runs a small OAuth 2.1 authorization server in Cloud Functions/Run. It federates login to Firebase Auth (the user signs in with the Firebase Web SDK on a YG consent page), then issues **YG-specific JWT access tokens** with `aud = https://mcp.<yg-domain>/mcp`, short TTL and rotating refresh tokens. It should support **CIMD first**, pre-registered clients second, and DCR only if a major client still needs it.
    - **(b)** Use a managed MCP-auth provider (Descope, WorkOS, Scalekit, Auth0, Stytch).
    - **Do not** accept raw Firebase ID tokens as MCP access tokens: their audience is the Firebase project, not the MCP resource, so that violates audience binding.
  - **Tool design:** a small number of resource-oriented tools (`issues`, `projects`, `cycles`, `views`, `docs`, `comments`, `search`) with an `action` enum and Zod 4 schemas, like Plane's approach. Expose scopes such as `issues:read`, `issues:write`, `admin`.
  - **Permissions:** every tool call goes through the same server-side authorization layer as the app, using the Admin SDK with explicit checks, because Admin SDK writes bypass security rules. Write an audit log entry per MCP write.
  - **Not verifiable today:** current Claude/ChatGPT/Cursor client support levels for CIMD. Pre-registration plus DCR fallback is the safe interoperability posture for 2026–27.

---

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> 12. Firestore search

### What Firestore can do natively (Dec 2026)

| Capability | Edition | Status | Notes |
|---|---|---|---|
| Equality/range/`array-contains`/`in` queries | Standard & Enterprise | GA | Prefix search only via `>= term` / `< term`. No tokenization or ranking |
| **Full-text search** (`search` stage with `documentMatches()`) | **Enterprise only** | **Public preview** (Firebase blog, Apr 2026: "full text search and geospatial... available in preview while the rest of pipelines are GA") | Requires text indexes per field. Supports AND terms, quoted phrases and `-exclusion`. Sorts by recency or score. Pipeline ops throw on Standard DBs. Realtime listener, offline and emulator support were missing in preview ([InfoQ Feb 2026](https://www.infoq.com/news/2026/02/firestore-enterprise-pipeline)). Re-verify. Docs: https://firebase.google.com/docs/firestore/enterprise/text-search |
| Pipelines (joins via subqueries, DML) | Enterprise | GA (Next 2026) | https://firebase.blog/posts/2026/04/firestore-pipelines-ga/ |
| **Vector search** (`findNearest`, KNN) | Standard (and Enterprise) | GA | ≤ **2048 dims**, ≤ **1000 results** (Standard), **flat index only**, EUCLIDEAN/COSINE/DOT_PRODUCT, **no realtime listeners**, server SDKs only (**Python/Node/Go/Java**, so web clients call it via a function). Billing: 1 read per batch of up to 100 kNN index entries read, plus doc reads. You bring your own embeddings ([docs](https://firebase.google.com/docs/firestore/vector-search), [pricing](https://cloud.google.com/firestore/pricing)) |

### Options for YG

1. **Client-side index over a bounded set (recommended for v1).**
   - The client already holds the user's accessible issues for the active workspace (titles, identifiers, labels, maybe the first 500 characters of description) in the TanStack Query/Firestore cache.
   - Build a **MiniSearch** index in a Web Worker. It handles fuzzy and prefix matching and field boosts, and **updates incrementally from snapshot listeners**.
   - Persist it to IndexedDB (optionally) for fast startup.
   - Cost: $0 extra beyond reads you already pay for.
   - Privacy: data never leaves Google + the device, and **security rules are naturally respected** because you only index what you could read.
   - Limit: feasible to ~20–50k small docs per workspace on desktop. Past that, or for doc bodies, move to option 3 or 4.
   - Pick Orama instead of MiniSearch only if you want hybrid vector + text on the client.
2. **Firestore Enterprise full-text search.**
   - The cleanest "all-Google" path, and rules-respecting from client SDKs **[verify rules support for pipelines]**.
   - However, it is **preview**, requires the **Enterprise edition** (different pricing model, with read/write units billed in size-based chunks; see https://firebase.google.com/docs/firestore/enterprise/pricing), and Standard ↔ Enterprise is a database-level choice.
   - Re-evaluate at GA. Choosing Enterprise up front would affect the whole cost model and feature set (e.g. realtime/offline for pipelines).
3. **External search engine synced by Cloud Functions (Typesense / Meilisearch / Algolia).**
   - ⚠️ **The Firebase Extensions service is deprecated and shuts down 2027-03-31.** Existing installs keep running but can no longer be updated or reconfigured. The replacement is npm "function kits" ([Firebase FAQ](https://firebase.google.com/docs/extensions/faq-and-troubleshooting)).
   - So **do not build on the Algolia/Typesense/Meilisearch extensions**. Write our own `onDocumentWritten` sync function (about 50 lines) instead.
   - **Cost:**
     - Algolia: per-search/record SaaS pricing, which grows fast.
     - Typesense Cloud / Meilisearch Cloud: node-hour pricing, roughly $20–60/mo minimum **[unverified]**.
     - Self-hosted Typesense/Meilisearch on Cloud Run with min-instances is about $10–30/mo **[estimate]**.
   - **Privacy:** issue content is copied to a third party (DPA needed). **Security rules do NOT apply** to the external index, so per-tenant filtering must come from **scoped search keys**: Typesense scoped API keys, Algolia secured API keys, or Meilisearch tenant tokens, minted by a function after a membership check.
4. **Semantic search via Firestore vector search.**
   - Embed issue title + description in an `onDocumentWritten` function using a Vertex AI embedding model (cost per 1k chars, **[pricing not checked]**). Store the `vector` field on the doc and query via a callable function/MCP tool with a pre-filter on `workspaceId`.
   - Good for "find similar/duplicate issues" in triage and for MCP `search`. Not a substitute for keyword search.

**Recommendation:**
- **v1:** MiniSearch in a worker over the bounded workspace issue set, plus Firestore prefix query on `identifier` (e.g. `YG-123`) for exact jumps.
- **v1.5:** Firestore vector search for duplicate detection in Triage and for MCP semantic search.
- **v2 (large workspaces / doc bodies):** Firestore Enterprise full-text search if it is GA and the economics work. Otherwise a self-written sync to Typesense with scoped keys.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
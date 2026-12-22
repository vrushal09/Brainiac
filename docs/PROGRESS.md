# Progress & Backlog

Last updated: 2026-12-19. Status: `done` (merged to main + verified by lead), `in-progress`, `ready`, `blocked`, `planned`.
Priorities: P0 = release-blocking, P1 = release-required, P2 = post-release.
Test results are only recorded here when the lead re-ran them; claims by workers are marked "(worker)".

## Brainiac Mobile companion (`apps/mobile`) (2026-12-19)

**2026-12-22: not released for now.** Releases are Windows only; the source is kept.

Dedicated phone companion app (`apps/mobile`, React 19 + Vite 8 + Tailwind 4 + Vaul bottom sheets + Radix UI + Capacitor 9 Android shell; see [how it works](MOBILE.md)):
- Google sign-in shared with Brainiac PC (`hosting/signin.js` `brainiac://auth` deep-link bridge on native Android/iOS + popup in mobile web).
- Post-login Slack-style Workspaces & Invitations hub (`Accept` / `Decline` live invitations) + 5-tab bottom navigation (`Projects`, `Automations`, `Inbox`, `Reports`, `Account`) and Vaul workspace/task bottom sheets.
- Live connection to Brainiac PC via Firestore: real-time push notifications (`@capacitor/local-notifications` + Android `LiveSyncService` foreground data-sync service) when workspace invitations arrive, when tasks start or finish on PC, when agents ask a question, and on Inbox DMs/mentions.
- Ongoing task chat from phone: `agentRuns/{runId}/messages` and `events` sync both ways through `team-sync.ts` and `firestore.rules`, so replies sent on mobile resume the active coding agent on Brainiac PC.
- Strict companion boundary: no workspace/project settings, no user/role edits, no task/workflow creation or PR merging on mobile.
- Separate GitHub release workflow (`.github/workflows/release-mobile.yml`) publishing `mobile-v0.1.N` (`Brainiac-Mobile-0.1.N.apk`) with `--latest=false` alongside the PC `v0.1.N` release.
- Tests: mobile utilities & reply permissions, the PC↔phone chat round trip in the rules tests, and the agent-run notification. Re-ran on 2026-12-19: typecheck, lint, unit tests, rules (28) and integration (122) pass. Not done: install the release APK on a real phone and try a live chat from it.

## Workflows (cron) (2026-12-15)

Workspace sidebar page (read only) and a project page (create, edit, run now, pause, delete): a plain-words task done by Claude Code on this PC, by hand or on a plain-English schedule, tested once before it is created; the report lands on the project's Docs page ([how it works](WORKFLOWS.md)). Agent run summaries are also saved as project documents. Tests: domain schedule parser, server workflows (fake agent), agent notes. Shared workspaces: a workflow is private to the PC that made it (teammates see only its reports). A workflow can also carry encrypted secrets and packages that are installed when needed (see WORKFLOWS.md). Not done: running on another member's PC when the creator's is unreachable (needs shared workflows, a workspace key and claims in Firebase; designed in WORKFLOWS.md), email (removed), Codex.

## Settings, profile and chat rework (2026-12-14)

Workspace settings hold workspace things only; sign-ins, preferences, API tokens and invitations moved to the profile. Statuses are one list per workspace. A project whose repository you cannot push to is read only for you (in the app; GitHub itself refuses the push). Turned off:
- Custom fields: not shown or editable; stored values are kept.
- Import & export and webhooks: no settings pages. The server routes remain, and webhooks created earlier still deliver.
- Device settings (as before).

Checked in a test copy (2026-12-14, local mode): new-issue drafts, settings, status, audit log, profile pages, Automations badge and chat composer. Not verified yet: the read-only banner, Google pictures and invitations (need sign-in), the usage ring (desktop); Claude slash commands, model/effort and plan mode in a live run; Windows voice typing; the Claude plan limits (undocumented Anthropic endpoint). Not done: the workspace-wide issue lists do not apply the read-only rule, and voice input is missing in the Inbox chat.

## Agent automation (branch `feat/agent-automation`, 2026-12-12, not deployed)

Built: assigned task → repository pick → agent on the person's PC → Raise PR → Merge; the Automations page shows work in progress with a chat per agent run ([plan](AUTOMATION_PLAN.md), [how it works](AGENT_RUNS.md)). Open before release:
- Trial with real GitHub and a real Claude Code run; Codex is not installed on the test PC.
- The automation-rules E2E test is skipped (no "New automation" button). No Playwright test yet for the new screens; "Ask me first" has no one-click Start in the inbox (open the issue).

## Verified test status on `main` (lead-run, 2026-12-08)

| Suite | Command | Result |
|---|---|---|
| Domain unit | `npm run test -w packages/domain` | 23/23 ✅ |
| MCP tools unit | `npm run test -w packages/mcp` | 5/5 ✅ |
| Functions unit | `npm run test -w functions` | 5/5 ✅ |
| Web unit (calendar dates, cycles) | `npm run test -w apps/web` | 5/5 ✅ |
| Firestore + Storage rules (emulator) | `npm run test:rules` | 47/47 ✅ (incl. 14 security regressions) |
| Functions API/MCP integration (emulator) | `npm run test:integration -w functions` | 35/35 ✅ (incl. 3 high + 15 medium/low security regressions, 6 import/export) |
| E2E (Playwright, emulators) | `npx playwright test` | 15/15 ✅ (core ×3, perf, planning, triage, session, approvals, portability, a11y, webhooks, workflow-fields, automations, oauth-connect, attachments; CSP guard on all) |
| Typecheck / lint | `npm run typecheck`, `npx eslint .` | ✅ (0 errors, 14 React-Compiler warnings) |
| Dependency audit | `npm audit --omit=dev --audit-level=high` | 0 vulnerabilities ✅ |
| CI (GitHub Actions) | `.github/workflows/ci.yml` | ✅ green on main (run 48130756495, c9f4b51) |

## Backlog

| ID | Item | P | Depends | Agent | Status | Acceptance criteria |
|---|---|---|---|---|---|---|
| T-FOUND | Monorepo, domain package, Firebase config, emulator ports | P0 | — | Claude lead | done | builds; domain tests pass |
| T-RULES | Deny-by-default rules, tenant isolation, issue counter invariants, indexes | P0 | T-FOUND | Claude lead | done | 33 rules tests incl. isolation mutation check |
| T-FN-CORE | Authz helpers, callables (workspace/team/invite/member/token), triggers (activity, notifications, counters) | P0 | T-RULES | Claude lead | done | emulator loads all functions; E2E invite + activity |
| T-WEB-CORE | App shell, sign-in, onboarding, issues list/board, detail, inbox, projects, docs, settings, palette, shortcuts | P0 | T-FN-CORE | Claude lead | done | E2E core flow (3 tests) |
| T-API-MCP | REST `/api/v1` + OpenAPI, 34 MCP tools, stdio + remote `/mcp` and `/mcp/readonly`, services (teams/projects/cycles/docs/analytics) | P0 | T-FN-CORE | Codex (Paradev ws 66e8a3ca) | done | 11 integration + 5 MCP tests; lead reviewed authn/authz, merged 02377cb |
| T-WEB-PLANNING | Cycles (burndown, rollover), calendar, timeline, roadmap, saved views | P1 | T-WEB-CORE | Codex (Paradev ws 64f14682, branch feat/web-planning) | done | planning.spec.ts passes (lead-run); lead reviewed data layer + screenshots; merged |
| T-CI | GitHub Actions (lint, typecheck, unit, rules, integration, E2E, audit), Dependabot | P0 | — | Claude lead | done | green run on main (48130756495) |
| T-SEED | Emulator-only seed (`scripts/seed.mjs`), perf E2E | P1 | — | Claude lead | done | 3,000 issues in 1.2 s; perf test passes |
| T-BOOTSTRAP | Platform-owner claim script (no hardcoded email) | P1 | — | Claude lead | done | documented in FIREBASE_SETUP |
| T-DOCS | Required doc set (see AGENTS.md / mission) | P0 | — | Claude lead | in-progress | all files present and accurate |
| T-OAUTH | OAuth 2.1 authorization server for remote MCP (CIMD, PKCE S256, RFC 8707 audience, rotating refresh, consent page, connected apps) | P1 | T-API-MCP | Claude lead | done | domain oauth.test.ts, integration oauth.test.ts (9), E2E oauth-connect.spec.ts. Third-party client check after prod deploy (K9) |
| T-AUTOMATIONS | Automation engine (domain, functions, rules, REST) | P1 | T-FN-CORE | Codex (engine) — reviewed & merged by lead | done (engine + REST) | domain, rules and Functions integration tests (lead re-ran: 51+6 integration, 58 rules). UI = T-AUTOMATIONS-UI |
| T-AUTOMATIONS-UI | Automations page (sidebar) with builder, run log, activity rendering of automation actor | P1 | T-AUTOMATIONS | Claude lead | done | E2E automations.spec.ts (build → live run → comment + activity + run log; axe) |
| T-CUSTOM-FIELDS | Custom fields + workflow editor UI | P1 | T-WEB-CORE | Claude lead | done | domain fields tests, rules workflow-fields.test.ts, integration workflow.test.ts (deleteStatus), E2E workflow-fields.spec.ts (+axe), row chips + Fields filter. Server validates API values (domain applyCustomValues tests, integration workflow.test.ts incl. CSV columns). Sort, grouping and CSV import/export of custom columns done (K20 closed) |
| T-IMPORT-EXPORT | CSV/JSON export; Linear/Jira/CSV import; JSON backup/restore | P1 | T-API-MCP | Codex (API) + Claude lead (UI, nested walk export) | done | 6 integration tests + portability.spec.ts (CSV export → re-import → backup → restore into new workspace) |
| T-WEBHOOKS | Outbound webhooks with HMAC, SSRF guard, delivery history and retries | P2 | T-FN-CORE | Codex (backend) + Claude lead (UI) | done | domain SSRF/signature tests, rules tests, integration (Cloud Tasks retries), webhooks.spec.ts (manage + axe). Prod rollout needs Cloud Tasks queue/IAM (owner approval) |
| T-ATTACH | Attachments (Cloud Storage) | P1 | — | Codex (backend), lead (web) | done | storage + Firestore rules tests, integration (7), E2E attachments.spec.ts (PNG preview, disguised HTML rejected, download, delete, axe). Prod needs owner-approved bucket |
| T-AI | AI provider abstraction (server-side keys, opt-in per workspace) | P2 | — | — | planned | no data leaves without config |
| T-TRIAGE | Triage view + intake | P1 | T-WEB-CORE | Claude lead | done | triage.spec.ts (keyboard accept/decline, persistence); guests' issues default to Triage |
| T-A11Y-VISUAL | axe a11y + visual regression tests | P1 | T-WEB-PLANNING | Claude lead | in-progress | a11y done: a11y.spec.ts (WCAG 2.2 AA, light + dark, 14 screens, 0 serious/critical). Visual regression pending (needs Linux baselines generated in CI) |
| T-SEC-REVIEW | Independent security review (Codex) of rules, authz, API, MCP | P0 | T-API-MCP | Codex (review) + Claude lead (fixes) | done | 0 critical; all 5 high fixed with regression tests (docs/SECURITY_REVIEW.md) |
| T-SEC-MEDIUM | Review findings YG-06–19 | P1 | T-SEC-REVIEW | Claude lead (rules: 06/07/19) + Codex (server: 09–13, 17) | in-progress | done: 06, 07, 09, 11, 12, 13, 14, 15, 16, 17, 18, 19; partial: 08, 10 (rules use base role) |
| T-CSP | Content-Security-Policy header | P1 | — | Claude lead | done | E2E CSP guard: 0 violations across 5 tests |
| T-APPCHECK | App Check (reCAPTCHA Enterprise) | P2 | — | — | blocked: needs owner approval (new paid-capable resource) | enforced in prod |
| T-CYCLE-GUARD | Block assigning issues to completed or foreign-team cycles | P2 | T-WEB-PLANNING | Claude lead | done | rules cycle-guard.test.ts (one extra read only when cycleId changes); integration workflow.test.ts (REST/MCP path) |
| T-WORKSPACE-ADMIN | Invite straight into teams (incl. private), team member management + rename/description (Settings → Teams → Manage), copyable join link, delete workspace (owner, typed URL key, resumable), workspace renames propagate to members' switcher | P1 | T-FN-CORE | Claude | done: deployed 2026-12-09 | emulator workspace-admin.test.ts (5): team invites, re-invite merge, setTeamMember authz, rename propagation, owner-only delete wipes tree/indexes/sync state and frees the URL key. No invite email (needs an email provider — owner decision) |
| T-DASHBOARD | All-workspaces dashboard: my issues across workspaces grouped by state category with per-team status change / one-click done, projects across workspaces, workspace + source filters; personal workspaces open on it | P1 | T-INTEGRATIONS | Claude | done: deployed 2026-12-09 | emulator workspace-admin.test.ts (dashboard visibility: private team, private project, external source) |
| T-INVITE-EMAIL | Email invitations (send the invite + reminders through an email provider, e.g. Firebase Trigger Email / Resend). Today invitations show in-app after sign-in (banner + first screen) and the admin shares the app link | P2 | T-WORKSPACE-ADMIN | — | todo | Needs an email provider choice + secret (owner decision) |
| T-PERSONAL-LINKS | Integration links get a scope: organization (everyone's issues, full two-way mirror) or personal ("only issues assigned to me", two-way). In-app invitations with Join/Decline on any screen; join link is the app URL | P1 | T-INTEGRATIONS | Claude | done: deployed 2026-12-09 | emulator integrations.test.ts (personal link: only owner's issues, later-assigned arrive, unknown account explains itself), workspace-admin.test.ts (decline) |
| T-UX-SIDEBAR | Sidebar you can arrange (drag to reorder teams and favorites, collapse sections and teams, layout synced per workspace in `users/{uid}/preferences`), favorite views and projects, live cross-column board drag with drop slot and lift animation, readable text selection, quieter scrollbars, dialog polish, `g v` shortcut. Fix: linking a Linear team no longer flags its own key as taken while the import runs | P1 | T-WEB-CORE | Claude | done: deployed 2026-12-09 | E2E core, planning, triage, a11y pass (lead-run against a separate emulator stack); drag, favorites, reorder and collapse checked in a browser |
| T-UX-SIDEBAR-2 | Sidebar: hide button, Workspace section, per-team ⋯ menu (new issue, triage, cycles, team projects, favorite, copy link, team settings), team → Projects (`/projects?team=`), Projects section (open projects, mine first, progress pie, ⋯ menu: new issue in project, favorite, copy link), section "+" (create team / project), light/dark/system switch in the footer. All workspaces: List/Board layout (columns by state category, drag a card to move it to that state in its own team's workflow; projects board by state) and a retry state when loading fails. Theme: browser theme-color follows, other tabs follow, short cross-fade on explicit change. Mobile drawer closes after navigating | P1 | T-UX-SIDEBAR | Claude | done: deployed 2026-12-10 (PR #13, hosting) | E2E core, planning, triage, session, a11y pass against an isolated emulator stack; board drag (persists after refresh), team menu, team projects filter, create project from sidebar, sidebar hide/show checked in a browser (light + dark) |
| T-AGENT-RUNS | YG controls coding devices ([AGENT_RUNS.md](AGENT_RUNS.md)): devices with device tokens, repositories, an agent brief on each issue with a readiness checklist, Start agent / Run again / cancel, run timeline + prompt, Agent runs page, automation action `start_agent_run`, REST + 5 MCP tools (start needs inbox approval), `yg-runner` device agent (`packages/runner`: Paradev workspace and command adapters, PR detection with `gh`, launchd service), lease sweeper, issue → In Review with PR + preview links | P1 | T-AUTOMATIONS | Claude | done: deployed 2026-12-10 (PR #11, owner-approved) | domain agents.test.ts (157 total), runner (12), MCP (6), emulator agents.test.ts (8) + all other functions integration suites (76 total), rules agents.test.ts (67 total), E2E agents.spec.ts (settings → device → brief → start → runner claim/report → review, axe). Limits: cancel stops the command adapter but leaves a Paradev workspace as it is; Paradev runs finish when the agent reports review (or the runner sees a PR and the agent reports); only one device so far, tested against the emulator, not yet on the Mac mini. Command adapter (plain Claude Code/Codex, no Paradev) is unit-tested but not yet run on a device |
| T-AI-ACCOUNTS | Connect Claude Code / Codex under Settings → Integrations: pick a signed-in CLI account reported by a device (`selectedAccounts`) | P1 | T-AGENT-RUNS | Claude | partial: connect-by-command popup built 2026-12-11, not deployed. Device settings turned off in the UI (agents.spec.ts skipped), so agent runs can't be set up until it returns. Nothing uses the chosen account yet (owner to say where). When it does, run the CLI with that account's config directory and without `ANTHROPIC_API_KEY`. Codex detection not tried on a real CLI; npm `.cmd` shims on Windows are not detected |
| T-DEPLOY | First production deploy (rules, indexes, functions, hosting) | P0 | all P0 | — | blocked: needs explicit owner approval | smoke test on web.app |

## Workspaces flow and chat (branch `feat/workspaces-flow`)

Built: Google-only sign-in, workspace cards with pause/revive and logo, team UI hidden, Inbox tabs, workspace/project/direct chat with mentions and files, and issue updates from group chat messages (fixed phrases, `packages/domain/src/chat-updates.ts`).

Not done:
- Hosting has not been deployed with this web app (rules and functions are live, see DEPLOYMENT.md).
- Releases do not exist: the Inbox tab is disabled ("Coming soon") and releases cannot be mentioned.
- Unread state is only a dot for mentions and direct messages; no per-conversation counts.
- Chat files are not counted toward storage quota; chats are not in the workspace export.
- Chat issue updates are rule based; free-form wording is not understood.
- No integration test for the chat trigger or download route alone (covered by `tests/e2e/chat.spec.ts`).
- Browser tests for agents, approvals, attachments, automations, portability, webhooks and OAuth connect have not been rerun since the rework.

## Project menu and inherited access (2026-12-10, not committed or deployed)

- Done locally: shared projects inherit workspace members (project access: all + new, current, picked); project menu with Issues, Triage, Cycles, Roadmap, Views, Documents, Automations; project cards with edit/delete (delete archives); Roadmap page; Settings icons.
- Not built: per-project overrides of workspace settings (labels, workflow, integrations); workspace connections and secrets; restoring a deleted project from the UI.
- Test note: `tests/rules/security-review.test.ts` and `storage.test.ts` hardcode ports 8180/9199; make them read `RULES_PORT` / `RULES_STORAGE_PORT` like `chat.test.ts`.

## T-DESKTOP: desktop app with Claude Code (2026-12-12)

- Done: Electron shell, browser sign-in, Claude account / session / model / permission selection, continue or start a session, start from an issue. See `docs/DESKTOP.md`.
- Verified by the owner (2026-12-12): Google sign-in, Claude and Codex selection, Plane sign-in page opens.
- Open: how YG uses the chosen provider (owner to decide); Codex chat; installer; per-tool approvals; record a run on the issue.

## PRJ-1: AI usage in the sidebar (2026-12-13)

- Done (desktop app only): a ring around each provider's logo at the bottom of the sidebar; click opens a popover with overall vs. by-Brainiac tokens for the last 5 hours and 7 days, sessions and top models. Read from the CLIs' own local logs (`apps/desktop/src/usage.ts`); "by Brainiac" = sessions that ran in a `.yg-runner` folder.
- Codex shows its real quota percentage and reset time (from its logs). Claude Code keeps no quota locally, so Claude shows token counts only, with a full ring.
- Open: not checked in the running Electron app; the browser version has no access to local logs, so it shows nothing.

## Setup modes: not done
- Local host for other PCs (invite key, join, accounts, encrypted network access). Only "this PC" exists, so no join is shown.
- A join key lets a person sign in; they still need an email invitation. No approve-to-join request.
- The cloud setup steps have not been run against a real new Firebase project.
- Sign-in does not yet run the allowed/blocked rules check.
- The built-in Firebase project is still in `config.ts`.

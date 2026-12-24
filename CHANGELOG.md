<a href="README.md"><img src=".github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src=".github/readme/i-rotate-ccw-clock.svg" width="20" alt=""> Changelog

<p>
  What changed, release by release.
</p>

<br>

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Unreleased: open source
- Every internal name is now Brainiac. Existing data, settings, tokens and backups keep working. New tokens start with `brp_`, `brd_`, `bro_` and `brr_`; the program is `Brainiac.exe`, so re-pin it to the taskbar. A shared cloud needs its Firestore rules published again.
- Running from source no longer connects to the maintainer's cloud: the cloud is off until you choose your own.
- Added a code of conduct, repository rules, and issue and pull request templates.
- Releases are built from `main` only, with pinned GitHub Actions.
- Workflows run in the folder chosen for the project on this PC, and no longer fail with “EPERM, Permission denied” when an earlier run left a program open.
- Licensed under AGPL-3.0-only, with a required credit (NOTICE.md), shown in the About section of the web and phone apps.
- Updates no longer need a GitHub sign-in once the repository is public.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Unreleased
- Removed Firebase. Brainiac now runs entirely on this PC: a local server, a SQLite database and local files; no sign-in.

Format: [Keep a Changelog](https://keepachangelog.com/). Versioning: SemVer once released.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> [Unreleased]
### Added
- Monorepo foundation: domain package (types, zod schemas, RBAC, fractional ordering, filters), Firebase config, emulator setup.
- Firestore rules (deny-by-default, tenant isolation, team privacy, transactional issue IDs) with 33 emulator tests; 36 composite indexes.
- Cloud Functions: workspace/team/invite/member/API-token callables, audit log, rate limiting, activity/notification/counter triggers.
- Web app: sign-in, onboarding, issues list/board/detail, inbox, projects, docs with versions, settings, command palette, keyboard shortcuts.
- REST API `/api/v1` with OpenAPI, MCP server (stdio + remote Streamable HTTP, 33 tools), integration tests (Codex, T-API-MCP).
- CI (lint, typecheck, unit, rules, integration, E2E, audit), Dependabot, emulator seed script, platform-owner bootstrap script.
- Planning (Codex, T-WEB-PLANNING): cycles with burndown/rollover, calendar, timeline, roadmap, saved views.
- Triage view with keyboard accept/decline; guest-created issues start in Triage.
- Import & export (Codex: REST API; lead: Settings UI): JSON workspace backup and restore into a new workspace, issue CSV export with formula escaping, CSV/Linear/Jira import with dry-run reports and resumable idempotent writes.
- Outbound webhooks (Codex: delivery engine; lead: Settings → Webhooks): HMAC-SHA256 signatures, SSRF-safe delivery with DNS pinning, retries with backoff, auto-disable after 50 failures, delivery history.
- Workflow editor (Settings → Workflow): add, rename, recolor and reorder statuses per team; deleting a status moves its issues to a chosen replacement (server-side, bounded, audited).
- Custom fields (Settings → Custom fields): text, number, select, date, checkbox and link fields, scoped to teams, edited in the issue Properties panel.
- Automation engine (Codex; reviewed by lead): issue/comment/due-soon triggers, AND conditions, actions (status, priority, labels, assignees, project, cycle, comment, notify, webhook), creator authority re-checked at run time, loop protection (depth 3, no repeats), hourly cap, run log with 30-day TTL. REST API only for now.
- Settings → Automations: visual builder (trigger, conditions, actions, team scope), enable switch, run log, dry-run preview; automation comments and activity show the automation's name.
- OAuth 2.1 for remote MCP: MCP clients connect with a browser sign-in and consent (Client ID Metadata Documents, PKCE S256, tokens bound to `/mcp` or `/mcp/readonly`, rotating refresh tokens with reuse detection, RFC 7009 revocation). Settings → API tokens lists and disconnects connected apps.
- Attachments backend (Codex; reviewed by lead): rules-enforced upload slots, inert uploads, server-side type sniffing and rewrite without Firebase download tokens, 5 GB workspace quota, verified downloads (nosniff, sandbox CSP), audited deletion. Closes BR-18. Web UI next.
- Issue attachments UI: attach or drop files, live verification state, authenticated image previews and downloads, delete by uploader or admin.
- Custom fields in issue views: value chips on list rows and a Fields filter (saved with views); CSV export columns; REST `customFields` merge per key.
- REST `GET /workspaces/{id}/fields` and MCP `list_custom_fields` list custom field definitions.
- Group list and board views by a select custom field; saved views keep custom field filters and grouping through backup/restore.
- Order views by a custom field; CSV import reads `Custom: <name>` columns (select by option name, yes/no checkboxes), round-tripping the export.
- First production deploy: https://brainiac.web.app.
- Sidebar: drag to reorder teams and favorites, collapse the Favorites and Teams sections and each team, all synced per workspace. Views and projects can be favorited. The board moves cards between columns live while dragging, with a drop slot and lift animation. Text selection is clearly visible in both themes.
### Fixed
- Linking a Linear team showed "Use 2–6 uppercase letters or digits not used by another team" while the import ran, because the new team's own key was counted as taken.
### Security
- Fixed all 5 high findings from the independent review: Storage is closed until attachments ship, document ACL (`restricted`) is enforced across rules and API, notification recipients are authorized and purged on removal, drafts are disabled, and team/project privacy can no longer be changed from clients. Also: atomic revision snapshots, atomic trigger dedup, and no orphan project counters.
- Content-Security-Policy with strict `script-src`.
- Medium/low review findings: server-side authorization hardening (Codex, BR-09–13, 17), opaque pagination cursors, trusted-device and multi-tab sign-out hardening, and Inbox approvals for sensitive agent actions over MCP.
### Fixed
- CI E2E started emulators without Storage (attachments spec), and the CSP blocked the Google sign-in loader's `apis.google.com` ping.
- REST/MCP issue writes stored `customFields` without checking definitions, and an update replaced the whole map; values are now validated per field and merged.
- Danger red met only 4.36:1 on white and 3.34:1 behind white text in dark mode; split into text and fill tokens (≥ 4.98:1).
- Issues can no longer be assigned to a completed cycle or another team's cycle (rules + server; was K14).
- A malformed webhook document no longer crashes the issue trigger (which also writes activity, counters and notifications).
- Creating a cycle could produce a duplicate (#1 and #2) when the transaction commit was retried; creation is now idempotent.
- Keyboard hint on primary buttons met only 4.42:1 contrast on Linux ("Ctrl↵"); now ≥ 4.8:1.
- API pagination cursor dropped results mid-batch; relation listings leaked issues in invisible teams.
- PATCH schema reset fields via inherited defaults; private-project milestones/updates readable by all members.
- Transitive `@grpc/grpc-js` advisories (GHSA-m9gg-hp2v-232j, GHSA-f596-whhp-79r4) via override.
### Accessibility
- Automated WCAG 2.2 AA audit (axe) on all main screens in both themes. Fixes: text-contrast tokens (`fg-subtle`, separate `accent-text`, dark accent), uniform-lightness avatar colors, grid semantics for the issue list, a separate keyboard drag handle on board cards (no nested interactive controls), and accessible names that include the visible text.
### Performance
- Memoized issue rows: keyboard navigation 114 ms → 17 ms per step at 1,000 issues.

<br>

<p>
  <a href="README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="NOTICE.md">Notice</a>
</p>

<p>
  <img src=".github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

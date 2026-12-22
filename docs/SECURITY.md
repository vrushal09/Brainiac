<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-shield.svg" width="20" alt=""> Security & Threat Model

<p>
  Security and threat model.
</p>

<br>

Release requirement: no known unresolved critical/high issues. Independent review (Codex, 2026-12-08) found 0 critical and 5 high issues. All 5 high issues are fixed with regression tests; mediums and lows are tracked. See [SECURITY_REVIEW.md](SECURITY_REVIEW.md).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Assets
Workspace data (issues, docs, comments), membership/roles, API tokens, audit logs, AI provider keys (future), webhook signing secrets, Linear/Plane API keys.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Trust boundaries
1. Browser ↔ Firestore (Security Rules are the boundary — the client is untrusted).
2. Browser/AI client ↔ Functions (callables, REST, MCP) — Admin SDK bypasses rules, so services re-authorize.
3. Functions ↔ external services (webhooks, Linear/Plane sync, future AI providers). Data from Linear/Plane is untrusted input.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Threats & mitigations (STRIDE)

| # | Threat | Mitigation | Verified by |
|---|---|---|---|
| S1 | Anyone with a Google account signs in and reads company data | Sign-in grants nothing; membership docs are server-created only (createWorkspace / acceptInvite with **verified** email match) | rules tests: outsider denied, self-join denied; E2E outsider test |
| S2 | Stolen/leaked API token | sha256 at rest, shown once, workspace-bound, scoped, expiring (default 90d), revocable, auto-revoked on deactivation, `lastUsedAt` visible | functions integration tests (T-API-MCP) |
| T1 | Client forges history/attribution | activity/notifications written only by triggers; `lastActorId == auth.uid`, `authorId == auth.uid`, `creatorId == auth.uid` enforced | rules tests |
| T2 | Duplicate/forged issue identifiers | transactional counter + `get`/`getAfter` checks; identifier must equal `key-number` | rules tests (no-bump, reuse, spoofed key) |
| T3 | Tampering with immutable fields (team, number, creator, counters) | `unchanged([...])` + `onlyChanged([...])` whitelists | rules tests |
| R1 | Repudiation of admin actions | audit log for workspace/team/invite/member/token events (server-only, admin-readable) | code review |
| I1 | Cross-tenant reads (IDOR) via direct reads, list/collection-group queries | every path under `workspaces/{ws}` requires membership; collection-group queries fail without per-workspace proof | rules tests (tenant isolation, collection group) |
| I2 | Private team data leaks to members/guests | `teamPrivate` + `canSeeTeam`; server `assertCanSeeTeam` returns **not-found** | rules tests (private teams), services |
| I3 | Cross-tenant via API/MCP | token workspace binding; `loadWorkspaceContext` checks membership; ids resolved inside the workspace path only | integration tests (T-API-MCP) |
| I4 | Relations exposing invisible issues | relation reads filtered to visible teams (fixed after Codex finding) | code + tests |
| I5 | Sensitive data cached on shared machines | offline persistence only on "trusted device"; session-only auth otherwise; IndexedDB wiped on sign-out | manual + E2E (sign-in flow) |
| D1 | API/callable abuse | per-user/token rate limits (Firestore fixed window), `maxInstances` on every function, bounded queries | code review |
| D2 | Runaway costs | bounded listeners; budget alerts (to configure — DEPLOYMENT.md); `maxInstances` | FIREBASE_COSTS.md |
| E1 | Privilege escalation via role edits | roles only via `updateMember` with `canAssignRole` (only owners create/demote owners/admins), owner-preservation | unit tests (roles), rules tests |
| E2 | Custom roles granting owner powers | `resolvePermissions` filters grants to admin-level permissions | unit test |
| X1 | Stored XSS via Markdown | `react-markdown` without raw HTML; no `dangerouslySetInnerHTML`; attachments: HTML/SVG/JS content types rejected by storage rules | code review |
| X2 | Prompt injection via issue text into AI agents | MCP tool descriptions mark user content as untrusted data; results wrap content as data; destructive tools require `confirm: true`; tokens scoped | MCP tests (T-API-MCP) |
| X3 | SSRF via webhooks | HTTPS destination validation, DNS address checks on every attempt, connection pinned to a checked IP, no redirects | webhook domain and transport unit tests, emulator integration |
| X4 | Linear/Plane key theft, forged sync webhooks, cross-tenant sync, OAuth login CSRF | One-click connect: PKCE (Linear), single-use 10-minute state, and a finish step that only the same signed-in YG user can complete. Keys, OAuth tokens and webhook secrets AES-256-GCM sealed (`INTEGRATION_KEY` secret, bound to workspace + integration) in server-only docs; callable checks `integrations.manage`; webhooks HMAC-verified and re-read from the provider API (payload is only a hint); provider HTTP via the SSRF-guarded transport; clients can't forge `external` (issues, comments, projects) or a team's `integration` marker; creating a project in Linear needs `projects.update` plus visibility of the project and the linked team | functions unit + integration (integrations.test.ts), rules integrations.test.ts |
| C1 | Clickjacking, MIME sniffing, script injection | Hosting headers: CSP (strict script-src, frame-ancestors 'none', object-src 'none'), X-Frame-Options DENY, nosniff, HSTS, Referrer-Policy, Permissions-Policy, COOP | firebase.json; E2E fails on any CSP violation (dev server sends the same policy plus dev-only allowances) |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Known gaps (tracked in KNOWN_ISSUES.md)
- CSP is enforced (firebase.json) with strict `script-src` (no inline/eval); `style-src` still allows inline styles.
- App Check not yet enforced (requires reCAPTCHA Enterprise site key — approval needed).
- Reactions: rules allow any visible member to modify the reactions map (cannot prove only own uid changed). Low impact; move to subcollection if needed.
- Changing a team's privacy needs a server migration of `teamPrivate` (callable not built yet; UI doesn't expose the toggle).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Secrets
No secrets in git (`.gitignore` blocks env files, service accounts). Firebase web config is public by design. Deployment secrets use Secret Manager via `firebase functions:secrets:set`. Per-subscription webhook signing secrets live in server-only Firestore documents under `_server/webhookSecrets/items`. Linear/Plane API keys and their webhook secrets are encrypted with the `INTEGRATION_KEY` secret in `_server/integrationSecrets/items` (docs/INTEGRATIONS.md). CI should use Workload Identity Federation, not JSON keys (DEPLOYMENT.md).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Reporting
See `/SECURITY.md`.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
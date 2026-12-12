# Known Issues & Limitations

| # | Area | Issue | Impact | Plan |
|---|---|---|---|---|
| K1 | Search | Full-text search covers titles and identifiers only (prefix tokens); not descriptions, comments, or docs. | Medium | ARCHITECTURE §6 tier 3 — needs approval for an external index or Firestore Enterprise. |
| K2 | Lists | Team list listeners are capped at the 1,000 most recently updated issues (a notice is shown). | Low–Medium | Server-side pagination via API for archival browsing. |
| K3 | Invites | Invitation emails are not sent; invitees see pending invites after signing in with the invited email. | Medium | Email provider (requires approval: external service). |
| K4 | Join policy | Only invite-only joining is implemented; domain-based auto-join isn't offered in the UI. | Low | Planned with verified-domain checks. |
| K5 | Team privacy | Changing a team between public/private requires migrating `teamPrivate` on its issues; the toggle is not exposed. | Low | Migration callable. |
| K15 | Security | Medium/low review findings YG-06, YG-07 (time entries, project updates, `via`), YG-08 (allocation), YG-09–YG-19 are open. See docs/SECURITY_REVIEW.md. | Medium | T-SEC-MEDIUM. |
| K16 | Features | Draft issues remain disabled (YG-04). | Low | Author-scoped drafts. |
| K6 | Comments | Reactions are disabled (YG-19) until stored as author-bound documents. | Low | Reaction subcollection. |
| K18 | Agents | Agent edits to document content and issue fields are not held for approval. Document revisions are kept and restorable, and every change is in the activity and audit logs. Privacy changes, deletion and project linking are held (YG-14). | Low | Per-workspace policy to require approval for more actions. |
| K17 | Metadata | Cycle names and dates, and each member's team list, are readable by all workspace members (including private-team cycles). Issue content is not. | Low | Scoped cycle queries with denormalized `teamPrivate`. |
| K7 | Security headers | CSP allows `style-src 'unsafe-inline'` (React inline style attributes, Radix positioning). Scripts are strict (no inline/eval in production). | Low | Revisit if styling moves fully to classes. |
| K8 | App Check | Not enforced. | Medium | T-APPCHECK (needs approval). |
| K9 | Remote MCP auth | OAuth supports Client ID Metadata Document clients only (no dynamic registration, no private_key_jwt). Not yet tried with third-party clients against production (needs deploy approval). | Low | Validate with Claude Code / Codex after the production deploy. |
| K10 | Guests | Parent-issue lookup on the issue page may fail for guests when the parent is in a team they can't see (shown as unavailable). | Low | Expected by design; improve messaging. |
| K11 | Lint | 14 React Compiler advisory warnings (e.g. `Date.now()` during render in Settings). | Low | Refactor to a `useNow()` hook. |
| K12 | Bundle | Initial JS ≈ 470 KB gzip (Firebase SDK 197 KB). | Low | Lazy-load Firestore-heavy routes further. |
| K13 | Cycles | Completing a cycle rolls over at most 499 active issues (Firestore transaction limit); larger cycles show an error. | Low | Server-side batched rollover. |
| K19 | Webhooks | A prolonged queue or Firestore outage can exhaust task dispatch retries before YG records a terminal outcome. The pending record expires through Firestore TTL. | Low | Investigate a manual replay and recovery workflow. |
| K21 | Automations | No MCP tools for automations (REST + web UI only). The run log shows the issue id, not its identifier. Conditions on custom fields are not supported. | Low | Add read-only MCP listing; resolve identifiers in the run log. |
| K24 | Integrations | Comments imported before linked accounts existed don't record the remote author, so linking that person later doesn't re-attribute them (new imports do). Re-attribution covers up to 5,000 synced issues per integration. | Low | Backfill on next full re-import if needed. |
| K23 | Integrations | Linear/Plane sync covers issues and comments only (not projects/modules, cycles, relations other than parent, attachments, reactions, custom fields). Linear has one assignee; Plane estimates and Linear start dates aren't mapped. Plane descriptions convert Markdown ↔ HTML lossily. Comments posted from YG appear remotely as the API-key owner with a "Name (via YG)" line. Without webhooks (emulators, or a key without admin rights) changes arrive by the 5-minute poll, and Plane comment edits/archiving are only seen via webhooks or when the item changes. Not yet tried against real Linear/Plane accounts or production. | Medium | Validate with real accounts after deploy (needs owner's keys); extend fields on demand. See docs/INTEGRATIONS.md. |
| K22 | Attachments | Web UI, MCP operations, automatic cleanup of abandoned reservations and issue purge are deferred. JSON export includes metadata only and restore skips attachments. | Low | Web integration and attachment lifecycle follow-up. |

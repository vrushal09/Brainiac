<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Architecture Decision Records

<p>
  Brainiac documentation.
</p>

<br>

| # | Date | Decision | Why | Alternatives rejected |
|---|---|---|---|---|
| D1 | 2026-12-07 | Firebase-native (Firestore, Auth, Functions, Hosting) | Owner requirement; real-time + offline built in; low cost at target scale | Postgres/Supabase (needs owner approval) |
| D2 | 2026-12-07 | Clean-room implementation; no forks | Plane/Leantime/AppFlowy are AGPL, OpenProject GPL | Forking Plane |
| D3 | 2026-12-07 | Hybrid writes: direct rules-validated writes + callables for privileged ops | Latency and cost for common edits; invariants server-side | All writes via Functions (slow, costly) |
| D4 | 2026-12-07 | Transactional per-team counter for issue numbers, enforced by `getAfter` in rules | Unique IDs without a server round trip | Callable-only creation (slower); random IDs (not human-readable) |
| D5 | 2026-12-07 | Denormalize `teamPrivate` onto issues | Makes list queries provable by rules | Per-doc `get()` in rules (not allowed for queries) |
| D6 | 2026-12-07 | Region `asia-south1` for Functions | Co-located with existing Firestore | us-central1 (cross-region latency/egress) |
| D7 | 2026-12-07 | Epoch-ms numbers for timestamps; Markdown text | Portability across stores and APIs | Firestore Timestamp type |
| D8 | 2026-12-07 | MCP SDK v2 (`@modelcontextprotocol/server`), stateless Streamable HTTP | v1 is in maintenance; stateless fits Functions | v1 SDK; SSE transport |
| D9 | 2026-12-07 | Node 24 runtime, TypeScript pinned ~6.0 | Node 24 is the current Functions LTS; typescript-eslint doesn't support TS 7 yet | TS 7 |
| D10 | 2026-12-07 | Opaque API tokens `ygp_<ws>.<id>.<secret>`, sha256 at rest, scoped | Revocable, auditable, workspace-bound | JWTs (hard to revoke) |
| D11 | 2026-12-07 | Offline persistence only on user-marked trusted devices | Avoid caching company data on shared machines | Always-on persistence |
| D12 | 2026-12-08 | Override `@grpc/grpc-js` ≥1.14.7 under `@firebase/firestore` | Fix high-severity advisories without downgrading Firebase | `npm audit fix --force` (downgrades to firebase 9) |
| D13 (replaced 2026-12-22: AGPL-3.0-only with credit terms, see NOTICE.md) | 2026-12-08 | License: proprietary, all rights reserved (default for private repo) | Owner can relicense; safest default | MIT/Apache (owner decision) |
| D14 | 2026-12-08 | Title/ID prefix-token search only (no external index yet) | No external data transfer or extra cost without approval | Typesense/Algolia now |

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
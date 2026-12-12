# Architecture

Everything runs on one PC.

```
web app (apps/web) ──HTTP + change stream──> server ──> localdb (memory + SQLite)
desktop app (apps/desktop) runs the server         └──> files/ in the data folder
MCP / REST clients, yg-runner ─────────────────────┘
```

- **Database** (`packages/localdb`): documents addressed by path (`workspaces/{ws}/issues/{id}`), queries, batches and optimistic transactions. Loaded into memory at start; each commit is one SQLite transaction. One process owns the file.
- **Server** (`server`): `src/app.ts` is the HTTP surface. `src/platform/` provides actions, document triggers, schedules, the retry queue, the local user and file storage. Trigger and queue work lives in memory, so work pending when the app closes is not resumed (webhook deliveries stay recorded).
- **Live updates**: the server streams the names of changed collections; the page re-runs the queries it is showing.
- **Security**: loopback only, Host and Origin checks, and a session token that the server hands to its own page. The page's direct writes are not validated field by field; records starting with `_` are server-only.
- **Needs the internet**: Linear/Plane sync, outbound webhooks and AI agent runs talk to their services when you set them up. Receiving Linear/Plane webhooks needs a tunnel (`YG_PUBLIC_URL`); without it, sync polls every 5 minutes.

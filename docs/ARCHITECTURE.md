<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Architecture

<p>
  Brainiac documentation.
</p>

<br>

Everything runs on one PC; signed-in data is shared through Firestore (docs/FIREBASE.md).

```
web app (apps/web) ──HTTP + change stream──> server ──> localdb (memory + SQLite)
desktop app (apps/desktop) runs the server         └──> files/ in the data folder
MCP / REST clients, brainiac-runner ─────────────────────┘
```

- **Database** (`packages/localdb`): documents addressed by path (`workspaces/{ws}/issues/{id}`), queries, batches and optimistic transactions. Loaded into memory at start; each commit is one SQLite transaction. One process owns the file.
- **Server** (`server`): `src/app.ts` is the HTTP surface. `src/platform/` provides actions, document triggers, schedules, the retry queue, the local user and file storage. Trigger and queue work lives in memory, so work pending when the app closes is not resumed (webhook deliveries stay recorded).
- **Live updates**: the server streams the names of changed collections; the page re-runs the queries it is showing.
- **Security**: loopback only, Host and Origin checks, and a session token that the server hands to its own page. The page's direct writes are not validated field by field; records starting with `_` are server-only.
- **Needs the internet**: GitHub (docs/GITHUB.md), outbound webhooks and AI agent runs talk to their services when you set them up.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

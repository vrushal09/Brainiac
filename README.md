<img src="./.github/readme/banner.webp" alt="Brainiac: local-first project management. Your work, your control." width="100%">

<img src="./.github/readme/intro.webp" alt="Issues, roadmap and docs that live on your PC, with no account and no cloud. Claude Code works alongside you through the desktop app, a REST API and an MCP server." width="100%">

### Features

<img src="./.github/readme/features.webp" alt="Issues and boards, roadmap and views, project docs, inbox, command palette, Claude Code sessions, MCP server and REST API, GitHub pull requests." width="100%">

## Technical details

| Folder | What it is |
|---|---|
| `packages/domain` | Pure TypeScript domain: types, input schemas, roles and logic |
| `packages/localdb` | The database: documents in memory, written through to SQLite (`node:sqlite`) |
| `server` | Local server for the web app, its data and files, REST `/api/v1` and MCP `/mcp` |
| `apps/web` | React 19, Vite 8 and Tailwind CSS 4 app |
| `apps/desktop` | Electron app for Windows ([docs/DESKTOP.md](docs/DESKTOP.md)) |
| `packages/mcp` | MCP server over stdio (`yg-mcp`), using a scoped API token |
| `packages/runner` | `yg-runner` device agent ([docs/AGENT_RUNS.md](docs/AGENT_RUNS.md)) |

- **Local only.** No sign-in, cloud database or hosting. The server listens on the loopback address and checks Host, Origin and the session token.
- **Your data** is a SQLite file plus uploaded files in `%LOCALAPPDATA%\YG`. Brainiac copies the database into `backups\` there once a day and keeps the last 30. To restore one, close the app, copy it over `yg.db` and delete `yg.db-wal` and `yg.db-shm`. Uploaded files are copied to `backups\files` too. Updates replace the app, not this folder. Run one copy of the app at a time.
- **Updates.** Every push to `main` publishes a Windows installer, and the installed app picks it up. The repository is private, so sign in once with `gh auth login`.

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Backlog: [docs/PROGRESS.md](docs/PROGRESS.md). Some other documents in `docs/` predate the move off Firebase.

## Setup

**Requirements:** Node.js 24.

```bash
npm install
npm run dev                    # http://localhost:5173
```

The built app: `npm run build` then `npm start` (http://localhost:47100), or `npm run desktop`.

Checks: `npm test`, `npm run test:integration`, `npm run typecheck`, `npm run lint`.

## License

Proprietary, all rights reserved. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

<a href="https://github.com/pixnarystudio"><img src="./.github/readme/footer.webp" alt="A product by Pixnary Studio. Proudly built in India." width="100%"></a>

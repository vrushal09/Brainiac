# vBot — Your Work. Your Control.

A fast, keyboard-first project management platform that runs entirely on your PC: issues with human-readable IDs (`ENG-101`), projects, cycles, boards, docs, inbox, a REST API and an official MCP server so AI agents can work alongside your team.

> Status: pre-release. See [docs/PROGRESS.md](docs/PROGRESS.md).

## Features (implemented)
- No sign-in and no cloud account: one user, data in `%LOCALAPPDATA%\\YG` (a SQLite file plus uploaded files)
- Issues: unique per-team IDs under concurrency, status/priority/assignees/labels/project/due date/estimate, sub-issues, relations (blocks/relates/duplicates; via API/MCP), comments with @mentions, server-written activity history
- List (virtualized) and board (drag-and-drop) layouts, filters, grouping, ordering, bulk actions
- Triage: keyboard review of incoming issues (guests' issues land there), accept/decline
- Cycles with burndown and rollover, calendar, timeline, roadmap, saved/shared views
- Real-time updates, inbox notifications, favorites, recents, command palette (⌘K), keyboard shortcuts (`?`)
- Projects with health and progress; Markdown docs/wiki with version history and conflict detection
- Settings: teams, labels, API tokens, audit log, import & export (JSON backup/restore, CSV, Linear and Jira import), signed outbound webhooks, GitHub repositories and pull requests through your GitHub CLI sign-in
- REST API `/api/v1` with OpenAPI; MCP server — stdio (`yg-mcp`) and remote Streamable HTTP (`/mcp`, `/mcp/readonly`) — with scoped API tokens

In progress / planned: automations, custom fields UI, OAuth for remote MCP. See [docs/ROADMAP.md](docs/ROADMAP.md) and [docs/KNOWN_ISSUES.md](docs/KNOWN_ISSUES.md).

## Quick start
Requires Node 24.

```bash
npm install
npm run dev                  # http://localhost:5173
```
Or run the built app: `npm run build` then `npm start` (http://localhost:47100), or `npm run desktop`.

Back up vBot by copying its data folder while the app is closed. Run one copy at a time: the desktop app and `npm start` share the same data.

## Tests
```bash
npm test                     # unit tests
npm run test:integration     # REST, MCP and server behaviour on a throwaway database
```

## Repository layout
`packages/domain` (pure TS domain + RBAC) · `packages/localdb` (SQLite-backed database) · `server` (local server) · `apps/web` (React SPA) · `apps/desktop` (Electron) · `packages/mcp` · `packages/runner` · `docs/`. Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

Other documents in `docs/` were written before the move off Firebase and may still describe the old hosted setup.

## License
Proprietary — all rights reserved. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

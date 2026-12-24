# Brainiac — Agent Instructions (Claude, Codex, and any coding agent)

Brainiac ("Your Work. Your Control.") is a local-first AI automation workflow app: everything runs and is stored on the user's PC.
CLAUDE.md is a pointer to this file; keep a single source of truth here.
The app was called vBot. Internal names keep the old spelling on purpose, so that data, updates and cloud files stay where they are: `YG` / `@yg/*`, the desktop `appId` and `YG.exe`, `vbot-agent`, the ImageKit `/vbot` folder.

## Layout (npm workspaces)
| Path | What |
|---|---|
| `packages/domain` | Pure TS domain: types, zod input schemas, RBAC (`roles.ts`), logic. No database access. |
| `packages/localdb` | The database: documents in memory, written through to SQLite (`node:sqlite`). `admin.ts` for the server, `client.ts` for the page. |
| `server` | Local server: serves the web app, its data, actions and files, REST `/api/v1` and MCP `/mcp`. Triggers and schedules run in-process (`src/platform/`). |
| `apps/web` | React 19 + Vite 8 + Tailwind 4 SPA. |
| `apps/desktop` | Electron app that runs the server and shows the web app (`npm run desktop`). See `docs/DESKTOP.md`. |
| `packages/mcp` | Brainiac MCP server (stdio) calling the REST API with a scoped token. MCP SDK **v2** (`@modelcontextprotocol/server`), not v1. |
| `packages/runner` | `yg-runner` device agent. See `docs/AGENT_RUNS.md`. |
| `docs/` | Project docs. `docs/PROGRESS.md` = open items and limitations. |

## Rules
1. **Local server**: no cloud hosting. Firebase (Google/GitHub sign-in, sharing through Firestore) is optional, off unless chosen, and uses the person's own project; ImageKit (file backup) is optional (`docs/FIREBASE.md`). The server listens on the loopback address and checks Host, Origin and the session token; keep it that way.
2. Every action, API and MCP handler calls the helpers in `server/src/core/authz.ts`.
3. **No secrets in git.** Keys are generated into the data folder (`%LOCALAPPDATA%\YG`).
4. Automated tests use a throwaway database (`server/vitest.config.ts`), never the real data folder.
5. **No fake functionality.** If something is not done, it doesn't ship in the UI, and it is listed in `docs/PROGRESS.md`.
6. Queries have a limit or a bounded filter.
7. Business logic goes in `packages/domain` with unit tests.
8. TypeScript strict, pinned TS ~6.0.
9. **Never lose the user's data.** A change to storage, the data folder or a replacement of the app carries existing data over (uploads included) before the old copy goes. Daily backups: `packages/localdb/src/backup.ts`.

10. **UI work shows a preview.** Any change to screens, components or styling comes with a Markdown document in `docs/` that embeds screenshots of the result (saved in `docs/media/`, written as `![caption](media/name.png)`). Brainiac shows it on the Documents page after the task.

## Commands
```bash
npm install
npm run dev                # server on :47100 and web on http://localhost:5173
npm run build && npm start # the built app on http://localhost:47100
npm run desktop            # desktop app
npm test                   # unit tests
npm run test:integration   # server integration tests
npm run typecheck && npm run lint
```

## Conventions
- Timestamps stored as epoch **milliseconds** (numbers) for portability; 
- Dates without time: `YYYY-MM-DD` strings.
- Rich text stored as Markdown.
- Issue numbers: transaction increments `teams/{id}.issueCounter`.
- Commits: Conventional Commits (`feat(web): …`, `fix(rules): …`).

# Contributing

Read [AGENTS.md](AGENTS.md) first — it holds the non-negotiable rules for humans and AI agents alike.

## Workflow
1. Branch from `main` (`feat/…`, `fix/…`). Never force-push `main`.
2. Use the emulators (`npm run emulators`, project `demo-yg`). Never point dev or tests at production.
3. Put business logic in `packages/domain` with unit tests.
4. Server changes need tests in `server/test`.
5. Any Function/API/MCP handler must call the authz helpers in `functions/src/core/authz.ts`.
6. Before opening a PR: `npm run typecheck && npm run lint && npm test && npm run test:rules`, plus `npx playwright test` for UI changes.
7. Conventional Commits (`feat(web): …`, `fix(rules): …`). Update `docs/PROGRESS.md` and `CHANGELOG.md`.

## No fake functionality
If a feature isn't finished, it doesn't appear in the UI. Track it in `docs/PROGRESS.md` and `docs/KNOWN_ISSUES.md`.

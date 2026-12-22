<p align="center">
  <a href="README.md"><img src="./.github/readme/banner.webp" alt="Comic-style header: BRAINIAC, a local-first project manager. Your work. Your control." width="100%"></a>
</p>

<h1 align="center">Contributing</h1>

<p align="center">The rules for humans and AI agents alike.</p>

<p align="center">
  <a href="README.md">Overview</a> &nbsp;·&nbsp;
  <b>Contributing</b> &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a> &nbsp;·&nbsp;
  <a href="LICENSE">License</a>
</p>

---

> [!IMPORTANT]
> Read [AGENTS.md](AGENTS.md) first. It holds the non-negotiable rules.

## 🔁 Workflow
1. Branch from `main` (`feat/…`, `fix/…`). Never force-push `main`.
2. Use the emulators (`npm run emulators`, project `demo-yg`). Never point dev or tests at production.
3. Put business logic in `packages/domain` with unit tests.
4. Server changes need tests in `server/test`.
5. Any Function/API/MCP handler must call the authz helpers in `functions/src/core/authz.ts`.
6. Before opening a PR: `npm run typecheck && npm run lint && npm test && npm run test:rules`, plus `npx playwright test` for UI changes.
7. Conventional Commits (`feat(web): …`, `fix(rules): …`). Update `docs/PROGRESS.md` and `CHANGELOG.md`.

## 🚫 No fake functionality
If a feature isn't finished, it doesn't appear in the UI. Track it in `docs/PROGRESS.md` and `docs/KNOWN_ISSUES.md`.

## 📄 License of contributions
Brainiac is licensed under [AGPL-3.0](LICENSE) with the [additional terms](NOTICE.md). By opening a pull request you:

1. confirm that you wrote the contribution, or have the right to submit it;
2. license it under those same terms; and
3. also grant Mehta Vrushal a perpetual, worldwide, royalty-free, irrevocable license to use, modify, sublicense and distribute it under any other license, including a commercial one.

You keep the copyright in your contribution.

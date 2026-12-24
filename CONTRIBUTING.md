<a href="README.md"><img src=".github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src=".github/readme/i-git-pull-request.svg" width="20" alt=""> Contributing

<p>
  The rules for humans and AI agents alike.
</p>

<br>

> [!IMPORTANT]
> Read [AGENTS.md](AGENTS.md) first. It holds the non-negotiable rules.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Workflow
1. Branch from `main` (`feat/…`, `fix/…`) and open a pull request; direct pushes to `main` are rejected ([RULES.md](RULES.md)).
2. Tests use a throwaway database. Never point them at your real data folder.
3. Put business logic in `packages/domain` with unit tests.
4. Server changes need tests in `server/test`.
5. Any action, API or MCP handler must call the authz helpers in `server/src/core/authz.ts`.
6. Before opening a PR: `npm run typecheck && npm run lint && npm test && npm run test:integration`. After changing `firestore.rules`, also `npm run test:rules`.
7. Conventional Commits (`feat(web): …`, `fix(rules): …`). Update `docs/PROGRESS.md` and `CHANGELOG.md`.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> No fake functionality
If a feature isn't finished, it doesn't appear in the UI. Track it in `docs/PROGRESS.md`.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> License of contributions
Brainiac is licensed under [AGPL-3.0](LICENSE) with the [additional terms](NOTICE.md). By opening a pull request you:

1. confirm that you wrote the contribution, or have the right to submit it;
2. license it under those same terms; and
3. also grant Mehta Vrushal a perpetual, worldwide, royalty-free, irrevocable license to use, modify, sublicense and distribute it under any other license, including a commercial one.

You keep the copyright in your contribution.

<br>

<p>
  <a href="README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <b>Contributing</b> &nbsp;&nbsp;&nbsp;&nbsp; <a href="SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="NOTICE.md">Notice</a>
</p>

<p>
  <img src=".github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

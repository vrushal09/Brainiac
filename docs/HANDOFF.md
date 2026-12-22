<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Handoff — resume point

<p>
  Brainiac documentation.
</p>

<br>

> 2026-12-12: the Linear and Plane connections were removed, and GitHub now uses the GitHub CLI sign-in (docs/GITHUB.md). Older notes below that mention them are history.

**Team mode (2026-12-16):** shared records go through Firestore with each person's own sign-in; see docs/TEAM_MODE.md for what is shared and what runs where. **Firebase Functions have been removed** (local server + SQLite; see ARCHITECTURE.md). Notes below about production, emulators and deploys are history. Not yet done: a check in a real browser, rewriting the removed end-to-end tests, and updating the older docs.

Last updated: 2026-12-19.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Where things are
- `main` has: domain, rules + indexes, functions (callables, triggers, REST API, remote MCP with OAuth 2.1), the web app (issues, board, planning views, triage, docs, inbox with agent approvals, attachments, custom fields, settings incl. workflow editor, custom fields, automations, webhooks, import & export, API tokens + connected apps), the MCP stdio package, CI, seed/bootstrap scripts, and docs. Verified test status: see PROGRESS.md.
- Security review (docs/SECURITY_REVIEW.md): all high findings and YG-06, 07, 09 and 11–19 are fixed (YG-18 with T-ATTACH). YG-08 and YG-10 are partly fixed.
- **Production is live** at https://yg-project-management.web.app (see DEPLOYMENT.md for what was deployed and first-deploy gotchas). Earlier note: Firebase project `yg-project-management` is on Blaze; Firestore (default) exists in asia-south1; Google sign-in enabled; web app "YG Web" registered. Deploy requires owner approval. Rollout checklist (DEPLOYMENT.md): TTL policies (incl. `oauthExpireAt`, webhook/automation TTLs), index deploy, Cloud Tasks queue for webhooks, a private default Storage bucket with versioning off for attachments, Hosting rewrites for `/oauth/*`, replacing pre-YG-11 PATs, then validating OAuth with a real MCP client.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> In flight
- **T-UX-SIDEBAR-2** (PR #13, **deployed 2026-12-10**, hosting only): sidebar team/project menus, theme switch, All workspaces board layout. Dependabot PR #1 (@types/node 26) closed: types must match the Node 24 runtime; dependabot now ignores @types/node major bumps.
- **T-AGENT-RUNS** (PR #11, **deployed 2026-12-10**, see DEPLOYMENT.md): YG becomes the control plane for coding agents on the team's devices, replacing the Linear → Paradev automation. Design and setup in docs/AGENT_RUNS.md. Devices can run work through Paradev or plain Claude Code/Codex (command adapter). Next: install `yg-runner` on the Mac mini, map the Seven12 Paradev project, and add a "In Progress → Start coding agent" automation.
- Sidebar/board UX + Linear link-form fix (T-UX-SIDEBAR) merged and hosting deployed 2026-12-09.
- PR #6 (T-WORKSPACE-ADMIN, T-DASHBOARD, T-MIGRATE) merged and **deployed 2026-12-09** (DEPLOYMENT.md).
- Validate T-MIGRATE against a real Plane workspace: cycles/modules/pages/relations/attachments endpoints are best-effort and report "unsupported" on 404.
- T-INTEGRATIONS (PR #2): Linear & Plane two-way sync, **live since 2026-12-09** (docs/INTEGRATIONS.md). `INTEGRATION_KEY` secret v1 created. Waiting on the owner's first real connection; watch `integrations*` function logs for errors.
- Previously in flight: nothing. Codex workers for T-AUTOMATIONS (`ef3a9f4a…`) and T-ATTACH (`beba8a93…`) finished; both reviewed and merged by the lead.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Next up (in order)
2. T-AI: optional AI provider abstraction, off by default, server-side keys only, explicit per-workspace opt-in (never sends data without configuration).
3. T-A11Y-VISUAL: visual regression baselines generated on Linux CI.
4. Remaining YG-08 / YG-10 hardening; read-only MCP listing for automations and attachments (K21).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Local dev gotchas
- Use Node 24 + JDK 21: `export JAVA_HOME=/opt/homebrew/opt/openjdk@21 PATH=/opt/homebrew/opt/node@24/bin:/opt/homebrew/opt/openjdk@21/bin:$PATH`.
- Emulator ports moved (8080/5000 busy): Firestore 8180, Auth 9099, Functions 5101, UI 4100, Hub 4400.
- After `npm run build -w functions`, **restart the emulators**. A running Functions emulator picks up changed code but not newly added functions.
- Integration: `npm run test:integration -w functions` locally (needs `FIREBASE_STORAGE_EMULATOR_HOST=127.0.0.1:9199` too); CI uses `npm run test:emulators` (two emulator sessions; webhooks/attachments run without Functions).
- Functions integration and rules tests run against the running emulators and clear data. For the perf E2E, restart the emulators with `--import=.e2e-seed` (see TESTING.md). Don't seed into emulators that are running Functions.
- The first E2E sign-in after an emulator restart sometimes hangs in the Auth emulator popup; the helper retries, and CI retries once.
- To run a second local stack beside one that's already running, start the emulators with a copy of firebase.json using other ports and a `demo-*` project, then start the web app with `VITE_DEV_PORT`, `VITE_EMULATOR_PROJECT`, `VITE_EMULATOR_AUTH_PORT`, `VITE_EMULATOR_FIRESTORE_PORT` and `VITE_EMULATOR_FUNCTIONS_PORT` (CSP follows them). Rules tests accept `RULES_PROJECT`.
- gcloud's active account is a different identity; pass `--account` explicitly for this project.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
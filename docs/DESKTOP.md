<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Brainiac desktop app (apps/desktop)

<p>
  Brainiac documentation.
</p>

<br>

An Electron window on the Brainiac web app, plus Claude Code on the same PC. Run it from the repository:

```bash
npm install
npm run desktop   # builds domain, web and desktop, then opens the app
```

The installed app runs on `http://localhost:47101`. Development builds use port 47100. An explicit `YG_PORT` overrides either default. Data stays in `%LOCALAPPDATA%\YG`.

### Installing alongside TARKON on Windows

The old installers shared a Windows registration and installation directory. If the old Brainiac is still installed, close it and uninstall that copy before installing TARKON. Leave an existing TARKON installation in place. Install the new Brainiac build and re-pin its shortcut if needed.

Keep both the Brainiac app ID and packaged name distinct from TARKON. The packaged name determines the one-click install folder and update cache. Brainiac imports preferences and repository paths from the shared profile into `%APPDATA%\Brainiac` once. The original profile stays intact. Reconnect devices in Settings because the old credentials can belong to either app. Update external API, runner and MCP clients to port 47101.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> What it does

- **Settings → Integrations → AI integration** (desktop only): one button each for Claude Code and Codex.
  Clicking it signs in with the CLI's own page if needed and makes it the one in use (saved on this PC).
  How Brainiac uses the chosen provider is still to be decided.
- **Work on this with Claude** (issue page, when Claude Code is in use): opens a new session with the issue
  written as the first message. Nothing is sent until you press Send.
- Session contents stay on the PC.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> How it works

- `sessions.ts` reads `<config dir>/projects/*/<id>.jsonl`. `claude.ts` runs
  `claude -p --output-format stream-json [--resume <id>]` in the session's folder.
- The page can't pass programs or arbitrary paths: only an account, a session id, or a folder chosen in the
  app's own dialog (or one that already has a session). "Edit and run commands" asks in a native dialog first.
- `ANTHROPIC_API_KEY` is removed from Claude's environment so usage stays on the signed-in subscription.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Permissions

| Choice | Claude may |
|---|---|
| Read only | read and plan |
| Edit files (default) | also change files |
| Edit and run commands | also run any shell command without asking again |

There are no per-tool approval prompts yet: anything outside the chosen permission is refused.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Not done yet

- Codex: can be connected and chosen, but there is no Codex session or chat screen.
- Agent runs (`docs/AGENT_RUNS.md`) are separate: the app doesn't claim or report them, so a conversation
  started from an issue does not update the issue.
- Don't continue a session here while it is running somewhere else; both would write to the same file.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Releases and updates

Windows only. Every push to `main` runs `.github/workflows/release.yml`, which builds version `0.1.N` (`N` is the
workflow run number, shown in the sidebar) and publishes release `v0.1.N` marked **Latest**.

The installed app checks the latest release at start and every five minutes, downloads a newer one in the background,
and installs it when the app closes, or at once from the icon beside the build number. The icon appears only once the
download has finished. What the updater did is in `update.log` in the app's data folder (`%APPDATA%`).

Closing the window while an agent run or workflow is working hides Brainiac in the tray; it quits by itself once the
work is done, or at once from the tray menu (which stops the work). Why the app closed is recorded in `app.log`, beside
`update.log`.

A public repository needs no sign-in. For a private one (a private fork), the app asks the GitHub CLI on this PC for access: run `gh auth login` once.

Install the first build by hand from the Releases page. The installer is not signed, so Windows SmartScreen asks to
confirm (More info → Run anyway).

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

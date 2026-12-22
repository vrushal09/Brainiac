<p align="center">
  <a href="README.md"><img src="./.github/readme/banner.webp" alt="Comic-style header: BRAINIAC, a local-first project manager. Your work. Your control." width="100%"></a>
</p>

<h3 align="center">A project manager that runs on your PC</h3>

<p align="center">Issues, roadmap and docs stay on your machine, and AI coding agents work the board alongside you.</p>

<p align="center">
  <a href="https://github.com/vrushal09/Brainiac/releases/latest"><b>⬇️ Download for Windows and Android</b></a>
</p>

<p align="center">
  <a href="#-features">Features</a> &nbsp;·&nbsp;
  <a href="#-setup">Setup</a> &nbsp;·&nbsp;
  <a href="#-technical-details">Technical details</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contributing</a> &nbsp;·&nbsp;
  <a href="SECURITY.md">Security</a> &nbsp;·&nbsp;
  <a href="LICENSE">License</a>
</p>

---

## ✨ Features

<table>
  <tr>
    <td width="50%" valign="top"><h3>📋 Issues and boards</h3>
      Teams, labels, statuses and your own workflow.</td>
    <td width="50%" valign="top"><h3>🗺️ Roadmap and views</h3>
      Plan projects and save the filters you use.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>📝 Project docs</h3>
      Markdown, with images and videos.</td>
    <td width="50%" valign="top"><h3>⌨️ Inbox and command palette</h3>
      Catch up and jump anywhere.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>🤖 AI agents</h3>
      Claude Code, Codex and Antigravity pick up tasks assigned to them. <a href="docs/AGENT_RUNS.md">Agent runs</a></td>
    <td width="50%" valign="top"><h3>🔀 GitHub pull requests</h3>
      Opened from agent work and linked to the issue.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><h3>🔌 MCP server and REST API</h3>
      Scoped tokens for your own tools.</td>
    <td width="50%" valign="top"><h3>📱 Mobile companion</h3>
      <code>brainiac_mobile</code>: tasks, inbox and live agent chat on Android, through Cloud host. <a href="docs/MOBILE.md">Mobile</a></td>
  </tr>
</table>

## 🏠 Local or cloud, chosen on first run

<table>
  <tr>
    <td width="50%" valign="top"><h3>💻 Local host</h3>
      Everything stays on this PC. No account, no cloud.</td>
    <td width="50%" valign="top"><h3>☁️ Cloud host</h3>
      Connect a Firebase project to sign in with Google and share a workspace with your team. <a href="docs/TEAM_MODE.md">Team mode</a></td>
  </tr>
</table>

## 🚀 Setup

**Requirements:** Node.js 24.

```bash
npm install
npm run dev                    # http://localhost:5173
```

The built app: <code>npm run build</code> then <code>npm start</code> (http://localhost:47100), or <code>npm run desktop</code>.

Checks: <code>npm test</code>, <code>npm run test:integration</code>, <code>npm run typecheck</code>, <code>npm run lint</code>.

## 🧩 Technical details

<details>
<summary><b>Folders, data, backups and updates</b></summary>
<br>

| Folder | What it is |
|---|---|
| `packages/domain` | Pure TypeScript domain: types, input schemas, roles and logic |
| `packages/localdb` | The database: documents in memory, written through to SQLite (`node:sqlite`) |
| `server` | Local server for the web app, its data and files, REST `/api/v1` and MCP `/mcp` |
| `apps/web` | React 19, Vite 8 and Tailwind CSS 4 app |
| `apps/desktop` | Electron app for Windows ([docs/DESKTOP.md](docs/DESKTOP.md)) |
| `apps/mobile` | Android companion app connected via Firebase ([docs/MOBILE.md](docs/MOBILE.md)) |
| `packages/mcp` | MCP server over stdio (`yg-mcp`), using a scoped API token |
| `packages/runner` | `yg-runner` device agent ([docs/AGENT_RUNS.md](docs/AGENT_RUNS.md)) |

- **Local first.** The app and its server run on your PC. The server listens on the loopback address and checks Host, Origin and the session token. In **Local host** mode, nothing leaves your machine; in **Cloud host** mode, sign-in and sharing go through Firebase, and ImageKit file backup is optional ([docs/FIREBASE.md](docs/FIREBASE.md)).
- **Your data** is a SQLite file plus uploaded files in `%LOCALAPPDATA%\YG`. Brainiac copies the database into `backups\` there once a day and keeps the last 30. To restore one, close the app, copy it over `yg.db` and delete `yg.db-wal` and `yg.db-shm`. Uploaded files are copied to `backups\files` too. Updates replace the app, not this folder. Run one copy of the app at a time.
- **Updates.** Every push to `main` publishes a Windows installer and Android APK, and the installed app picks updates up automatically. No GitHub sign-in is needed.

Architecture: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Backlog: [docs/PROGRESS.md](docs/PROGRESS.md).

</details>

## 📄 License

Brainiac is open source under [AGPL-3.0](LICENSE). Copyright (c) 2026 Mehta Vrushal.

- You may use, change and share it. If you share a changed version, or let people use one over a network, you must offer them its source under the same license.
- Keep the credit: copies and changed versions must show "Based on Brainiac by Mehta Vrushal" with a link to this repository.
- The license does not let you use the Brainiac name or logo for your own product.

The exact terms are in [NOTICE.md](NOTICE.md). Libraries keep their own licenses: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

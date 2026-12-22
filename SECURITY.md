<p align="center">
  <a href="README.md"><img src="./.github/readme/banner.webp" alt="Comic-style header: BRAINIAC, a local-first project manager. Your work. Your control." width="100%"></a>
</p>

<h1 align="center">Security Policy</h1>

<p align="center">How to report a problem, and how Brainiac is protected.</p>

<p align="center">
  <a href="README.md">Overview</a> &nbsp;·&nbsp;
  <a href="CONTRIBUTING.md">Contributing</a> &nbsp;·&nbsp;
  <b>Security</b> &nbsp;·&nbsp;
  <a href="LICENSE">License</a>
</p>

---

## 📣 Reporting a vulnerability
> [!CAUTION]
> Do not open a public issue.

Report privately via GitHub's **Security → Report a vulnerability** on this repository. Include steps to reproduce, affected component (rules, functions, API, MCP, web), and impact. We aim to acknowledge within 3 business days.

## ✅ Supported versions
Only the latest `main` / latest production deploy receives fixes.

## 🛡️ Practices
- The server listens on the loopback address only and checks Host, Origin and a per-install session token; every action, API and MCP handler authorizes. Anything running as your user can read the data folder.
- No secrets in git; server secrets in Secret Manager. API tokens are stored only as sha256 hashes.
- Dependency auditing in CI (`npm audit`).
- Threat model and known gaps: [docs/SECURITY.md](docs/SECURITY.md).

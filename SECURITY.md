<a href="README.md"><img src=".github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src=".github/readme/i-shield.svg" width="20" alt=""> Security Policy

<p>
  How to report a problem, and how Brainiac is protected.
</p>

<br>

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Reporting a vulnerability
> [!CAUTION]
> Do not open a public issue.

Report privately via GitHub's **Security → Report a vulnerability** on this repository. Include steps to reproduce, affected component (rules, functions, API, MCP, web), and impact. We aim to acknowledge within 3 business days.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Supported versions
Only the latest `main` / latest production deploy receives fixes.

## <img src=".github/readme/i-book-open.svg" width="20" alt=""> Practices
- The server listens on the loopback address only and checks Host, Origin and a per-install session token; every action, API and MCP handler authorizes. Anything running as your user can read the data folder.
- No secrets in git; server secrets in Secret Manager. API tokens are stored only as sha256 hashes.
- Dependency auditing in CI (`npm audit`).
- Threat model and known gaps: [docs/SECURITY.md](docs/SECURITY.md).

<br>

<p>
  <a href="README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <b>Security</b> &nbsp;&nbsp;&nbsp;&nbsp; <a href="LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="NOTICE.md">Notice</a>
</p>
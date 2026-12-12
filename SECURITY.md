# Security Policy

## Reporting a vulnerability
Do not open a public issue. Report privately via GitHub's **Security → Report a vulnerability** on this repository. Include steps to reproduce, affected component (rules, functions, API, MCP, web), and impact. We aim to acknowledge within 3 business days.

## Supported versions
Only the latest `main` / latest production deploy receives fixes.

## Practices
- The server listens on the loopback address only and checks Host, Origin and a per-install session token; every action, API and MCP handler authorizes. Anything running as your user can read the data folder.
- No secrets in git; server secrets in Secret Manager. API tokens are stored only as sha256 hashes.
- Dependency auditing in CI (`npm audit`, Dependabot).
- Threat model and known gaps: [docs/SECURITY.md](docs/SECURITY.md).

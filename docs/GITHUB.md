# GitHub connection

Settings → Integrations → **Connect with GitHub** signs in with OAuth's device flow: vBot shows a code, you approve it
on github.com. No client secret, callback address or tunnel is needed. The token (scope `repo`) is stored encrypted in
the data folder and used to list your repositories and to raise, check and merge pull requests for agent runs.

One-time setup: [register an OAuth app](https://github.com/settings/applications/new), tick **Enable Device Flow**, and
paste its Client ID into the sign-in dialog (or set `YG_GITHUB_CLIENT_ID`).

Disconnect forgets the token on this PC. To revoke it at GitHub: Settings → Applications → Authorized OAuth Apps.

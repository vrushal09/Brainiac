# GitHub connection

Brainiac uses the [GitHub CLI](https://cli.github.com) signed in on this PC (GitHub's own OAuth sign-in), as the earlier
Assistant did. Settings → Integrations → **Connect with GitHub** connects at once when the CLI is signed in. When it is not, Brainiac starts
the CLI's browser sign-in: the one-time code is copied for you to paste on the page that opens.

Brainiac stores no token: it asks the CLI for it when it lists your repositories or raises, checks and merges pull
requests for agent runs. Disconnect stops Brainiac using it; the CLI stays signed in (`gh auth logout` signs it out).

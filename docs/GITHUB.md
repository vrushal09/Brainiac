# GitHub connection

vBot uses the [GitHub CLI](https://cli.github.com) signed in on this PC (GitHub's own OAuth sign-in), as the earlier
Assistant did. Run `gh auth login` once, then Settings → Integrations → **Connect with GitHub**.

vBot stores no token: it asks the CLI for it when it lists your repositories or raises, checks and merges pull
requests for agent runs. Disconnect stops vBot using it; the CLI stays signed in (`gh auth logout` signs it out).

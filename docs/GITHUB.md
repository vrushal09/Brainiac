<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> GitHub connection

<p>
  Brainiac documentation.
</p>

<br>

Brainiac uses the [GitHub CLI](https://cli.github.com) signed in on this PC (GitHub's own OAuth sign-in), as the earlier
Assistant did. Settings → Integrations → **Connect with GitHub** connects at once when the CLI is signed in. When it is not, Brainiac starts
the CLI's browser sign-in: the one-time code is copied for you to paste on the page that opens.

Brainiac stores no token: it asks the CLI for it when it lists your repositories or raises, checks and merges pull
requests for agent runs. Disconnect stops Brainiac using it; the CLI stays signed in (`gh auth logout` signs it out).

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

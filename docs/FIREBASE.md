<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Firebase and ImageKit

<p>
  Brainiac documentation.
</p>

<br>

The cloud is optional and off by default. A **Cloud host** uses your own Firebase project: you set it up once, and
your teammates join with a team key (details and limits: `docs/TEAM_MODE.md`). Your data stays in your project.

- **Sign-in:** the app opens a page on Firebase Hosting in your browser (`hosting/`), which posts the result back to
  the app on the same computer. “Connect with GitHub” is approved on the same page.
- **Data:** Firestore holds the shared records; `firestore.rules` enforces roles. A local copy (`team.db`) keeps
  the app working and syncs both ways.
- **Files:** shared through Firestore. A PC with ImageKit keys also keeps a backup copy there.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Set up the project (once, not per PC)

1. Firebase console → **Firestore Database** → Create database (production mode).
2. **Authentication** → Sign-in method → enable **Google**, and under Email/Password enable **Email link** (for
   invitation emails). For GitHub, create an OAuth app at github.com → Settings → Developer settings, with the
   callback URL Firebase shows, and paste its id and secret.
3. Publish the rules, index and sign-in page: `firebase deploy --only "firestore,hosting" --project <project id>`.
   Redeploy whenever they change. This works on the free plan.

To use another project, put its web settings in `.env` (see `.env.example`; for the installed app,
`%LOCALAPPDATA%\Brainiac\.env`). ImageKit keys go there too; never give them to others.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> First-run setup (desktop app)

A PC with no choice yet asks for **Local host** (no cloud) or **Cloud host** (create with guided steps, or join with a
team key). The choice is kept in `mode.json` in the data folder; an env file still wins over it. A PC that already has
`team.db` or a team sign-in from an earlier version is not asked and keeps the project it used. A run from source follows
the same rule: without a choice or an env file, it stays local.

Profile → General has **Disconnect**: it shows that screen again without deleting anything, with a Reconnect button.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

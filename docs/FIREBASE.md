# Firebase and ImageKit (optional)

With no settings vBot keeps everything on this PC, for one person. With the Firebase web settings, everyone signs in
with Google and can invite others (details and limits: `docs/TEAM_MODE.md`):

- **Sign-in:** the app opens a page on Firebase Hosting in your browser (`hosting/`), which posts the result back to
  the app on the same computer. “Connect with GitHub” is approved on the same page.
- **Data:** Firestore holds the shared records; `firestore.rules` enforces roles. A local copy (`team.db`) keeps
  the app working and syncs both ways.
- **Files:** shared through Firestore. A PC with ImageKit keys also keeps a backup copy there.

## Set up (once)

1. Firebase console → **Firestore Database** → Create database (production mode).
2. **Authentication** → Sign-in method → enable **Google**, and under Email/Password enable **Email link** (for
   invitation emails). For GitHub, create an OAuth app at github.com → Settings → Developer settings, with the
   callback URL Firebase shows, and paste its id and secret.
3. Publish the rules, index and sign-in page: `firebase deploy --only "firestore,hosting" --project <project id>`.
   This works on the free plan.
4. Put the web settings in `.demo.env` or `.env` (see `.env.example`); for the installed app,
   `%LOCALAPPDATA%\YG\.env`. Each person needs the same web settings; they are not secrets.
5. Only on your own PC, to bring your existing data along: **Project settings** → Service accounts → Generate new
   private key, keep it outside the repository and set `FIREBASE_SERVICE_ACCOUNT` to its path.
6. Restart vBot, press “Continue with Google”, then invite people from Settings → Members.

ImageKit (optional): copy the public key, private key and URL endpoint from its Developer options.

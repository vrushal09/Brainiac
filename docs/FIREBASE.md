# Firebase and ImageKit (optional)

With no settings vBot keeps everything on this PC. With them:

- **Sign-in:** Google, through Firebase Authentication. The app opens a page on Firebase Hosting in your browser
  (`hosting/`), which posts the result back to the app on the same computer. The first Google account to sign in owns this vBot
  (or set `VBOT_ALLOWED_EMAIL`). Data made before sign-in was turned on stays with that owner.
- **Data:** Firestore holds every record (workspaces, projects and their settings, issues, users …) under the same
  paths the server uses. The SQLite file stays as the working copy: changes are saved there first and then copied,
  so they survive being offline. At start the server takes the Firestore copy, so another PC with the same project
  sees the same data. Two PCs running at the same time do not see each other's changes until a restart.
- **GitHub:** “Connect with GitHub” is approved on the same hosted page. The token stays in the data folder.
- **Files:** uploads are copied to ImageKit as private files.

## Set up (once)

1. Firebase console → **Firestore Database** → Create database (production mode).
2. **Authentication** → Sign-in method → enable **Google**. Then enable **GitHub**: create an OAuth app at
   github.com → Settings → Developer settings, with the callback URL Firebase shows, and paste its id and secret.
3. **Project settings** → Service accounts → Generate new private key. Keep the file outside the repository.
4. Publish the rules and the sign-in page: `firebase deploy --only "firestore:rules,hosting" --project <project id>`.
   Static hosting works on the free plan.
5. ImageKit → Developer options: copy the public key, private key and URL endpoint.
6. Put the values in `.demo.env` or `.env` (see `.env.example`); for the installed app, `%LOCALAPPDATA%\YG\.env`.
7. Restart vBot and press “Continue with Google”.

The first start uploads what is already on this PC. ImageKit and Firestore free plans have size and daily limits;
a single record over 1 MiB cannot be copied to Firestore and is reported in the server log.

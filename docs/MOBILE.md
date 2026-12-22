# Brainiac Mobile (`apps/mobile`)

Brainiac Mobile is a dedicated Android / mobile companion app connected live to **Brainiac PC** through Brainiac's built-in Firebase project (`server/src/cloud/config.ts`).

```bash
npm install
npm run mobile:dev     # dev preview on http://localhost:5174
npm run mobile:build   # builds packages/domain and apps/mobile/dist
```

To sync web assets into the native Capacitor Android shell and build an installable APK locally (requires JDK 21 and Android SDK):

```bash
npm run android:apk -w apps/mobile
cd apps/mobile/android && ./gradlew assembleRelease
```

The signed installable APK is written to `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`.

## UX & Navigation

Instead of a desktop sidebar, Brainiac Mobile uses native phone patterns (React 19, Tailwind CSS 4, Vaul gesture bottom sheets, Radix UI primitives, and Capacitor 9):

1. **Workspaces & Invitations Hub (`/`)**: Slack-style workspace switcher with live incoming workspace invitations (`Accept` / `Decline`) right at the top.
2. **5-Tab Bottom Bar (`/:workspaceId/*`)**:
   - **Projects**: Project cards with task completion progress and active agent indicators; tapping opens a stack view for Tasks (read-only detail sheet), Automations, and Reports.
   - **Automations**: Active runs, `Needs Input` agent questions, `In Review` pull requests, `Finished` runs, and read-only `Schedules` (cron workflows). Tapping any agent run opens a full-screen **Live Task Chat** connected directly to the running agent on Brainiac PC.
   - **Inbox**: `#Workspace` chat, `#Project` channels, `Direct Messages` (with `@mentions`), and the **Live Alerts** notification feed.
   - **Reports**: Mobile Markdown reader for workflow reports and coding-agent notes (`documents`).
   - **Account**: Google profile, pending invitations, Light/Dark/System theme, push notification permission check, and Android background live-sync toggle.

## Companion Security Scope

Brainiac Mobile intentionally excludes administrative and destructive settings:
- No workspace settings, project settings, status editors, or member/role management.
- No creating, editing, or deleting workspaces, projects, tasks, or workflows, and no PR merging.
- Allowed writes are strictly limited to: accepting/declining your own invitations, sending Inbox chat messages, marking your own notifications read, and replying to an ongoing/waiting/failed task run you own (or administer).

## Live Connection & Push Notifications

- **Sign-in**: Uses the same Google account as Brainiac PC. On Android/iOS, `hosting/signin.js` completes Google OAuth in the system browser and returns via `brainiac://auth` so Firebase Auth persists natively on the phone.
- **Push notifications**: `@capacitor/local-notifications` + `MobileNotificationBridge` watch Firestore `onSnapshot` streams for new invitations, task start/question/review/failure events, and chat messages. On Android, `LiveSyncService` (`foregroundServiceType="dataSync"`) keeps the connection active in the background when enabled in **Account**.
- **Ongoing Task Chat**: `agentRuns/{runId}/messages` and `events` sync both ways through `server/src/cloud/team-sync.ts` and `firestore.rules`. Replies sent from the phone (`pending: true`, `pendingInput: true`) are picked up by Brainiac PC within seconds and handed to the active Claude Code / Antigravity session.

## Releases

Every push to `main` runs `.github/workflows/release.yml` (**Release**), which builds both the Windows installer and the Android APK (`Brainiac-Mobile-0.1.N.apk`, where `N` is the workflow run number) and attaches both to the `Latest` GitHub Release `v0.1.N` (**Brainiac 0.1.N**).

The APK is signed with the runner's Android debug key, cached between runs so that each release installs over the one before it. To sign with a proper release key instead, add repository secrets `ANDROID_KEYSTORE_BASE64` (the keystore file, base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`; the workflow uses them when they are set. Switching keys means uninstalling the debug-signed app once.

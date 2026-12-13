# Team mode

Chosen 2026-12-13: invited people use their own desktop app, which talks to Firestore **directly** as the signed-in
person. No hosted server and no Blaze plan. No service account key is shared, so `firestore.team.rules` is what
enforces roles. It is off unless `VBOT_TEAM_MODE=true` is set, and the deployed rules stay deny-all until you deploy the team rules.

| Stage | What | State |
|---|---|---|
| 1 | Role rules: workspaces, invitations, members, project content (`firestore.team.rules`, `tests/rules`) | Done: 7 emulator tests pass; not deployed |
| 2 | The app reads and writes Firestore with the user's own sign-in (`VBOT_TEAM_MODE=true`): own database file `team.db`, no service account, live updates through each workspace's `changes` feed, clashing issue numbers renumbered, refused changes undone and kept aside | Done in code; tested with two users in the emulator, not against real Firebase |
| 3 | Rules and sync for records the server code writes: notifications, activity, audit log, relations, comment subscriptions, project counts | Done; tested with two users in the emulator |
| 4 | Invitations (with a Firebase email), invitation list, sign-in for anyone invited, moving existing data to the owner's account | Done; tested in the emulator. Email delivery and the screens are not tried yet |

## Turning it on

1. Firebase console → Authentication → Sign-in method: enable **Google**, and under Email/Password enable
   **Email link** (used only to send invitations; the free plan sends very few a day).
2. Deploy the rules, index and sign-in page (this replaces the deny-all rules): copy `firestore.team.rules` over
   `firestore.rules`, then `firebase deploy --only "firestore,hosting" --project <your project>`.
3. To bring your current data along, sign in once with team mode on, close vBot, then run
   `npm run team:migrate -- you@gmail.com` with `VBOT_TEAM_MODE` empty and the service account key set.
   It backs up first, only reads your local database, and never overwrites a workspace already in Firestore.
4. Set `VBOT_TEAM_MODE=true` in `.env` on each person's PC (no service account key there) and invite people from
   Settings → Members. They install vBot, sign in with the invited Google address and accept.

**Stays on each person's PC** (not shared with the team): API tokens, webhooks, devices and agent runs, and
automations. Their secrets or devices exist only there.

**Files** (issue attachments and chat files) are shared through Firestore: a header document plus 700 KiB pieces under
the issue or chat they belong to, so the same rules protect them. Teammates download a file the first time they open
it. A PC whose `.env` has ImageKit keys also keeps a backup copy of every team file in ImageKit; the private key is
never given to teammates. Firestore's free allowance is about 1 GiB of storage in total and 20,000 writes a day, and
every file counts against it.

Bot comments and history are written by the member's own app, so the rules cannot prove a bot wrote them.

Limits of this design: without a server, automations and schedules run only while someone's app is open, and rules
cannot keep the last-owner or invite bookkeeping as strictly as server code (an owner can only be removed by another owner).

Also in team mode: scheduled jobs are off.
Lists such as assignees are written whole, so two people editing the same list at once keep the later one.
First load reads every item the person may see (comments are one query per issue), which counts against
Firestore's free daily reads.

# Team mode

Chosen 2026-12-13: invited people use their own desktop app, which talks to Firestore **directly** as the signed-in
person. No hosted server and no Blaze plan. No service account key is shared, so `firestore.rules` is what
enforces roles. It is on whenever the Firebase web settings are present; there is no other cloud mode.

| Stage | What | State |
|---|---|---|
| 1 | Role rules: workspaces, invitations, members, project content (`firestore.rules`, `tests/rules`) | Done: 7 emulator tests pass;  |
| 2 | The app reads and writes Firestore with the user's own sign-in : own database file `team.db`, no service account, live updates through each workspace's `changes` feed, clashing issue numbers renumbered, refused changes undone and kept aside | Done in code; tested with two users in the emulator, not against real Firebase |
| 3 | Rules and sync for records the server code writes: notifications, activity, audit log, relations, comment subscriptions, project counts | Done; tested with two users in the emulator |
| 4 | Invitations (with a Firebase email), invitation list, sign-in for anyone invited, moving existing data to the owner's account | Done; tested in the emulator. Email delivery and the screens are not tried yet |

## Turning it on

Set up Firebase as in `docs/FIREBASE.md`, sign in, and invite people from Settings → Members. They install vBot with
the same web settings, sign in with the invited Google address and accept. The free plan sends very few invitation
emails a day; an invitation works even when its email does not arrive.

At the first sign-in on a PC that has the service account key, the data already there is moved to that account: it is
backed up first, the local database is only read, and a workspace someone else already has in Firestore is left alone.
Without the key the old data stays in `yg.db` and is not shown.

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

Also: scheduled jobs are off.
Lists such as assignees are written whole, so two people editing the same list at once keep the later one.
First load reads every item the person may see (comments are one query per issue), which counts against
Firestore's free daily reads.

<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Team mode

<p>
  Brainiac documentation.
</p>

<br>

Chosen 2026-12-13: invited people use their own desktop app, which talks to Firestore **directly** as the signed-in
person. No hosted server and no Blaze plan. No service account key is shared, so `firestore.rules` is what
enforces roles. It is on only for a Cloud host, which uses its own Firebase project (`docs/FIREBASE.md`).

| Stage | What | State |
|---|---|---|
| 1 | Role rules: workspaces, invitations, members, project content (`firestore.rules`, `tests/rules`) | Done: 7 emulator tests pass;  |
| 2 | The app reads and writes Firestore with the user's own sign-in : own database file `team.db`, no service account, live updates through each workspace's `changes` feed, clashing issue numbers renumbered, refused changes undone and kept aside | Done in code; tested with two users in the emulator, not against real Firebase |
| 3 | Rules and sync for records the server code writes: notifications, activity, audit log, relations, comment subscriptions, project counts | Done; tested with two users in the emulator |
| 4 | Invitations (with a Firebase email), invitation list, sign-in for anyone invited, moving existing data to the owner's account | Done; tested in the emulator. Email delivery and the screens are not tried yet |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Using it

Sign in, then invite people from Settings → Members. They install Brainiac, sign in with the invited Google address and
accept. The free plan sends very few invitation emails a day; an invitation works even when its email does not arrive.

At a PC's first sign-in the data already on it is moved to that account: it is backed up first, the local database is
only read, and a workspace already in Firestore is left alone. The project's owner can see what is stored there.

**Stays on each person's PC** (not shared with the team): API tokens, webhooks, devices, and the chat, events and prompt of agent runs. Their secrets or devices exist only there.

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

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> What runs where
Shared through the cloud, so every member who may see it sees what is set up and when it runs: automations (and their run logs), workflows, a project's code setup (`agentRepos`) and agent briefs. They **run on the PC of the person who made them**: an automation only fires where its creator record is kept (`_server/automationCreators`, never shared), a workflow where its secrets and packages are.
Agent runs: the run itself (status, pull request, links) is shared, written only by the person who started it from their PC; teammates can follow it but its chat and events stay on that PC. The open-run and pull-request checks run in team mode too, each PC checking only its own runs.
An admin can take an automation over (Settings → Automations → Run on my PC): it then runs on their PC and stops on the old one.
Kept on the PC and never shared: devices and their tokens, API tokens, webhooks, the chat of agent runs, agent preferences. Scheduled jobs other than workflows and the run checks (e.g. due-soon) stay off in team mode.
Rules (`firestore.rules`) must be deployed before this build is used in a shared workspace. What a PC already had before (automations, code setups, briefs, workflows) is copied up once, straight to the cloud and not through the change log: if the cloud refuses it, the local copy stays. Signing in as another person empties only the shared copy, never what is only on this PC.
Not built: a second PC running an automation or workflow by itself when its maker's PC is off (an admin must take an automation over by hand; workflows need a workspace key and claims, see WORKFLOWS.md); any admin editing another admin's automation before taking it over. Not yet tried against real Firebase: deploy `firestore.rules` first.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Transferring a project
An owner or admin sends a project to another workspace by its URL key (Settings → General). The request and the packed
project are kept under `transfers/`; `directory/{urlKey}` lists each workspace's name and logo so it can be found. The
receiving workspace's owners and admins accept or decline it in Inbox. Accepting copies the project there; the sender's
copy is archived the next time an admin of theirs has the app open. Both sides need this version, and the updated
`firestore.rules` must be deployed. A URL key used by two workspaces is listed for the first one only.

Carried with the project: tasks, comments, files, documents, passed workflows, views and rules made for it alone, its
repositories, and the accepting person's favorites. Workflows and rules arrive switched off (no command access, no
secrets). Agent run history and project chat messages are not carried. The sender's copy stays on disk under the archived
project and is left out of every list in the app; its workflows stop running.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

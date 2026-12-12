# Linear & Plane integrations (two-way sync)

Manage work that lives in Linear or Plane from YG. Each linked **Linear team** or **Plane project** becomes a YG team. Its issues and comments sync both ways, so you can triage, edit, comment and close from YG without opening the other tool.

## Using it
1. **Settings → Integrations** (needs the `integrations.manage` permission, which admins and owners have).
2. **Connect to Linear** or **Connect to Plane**: sign in, choose the workspace on their screen, approve YG. You're back in YG with the team / project picker open. Nothing to type.
   - **API key** is the fallback, for self-hosted Plane (link under the buttons), or when one-click connect isn't set up on the server. The dialog shows step by step where to create the key; for Linear that's https://linear.app/settings/account/security → Personal API keys.
   - YG checks the access with the provider, stores it encrypted, and never shows it again.
3. **Link team / Link project**: pick the remote team or project, then choose a YG team name and key and whether the team is private.
   - **Link all** links every remaining team / project at once, with keys suggested automatically. It handles up to 20 per click, and their issues import in the background.
   - **Create a new team in Linear** / **new project in Plane** makes it there and links it in one step. Linear may require workspace-admin rights to create teams.
   - YG creates the team with the remote workflow states and labels.
   - It imports every issue that isn't archived, with comments, during the call for up to about 20 seconds. The rest is imported in the background.
4. Work in YG as usual. Synced issues show a **Linear MOB-123** / **Plane WEB-7** badge that opens the item in the other tool. Synced teams carry a *Linear* / *Plane* tag in the sidebar.
   Comments from people who aren't YG members appear under their name with a provider badge.
5. **Projects (Linear Projects tab)** sync both ways with YG projects:
   - Linear projects that include a linked team are imported automatically, and issues land in their project.
   - **New project → Also create in Linear** (or **Create in Linear** on an existing project) creates it in Linear's Projects tab. Any member who can edit projects can do this.
   - Synced projects show a **Linear ↗** chip.
   - Plane has no separate Projects tab equivalent: a Plane *project* is a YG team, so "create a project" there is **Create a new project in Plane** under Integrations.
6. **Sync now** runs a pass immediately. **Unlink** stops syncing a team, and **Disconnect** deletes the stored key. In both cases the YG team and its issues stay.

## Organization level and personal level
When you link a team or project, pick **which issues** to sync. Both choices sync in both directions.

| | **Everyone's issues** (organization level) | **Only issues assigned to me** (personal level) |
|---|---|---|
| What arrives | Every issue in the Linear team / Plane project, whoever it's assigned to | Only issues assigned to the person who linked it |
| Who works on it | Every YG member who can see the team: they triage, assign, comment and change status from YG, in parallel, and it all flows back | You, from your **All workspaces** view, next to your YG work and other tools |
| Default in | Organization workspaces | Personal workspaces |

- **Running a whole team from YG works.** An organization-level link is a full mirror. Each member's Linear/Plane tickets show in YG under their name (matched by email, or under Settings → Linked accounts). Anyone with access can change them, and the change is written back to Linear/Plane right away.
- **Personal level:**
  - Create a personal workspace, connect Linear and/or Plane with your own account, and link each team with **Only issues assigned to me**.
  - Every tool's tickets land in **All workspaces**, with each tool's states mapped onto shared columns.
  - Issues assigned to you later arrive when they next change. Issues you create in that YG team are created in Linear/Plane.
  - YG has to know which Linear/Plane account is yours. That's automatic when the emails match, or when you connected with your own key / one-click. Otherwise link it under Settings → Linked accounts; until then the link shows that reason instead of syncing.
- An issue already imported into the workspace by another link isn't imported twice.

## What syncs
| Field | Linear | Plane | Notes |
|---|---|---|---|
| Title, description | ✓ | ✓ | Plane stores HTML; YG converts Markdown ↔ HTML (lossy for complex formatting). |
| Status | ✓ | ✓ | Remote states are mirrored as YG workflow statuses on the team. The category comes from Linear's state type or Plane's state group. |
| Priority | ✓ | ✓ | Mapped 1:1 (none, urgent, high, medium, low). |
| Assignees | single | ✓ | People are matched by **email** between YG members and remote users. Remote assignees with no YG match are preserved, never removed. |
| Labels | ✓ | ✓ | Remote labels are mirrored onto the team. |
| Due date, parent | ✓ | ✓ | Parent only when both issues are synced through the same link. |
| Start date | — | ✓ | Linear issues have no start date. |
| Estimate | ✓ | — | Plane estimates are per-project point sets and are not mapped. |
| Archive / delete | ✓ | archive ✓ | A remote delete archives the YG issue; archiving in YG archives the remote item. |
| Comments (create / edit / delete) | ✓ | ✓ | See "Comment authorship" below. |
| New issues | ✓ | ✓ | Issues created in YG in a synced team are created remotely; new remote issues are imported. |
| Issue's project | ✓ | — | Only projects synced through the same integration. Moving an issue into a YG-only project leaves its Linear project unchanged, and "no project" in Linear doesn't clear a YG-only project. |

**Projects (Linear):**

| Field | Synced | Notes |
|---|---|---|
| Name, description | ✓ | Description ↔ Linear's project overview (`content`); if that is empty, Linear's short summary is used. |
| State | ✓ | backlog/planned → Planned, started → In progress, paused → Paused, completed, canceled. If Linear has no "paused" status, Paused is sent as started. |
| Lead | ✓ | Through the same people matching as assignees. |
| Start / target date | ✓ | |
| Teams | ✓ | Only linked teams. Linear teams not linked in YG are kept as they are. |
| Archive | from Linear | A project archived or deleted in Linear is archived in YG. Archiving in YG doesn't archive it in Linear. |

Not synced continuously: health, members, milestones and project updates; Plane modules, Plane estimates, Linear start dates, relations other than parent, attachments, reactions, custom fields, subscribers. **Import everything** (below) copies most of these once, and can be re-run at any time.

## Import everything (move your history into YG)
**Settings → Integrations → Import everything**, on a connection with at least one linked team or project. Needs `integrations.manage`.

- It runs in the background, and two-way sync keeps running beside it.
- Progress, counts and anything that could not be copied (with the reason) show on the integration card.
- **Run again** is safe. Everything is keyed by its remote id, so nothing is duplicated, and items that failed earlier are retried.

| Phase | Linear | Plane |
|---|---|---|
| Issues | Every issue, **including archived** ones (imported archived), with **all comments** | Every work item the API lists, with all comments. Plane's API doesn't list archived work items. |
| Cycles | All cycles of each linked team. Issues are assigned to them, and cycles are turned on for the team. | Cycles with start and end dates. Draft cycles without dates are reported. |
| Links, attachments, relations | Issue attachments: external links become **Links** on the issue, uploaded files are copied. Blocks, duplicates and related/similar relations. | Work-item links, attachments (copied), and blocking, blocked-by, duplicate and relates-to relations |
| Embedded files | Images and files in descriptions and comments hosted at `uploads.linear.app` are copied | Files hosted by the Plane instance are copied |
| Projects | All projects of linked teams, plus **milestones** (issues keep their milestone) and **project updates** (with health) | **Modules → YG projects**. Issues join their module's project; an issue in several modules keeps the first. |
| Documents | All documents (archived ones arrive archived), linked to their project | Project **pages**, if the instance's API provides them |

- **Copied files** become issue attachments.
  - They go through the normal checks: type sniffing, 25 MB per file, 50 per issue, workspace quota.
  - They are attributed to the admin who started the import.
  - The issue's Markdown keeps the original URL, and YG shows the copy in its place, so the text that syncs back to Linear/Plane is never rewritten.
  - File types YG doesn't accept are reported as rejected on the attachment. You can still open the original link.
- **Relations** whose other issue is in a team that isn't linked are listed as not copied. Link that team and run again.
- **Documents** re-imported later refresh their YG copy until someone edits it in YG.
- **Not copied:** issue history and activity logs, reactions, subscribers, custom fields, Plane estimates, initiatives, Linear team-level settings.
- **How it runs:**
  - The job lives in `_server/integrationMigrations/items/{integrationId}`. Each saved cursor (a `tick` change) triggers `integrationMigrate` for another slice of up to 7 minutes.
  - When the provider rate-limits, the job backs off. The 5-minute `integrationSync` scheduler restarts it.
  - Two consecutive failures stop it with the error shown on the card. Audit event: `integration.migration_started`.

## People who use other emails (linked accounts)
YG first matches Linear/Plane people to YG members by email. When someone uses a different email there, link the accounts instead:
- **Any member:** go to **Settings → Linked accounts** → **Link my Linear account** (or Plane).
  - Sign in to Linear or Plane with the account you use there; any email works. Link as many accounts as you use.
  - YG checks that the account belongs to the connected workspace, keeps only who you are, and discards the sign-in. A Linear token is revoked at once.
  - This needs one-click connect to be set up. Without it, the page tells members to ask an admin.
- **Admins:** go to **Settings → Integrations → People** and pick the YG member for anyone not matched.
  - "Not matched" on a same-email person blocks that wrong match.
- **Automatic:** whoever connects with an API key is linked to that key's account.
- **Effect of a link:**
  - The person's remote assignments become YG assignments, including issues already synced, up to 5,000 per integration.
  - Their remote comments show under their YG name. This covers comments imported after this change; older imports keep the remote name.
  - Assigning them in YG assigns their linked account in Linear/Plane.
  - Re-attribution is local only and is never echoed back.
- **Storage:** links live in server-only `_server/integrationPeople/items/{integrationId}`. Audit events: `integration.person_matched`, `integration.person_linked`, `integration.person_unlinked`.

## One-click connect (OAuth)
- **Linear**
  - OAuth with PKCE, `actor=app` and scope `read,write`. YG acts as its own app user in Linear.
  - Comments written in YG show as **"Name (via YG)"**, with the author's avatar. There's no attribution line in the body.
  - Issues created from YG show the app as their creator.
  - Access tokens last 24 h and are refreshed automatically before use. The 5-minute scheduler keeps the 30-day refresh token alive.
- **Plane Cloud**
  - App installation: the person picks the workspace on Plane's consent screen, and YG gets a bot token for it (client credentials, renewed automatically). Comments carry the "**Name** (via YG):" line.
  - An installation already connected to another YG workspace is accepted only from someone who manages integrations there too.
  - Self-hosted Plane uses API keys.
- **Reconnect.** If access is revoked or a refresh fails, the integration shows *Needs attention*, with a **Reconnect** button.
- **Login-CSRF protection.**
  - The provider's redirect only records the code.
  - The signed-in YG page then finishes the connection, and the server checks it's the same YG user who started it.
  - States and finish ids are random, single-use and expire after 10 minutes. They're stored in `_server/integrationOAuth/items`.
- **Live updates without admin rights (Linear).**
  - If YG's Linear app has an app-level webhook, Linear sends every approving organization's events to `/hooks/integrations/linear-app`. YG routes them by organization id.
  - App removal ("OAuthApp revoked") pauses the affected integrations.
  - Without it, OAuth-connected Linear updates every 5 minutes.

### One-time setup by the YG owner
Register YG as an app with each provider, then store the credentials in the `INTEGRATION_OAUTH` Functions secret as JSON:
`{"linear":{"clientId":"…","clientSecret":"…","webhookSecret":"…"},"plane":{"clientId":"…","clientSecret":"…"},"github":{"clientId":"…","clientSecret":"…","appSlug":"…","appId":"…","privateKey":"…","webhookSecret":"…"}}`.

For **Raise PR and Merge** the GitHub App also needs: repository permissions Contents (read and write), Pull requests (read and write), Checks (read) and Commit statuses (read); a private key (`appId` is the number on the app page, `privateKey` the downloaded `.pem` with newlines as `\n`); and a webhook to `https://yg-project-management.web.app/hooks/integrations/github` with that secret, subscribed to Pull request, Check suite and Check run. Accounts that installed the app earlier must accept the new permissions.
Each provider entry is optional, and so is `webhookSecret`. Redeploy the integration functions after changing the secret.

- **Linear**
  1. Go to https://linear.app/settings/api/applications/new.
  2. Fill in:
     - **Name:** YG
     - **Callback URL:** `https://yg-project-management.web.app/hooks/integrations/oauth/callback`
     - **Public:** on. Register the app once, in any Linear workspace; with Public on, every other Linear workspace (and every account) can connect or link through it.
  3. Optionally turn on **Webhooks** with URL `https://yg-project-management.web.app/hooks/integrations/linear-app`, covering Issues, Comments, Projects and OAuth app events. Copy its signing secret into `webhookSecret`.
- **Plane Cloud**
  1. Go to `https://app.plane.so/<workspace>/settings/integrations/` → **Build your own**.
  2. Fill in:
     - **Setup URL:** `https://yg-project-management.web.app`
     - **Redirect URI:** the same callback URL as Linear.
     - **Scopes:** the read scopes plus `projects:write` (to create Plane projects from YG), `projects.work_items:write` and `projects.work_items.comments:write`. The full list is `PLANE_OAUTH_SCOPES` in `packages/domain/src/integrations.ts`.
- **GitHub** (**Connect with Git**: choose the account, then the repository)
  1. Go to https://github.com/settings/apps/new.
  2. Fill in:
     - **Callback URL:** the same callback URL as Linear. Leave "Request user authorization (OAuth) during installation" off.
     - **Setup URL:** `https://yg-project-management.web.app`, with **Redirect on update** on. This brings people back after they choose repositories on GitHub.
     - **Webhook:** off.
     - **Repository permissions:** Metadata, read-only. Nothing else.
     - **Where can this GitHub App be installed?** Any account.
  3. Create a client secret. `appSlug` is the last part of the app's public page, `github.com/apps/<appSlug>`.
  - Every repository chosen on GitHub is connected automatically; connecting again when nothing is new opens GitHub's chooser. Unselecting one on GitHub doesn't remove it from YG (use the disconnect icon). YG lists the repositories once with the person's token and discards it. Devices still use their own git credentials to clone and push.
  - Without this, **Connect with Git** asks for the repository URL.

## How it works
- **Change detection.**
  - YG edits trigger `onIntegrationIssueWritten` / `onIntegrationCommentWritten`.
  - Remote edits arrive by webhook (`/hooks/integrations/{ws}/{integrationId}/{key}` → `integrationHook` → `_server/integrationInbox` → `integrationInbox`).
  - `integrationSync` polls every 5 minutes as a backstop, with a 2-minute overlap on the cursor, and retries failed items with backoff.
- **Field-level three-way merge** (`packages/domain/src/integrations.ts`).
  - For each issue, YG stores the last values both sides agreed on, in `_server/integrationSync/items/{ws}__{issueId}`.
  - A field is pulled only if it changed remotely and pushed only if it changed in YG.
  - Assignees and labels merge as added and removed items.
  - If both sides changed the same field, the newer edit wins.
- **No echoes or duplicates.**
  - Writes from the sync carry `lastVia: 'integration'`, and the triggers ignore them.
  - Linear issues and comments are created with a client-chosen id that YG stores first.
  - Plane items carry `external_source: "yg"` / `external_id`, and creation first looks for an earlier attempt.
  - Imported issues and comments get deterministic YG ids.
  - A per-issue lease lock serialises concurrent syncs; work that arrives during a sync is queued on the lock and processed before it is released.
- **Webhook payloads are hints only.** After a signed delivery, YG re-reads the item from the provider's API.
- **Comment authorship.**
  - With an API key (or Plane one-click), a comment written in YG is posted remotely as the key owner or YG's Plane bot, prefixed with `**Name** (via YG):`. With one-click Linear it shows as "Name (via YG)" natively.
  - A remote comment is shown in YG under the matching member (by email) or under the remote author's name.

## Security
- API keys and webhook signing secrets are encrypted with AES-256-GCM, bound to their record, and kept in server-only `_server/integrationSecrets`.
  - The encryption key is the Functions secret `INTEGRATION_KEY`; clients can never read either.
  - Integration status documents (`workspaces/{ws}/integrations`) are readable by admins only, and written only by the server.
- Every action goes through the `integrations` callable. It checks `authorize(…, 'integrations.manage')` and is rate-limited (30 per minute per user). Every action is written to the audit log.
- Outbound requests go to fixed provider origins, or to a validated public `https://` origin for self-hosted Plane. They use the SSRF-guarded transport: DNS is checked and pinned, redirects are refused, responses are capped at 8 MB, and requests time out after 25 s.
- Webhooks are verified with HMAC-SHA256 over the raw body (`Linear-Signature` / `X-Plane-Signature`). Linear deliveries outside a 60 s window are rejected, and delivery ids are de-duplicated.
- Clients can't create issues or comments with `external` set, and team admins can't change a team's `integration` marker (rules).

## Limits & caveats
- Up to 10 integrations per workspace and 20 links per integration.
- Linear allows 2,500 API requests per hour per key. YG spaces Plane calls to stay under about 60 per minute, so a large first import can take several minutes.
- **Webhooks need a public URL and admin rights in the other tool.**
  - Without them, for example in the emulators or with a non-admin Linear key, the link shows "Checks … every 5 minutes" and changes arrive within about 5 minutes.
  - In Plane, comment changes and archiving are only noticed through webhooks, or when the work item itself changes.
- Linear supports one assignee. With several assignees in YG, the first matched one is sent.
- Markdown ↔ HTML conversion (Plane) handles headings, emphasis, code, links, images, lists and task lists, quotes and rules. Anything else becomes plain text.
- Changing the API key's owner changes who YG's remote edits appear as.
- Project changes made in Linear arrive by webhook (links made after this release subscribe to Projects), otherwise within about 5 minutes. Links made earlier keep their webhook, so project changes for them arrive with the 5-minute poll.
- Disconnecting keeps synced projects in YG as ordinary projects.

## Operations
- **Before deploying functions**, the owner must create the secret, or the deploy of every integration function fails. Generate a value with `openssl rand -base64 32`, then run `firebase functions:secrets:set INTEGRATION_KEY --project yg-project-management` and paste it.
- Changing the secret makes stored keys and webhook secrets unreadable, so syncing fails until an admin re-enters each key with **Update API key** and re-links teams to re-register webhooks. Don't rotate it casually.
- `_server/integrationInbox/items` uses the existing `items` / `expireAt` TTL policy (one day).
- Hosting rewrites `/hooks/integrations/**` to `integrationHook` (firebase.json).

## Tests
- `packages/domain/src/integrations.test.ts`: merge planning, mappers, Markdown ↔ HTML.
- `functions/test/unit/integration-providers.test.ts`: Linear and Plane adapters against recorded HTTP, delivery parsing, crypto, webhook base URL.
- `functions/test/integration/integrations.test.ts`: the engine against a fake provider in the emulator. Covers authz, import, push without echo, field-level pull, local create without duplicates, comments both ways, conflicts, remote delete, retry, revoked keys, linked people, project sync both ways (import, on-demand import, push, create in Linear), creating teams remotely, link all, unlink. Runs in its own project (`demo-yg-integrations`).
- `tests/rules/integrations.test.ts`: status documents are admin-read-only; clients can't forge `external` or the team marker.

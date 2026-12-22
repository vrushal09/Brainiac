<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> People, teams and workspace administration

<p>
  Brainiac documentation.
</p>

<br>

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Invite someone to the workspace
1. **Settings → Members** (admins and owners).
2. Enter their email and pick a role: Admin, Member, Guest or Read-only.
3. Optional: **Teams…** picks the teams they join on accept. Private teams are included.
   - Members and admins automatically join every public team.
   - Guests and read-only people join only the teams you pick.
4. **Send invite**, then **Copy app link** and send it to them yourself. YG doesn't email invitations yet (TODO, see PROGRESS T-INVITE-EMAIL).
5. They open YG and sign in with Google **using the invited address**. The invitation is waiting on whatever screen they land on, with **Join** and **Decline**. No special link is needed.
   - Someone new to YG sees it on the first screen, next to "Create a workspace".
   - Someone who already uses YG sees a banner at the top of the app.

- Invites expire after 14 days. Pending invites are listed under the member list, with their teams; **Revoke** cancels one. A declined invite disappears from the list.
- Inviting an email that already has a pending invite adds the newly picked teams to that invite.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Add people to a team (or remove them)
- **Settings → Teams → Manage** on a team → **Add member**, or **Remove** next to a person.
  Needs `teams.manage`, which admins and owners have.
- For a private team, this is what gives someone access.
- For a public team, members and admins can already see it. Adding a guest there gives them access.
- The same dialog renames the team and edits its description.
- The team key (used in issue IDs such as `ENG-12`) and its privacy are fixed at creation.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Change workspace details
- **Settings → General**: name, brand color.
  A rename updates the workspace switcher for every member (`onWorkspaceRenamed` trigger).
- The URL key is fixed at creation.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Delete a workspace
- **Settings → General → Danger zone → Delete workspace**. Only owners can do this.
- To confirm, type the workspace URL key.
- **Download a backup first** (Settings → Import & export) if you might need the data again.
- What it removes:
  - all teams, issues, comments, projects, cycles, documents, views and audit log
  - attachments in Storage
  - integrations, including their webhooks in Linear/Plane
  - outgoing webhooks and API tokens
  - pending invites, and every member's access and notifications
- The URL key becomes free again.
- Deletion runs server-side (`deleteWorkspace` callable).
  - Access is cut first.
  - If it's interrupted, the same owner can run it again; it resumes from `_server/workspaceDeletions/items/{ws}`.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> All workspaces dashboard
**All workspaces** in the sidebar (`g a`) shows everything assigned to you, across every workspace you belong to, in one place. Personal workspaces open on it.

- **Issues** are grouped by the state's category (In progress, Todo, Triage, Backlog, Done, Canceled). Each team's own state names map onto these shared columns.
  - The status icon changes an issue to any state of its own team.
  - ✓ marks it done, using that team's first *completed* state.
  - Changes to Linear/Plane-synced issues flow back to the other tool.
- **Projects** shows every project you can see in each workspace, with progress and a Linear chip for synced ones.
- **Filters:** by workspace, and by source (YG, Linear, Plane).
- Linear/Plane work appears here once the integration links its team (Settings → Integrations).
- **Server:** the `myDashboard` callable covers up to 20 workspaces, 200 open issues and 100 projects per workspace. It checks visibility the same way as everywhere else.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
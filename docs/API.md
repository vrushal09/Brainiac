<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Brainiac REST API

<p>
  Brainiac documentation.
</p>

<br>

The API base path is `/api/v1`. `GET /api/v1/openapi.json` returns the OpenAPI 3.1 contract, including request fields, defaults, and validation constraints. The OpenAPI document is public.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Authentication

Send `Authorization: Bearer <token>` with a scoped Brainiac personal access token (`brp_…`) or a Firebase ID token. A PAT is bound to its issuing workspace and capped by both its scopes and its creator’s current workspace permissions. Firebase ID tokens use the signed-in user’s current workspace permissions. Inaccessible resources return `not-found`. A token used against another workspace returns `permission-denied`.

| PAT scope | Operations |
| --- | --- |
| `read` | Read resources and reports the caller can access |
| `issues:write` | Create and patch issues, create subtasks, add relations, delete own attachments |
| `comments:write` | Add issue comments |
| `projects:write` | Create and patch projects, create, patch, and delete milestones |
| `cycles:write` | Create and patch team cycles |
| `documents:write` | Create, patch, and link documents |
| `admin` | Satisfies all PAT scope checks. Workspace permissions still apply. |

The server listens on this PC only. A browser request is accepted from `http://localhost:47100` (and the Vite dev server with `npm run dev`). CORS allows `Authorization`, `Content-Type`, `Idempotency-Key` and `X-Brainiac-Agent`.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Responses and pagination

Successful responses are `{"data": ...}`. Create and link POSTs return HTTP 201. Other successful operations return HTTP 200. All API resource timestamps are integer epoch milliseconds and calendar dates use `YYYY-MM-DD`.

Paginated lists accept `limit` from 1 through 100, defaulting to 50. Pass the returned `nextCursor` as a URL-encoded `cursor` with the same filters to continue. Cursors are opaque handles that expire after one hour. They are bound to the token that received them and to the exact query, including `limit`. A cursor reused with another token or query, or after it expires, returns `400 invalid-argument`. Omission of `nextCursor` indicates the end. A bounded scan can return a short or empty page with a cursor when many records fail visibility or other filters. Issue pagination is ordered by most recent update, then ID. Changes made between requests can change that order. Other paginated resources use document ID ordering.

Errors are `{"error":{"code":"…","message":"…","details":null}}`. Input validation errors put field errors in `details`. A document version conflict includes the current version.

| Code | HTTP |
| --- | --- |
| `invalid-argument` | 400 |
| `unauthenticated` | 401 |
| `permission-denied` | 403 |
| `not-found` | 404 |
| `already-exists` | 409 |
| `failed-precondition` | 412 |
| `resource-exhausted` | 429 |
| `internal` | 500 |

Each user or PAT can make 120 authenticated API requests per fixed one-minute window. Read-only automation previews have a separate limit of 120 per credential per API instance. A 429 includes `Retry-After: 60`.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Idempotency

POST and PATCH accept an optional `Idempotency-Key` containing 1–200 printable ASCII characters without spaces. Generate one key per intended mutation and retry with the same path and payload. The API reserves the key before executing the mutation and replays the successful response for 24 hours after reservation, subject to current authorization. The key is scoped to the credential, actor, operation, and resource path. Reusing a key with a different payload returns 409. A concurrent same-key request can return 409 while the first is running. After an unexpected failure, a reservation with an uncertain result returns 409 for the rest of its lifetime. Check the resource before repeating that mutation with a new key.

<a id="routes"></a>

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Routes

Paths are relative to `/api/v1`. In the table, `W` means `/workspaces/{workspaceId}`. Issue endpoint parameters accept an issue ID or identifier. Fields such as `parentId`, `targetId` for document links, and other stored references use document IDs. JSON request bodies and query parameters are validated against the generated contract.

| Method | Path | Operation |
| --- | --- | --- |
| GET | `/openapi.json` | Download the OpenAPI contract |
| GET | `/me` | Get the authenticated user and PAT workspace/scopes, when present |
| GET | `/workspaces` | List accessible workspaces |
| GET | `W` | Get workspace settings and the caller’s role |
| GET | `W/teams` | List visible, active teams |
| GET | `W/members` | Page through active members and visible team memberships |
| GET | `W/fields` | Active custom field definitions. Issue create/update take `customFields: { <fieldId>: value }`, validated per type; on update keys merge and `null` clears |
| GET | `W/issues` | Page through visible issues and search by title or identifier |
| GET | `W/issues/{issueId}` | Get a visible issue |
| POST | `W/issues` | Create an issue |
| PATCH | `W/issues/{issueId}` | Update supplied issue fields |
| POST | `W/issues/{issueId}/subtasks` | Create a subtask in the parent’s team |
| GET | `W/issues/{issueId}/comments` | List active comments, oldest first, with optional `limit` |
| POST | `W/issues/{issueId}/comments` | Add a Markdown comment with `body` |
| GET | `W/issues/{issueId}/attachments` | List up to 50 attachment metadata records on an active issue |
| GET | `W/issues/{issueId}/attachments/{attachmentId}/content` | Stream the verified bytes of a ready attachment |
| DELETE | `W/issues/{issueId}/attachments/{attachmentId}` | Delete as uploader with issue write access or as workspace admin |
| GET | `W/issues/{issueId}/activity` | List issue history, newest first, with optional `limit` |
| GET | `W/issues/{issueId}/relations` | List relations with visible endpoints |
| POST | `W/issues/{issueId}/relations` | Add a relation to `toIssue`. `type` defaults to `blocks`. |
| GET | `W/projects` | Page through visible, active projects |
| GET | `W/projects/{projectId}` | Get a visible project |
| POST | `W/projects` | Create a project |
| PATCH | `W/projects/{projectId}` | Update supplied project fields |
| GET | `W/projects/{projectId}/progress` | Get visible issue counts, including by workflow status and category |
| GET | `W/projects/{projectId}/milestones` | List milestones by position, with optional `limit` |
| GET | `W/projects/{projectId}/milestones/{milestoneId}` | Get a milestone |
| POST | `W/projects/{projectId}/milestones` | Create a milestone |
| PATCH | `W/projects/{projectId}/milestones/{milestoneId}` | Update supplied milestone fields |
| DELETE | `W/projects/{projectId}/milestones/{milestoneId}` | Delete an unused milestone with JSON `{"confirm":true}` |
| GET | `W/teams/{teamId}/cycles` | Page through a visible team’s cycles |
| POST | `W/teams/{teamId}/cycles` | Create a cycle with `name`, `startDate`, and `endDate` |
| PATCH | `W/teams/{teamId}/cycles/{cycleId}` | Edit a cycle or set `completed` |
| GET | `W/teams/{teamId}/cycles/{cycleId}/report` | Get scope, completion, counts by assignee, and daily burndown |
| GET | `W/documents` | Search document summaries by `q`, with pagination |
| GET | `W/documents/{documentId}` | Get a visible Markdown document |
| POST | `W/documents` | Create a Markdown document at version 1 |
| PATCH | `W/documents/{documentId}` | Update title, content, or icon at the supplied `version` |
| POST | `W/documents/{documentId}/links` | Link an `issue` or `project` via `targetType`, `targetId`, and `version` |
| GET | `W/export/manifest` | Get the JSON backup format, workspace settings, and collection names |
| GET | `W/export` | Export a JSON collection page, with `parentId` for comments, milestones and attachments |
| GET | `W/export/issues.csv` | Download a filtered CSV issue page |
| POST | `W/import/csv` | Validate or import Brainiac or mapped issue CSV |
| POST | `W/import/linear` | Validate or import Linear issue CSV |
| POST | `W/import/jira` | Validate or import Jira issue CSV |
| POST | `W/import/json` | Validate or restore a Brainiac JSON backup |
| GET | `W/analytics/blockers` | List visible open issues blocked by visible open issues |
| GET | `W/analytics/overdue` | List open issues whose due date precedes today in UTC |
| GET | `W/analytics/workload` | Count open issues and sum estimates per assignee, optionally filtered by `teamId` |
| GET | `W/analytics/projects/{projectId}` | Get a project and its progress |
| GET | `W/analytics/teams/{teamId}` | Get team issue counts by status |
| GET | `W/analytics/risks` | List overdue, blocked, and stale issues and off-track projects |
| GET | `W/analytics/activity` | Get recent visible issue activity |
| GET | `W/me` | Count the caller’s open, overdue, and due-this-week issues |

Issue filters are `teamId`, `assigneeId`, `projectId`, `cycleId`, `statusCategory`, `priority`, `labelId`, `q`, `dueBefore` (inclusive), and `includeArchived` (boolean). The issue list admits trashed and archived issues when that flag is true. Individual issue operations require a visible active issue. Drafts are visible to their creator. Private projects are visible to workspace admins, the lead, and assigned project members. Project progress uses visible issues, so a project’s total can differ by caller.

Document search matches the first searchable ASCII word prefix from `q` against bounded title and Markdown tokens and returns metadata. Use the document detail route to read the content. A successful edit or link atomically increments the supplied current version and stores a snapshot of the preceding version. The web editor indexes document titles, so body text added through the web editor becomes searchable after an API content or title edit. A document inherits access constraints from its ancestors and linked targets.

Reports return `truncated: true` when scan or output limits leave out data. Issue reports scan up to five pages of 100 visible matching issues, with bounded lookahead for filters. Risk reporting marks started issues stale after 14 days without an update. Workload gives each assignee the full estimate on shared issues. Personal due-this-week counts cover today through Sunday, in UTC. Cycle burndown applies issue completion timestamps to the current scope and includes up to 60 calendar days. Recent activity reads the activity of up to 50 recently updated visible issues.


## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Attachments

Attachment routes use issue and attachment document IDs. List and content routes require `read` for PATs. Delete requires `read` and `issues:write` for an uploader PAT, or `admin` for a workspace admin PAT. Successful deletion returns `{"data":{"id":"…","deleted":true}}`. Content responses stream bytes with a verified MIME type, inline disposition only for PNG/JPEG/GIF/WebP, a sandbox CSP, `nosniff`, and private cache control. Pending and rejected content returns 404. Uploads go through the app, up to 25 MiB a file and 50 files an issue.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Workspace import and export

Export routes require a workspace admin or owner with `export.run` and an `admin` scope for PATs. The admin export includes private team and project data. Attachment export is metadata only. JSON restore skips attachment records. JSON export returns up to 500 records per page in document ID order with an opaque cursor. CSV export returns `text/csv` with up to 50 issues and an optional `X-Brainiac-Next-Cursor` header.

The three CSV import routes accept `{teamId, csv, mapping?, escapedFormulas?, dryRun?}` and require `issues.create` in the destination team. The JSON restore route accepts `{backup, newWorkspace?, dryRun?}` and requires an admin or owner with `import.run`. All import routes return HTTP 200 with a validation or import report and require `Idempotency-Key` for writes. Bulk import checkpoints persist for same-key retries and replays independently of the 24-hour reservation used by other write routes. See [Workspace import and export](IMPORT_EXPORT.md) for the backup format, limits, and a CSV example.

<a id="outbound-webhooks"></a>

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Outbound webhooks

All routes require an active workspace admin or owner with `webhooks.manage`. PATs also need the `admin` scope. Paths below are relative to `/api/v1`, with `W` denoting `/workspaces/{workspaceId}`.

| Method | Path | Operation |
| --- | --- | --- |
| POST | `W/webhooks` | Create an enabled subscription with `{url, events, teamIds?}`. Returns metadata and the signing `secret` once |
| GET | `W/webhooks` | List up to 25 subscriptions and their current status |
| PATCH | `W/webhooks/{webhookId}` | Change `enabled`, `events` or `teamIds`. Use `teamIds: null` to remove the team filter |
| DELETE | `W/webhooks/{webhookId}` | Delete the subscription and signing secret. Returns `{id, deleted: true}` |
| POST | `W/webhooks/{webhookId}/rotate-secret` | Replace the signing secret. Returns `{id, secret}` once |
| GET | `W/webhooks/{webhookId}/deliveries` | List recent summaries newest first. Optional `limit` from 1 to 100, default 50 |

Lists return their arrays in `data`. Delivery summaries include the source event ID, status, attempt count and timestamps. Webhook routes reject `Idempotency-Key` because the create and rotate responses contain one-time secrets. To change a destination URL, create a replacement subscription and delete the original. See [Outbound webhooks](WEBHOOKS.md) for the event names, visibility, receiver signature verification, retries and destination policy.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Agent runs

See [AGENT_RUNS.md](AGENT_RUNS.md). Run routes need `agents.run` (PATs: `issues:write`); reads need `read`.

| Method | Path | Operation |
| --- | --- | --- |
| POST | `W/issues/{issueId}/agent-runs` | Start a run with `{deviceId?}`. From MCP it needs approval |
| GET | `W/agent-runs` | Runs the caller can see, newest first. Optional `issueId`, `limit` (1–100, default 50) |
| GET | `W/agent-targets` | Repositories and devices |

Devices use separate runner endpoints (`POST /runner/heartbeat`, `/runner/claim`, `/runner/runs/{runId}/report`) with a device token (`brd_…`), not a PAT. Browser requests are refused.

<a id="workspace-automations"></a>

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Workspace automations

All routes require an active workspace admin or owner with `automations.manage`. PATs also need the `admin` scope. Use workspace document IDs. The [automation reference](AUTOMATIONS.md) describes the trigger, condition, and action objects.

| Method | Path | Operation |
| --- | --- | --- |
| GET | `W/automations` | List up to 50 configurations |
| POST | `W/automations` | Create with `{name, trigger, actions, enabled?, teamIds?, conditions?}` |
| GET | `W/automations/{automationId}` | Get a configuration and its execution statistics |
| PATCH | `W/automations/{automationId}` | Edit supplied fields, including `enabled`. Use `teamIds: null` to clear the scope |
| DELETE | `W/automations/{automationId}` | Delete the configuration. Returns `{id, deleted: true}` |
| GET | `W/automations/{automationId}/runs` | List runs from the last 30 days, newest first. Optional `limit` from 1 to 100, default 50 |
| POST | `W/automations/{automationId}/test` | Return `{actions}` for `{issueId, before?, day?}` with HTTP 200 |

The test route also previews disabled rules. By default it simulates the configured trigger against the current issue and checks the destination status selector when present. Supply `before` with prior `statusId`, `statusCategory`, `priority`, `assigneeIds`, or `labelIds` to test a specific transition. Due-date previews use `day` or the current UTC date. The response is a plan. Reference availability, recipient filtering, and creator permissions are checked during execution. A successful preview performs no Firestore writes.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

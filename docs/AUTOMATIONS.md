<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Workspace automations

<p>
  Brainiac documentation.
</p>

<br>

An automation evaluates one trigger and all its conditions, then applies its actions in order. Create and manage automations through the [REST API](API.md#workspace-automations). Each workspace can store up to 50 automations, including disabled ones. Each automation has up to 10 conditions and 1–10 actions. Omit `teamIds` or use an empty list for all teams. You can scope a rule to up to 100 team document IDs. Use `teamIds: null` on PATCH to clear the team filter.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Triggers

Set `trigger.type` to one of the following values. Events use the issue state at the time of the change. Comment events use the issue state when processed. Draft, archived, and trashed issues are excluded.

| Type | When it matches | Additional fields |
|---|---|---|
| `issue.created` | An issue is created or published from draft | — |
| `issue.status_changed` | An issue changes status ID or category | Optional `from` and `to`, each with a `statusId`, `statusCategory`, or both |
| `issue.assigned` | At least one assignee is added to an existing issue | — |
| `issue.priority_changed` | An existing issue changes priority | — |
| `issue.label_added` | At least one label is added to an existing issue | — |
| `comment.created` | A comment is added to an active issue | — |
| `issue.due_soon` | An issue's due date is between today and today plus the configured days, inclusive | `days` is an integer from 0 to 30 |

The daily due-date scheduler runs at midnight UTC in `asia-south1`. All due dates are date-only strings. A qualifying issue can match on successive days, including its due date.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Conditions

Each condition has a `field`, an `op`, and a `value` where indicated. All conditions must match the issue after the event. An empty condition list matches any issue in scope.

| Field | Operators | Value |
|---|---|---|
| `teamId`, `statusId`, `statusCategory`, `priority`, `projectId`, `type` | `equals`, `in`, `not-in` | One value for `equals`, 1–100 for `in` and `not-in`. `projectId` supports `null` |
| `labelIds` | `contains` | Label document ID |
| `assigneeIds` | `empty`, `contains` | Omit `value` for `empty`, supply a user ID for `contains` |
| `title`, `description` | `contains` | Case-insensitive substring, 1–255 characters |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Actions

Each action has a `type` and the fields below. Values use workspace document IDs. If a target is invalid, the whole attempt fails and records an error. For notifications, eligible recipients still receive the notification when others are filtered out.

| Type | Fields and behavior |
|---|---|
| `set_status` | `statusId` from the issue's team. Updates derived category and timestamps |
| `set_priority` | `priority` from 0 to 4 |
| `add_label`, `remove_label` | `labelId`. Added labels must be workspace-wide or belong to the issue's team |
| `assign_user`, `unassign_user` | `userId`. Added assignees must be active members who can see the team |
| `set_project` | `projectId` for an active, visible project or `null` to clear it. Changing projects clears the milestone |
| `set_cycle` | `cycleId` for a non-completed cycle belonging to the issue's team or `null` to clear it |
| `add_comment` | `body` in Markdown, up to 20,000 characters. Author is **YG Automation** and `via` is `automation` |
| `notify_users` | `userIds`, 1–20 per action. Creates inbox notifications of kind `automation` only for active members who can see the issue's team |
| `start_agent_run` | `deviceId` or `null` (any device that can take it). Starts a coding agent on the issue's title and description ([agent runs](AGENT_RUNS.md)). Issues in a project with no code set up, or with a run already active, are skipped. The rule's creator needs `agents.run` |
| `send_webhook` | `webhookId` for an enabled workspace subscription that includes the issue's team. Enqueues a signed `automation.run` delivery through the [webhook queue](WEBHOOKS.md) |

The explicit webhook action uses the subscription's destination, team filter, signing credentials, and delivery policy. Its payload contains `automationId`, `automationName`, `issueId`, `issueIdentifier`, `teamId`, and `teamPrivate`. The subscription's event list controls its automatic event deliveries independently. Repeating the same webhook or notification recipient in a single run produces a single delivery or inbox item.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Permissions, retries, and history

Active workspace admins and owners need `automations.manage` to use the API. Scoped tokens also need `admin`. At execution time, YG checks the creator's current membership and effective `automations.manage` permission. A creator with a custom role must be able to see the relevant team. The creator also needs the action's underlying issue, comment, or webhook permission where applicable. Demotion, deactivation, or loss of team access can cause an attempt to fail. Edits to an automation preserve its creator. The server only executes definitions it registered through the API.

Every source change can start a chain of up to three automation executions along any path. Automation-authored writes carry the run ID and ancestry. A given rule can execute only once for that chain root, even if multiple branches reach it. Replayed issue or comment events and repeated scheduler invocations reuse the same run identity. Each rule admits up to 500 attempts per fixed UTC hour, including errors and matches whose actions need no changes. Additional matches set `lastError` and do not add run entries. Scheduled scans stop for that rule when capped.

Runs store the issue ID, time, applied actions, and any error. A run with no issue changes can still produce comments, notifications, or webhook deliveries. Issue activity includes the automation name. Issue and comment triggers commit their activity and notifications before running automations. Unexpected execution errors are logged independently. Firestore TTL makes run entries eligible for deletion after 30 days. The REST run list filters to that window. Deleting an automation removes its definition and leaves its run documents for TTL cleanup.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Costs

One scheduled invocation per day performs a bounded collection-group lookup for enabled due-date rules. With none enabled, the scheduler makes one empty Firestore query and writes nothing. Each enabled date rule reads its indexed due-date candidates in bounded pages. Event-driven rules run inside the existing issue and comment triggers and add a bounded lookup for eligible source writes. Matches read the affected issue, membership, team, and action targets. They write the rule statistics and run record, plus any side effects. Cloud Tasks delivery costs apply to queued webhooks, and Firestore bills for run storage and TTL deletes. Deploy the automation indexes and run TTL policy alongside the functions.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
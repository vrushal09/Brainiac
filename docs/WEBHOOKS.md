<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Outbound webhooks

<p>
  Brainiac documentation.
</p>

<br>

Workspace admins and owners can create subscriptions through the [REST API](API.md#outbound-webhooks). A workspace can have up to 25 subscriptions, including disabled ones. Choose at least one event and optionally restrict delivery to a list of workspace team document IDs. When creating a subscription or rotating its secret, save the returned `secret` in the receiver's secret store. YG returns it once. Rotation takes effect on the next attempt and has no overlap period.

Admins can see all workspace teams and projects. Webhooks may send private team and private project data to their configured receiver. Issue and comment payloads include `teamPrivate` and project payloads include `private`. Before an attempt, YG checks that the creator still has webhook management permission in the workspace under the original membership. The team filter restricts which changes match a subscription.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Events and payloads

YG sends a JSON POST with `Content-Type: application/json` and `YG-Signature`. The envelope includes `id` (the stable source event ID), `event`, `workspaceId`, `occurredAt` (epoch milliseconds), and `data`. A single workspace event can reach multiple subscriptions. De-duplicate retries by envelope ID within each subscription at your receiver. Deliveries can arrive out of order.

| Event | When emitted | `data` fields |
| --- | --- | --- |
| `issue.created` | An issue is created or published from draft | `id`, `teamId`, `teamPrivate`, `identifier`, `title`, `description`, `type`, `statusId`, `statusCategory`, `priority`, `assigneeIds`, `labelIds`, `projectId`, `milestoneId`, `cycleId`, `parentId`, `estimate`, `startDate`, `dueDate`, `sortOrder`, `customFields`, `recurrence`, `archivedAt`, `deletedAt` |
| `issue.updated` | A payload field changes, including restoring an archived or trashed issue | Same as issue creation |
| `issue.deleted` | An issue enters trash or is hard-deleted without having entered trash | Same as issue creation. Hard deletes use the last available snapshot. |
| `issue.archived` | An issue is archived | Same as issue creation |
| `comment.created` | A comment is added to an existing published issue | `id`, `issueId`, `teamId`, `teamPrivate`, `authorId`, `body`, `createdAt` |
| `project.updated` | A project payload field changes | `id`, `name`, `key`, `description`, `icon`, `color`, `state`, `health`, `leadId`, `memberIds`, `teamIds`, `startDate`, `targetDate`, `private`, `archivedAt` |

Project updates match a team filter if the team was assigned before or after the change. Draft issue mutations, comment edits, issue subscriber changes, and project counter writes do not generate webhook events. Older records may omit unavailable fields. Bodies are capped at 64 KiB of UTF-8 JSON. For oversized bodies, YG drops the description or comment text and sets `contentOmitted: true` on the envelope. If the remaining fields still exceed the cap, the body keeps only resource IDs and issue or comment visibility.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Verify signatures in Node

Use the exact request bytes before parsing JSON. The header format is `t=<epoch-ms>,v1=<lowercase hex>`. The signing key is the returned secret string as UTF-8. The signed bytes are the decimal timestamp, a period, and the raw body. This example accepts up to five minutes of clock skew and uses a constant-time digest comparison.

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verifyWebhook(rawBody, signature, secret) {
  const match = /^t=(\d{13}),v1=([0-9a-f]{64})$/.exec(signature ?? '');
  if (!match || Math.abs(Date.now() - Number(match[1])) > 300_000) return false;

  const expected = createHmac('sha256', secret)
    .update(match[1] + '.')
    .update(rawBody)
    .digest();

  return timingSafeEqual(expected, Buffer.from(match[2], 'hex'));
}
```

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Delivery and retries

Any 2xx response completes delivery. YG discards the response body and allows up to 10 seconds per attempt, including DNS resolution. Network errors, timeouts and non-2xx statuses retry through Cloud Tasks, with up to six outbound attempts per delivery. The nominal delays are 2, 4, 8, 16 and 32 minutes after each prior attempt. Queue load or infrastructure errors can shift those times. Destinations blocked by the URL or DNS policy fail immediately. An interrupted request can reach the receiver before YG learns its outcome, so the receiver should acknowledge duplicate event IDs with 2xx.

Failed deliveries count once, when they reach a terminal failure. A successful delivery resets the failure streak. At 50 consecutive failed deliveries, YG disables the subscription and writes a `webhook.auto_disabled` audit entry visible to admins. Re-enabling resets the streak and starts a new subscription window. Disabling, deleting, or removing the matching event or team can cancel pending deliveries. Requests already in progress may finish. The API returns recent delivery status, attempt counts and HTTP status without payloads. Firestore TTL makes delivery records eligible for deletion after seven days. YG removes the queued payload once the delivery finishes or is canceled.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Destination policy and local testing

Production accepts public HTTPS URLs on port 443 or 8443. URL credentials, local/internal names and nonpublic IP addresses are blocked. The address policy covers loopback, private, link-local, CGNAT, multicast, documentation ranges and known cloud metadata or platform addresses. It also blocks IPv4-mapped IPv6 and IPv6 outside the permitted global unicast ranges. The worker resolves a hostname on every attempt and rejects the destination if any answer violates the policy. It pins the actual connection to a checked IP, preserves the hostname for TLS verification and never follows redirects.

For a loopback receiver during local development, start the Functions emulator with `YG_WEBHOOK_ALLOW_INSECURE_LOCAL=1`. The flag requires `FUNCTIONS_EMULATOR=true`, set by the Functions emulator, and allows only literal `http://127.0.0.1` with an optional port. Firebase supplies the emulated Cloud Tasks host when it loads the task function. [Firebase Functions emulator](https://firebase.google.com/docs/functions/local-emulator)

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Costs and deployment

The queue is event-driven and uses no scheduled poller or minimum instances. With no source activity or queued tasks, there are no recurring delivery operations. Source writes can incur trigger and subscription lookup costs even when no webhook matches. A matching subscription adds a Firestore job and Cloud Tasks enqueue, then each attempt adds a task push, function invocation, Firestore reads and writes, and any outbound network usage. Firestore also charges for retained storage and billable TTL deletes. Cloud Tasks includes the first million operations per month free and meters operations in 32 KB increments. Queue messages carry only the delivery ID. [Cloud Tasks pricing](https://cloud.google.com/tasks/pricing)

An approved production deployment needs the Firestore index and TTL policy, Firebase task queue registration in `asia-south1`, and permission for the enqueue function's runtime identity to create tasks and use the OIDC calling identity. The calling identity needs permission to invoke the private Gen 2 task worker. [Firebase task queue deployment and IAM](https://firebase.google.com/docs/functions/task-functions#iam_permissions)

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
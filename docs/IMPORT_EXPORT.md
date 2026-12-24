<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Workspace import and export

<p>
  Brainiac documentation.
</p>

<br>

All routes use the [REST API](API.md) and an authenticated Firebase ID token or workspace-bound PAT. Export requires a workspace owner or admin with `export.run`. A PAT also needs the `admin` scope. Exports include private teams, private projects, private views, and member email addresses under this admin authorization. Keep backups where only authorized workspace operators can access them.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Download a JSON backup

1. Fetch `GET /api/v1/workspaces/{workspaceId}/export/manifest`. The manifest identifies the backup format and version and contains the source workspace name, kind, settings, and list of collections.
2. Fetch `GET …/export?collection=teams` for each collection from the manifest. Concatenate the response's `data` arrays and pass `nextCursor` as the next request's `cursor` until it is absent. Pages are ordered by document ID, default to 100 records, and return at most 500. Pages with large records may stop earlier to bound the response size. JSON and CSV cursors expire after one hour and are bound to the caller and the full export query.
3. Comments, milestones and attachment metadata are nested. Without `parentId`, `collection=comments` (or `attachments` or `milestones`) pages across every issue (or project) in ID order, with at most 200 parents scanned per page. Each record carries its `parentId`; keep it when combining pages. You can still pass `parentId` to export a single parent. Attachment exports contain metadata only, and JSON restore skips those records.

The web app does all of this under **Settings → Import & export**: it builds the backup file in the browser, downloads the CSV, and runs CSV, Linear and Jira imports and restores (check first, then import).
4. Save the result locally as a single JSON object with `format`, `version`, `workspace`, and `collections`. Use the values from the manifest and map every collection name to its combined array. Include an empty array when a collection has no records.

Pages reflect live data. Pause workspace changes while collecting a backup when related records need to agree across pages. Documents include their latest Markdown and version number. The backup excludes older document revisions, issue activity, attachments, credentials, invitations, integrations, automation definitions, audit history, and user preferences.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Restore a JSON backup

Send the assembled object as `backup` in a JSON request to `POST /api/v1/workspaces/{workspaceId}/import/json`. The path workspace authorizes the operation via `import.run` and requires a base admin or owner. With no `newWorkspace` field, it is also the destination and must contain no workspace content. Standard workspace creation seeds a team, statuses, and labels, so use `newWorkspace: { "slug": "restored-workspace" }` for a fresh destination. Creating that destination requires a Firebase ID token. The new workspace uses the backup's name and kind and appears in the caller's workspace list after all content commits.

Restore preserves record IDs, team issue numbers and counter high-water marks, and private team and project flags. It rebuilds search fields and lets the issue triggers rebuild project counters. The exported roster is reference data. Restore preserves the destination's membership and join policy, starts a new workspace with the caller as its sole owner, and leaves team enrollment to destination administrators. Existing active destination members with matching source IDs can retain assignments and project membership. Assignees without a match are dropped, and missing historical owners and authors are assigned to the restoring user. The response identifies the destination as `workspaceId`.

Send `dryRun: true` first to check the payload and destination. A single JSON restore accepts up to 5,000 records across all collections and a 16 MB request. Larger exports can still be downloaded.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Move issues with CSV

Download `GET /api/v1/workspaces/{workspaceId}/export/issues.csv` with any [issue list filters](API.md#routes). Each download contains a header and up to 50 issues. Pass the `X-Brainiac-Next-Cursor` response header back as `cursor` with the same filters when it is present. A filtered page can have a header and a cursor even when it contains no matching issue rows.

Post JSON with a destination `teamId` and the CSV text as `csv` to `…/import/csv`, `…/import/linear`, or `…/import/jira`. The caller needs permission to create issues in that team. For example:

```json
{
  "teamId": "destinationTeamId",
  "csv": "Summary,Status,Priority\r\nWrite guide,Todo,High\r\n",
  "mapping": { "title": "Summary" },
  "dryRun": true
}
```

The Brainiac headers are `title`, `description`, `status`, `priority`, `assigneeEmail`, `labels`, `dueDate`, and `estimate`. Only the title column is required. A blank status uses the destination team's default. A nonblank status must match a name in that team, ignoring case. Brainiac priorities use 0 for none through 4 for low. Email matching is case-insensitive and uses active destination members. An unresolved or ambiguous email leaves the issue unassigned to that person and produces a warning. Label names can be supplied as a JSON string array or as comma- or semicolon-separated text. Workspace owners and admins with label permission create missing workspace labels. Other importers skip them and receive a warning.

Linear recognizes its standard headers, including `Assignee`, `Due Date`, and `Estimate`. Jira recognizes `Summary`, `Assignee`, repeated `Labels` columns, `Due Date`, and common Story Points columns. Both accept `mapping` for custom headers. Vendor assignee display names or IDs require an email column for assignment. Brainiac accepts ISO calendar dates. Jira also accepts `d/MMM/yy` and `yyyy-MM-dd HH:mm:ss`, and Linear accepts ISO timestamps in the due-date column. [Linear export fields](https://linear.app/docs/exporting-data) · [Jira CSV formats](https://support.atlassian.com/jira-cloud-administration/docs/common-csv-file-questions-and-known-issues/)

Brainiac prefixes spreadsheet formula cells with an apostrophe. Set `escapedFormulas: true` when importing an untouched Brainiac CSV export to recover the original text. If combining multiple pages, keep only the first header row and retain CSV quoting and record boundaries.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Reports and retries

Reports include `rows`, `imported`, `errors`, `warnings`, and up to 100 `diagnostics` entries with a row, level, and code. CSV record numbering includes the header. JSON numbering is one-based across the manifest collection order, with row 0 for backup-wide checks. A dry run or validation error writes no imported content or import audit entries.

For a real import, send an `Idempotency-Key` and reuse the same key, credential, request path, and payload if a request is interrupted. Successful replays return the saved report. Checkpoints commit with each write group, which lets retries continue without recreating finished rows. Each group has at most 400 writes, including its audit record. CSV imports allocate numbers using the destination team counter in those transactions. Split CSV files exceeding 5,000 rows or 16 MB into separate requests, each with its own header and key.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>

<p>
  <img src="../.github/readme/i-brain.svg" width="16" alt=""> <b>Brainiac</b> by <a href="https://github.com/vrushal09">Mehta Vrushal</a>
</p>

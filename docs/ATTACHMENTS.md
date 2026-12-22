<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> Issue attachments

<p>
  Brainiac documentation.
</p>

<br>

```text
Signed-in client
  -> createAttachmentUpload({ workspaceId, issueId, name, size })
  <- { attachment: { state: "pending", ... }, bucket, path, expiresAt, metadata }
  -> Firebase Storage create at the returned path with the returned metadata
  -> asia-south1 finalizer inspects the stored bytes
     -> unsupported or invalid: mark rejected, then delete the object
     -> recognized: replace the upload with a token-free verified generation
        -> finalizer checks current authorization and workspace quota
           -> ready: record verified MIME, kind and generation
           -> rejected: record reason and delete the object
  -> Firestore attachment metadata or REST list
  -> REST content with bearer authentication -> stream the verified generation
```

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Upload

Use the Firebase callable with the issue's Firestore document ID. Pass the original display name and size in bytes. Upload to the returned `workspaces/{ws}/issues/{issueId}/attachments/{attachmentId}/{safeFileName}` in the returned bucket via the Firebase Storage SDK. In local development, connect that Storage instance to port 9199. Pass the returned `metadata` as the upload options, including `application/octet-stream` and `attachment`. Follow the Firestore metadata document for the final result. The upload response indicates only that Storage accepted the bytes. For a failed or abandoned upload, delete the old reservation before reserving again.

The callable reserves the path and creates the pending metadata in a transaction. This binds the uploader and exactly one filename and size, serializes concurrent creates at the issue cap, and gives Storage Rules a server-owned reservation to check. Cloud Storage rules allow two Firestore document lookups, so the reservation is kept on the issue and checked alongside the active workspace membership. The callable and finalizer also check effective server permissions. Pending `contentType` is null and `kind` is `file` until the server verifies content.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Security and limits

- Only authenticated active team writers can upload. Storage checks the parent issue, its visibility, and the reservation owner. Viewers, members outside private teams, and guests outside their assigned teams lack upload access. Storage Rules deny object reads, lists, updates, and deletes. Firestore metadata reads inherit issue team visibility and all metadata writes are server-owned.
- The upload cap is 25 MiB per object. Each issue can hold 50 records, including pending and rejected records. Upload slots expire after 30 minutes. An expired slot can be removed using the attachment delete endpoint to free a record.
- The workspace cap defaults to 5 GiB of ready content and is configured through `WORKSPACE_ATTACHMENT_QUOTA_BYTES` in the attachment service. A server-only transactional counter makes simultaneous acceptances compete for the same quota. Staging bytes and any bucket soft-deleted bytes are outside this quota. Duplicate finalize events do not count an accepted generation twice.
- The byte sniffer recognizes PNG, JPEG, GIF, WebP, PDF, standard ZIP-based DOCX/XLSX/PPTX, UTF-8 plain text, CSV, Markdown, and JSON. It ignores the supplied MIME type. Active extensions and recognizable markup, executables, and script signatures are rejected. Text formats can share an encoding with scripts, so all verified text is sent with attachment disposition and `nosniff`. This is format detection. It does not parse image pixels, scan for malware, or make downloaded files safe to execute locally.
- Firebase can return a download token for the initial upload to the uploader. Staged bytes are required to have attachment disposition and binary MIME on the Storage origin. The finalizer replaces accepted uploads with a new generation using the GCS API and never publishes a Firebase token or signed URL. The old token cannot access the verified generation. Keep object versioning disabled on the bucket.
- The REST download checks the caller’s current membership, issue visibility, and `read` PAT scope. It streams only the recorded ready generation with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, and `Content-Security-Policy: sandbox; default-src 'none'`. Only the four verified raster MIME types use inline disposition. The route sets a fixed Content-Length for the platform’s fixed-length response limit while piping bytes from Storage. [Cloud Functions quotas](https://firebase.google.com/docs/functions/quotas) To download from the browser, fetch with the Firebase ID token in the Authorization header.
- An uploader with issue write permission or a workspace admin can delete through REST. The server closes the reservation and hides downloads before deleting bytes, then removes the metadata, releases ready quota and appends the audit entry atomically. Retrying an interrupted deletion resumes it.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Issue deletion and export

Trashing or archiving an issue hides its attachment metadata and blocks uploads and downloads. It retains both bytes and quota so attachments can reappear when the issue is restored. The application has no automated issue purge. A future hard-purge workflow must delete the objects, release workspace quota and remove the Firestore subcollection before removing the parent, since Firestore does not cascade subcollections. Attachment deletion can be performed while the issue is active.

The JSON workspace export includes attachment metadata only, with `parentId` for each issue. It excludes file bytes, upload slots, tokens and object generations. JSON restore accepts the metadata section in a backup and leaves attachments out of the restored workspace. Issue CSV and MCP do not include attachments.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Operations and costs

Cloud Storage charges for stored GB-months, download egress, and operations. Firestore rules evaluations also read the issue and membership, and finalization incurs Function compute and Firestore operations. Check the bucket's soft-delete retention when estimating billed storage.

Production requires a private default bucket with object versioning disabled, a location compatible with the `asia-south1` event trigger, and the Cloud Storage for Firebase service agent's cross-service Firestore rules permission. The owner must approve bucket setup and deployment. Local development reuses the Storage emulator on port 9199.

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
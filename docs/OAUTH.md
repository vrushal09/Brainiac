<a href="../README.md"><img src="../.github/readme/logo.svg" width="64" alt="Brainiac"></a>

## <img src="../.github/readme/i-file-text.svg" width="20" alt=""> OAuth 2.1 for remote MCP

<p>
  Brainiac documentation.
</p>

<br>

YG runs its own OAuth 2.1 authorization server so MCP clients can connect to `/mcp` and `/mcp/readonly` without
anyone pasting a token. It follows the MCP authorization specification (protocol version 2026-07-28). Personal access
tokens (`ygp_…`) keep working everywhere they worked before.

Code: `functions/src/oauth/server.ts` (server), `packages/domain/src/oauth.ts` (pure checks, unit-tested),
`apps/web/src/pages/Connect.tsx` (consent), Settings → API tokens → Connected apps.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Flow

```
MCP client                      YG (mcp function)                         Browser (YG web app)
    │ GET /mcp ─────────────────▶ 401 WWW-Authenticate: resource_metadata=…
    │ GET /.well-known/oauth-protected-resource/mcp ─▶ { resource, authorization_servers: [issuer] }
    │ GET /.well-known/oauth-authorization-server ───▶ RFC 8414 metadata
    │ open browser: /oauth/authorize?client_id=<https URL>&redirect_uri&code_challenge(S256)&resource&scope&state
    │                            ├─ fetch client metadata (SSRF-safe), exact redirect check
    │                            └─ 302 → /connect?request=…  ───────────▶ signed-in user picks a workspace, Allow/Deny
    │ ◀──────────────────────────────────────────── 302 redirect_uri?code&state&iss  (from the consent page)
    │ POST /oauth/token (code + code_verifier) ─────▶ access_token (1 h) + refresh_token (30 d, rotating)
    │ POST /mcp  Authorization: Bearer ygo_… ───────▶ tools
```

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Server rules

| Area | Behaviour |
|---|---|
| Client registration | Client ID Metadata Documents only. The `client_id` must be an `https` URL with a path. YG fetches it with the webhook SSRF policy (public addresses only, DNS pinned, no redirects, 5 KB, 5 s). Its `client_id` must equal the URL, and its `redirect_uris` must be `https` or loopback `http`. Cached for one hour. Dynamic client registration is not offered (deprecated in MCP 2026-07-28). Clients that need `private_key_jwt` are not supported; all clients are public. |
| Redirects | Exact match against the document. For loopback `http` URIs only the port may vary (RFC 8252). An unknown client or redirect URI gets an error page and is never redirected to (no open redirect). Other errors go back to the client with `error`, `state` and `iss` (RFC 9207). |
| PKCE | Required, `S256` only. |
| Resource (RFC 8707) | Required. Must be `<origin>/mcp` or `<origin>/mcp/readonly`. Tokens are bound to that one resource. `/mcp/readonly` only grants `read`. |
| Scopes | `read`, `issues:write`, `comments:write`, `projects:write`, `documents:write`, `cycles:write`. Never `admin`. Empty means `read`. |
| Consent | Web session only (API/MCP tokens can't approve). The page shows the client name and host, the redirect host (with a warning for loopback redirects), the requested scopes, and a workspace picker. Approving needs `tokens.create` in that workspace, the same bar as creating a PAT, and writes `oauth.approved` to the audit log. Requests expire after 10 minutes and are single-use. |
| Codes | Random 256-bit, stored hashed, 60 s, single-use. A second exchange of a code revokes the grant the first exchange created. |
| Tokens | Opaque `ygo_<grant>.<secret>` (access, 1 h) and `ygr_<grant>.<secret>` (refresh, 30 days), stored as SHA-256. Each refresh rotates both. Replaying an old refresh token revokes the whole grant. Refresh can narrow scopes, never widen. |
| Revocation | RFC 7009 endpoint `/oauth/revoke`; users disconnect apps in Settings → API tokens; deactivation, removal or a role change (membership generation) invalidates every grant; disabled Firebase users fail verification. |
| No passthrough | `/api/v1` rejects `ygo_`/`ygr_` tokens. MCP never forwards client tokens anywhere. |
| Agent approvals | Unchanged: sensitive MCP operations still need an Inbox approval (docs/MCP.md). |
| CORS | Metadata, token and revocation endpoints allow any origin (cookie-less public-client endpoints). The authorize endpoint is a top-level navigation. |
| Rate limits | All `/oauth/*` requests go through the pre-auth IP limiter; failed code/refresh exchanges count as auth failures. |

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Storage

`_server/oauth/{clients,requests,codes,grants}` (server-only; rules deny all client access to `_server`).
Each document has `oauthExpireAt`; enable a Firestore TTL policy on it (docs/DEPLOYMENT.md).

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Configuration

`YG_PUBLIC_ORIGIN` sets the issuer and resource base (default `https://yg-project-management.web.app`).
Hosting rewrites send `/.well-known/oauth-authorization-server`, `/oauth/authorize`, `/oauth/token` and
`/oauth/revoke` to the `mcp` function. The consent page lives at `/connect` in the SPA.

## <img src="../.github/readme/i-book-open.svg" width="20" alt=""> Tests

- `packages/domain/src/oauth.test.ts`: scope parsing (never `admin`), client-id URL validation, redirect matching, resource canonicalisation, metadata checks.
- `functions/test/integration/oauth.test.ts`: metadata, no open redirect, error redirects with `state`/`iss`, consent permissions, PKCE, code replay, audience binding, REST rejection, refresh rotation and reuse detection, membership change, user and RFC 7009 revocation.
- `tests/e2e/oauth-connect.spec.ts`: consent page (axe), real token endpoint and `/mcp` call on the emulator, disconnect.

Not yet validated against third-party MCP clients in production: that needs the production deploy (owner approval).

<br>

<p>
  <a href="../README.md">Overview</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../CONTRIBUTING.md">Contributing</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../SECURITY.md">Security</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../LICENSE">License</a> &nbsp;&nbsp;&nbsp;&nbsp; <a href="../NOTICE.md">Notice</a>
</p>
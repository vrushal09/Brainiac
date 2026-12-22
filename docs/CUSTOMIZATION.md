# Customization

## In the app (workspace admins)
| What | Where | Notes |
|---|---|---|
| Workspace name, brand color | Settings → General | Brand color tints the accent across the UI |
| Teams (key, name, privacy) | Settings → Teams | Team key prefixes issue IDs (`ENG-1`); immutable after creation |
| Labels | Settings → Labels | Workspace-wide or per team |
| Members & roles | Settings → Members | Only owners can grant/revoke owner/admin |
| API tokens | Settings → API tokens | Scopes: read, issues:write, comments:write, projects:write, documents:write, cycles:write, admin |
| Theme & density | Settings → Account | Light/dark/system; comfortable/compact |
| Workflow statuses | Seeded per team (Triage → Canceled) | Editor UI planned (T-CUSTOM-FIELDS) |

`workspace.settings.terminology` and `features` exist in the schema for renaming concepts (e.g. "Cycle" → "Sprint") and toggling modules. UI for these is planned.

## In code
- **Design tokens**: `apps/web/src/index.css` (`@theme` colors, radii, density variables). Light/dark palettes are CSS variables.
- **Roles and permissions**: `packages/domain/src/roles.ts`. Rules mirror role ranks, so update `firestore.rules` and the tests together.
- **Default statuses and labels**: `packages/domain/src/logic.ts` (`DEFAULT_STATUSES`, `DEFAULT_LABELS`).
- **MCP tools**: `packages/mcp/src/contracts.ts` / `tools.ts` (shared by stdio and remote).
- **Region**: `functions/src/core/admin.ts` (`REGION`) and the `firebase.json` rewrites. Keep it co-located with Firestore.

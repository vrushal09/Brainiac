import { randomBytes } from "node:crypto";
import { OAUTH_STATE_TTL_MS } from "../../config/constants.ts";
import type { oauth_source } from "../../shared/types.ts";

export type pending_oauth = { project_id: string; source: oauth_source; expires_at: number; return_origin?: string };

// Kept on globalThis so a dev-server module reload does not drop a sign-in in progress.
const globals = globalThis as typeof globalThis & { assistant_oauth_pending?: Map<string, pending_oauth> };
const pending = (globals.assistant_oauth_pending ??= new Map<string, pending_oauth>());

const STATE_BYTES = 24;

// The state ties a callback to the sign-in this app started: it blocks forged callbacks (CSRF).
export function create_state(project_id: string, source: oauth_source, return_origin?: string): string {
  const state = randomBytes(STATE_BYTES).toString("hex");
  pending.set(state, { project_id, source, expires_at: Date.now() + OAUTH_STATE_TTL_MS, ...(return_origin ? { return_origin } : {}) });
  return state;
}

// One use only: a state that was consumed or has expired is gone.
export function consume_state(state: string): pending_oauth | null {
  const found = pending.get(state);
  pending.delete(state);
  return found && found.expires_at > Date.now() ? found : null;
}

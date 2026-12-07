"use client";

import { useCallback, useEffect, useState } from "react";
import { use_devices } from "@/features/devices/device_context";
import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import type { claude_pause } from "@/shared/claude_pause";
import type { claude_state } from "@/shared/types";

type status_reply = claude_state & { login_started?: boolean; pause?: claude_pause | null };

const reset_text = (iso: string | null | undefined) =>
  iso ? `starts again ${new Date(iso).toLocaleString(undefined, { hour: "numeric", minute: "2-digit", weekday: "short" })}` : "starts again when Claude works";

const CHECK_MS = 60_000;
const DOWN_CHECK_MS = 10_000;

// Is Claude connected? Shown only when it is not, with a button that checks again (and opens the sign-in when signed out).
// While it is down the page looks again every few seconds, so it reconnects by itself once the sign-in is done.
export function Claude_status() {
  const { device_epoch } = use_devices();
  const [state, set_state] = useState<status_reply | null>(null);
  const [busy, set_busy] = useState(false);

  const load = useCallback(() => call_api<status_reply>("/api/claude_status").then(set_state).catch(() => set_state(null)), []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), state?.status === "down" || state?.pause ? DOWN_CHECK_MS : CHECK_MS);
    return () => clearInterval(timer);
  }, [load, state?.status, state?.pause, device_epoch]);

  const reconnect = async () => {
    set_busy(true);
    try {
      const fresh = await call_api<status_reply>("/api/claude_status", "POST", { login: true });
      set_state((current) => ({ ...fresh, pause: current?.pause ?? null }));
    } catch {
      // the next check shows the problem
    } finally {
      set_busy(false);
    }
  };

  if (state?.status === "ok" && state.pause) {
    return (
      <div className="claude_chip" role="status" title={state.pause.message}>
        <Icon name="alert" />
        <span>Claude limit reached · jobs wait, {reset_text(state.pause.resets_at)} or when you switch account</span>
      </div>
    );
  }
  if (!state || state.status === "ok") return null;
  return (
    <div className="claude_chip" role="status">
      <Icon name="alert" />
      <span title={state.reason ?? ""}>{state.fix === "login" ? "Claude is signed out" : "Claude disconnected"}</span>
      <button className={`btn btn_sm btn_secondary ${busy ? "loading" : ""}`} disabled={busy} onClick={reconnect}>
        {!busy && <Icon name="refresh" />}
        {state.fix === "login" ? "Sign in again" : "Reconnect"}
      </button>
    </div>
  );
}

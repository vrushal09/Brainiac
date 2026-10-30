"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { call_api } from "@/shared/api_client";
import { Icon, type icon_name } from "@/shared/icons";

type usage_bar = { used_percent: number; assistant_percent: number; resets_at: string };
type usage_state = { five_hour: usage_bar | null; seven_day: usage_bar | null };

const REFRESH_MS = 120_000;
const RING = { radius: 8, size: 22 };
const CIRCUMFERENCE = 2 * Math.PI * RING.radius;

const clamp = (value: number) => Math.min(100, Math.max(0, value));
const whole = (value: number) => (value > 0 && value < 1 ? "<1" : String(Math.round(value)));

function reset_text(iso: string): string {
  const minutes = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${new Date(iso).toLocaleDateString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" })}`;
}

// Two arcs on one ring: Assistant's part first, then the rest of what is used.
function Ring({ bar }: { bar: usage_bar | null }) {
  const assistant = clamp(bar?.assistant_percent ?? 0);
  const other = clamp((bar?.used_percent ?? 0) - assistant);
  const arc = (percent: number, offset: number, tone: string) => (
    <circle
      className={`ring_arc ${tone}`}
      cx="11" cy="11" r={RING.radius} fill="none" strokeWidth="3"
      strokeDasharray={`${(percent / 100) * CIRCUMFERENCE} ${CIRCUMFERENCE}`}
      strokeDashoffset={-(offset / 100) * CIRCUMFERENCE}
      transform="rotate(-90 11 11)"
    />
  );
  return (
    <svg width={RING.size} height={RING.size} viewBox="0 0 22 22" aria-hidden="true">
      <circle className="ring_track" cx="11" cy="11" r={RING.radius} fill="none" strokeWidth="3" />
      {arc(assistant, 0, "ring_assistant")}
      {arc(other, assistant, "ring_other")}
    </svg>
  );
}

function Limit_bar({ title, icon, bar }: { title: string; icon: icon_name; bar: usage_bar | null }) {
  if (!bar) return null;
  const assistant = clamp(bar.assistant_percent);
  const other = clamp(bar.used_percent - assistant);
  return (
    <div className="limit">
      <div className="limit_head">
        <b><Icon name={icon} />{title}</b>
        <span className="limit_value">{Math.round(bar.used_percent)}%</span>
      </div>
      <div className="limit_track" role="img" aria-label={`${Math.round(bar.used_percent)}% used, ${whole(assistant)}% by Assistant`}>
        <i className="limit_assistant" style={{ width: `${assistant}%` }} />
        <i className="limit_other" style={{ width: `${other}%` }} />
      </div>
      <div className="limit_foot">
        <span title="Used by Assistant (estimated)"><i className="dot dot_assistant" />Assistant {whole(assistant)}%</span>
        <span title="Everything else on your plan"><i className="dot dot_other" />Other {whole(other)}%</span>
        <span className="limit_reset"><Icon name="refresh" />{reset_text(bar.resets_at)}</span>
      </div>
    </div>
  );
}

// A small ring in the header showing the 5-hour limit; opens a dropdown with both limits and Assistant's share.
export function Usage_menu() {
  const [usage, set_usage] = useState<usage_state | null>(null);
  const [error, set_error] = useState("");
  const [open, set_open] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    call_api<usage_state>("/api/claude_usage")
      .then((data) => { set_usage(data); set_error(""); })
      .catch((failure) => set_error((failure as Error).message));
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (!open) return;
    load();
    const close = (event: MouseEvent) => !root.current?.contains(event.target as Node) && set_open(false);
    const escape = (event: KeyboardEvent) => event.key === "Escape" && set_open(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open, load]);

  const five = usage?.five_hour ?? null;

  return (
    <div className="usage_menu" ref={root}>
      <button className="usage_btn" onClick={() => set_open((value) => !value)} aria-haspopup="dialog" aria-expanded={open} aria-label="Claude usage" title="Claude usage">
        <Ring bar={five} />
        {five && <span>{Math.round(five.used_percent)}%</span>}
      </button>
      {open && (
        <div className="popover usage_popover" role="dialog" aria-label="Claude usage">
          <p className="popover_title" title="Assistant's share is estimated from tokens used by Assistant against your other Claude Code sessions on this computer.">Claude usage</p>
          {error && !usage ? (
            <p className="text_sm c_tertiary">{error}</p>
          ) : !usage ? (
            <div className="stack"><div className="skel" /><div className="skel" /></div>
          ) : (
            <>
              <Limit_bar title="5-hour limit" icon="clock" bar={usage.five_hour} />
              <Limit_bar title="Weekly limit" icon="calendar" bar={usage.seven_day} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

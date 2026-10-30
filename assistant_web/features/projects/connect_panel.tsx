"use client";

import { call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import { Brand_logo } from "@/shared/sources";
import type { oauth_source, project } from "@/shared/types";

const OPTIONS: { source: oauth_source; title: string; hint: string }[] = [
  { source: "slack", title: "Slack", hint: "Messages that need you" },
  { source: "plane", title: "Plane", hint: "Work items assigned to you" },
];

type connect_panel_props = {
  item: project;
  on_change: (item: project) => void;
  on_finish: () => void;
  finish_label: string;
  busy?: boolean;
};

export function Connect_panel({ item, on_change, on_finish, finish_label, busy = false }: connect_panel_props) {
  const is_connected: Record<oauth_source, boolean> = { slack: Boolean(item.slack), plane: Boolean(item.plane) };
  const detail: Record<oauth_source, string | undefined> = {
    slack: item.slack ? `${item.slack.user_name} in ${item.slack.team}` : undefined,
    plane: item.plane ? `${item.plane.user_name} in ${item.plane.workspace_slugs.join(", ")}` : undefined,
  };
  const any_connected = is_connected.slack || is_connected.plane;

  const disconnect = async (source: oauth_source) =>
    on_change(await call_api<project>(`/api/connections?project_id=${item.id}&source=${source}`, "DELETE"));

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="connect_list">
      {OPTIONS.map((option) => (
        <div key={option.source} className={`connect_card ${is_connected[option.source] ? "on" : ""}`}>
          <span className="icon_tile"><Brand_logo brand={option.source} /></span>
          <div className="meta">
            <b>{option.title}</b>
            <span>{detail[option.source] ?? option.hint}</span>
          </div>
          {is_connected[option.source] ? (
            <button className="btn btn_secondary btn_sm" onClick={() => disconnect(option.source)} aria-label={`Disconnect ${option.title}`}>
              <Icon name="check" />
              Connected
            </button>
          ) : (
            // A normal link: the browser leaves for Slack's or Plane's own sign-in page, like "Sign in with Google".
            <a className="btn btn_secondary btn_sm" href={`/api/oauth_start?project_id=${item.id}&source=${option.source}`}>
              Connect
            </a>
          )}
        </div>
      ))}

      </div>

      <p className="extra_tag" style={{ marginTop: 8 }}>Extra</p>
      <div className="connect_list"><div className="connect_card">
        <span className="icon_tile"><Brand_logo brand="github" /></span>
        <div className="meta">
          <b>GitHub</b>
          <span>Create PR uses your signed-in GitHub CLI. Run <code>gh auth login</code> once.</span>
        </div>
        <span className="badge badge_gray">Via CLI</span>
      </div></div>

      <div className="row" style={{ marginTop: 12, justifyContent: "space-between" }}>
        {any_connected ? <span /> : <button className="btn btn_tertiary btn_lg" disabled={busy} onClick={on_finish}><Icon name="sessions" />Use sessions only</button>}
        <button className={`btn btn_accent btn_lg ${busy ? "loading" : ""}`} disabled={busy} onClick={on_finish}>
          {finish_label}
          {!busy && <Icon name="arrow_right" />}
        </button>
      </div>
    </div>
  );
}

"use client";

import { useCallback, useEffect, useState } from "react";
import { api_href, call_api } from "@/shared/api_client";
import { Icon } from "@/shared/icons";
import { Brand_logo } from "@/shared/sources";
import type { oauth_source, project } from "@/shared/types";

type plane_project_option = { id: string; identifier: string; name: string; slug: string; used_by: string | null };
type plane_projects_reply = {
  selected: { slug: string | null; identifier: string; name: string } | null;
  projects: plane_project_option[];
};

type github_repo_option = { repo: string; url: string; default_branch: string; is_private: boolean };
type github_repos_reply = {
  authenticated: boolean;
  account: string | null;
  connected: { repo: string; url: string; default_branch: string } | null;
  current_origin: string | null;
  repos: github_repo_option[];
};

const OPTIONS: { source: oauth_source; title: string; hint: string }[] = [
  { source: "plane", title: "Plane", hint: "Work items assigned to you (auto-PR on In Progress)" },
];

type connect_panel_props = {
  item: project;
  on_change: (item: project) => void;
  on_finish: () => void;
  finish_label: string;
  busy?: boolean;
};

export function Connect_panel({ item, on_change, on_finish, finish_label, busy = false }: connect_panel_props) {
  const [plane_list, set_plane_list] = useState<plane_projects_reply | null>(null);
  const [plane_loading, set_plane_loading] = useState(false);
  const [plane_saving, set_plane_saving] = useState(false);
  const [plane_error, set_plane_error] = useState("");

  const [gh_state, set_gh_state] = useState<github_repos_reply | null>(null);
  const [gh_loading, set_gh_loading] = useState(false);
  const [gh_saving, set_gh_saving] = useState(false);
  const [gh_error, set_gh_error] = useState("");
  const [gh_query, set_gh_query] = useState("");
  const [gh_selected, set_gh_selected] = useState(item.github?.repo ?? "");
  const [gh_editing, set_gh_editing] = useState(!item.github);

  const is_connected: Record<oauth_source, boolean> = { slack: Boolean(item.slack), plane: Boolean(item.plane) };
  const selected_plane_id = item.plane?.projects?.[0] ?? "";
  const selected_plane_slug = item.plane?.workspace_slugs?.[0] ?? "";
  const detail: Record<oauth_source, string | undefined> = {
    slack: item.slack ? `${item.slack.user_name} in ${item.slack.team}` : undefined,
    plane: item.plane
      ? selected_plane_id
        ? `${item.plane.user_name} · ${selected_plane_id}${item.plane.project_name && item.plane.project_name !== selected_plane_id ? ` (${item.plane.project_name})` : ""}`
        : `${item.plane.user_name} · choose a Plane project below`
      : undefined,
  };
  const any_connected = is_connected.slack || is_connected.plane;

  const load_plane_projects = useCallback(async () => {
    if (!item.plane) {
      set_plane_list(null);
      return;
    }
    set_plane_loading(true);
    set_plane_error("");
    try {
      set_plane_list(await call_api<plane_projects_reply>(`/api/plane_projects?project_id=${encodeURIComponent(item.id)}`));
    } catch (failure) {
      set_plane_error((failure as Error).message);
    } finally {
      set_plane_loading(false);
    }
  }, [item.id, item.plane]);

  const load_github_repos = useCallback(async () => {
    set_gh_loading(true);
    set_gh_error("");
    try {
      const data = await call_api<github_repos_reply>(`/api/github_repos?project_id=${encodeURIComponent(item.id)}`);
      set_gh_state(data);
      if (!item.github && data.current_origin) set_gh_selected(data.current_origin);
    } catch (failure) {
      set_gh_error((failure as Error).message);
    } finally {
      set_gh_loading(false);
    }
  }, [item.id, item.github]);

  useEffect(() => {
    void load_plane_projects();
  }, [load_plane_projects]);

  useEffect(() => {
    void load_github_repos();
  }, [load_github_repos]);

  useEffect(() => {
    set_gh_selected(item.github?.repo ?? gh_state?.current_origin ?? "");
    if (item.github) set_gh_editing(false);
  }, [item.github, gh_state?.current_origin]);

  const disconnect = async (source: oauth_source) =>
    on_change(await call_api<project>(`/api/connections?project_id=${item.id}&source=${source}`, "DELETE"));

  const pick_plane_project = async (value: string) => {
    const [slug, identifier] = value.split("::");
    if (!slug || !identifier) return;
    const found = plane_list?.projects.find((p) => p.slug === slug && p.identifier === identifier);
    set_plane_saving(true);
    set_plane_error("");
    try {
      const updated = await call_api<project>(`/api/plane_projects?project_id=${encodeURIComponent(item.id)}`, "PATCH", {
        slug,
        identifier,
        name: found?.name ?? identifier,
      });
      on_change(updated);
    } catch (failure) {
      set_plane_error((failure as Error).message);
    } finally {
      set_plane_saving(false);
    }
  };

  const connect_github_repo = async () => {
    const chosen = gh_selected.trim();
    if (!chosen) return;
    const match = gh_state?.repos.find((r) => r.repo.toLowerCase() === chosen.toLowerCase());
    set_gh_saving(true);
    set_gh_error("");
    try {
      const updated = await call_api<project>("/api/github_repos", "POST", {
        project_id: item.id,
        repo: match?.repo ?? chosen,
        url: match?.url,
        default_branch: match?.default_branch ?? "main",
      });
      on_change(updated);
      set_gh_editing(false);
    } catch (failure) {
      set_gh_error((failure as Error).message);
    } finally {
      set_gh_saving(false);
    }
  };

  const disconnect_github_repo = async () => {
    set_gh_saving(true);
    set_gh_error("");
    try {
      const updated = await call_api<project>(`/api/github_repos?project_id=${encodeURIComponent(item.id)}`, "DELETE");
      on_change(updated);
      set_gh_editing(true);
    } catch (failure) {
      set_gh_error((failure as Error).message);
    } finally {
      set_gh_saving(false);
    }
  };

  const filtered_repos = (gh_state?.repos ?? []).filter((r) => !gh_query.trim() || r.repo.toLowerCase().includes(gh_query.trim().toLowerCase()));
  const current_plane_value = selected_plane_slug && selected_plane_id ? `${selected_plane_slug}::${selected_plane_id}` : "";

  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="connect_list">
        {OPTIONS.map((option) => (
          <div key={option.source} className="connect_group">
            <div className={`connect_card ${is_connected[option.source] ? "on" : ""}`}>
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
                // A normal link: the browser leaves for Slack's or Plane's own sign-in page, routed through Build when paired.
                <a className="btn btn_secondary btn_sm" href={api_href(`/api/oauth_start?project_id=${item.id}&source=${option.source}`)}>
                  Connect
                </a>
              )}
            </div>

            {option.source === "plane" && is_connected.plane && (
              <div className="connect_sub">
                <div className="row" style={{ justifyContent: "space-between", gap: 8 }}>
                  <label htmlFor="plane_project_select" className="text_xs c_secondary">
                    Plane project (only this project&apos;s tasks are fetched &amp; watched — no overlap)
                  </label>
                  <button type="button" className="btn btn_tertiary btn_sm" disabled={plane_loading} onClick={() => void load_plane_projects()}>
                    <Icon name="refresh" />
                    Refresh
                  </button>
                </div>
                {plane_loading ? (
                  <p className="text_xs c_tertiary">Loading Plane projects from workspace...</p>
                ) : (
                  <select
                    id="plane_project_select"
                    className="select_input"
                    value={current_plane_value}
                    disabled={plane_saving}
                    onChange={(event) => void pick_plane_project(event.target.value)}
                  >
                    <option value="">Select a Plane project...</option>
                    {(plane_list?.projects ?? []).map((p) => {
                      const val = `${p.slug}::${p.identifier}`;
                      const taken = Boolean(p.used_by) && val !== current_plane_value;
                      return (
                        <option key={val} value={val} disabled={taken}>
                          {p.identifier} · {p.name} ({p.slug}){taken ? ` — used by ${p.used_by}` : ""}
                        </option>
                      );
                    })}
                  </select>
                )}
                {!selected_plane_id && !plane_loading && (plane_list?.projects.length ?? 0) > 1 && (
                  <p className="text_xs c_warning">Pick one Plane project above so this project&apos;s tasks don&apos;t overlap with your other projects.</p>
                )}
                {plane_error && <p className="text_xs c_error" role="alert">{plane_error}</p>}
              </div>
            )}
          </div>
        ))}
      </div>

      <p className="extra_tag" style={{ marginTop: 8 }}>Repository (for PRs &amp; builds)</p>
      <div className="connect_list">
        <div className="connect_group">
          <div className={`connect_card ${item.github ? "on" : ""}`}>
            <span className="icon_tile"><Brand_logo brand="github" /></span>
            <div className="meta">
              <b>GitHub Repository</b>
              <span>
                {item.github
                  ? `${item.github.repo} · base ${item.github.default_branch}`
                  : gh_state?.current_origin
                    ? `Detected origin: ${gh_state.current_origin} — confirm or pick another`
                    : gh_state && !gh_state.authenticated
                      ? "GitHub CLI is not signed in on the Build device. Run: gh auth login"
                      : "Select a GitHub repository for PRs and watching"}
              </span>
            </div>
            {item.github && !gh_editing ? (
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn btn_secondary btn_sm" onClick={() => set_gh_editing(true)}>
                  Change
                </button>
                <button type="button" className="btn btn_tertiary btn_sm" disabled={gh_saving} onClick={() => void disconnect_github_repo()}>
                  Disconnect
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn_tertiary btn_sm" disabled={gh_loading} onClick={() => void load_github_repos()}>
                <Icon name="refresh" />
                {gh_loading ? "Loading" : "Refresh"}
              </button>
            )}
          </div>

          {(gh_editing || !item.github) && (
            <div className="connect_sub">
              {gh_state?.authenticated ? (
                <>
                  <input
                    className="input"
                    type="text"
                    placeholder={`Search ${gh_state.repos.length} repositories (${gh_state.account ?? "gh"}) or type owner/repo...`}
                    value={gh_query}
                    onChange={(event) => set_gh_query(event.target.value)}
                  />
                  <div className="row" style={{ gap: 8 }}>
                    <select
                      className="select_input"
                      style={{ flex: 1 }}
                      value={gh_selected}
                      onChange={(event) => set_gh_selected(event.target.value)}
                    >
                      <option value="">Choose a GitHub repository...</option>
                      {gh_selected && !filtered_repos.some((r) => r.repo === gh_selected) && (
                        <option value={gh_selected}>{gh_selected}</option>
                      )}
                      {filtered_repos.map((r) => (
                        <option key={r.repo} value={r.repo}>
                          {r.repo} ({r.default_branch}{r.is_private ? " · private" : ""})
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      className={`btn btn_primary btn_sm ${gh_saving ? "loading" : ""}`}
                      disabled={gh_saving || !gh_selected.trim()}
                      onClick={() => void connect_github_repo()}
                    >
                      Connect repo
                    </button>
                  </div>
                </>
              ) : (
                <div className="row" style={{ gap: 8 }}>
                  <input
                    className="input"
                    style={{ flex: 1 }}
                    type="text"
                    placeholder="owner/repository (e.g. myorg/camlab-web)"
                    value={gh_selected}
                    onChange={(event) => set_gh_selected(event.target.value)}
                  />
                  <button
                    type="button"
                    className={`btn btn_primary btn_sm ${gh_saving ? "loading" : ""}`}
                    disabled={gh_saving || !gh_selected.trim()}
                    onClick={() => void connect_github_repo()}
                  >
                    Connect repo
                  </button>
                </div>
              )}
              {gh_error && <p className="text_xs c_error" role="alert">{gh_error}</p>}
            </div>
          )}
        </div>
      </div>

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

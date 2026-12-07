"use client";

import { useEffect, useState } from "react";
import { Project_header } from "@/features/projects/project_header";
import { use_project } from "@/features/projects/use_project";
import { Page_header } from "@/features/shell/page_header";
import { Icon } from "@/shared/icons";
import { use_devices, type device_entry } from "./device_context";

function os_label(os: string): string {
  const lower = os.toLowerCase();
  if (lower.includes("win")) return "Windows";
  if (lower.includes("mac") || lower.includes("darwin")) return "macOS";
  if (lower.includes("linux")) return "Linux";
  if (lower.includes("ios")) return "iOS";
  if (lower.includes("android")) return "Android";
  return os || "Device";
}

function claude_summary(device: device_entry): string | null {
  if (!device.build_online) return null;
  if (!device.claude) return "Claude: checking";
  if (device.claude.status === "ok") {
    const suffix = device.claude_paused ? " (paused)" : "";
    return device.claude.account ? `Claude: ${device.claude.account}${suffix}` : `Claude: ready${suffix}`;
  }
  return `Claude: ${device.claude.reason || "disconnected"}`;
}

type remote_prompt = {
  device: device_entry;
  mode: "connect" | "update";
  username: string;
  password: string;
  hint: string;
};

export function Devices_page({ project_id }: { project_id?: string } = {}) {
  const { item } = use_project();
  const scoped_id = project_id ?? item?.id ?? null;
  const { devices, device_for, tailscale, refreshing, switching_id, error, notice, refresh, select_device, update_device, pair_with_key, disconnect, forget, clear_feedback } = use_devices();
  const [pairing_key, set_pairing_key] = useState("");
  const [show_manual, set_show_manual] = useState(false);
  const [remote_setup, set_remote_setup] = useState<remote_prompt | null>(null);

  const active_device = device_for(scoped_id);

  useEffect(() => {
    void refresh(scoped_id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped_id]);

  const on_connect = async (device: device_entry, creds?: { ssh_username?: string; ssh_password?: string }) => {
    const result = await select_device(device, scoped_id, creds);
    if (result.ok) {
      set_remote_setup(null);
    } else if (result.needs_remote_setup) {
      set_remote_setup({
        device,
        mode: "connect",
        username: creds?.ssh_username ?? result.suggested_user ?? "",
        password: "",
        hint: result.message || "Enter this computer's login username and password once to install & start Assistant Build over Tailscale.",
      });
    }
  };

  const on_update = async (device: device_entry, creds?: { ssh_username?: string; ssh_password?: string }) => {
    const result = await update_device(device, scoped_id, creds);
    if (result.ok) {
      set_remote_setup(null);
    } else if (result.needs_remote_setup) {
      set_remote_setup({
        device,
        mode: "update",
        username: creds?.ssh_username ?? result.suggested_user ?? "",
        password: "",
        hint: result.message || "Enter this computer's login once to push the latest Build update.",
      });
    }
  };

  const on_pair_submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!pairing_key.trim()) return;
    try {
      await pair_with_key(pairing_key.trim(), scoped_id);
      set_pairing_key("");
      set_show_manual(false);
    } catch {
      // error is displayed from context
    }
  };

  const scan_btn = (
    <button className={`btn btn_secondary btn_sm ${refreshing ? "loading" : ""}`} disabled={refreshing} onClick={() => void refresh(scoped_id)}>
      {!refreshing && <Icon name="refresh" />}
      Scan Tailscale
    </button>
  );

  return (
    <>
      {scoped_id && item ? (
        <Project_header item={item} section="Devices" actions={scan_btn} />
      ) : (
        <Page_header title="Devices" actions={scan_btn} />
      )}

      <div className="content stack" style={{ gap: 20, maxWidth: 920 }}>
        {notice && (
          <div className="notice" role="status">
            <Icon name="ok" />
            <div className="m">{notice}</div>
            <button className="icon_btn" style={{ width: 24, height: 24 }} onClick={clear_feedback} aria-label="Dismiss"><Icon name="x" /></button>
          </div>
        )}

        {error && (
          <div className="notice notice_error" role="alert">
            <Icon name="alert" />
            <div className="m">{error}</div>
            <button className="icon_btn" style={{ width: 24, height: 24 }} onClick={clear_feedback} aria-label="Dismiss"><Icon name="x" /></button>
          </div>
        )}

        <section className="panel">
          <div className="group_bar">
            <span>
              {item ? `${item.name} · Build Device` : "Active Build Device"}
              <b>{active_device ? active_device.name : "Local mode"}</b>
            </span>
            {active_device && (
              <button className="btn btn_tertiary btn_sm" onClick={() => void disconnect(scoped_id)}>
                Disconnect
              </button>
            )}
          </div>
          <div className="panel_body">
            {active_device ? (
              <p className="text_sm c_secondary">
                This project&apos;s Plane automation, PR jobs, and <strong>Claude</strong> runs are executing on{" "}
                <strong>{active_device.name}</strong> ({os_label(active_device.os)} · <code>{active_device.tailscale_ip || active_device.url}</code>).
                It stays connected to this device until you change it below.
              </p>
            ) : (
              <p className="text_sm c_secondary">
                Click <strong>Connect</strong> on any Tailscale device below to auto-setup Assistant Build directly from the web and connect this project to that device&apos;s Claude account.
              </p>
            )}
          </div>
        </section>

        {!tailscale.running && (
          <div className="notice" role="status">
            <Icon name="info" />
            <div className="m">
              {tailscale.installed
                ? `Tailscale is installed but not running (${tailscale.error || "stopped"}). Start Tailscale to discover your other devices automatically.`
                : "Tailscale CLI was not detected on this device. Install Tailscale for automatic discovery, or paste a Pairing Key below."}
            </div>
          </div>
        )}

        <section className="panel">
          <div className="group_bar">
            <span>
              Tailscale Devices
              <b>{devices.length}</b> {devices.length === 1 ? "device" : "devices"}
            </span>
            <span className="text_xs c_tertiary">One-time auto-setup per device</span>
          </div>

          {devices.length === 0 ? (
            <div className="empty">
              <p>No Tailscale devices found</p>
              <p>Make sure Tailscale is signed in on this device.</p>
            </div>
          ) : (
            <div className="divide">
              {devices.map((device) => {
                const is_active = active_device?.id === device.id;
                const busy = switching_id === device.id;
                const claude_text = claude_summary(device);
                const can_connect = device.online && !busy && !is_active;
                const showing_setup = remote_setup?.device.id === device.id;
                return (
                  <div key={device.id}>
                    <div className={`device_row ${is_active ? "active" : ""}`}>
                      <span className="icon_tile">
                        <Icon name="devices" />
                      </span>
                      <div className="device_meta">
                        <div className="device_title_row">
                          <b>{device.device_name}</b>
                          {device.is_self && <span className="badge badge_modern">This device</span>}
                          <span className="badge badge_gray">{os_label(device.os)}</span>
                          {is_active ? (
                            <span className="badge badge_success">Connected</span>
                          ) : device.build_online ? (
                            <span className="badge badge_modern">{device.paired ? "Paired · Ready" : "Build Ready"}</span>
                          ) : device.online ? (
                            <span className="badge badge_warning">Needs one-time setup</span>
                          ) : (
                            <span className="badge badge_gray">Offline</span>
                          )}
                        </div>
                        <div className="device_sub">
                          <code>{device.ip || device.build_url}</code>
                          {device.dns_name && <span>{device.dns_name}</span>}
                          {claude_text && (
                            <span className={device.claude?.status === "ok" ? "c_success" : "c_tertiary"}>
                              {claude_text}
                            </span>
                          )}
                          {device.build_online && device.projects_count !== null && (
                            <span>
                              {device.projects_count} {device.projects_count === 1 ? "project" : "projects"}
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="row" style={{ gap: 8 }}>
                        {device.build_online && device.update_available && !device.is_self && (
                          <button
                            className={`btn btn_sm btn_primary ${busy ? "loading" : ""}`}
                            disabled={busy}
                            onClick={() => void on_update(device)}
                          >
                            {busy ? "Updating" : "Update Build"}
                          </button>
                        )}
                        {is_active ? (
                          <button className="btn btn_sm btn_secondary" disabled>
                            <Icon name="check" />
                            Connected
                          </button>
                        ) : device.online ? (
                          <button
                            className={`btn btn_sm btn_primary ${busy ? "loading" : ""}`}
                            disabled={!can_connect}
                            onClick={() => void on_connect(device)}
                          >
                            {busy ? "Setting up" : "Connect"}
                          </button>
                        ) : (
                          <button className="btn btn_sm btn_secondary" disabled>
                            Offline
                          </button>
                        )}
                        {device.paired && !is_active && (
                          <button
                            className="icon_btn"
                            title="Forget saved pairing"
                            aria-label={`Forget ${device.device_name}`}
                            onClick={() => void forget(device.id)}
                          >
                            <Icon name="trash" />
                          </button>
                        )}
                      </div>
                    </div>

                    {showing_setup && remote_setup && (
                      <form
                        className="connect_sub"
                        onSubmit={(event) => {
                          event.preventDefault();
                          const creds = {
                            ssh_username: remote_setup.username.trim(),
                            ssh_password: remote_setup.password,
                          };
                          if (remote_setup.mode === "update") void on_update(device, creds);
                          else void on_connect(device, creds);
                        }}
                      >
                        <p className="text_xs c_secondary">{remote_setup.hint}</p>
                        <div className="row" style={{ gap: 8 }}>
                          <input
                            className="input"
                            style={{ flex: 1 }}
                            type="text"
                            placeholder="Computer username (e.g. cifficap)"
                            value={remote_setup.username}
                            onChange={(e) => set_remote_setup({ ...remote_setup, username: e.target.value })}
                            required
                          />
                          <input
                            className="input"
                            style={{ flex: 1 }}
                            type="password"
                            placeholder="Login password (used once, never saved)"
                            value={remote_setup.password}
                            onChange={(e) => set_remote_setup({ ...remote_setup, password: e.target.value })}
                            autoFocus
                            required
                          />
                          <button type="submit" className={`btn btn_primary btn_sm ${busy ? "loading" : ""}`} disabled={busy || !remote_setup.username.trim() || !remote_setup.password}>
                            {busy ? "Deploying" : "Setup & Connect"}
                          </button>
                          <button type="button" className="btn btn_tertiary btn_sm" disabled={busy} onClick={() => set_remote_setup(null)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="panel">
          <div className="group_bar">
            <span>Manual One-Time Pairing Key</span>
            <button className="btn btn_tertiary btn_sm" onClick={() => set_show_manual((v) => !v)}>
              {show_manual ? "Hide" : "Paste key"}
            </button>
          </div>
          {show_manual && (
            <form className="panel_body stack" style={{ gap: 10 }} onSubmit={(e) => void on_pair_submit(e)}>
              <p className="text_sm c_secondary">
                Open <strong>Assistant Build</strong> on your Windows or Mac computer, click <strong>Copy Pairing Key</strong>, and paste it below.
              </p>
              <div className="row" style={{ gap: 8 }}>
                <input
                  className="input"
                  style={{ flex: 1 }}
                  type="text"
                  placeholder="asst_eyJ..."
                  value={pairing_key}
                  onChange={(e) => set_pairing_key(e.target.value)}
                />
                <button
                  type="submit"
                  className={`btn btn_primary ${switching_id === "__pair_key__" ? "loading" : ""}`}
                  disabled={!pairing_key.trim() || switching_id === "__pair_key__"}
                >
                  Connect
                </button>
              </div>
            </form>
          )}
        </section>
      </div>
    </>
  );
}

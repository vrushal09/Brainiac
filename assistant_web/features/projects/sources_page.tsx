"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { use_devices } from "@/features/devices/device_context";
import { Model_menu } from "@/features/shell/model_menu";
import { Page_header } from "@/features/shell/page_header";
import { call_api } from "@/shared/api_client";
import type { claude_pause } from "@/shared/claude_pause";
import { Icon } from "@/shared/icons";
import { Theme_toggle } from "@/shared/theme_toggle";
import type { claude_state } from "@/shared/types";
import { Connect_panel } from "./connect_panel";
import { Oauth_notice, use_oauth_notice } from "./project_page";
import { Project_header } from "./project_header";
import { use_project } from "./use_project";

type status_reply = claude_state & { pause?: claude_pause | null };

// Sources, per-project device/Claude info, model, usage, and appearance settings.
export function Sources_page() {
  const router = useRouter();
  const { item, upsert } = use_project();
  const { device_for, device_epoch } = use_devices();
  const { notice, clear } = use_oauth_notice();
  const [claude, set_claude] = useState<status_reply | null>(null);

  const bound_device = item ? device_for(item.id) : null;

  useEffect(() => {
    if (!item) return;
    call_api<status_reply>("/api/claude_status")
      .then(set_claude)
      .catch(() => set_claude(null));
  }, [item, bound_device?.id, device_epoch]);

  if (!item) {
    return (
      <>
        <Page_header title="Project not found" />
        <div className="content"><div className="notice notice_error" role="alert"><Icon name="alert" /><div className="m">This project does not exist any more.</div></div></div>
      </>
    );
  }

  const claude_label = !claude
    ? "Checking Claude on connected device..."
    : claude.status === "ok"
      ? claude.pause
        ? `Limit reached (${claude.account ?? "connected"})`
        : claude.account
          ? `Connected via ${bound_device ? bound_device.name : "this device"} · ${claude.account}`
          : `Connected via ${bound_device ? bound_device.name : "this device"}`
      : claude.reason || "Claude not signed in on this device";

  return (
    <>
      <Project_header item={item} section="Sources" />
      <div className="content stack" style={{ gap: 20, maxWidth: 680 }}>
        <Oauth_notice message={notice} on_dismiss={clear} />

        <section className="panel">
          <div className="panel_head">
            <div>
              <h2 className="panel_title">Connected sources</h2>
              <p className="panel_desc">Tasks are collected from these. Disconnect one and its tasks stop updating.</p>
            </div>
          </div>
          <div className="panel_body">
            <Connect_panel item={item} on_change={upsert} on_finish={() => router.push(`/projects/${item.id}`)} finish_label="Back to tasks" />
          </div>
        </section>

        <section className="panel">
          <div className="panel_head">
            <div>
              <h2 className="panel_title">Device &amp; Claude</h2>
              <p className="panel_desc">Claude automatically connects through this project&apos;s linked Build device.</p>
            </div>
          </div>
          <div className="panel_body stack" style={{ gap: 12 }}>
            <div className="connect_list">
              <div className={`connect_card ${bound_device ? "on" : ""}`}>
                <span className="icon_tile"><Icon name="devices" /></span>
                <div className="meta">
                  <b>{bound_device ? bound_device.name : "Local device"}</b>
                  <span>{claude_label}</span>
                </div>
                <Link className="btn btn_secondary btn_sm" href={`/projects/${item.id}/devices`}>
                  {bound_device ? "Change device" : "Connect device"}
                </Link>
              </div>
            </div>

            <div className="row" style={{ justifyContent: "space-between", paddingTop: 4 }}>
              <div className="row" style={{ gap: 8 }}>
                <span className="text_sm c_secondary">Model</span>
                <Model_menu />
              </div>
              <div className="row" style={{ gap: 8 }}>
                <span className="text_sm c_secondary">Theme</span>
                <Theme_toggle />
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}

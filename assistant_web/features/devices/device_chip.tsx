"use client";

import Link from "next/link";
import { Icon } from "@/shared/icons";
import { use_devices } from "./device_context";

export function Device_chip() {
  const { active_device } = use_devices();
  return (
    <Link
      href="/devices"
      className={`device_chip ${active_device ? "connected" : ""}`}
      title={active_device ? `Connected to ${active_device.name} (${active_device.tailscale_ip || active_device.url})` : "Choose a Tailscale Build device"}
    >
      <span className={`device_dot ${active_device ? "on" : ""}`} aria-hidden="true" />
      <Icon name="devices" />
      <span className="device_chip_name">{active_device ? active_device.name : "Local"}</span>
    </Link>
  );
}

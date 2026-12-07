import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

export type tailscale_device = {
  id: string;
  hostname: string;
  dns_name: string;
  ip: string;
  os: string;
  online: boolean;
  is_self: boolean;
};

export type tailscale_info = {
  installed: boolean;
  running: boolean;
  self: tailscale_device | null;
  devices: tailscale_device[];
  error: string | null;
};

type raw_peer = {
  ID?: string;
  HostName?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  OS?: string;
  Online?: boolean;
};

type raw_status = {
  BackendState?: string;
  Self?: raw_peer;
  Peer?: Record<string, raw_peer>;
};

const TAILSCALE_TIMEOUT_MS = 5_000;

export function find_tailscale_binary(): string | null {
  const explicit = process.env.TAILSCALE_BIN;
  if (explicit && existsSync(explicit)) return explicit;

  const names = process.platform === "win32" ? ["tailscale.exe"] : ["tailscale"];
  const extra_dirs =
    process.platform === "win32"
      ? [
          process.env.ProgramFiles && path.join(process.env.ProgramFiles, "Tailscale"),
          process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "Tailscale"),
          "C:\\Program Files\\Tailscale",
        ]
      : [
          "/Applications/Tailscale.app/Contents/MacOS",
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
        ];

  const mac_app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  if (process.platform === "darwin" && existsSync(mac_app)) return mac_app;

  for (const dir of [...(process.env.PATH ?? "").split(path.delimiter), ...extra_dirs]) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

const ipv4_of = (ips: string[] | undefined): string =>
  (ips ?? []).find((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip)) ?? ips?.[0] ?? "";

const clean_dns = (name: string | undefined): string => (name ?? "").replace(/\.$/, "");

function is_internal_infra_peer(peer: raw_peer): boolean {
  const host = (peer.HostName || "").toLowerCase();
  if (host.startsWith("funnel-ingress")) return true;
  const has_ipv4 = (peer.TailscaleIPs ?? []).some((ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip));
  if (!has_ipv4 && (!peer.OS || peer.OS.toLowerCase() === "unknown")) return true;
  return false;
}

function to_device(peer: raw_peer, is_self: boolean): tailscale_device | null {
  if (!is_self && is_internal_infra_peer(peer)) return null;
  const ip = ipv4_of(peer.TailscaleIPs);
  if (!ip) return null;
  const dns_name = clean_dns(peer.DNSName);
  const hostname = (peer.HostName || dns_name.split(".")[0] || ip).trim();
  return {
    id: peer.ID || dns_name || ip,
    hostname,
    dns_name,
    ip,
    os: (peer.OS || "unknown").toLowerCase(),
    online: is_self ? true : peer.Online === true,
    is_self,
  };
}

export function parse_tailscale_status(raw_json: string): tailscale_info {
  const data = JSON.parse(raw_json) as raw_status;
  const running = data.BackendState === "Running";
  const self = data.Self ? to_device(data.Self, true) : null;
  const peers = Object.values(data.Peer ?? {})
    .map((peer) => to_device(peer, false))
    .filter((device): device is tailscale_device => device !== null);

  peers.sort((a, b) => Number(b.online) - Number(a.online) || a.hostname.localeCompare(b.hostname));
  const devices = [...(self ? [self] : []), ...peers];
  return { installed: true, running, self, devices, error: running ? null : `Tailscale is ${data.BackendState || "stopped"}` };
}

export async function get_tailscale_status(): Promise<tailscale_info> {
  const binary = find_tailscale_binary();
  if (!binary) {
    return {
      installed: false,
      running: false,
      self: null,
      devices: [],
      error: "Tailscale is not installed on this device.",
    };
  }
  return new Promise((resolve) => {
    execFile(binary, ["status", "--json"], { windowsHide: true, timeout: TAILSCALE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const msg = (stderr || error.message || "Could not read Tailscale status").trim().split("\n")[0];
        resolve({ installed: true, running: false, self: null, devices: [], error: msg });
        return;
      }
      try {
        resolve(parse_tailscale_status(stdout));
      } catch (parse_error) {
        resolve({ installed: true, running: false, self: null, devices: [], error: (parse_error as Error).message });
      }
    });
  });
}

// Tailscale CGNAT range is 100.64.0.0/10 (100.64.0.0 - 100.127.255.255) and IPv6 fd7a:115c:a1e0::/48.
// Also allows loopback for local connections on the same machine.
export function is_tailscale_or_loopback(remote_address: string | undefined | null): boolean {
  if (!remote_address) return false;
  const addr = remote_address.trim().replace(/^::ffff:/i, "");
  if (addr === "127.0.0.1" || addr === "::1" || addr === "localhost") return true;
  if (addr.toLowerCase().startsWith("fd7a:115c:a1e0:")) return true;
  const parts = addr.split(".").map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
  }
  return false;
}

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { parse_tunnel_url, publish_address } from "@/shared/phone_link";
import { log } from "./log.ts";

// Keeps the phone connection alive for as long as the server runs: starts a free Cloudflare quick tunnel to the web app,
// tells the phone its new address, and starts over if the tunnel ever drops. Off when no phone token is set.

const WEB_PORT = 3210;
const REPUBLISH_MS = 20 * 60_000; // ntfy keeps messages about 12 hours; this keeps the newest one fresh
const MIN_RESTART_MS = 3_000;
const MAX_RESTART_MS = 60_000;

export function find_cloudflared(): string | null {
  const explicit = process.env.CLOUDFLARED_BIN;
  if (explicit && existsSync(explicit)) return explicit;
  const roots = [process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links"), process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"], "cloudflared"), process.env.ProgramFiles && path.join(process.env.ProgramFiles, "cloudflared")];
  for (const dir of [...(process.env.PATH ?? "").split(path.delimiter), ...roots]) {
    if (!dir) continue;
    const candidate = path.join(dir, process.platform === "win32" ? "cloudflared.exe" : "cloudflared");
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

// The web app serves https when a local certificate exists (see assistant_web/start_server.mjs), else plain http.
const origin = () => {
  const certs = path.resolve(process.cwd(), "..", "assistant_db", "certs");
  return existsSync(path.join(certs, "localhost.pem")) ? `https://127.0.0.1:${WEB_PORT}` : `http://127.0.0.1:${WEB_PORT}`;
};

export function start_tunnel(): void {
  const token = process.env.ASSISTANT_PHONE_TOKEN ?? "";
  if (token.length < 24) return;
  const binary = find_cloudflared();
  if (!binary) {
    void log("phone tunnel: cloudflared was not found (install it with: winget install Cloudflare.cloudflared)");
    return;
  }

  let address: string | null = null;
  let child: ChildProcess | null = null;
  let delay = MIN_RESTART_MS;

  const publish = async () => {
    if (!address) return;
    try {
      await publish_address(token, address);
    } catch (error) {
      await log(`phone tunnel: could not publish the address: ${(error as Error).message}`);
    }
  };

  const run = () => {
    address = null;
    const url = origin();
    child = spawn(binary, ["tunnel", "--url", url, "--no-autoupdate", ...(url.startsWith("https") ? ["--no-tls-verify"] : [])], { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let buffer = "";
    child.stderr?.on("data", (chunk) => {
      buffer = (buffer + chunk).slice(-4000);
      const found = parse_tunnel_url(buffer);
      if (found && found !== address) {
        address = found;
        delay = MIN_RESTART_MS;
        void log(`phone tunnel up: ${found}`);
        void publish();
      }
    });
    child.on("error", (error) => void log(`phone tunnel failed to start: ${error.message}`));
    child.on("close", () => {
      address = null;
      void log(`phone tunnel closed, starting again in ${Math.round(delay / 1000)}s`);
      setTimeout(run, delay).unref();
      delay = Math.min(delay * 2, MAX_RESTART_MS);
    });
  };

  run();
  setInterval(() => void publish(), REPUBLISH_MS).unref();
  process.on("exit", () => child?.kill());
}

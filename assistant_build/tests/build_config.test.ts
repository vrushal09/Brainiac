import assert from "node:assert/strict";
import { test } from "node:test";
import { decode_pairing_key, encode_pairing_key, verify_build_token } from "../../assistant_web/shared/build_auth.ts";
import { is_tailscale_or_loopback, parse_tailscale_status } from "../../assistant_web/shared/tailscale.ts";

test("pairing key round-trips and rejects malformed input", () => {
  const token = "a".repeat(64);
  const key = encode_pairing_key({
    url: "http://100.82.120.98:3211",
    fallback_url: "http://vrushal.tail818b85.ts.net:3211",
    token,
    name: "Vrushal",
    device_id: "build_1234",
    os: "windows",
  });
  assert.ok(key.startsWith("asst_"));
  const decoded = decode_pairing_key(key);
  assert.equal(decoded.url, "http://100.82.120.98:3211");
  assert.equal(decoded.fallback_url, "http://vrushal.tail818b85.ts.net:3211");
  assert.equal(decoded.token, token);
  assert.equal(decoded.name, "Vrushal");
  assert.equal(decoded.device_id, "build_1234");
  assert.throws(() => decode_pairing_key("bad_key"), /must start with asst_/);
  assert.throws(() => decode_pairing_key("asst_notjson"), /Invalid pairing key/);
});

test("build token verifies Bearer header, custom header, and query parameter", () => {
  const secret = "s".repeat(48);
  assert.equal(verify_build_token(new Request("http://x/api/projects", { headers: { authorization: `Bearer ${secret}` } }), secret), true);
  assert.equal(verify_build_token(new Request("http://x/api/projects", { headers: { "x-assistant-token": secret } }), secret), true);
  assert.equal(verify_build_token(new Request(`http://x/api/oauth_start?build_token=${secret}`), secret), true);
  assert.equal(verify_build_token(new Request("http://x/api/projects", { headers: { authorization: "Bearer wrong" } }), secret), false);
  assert.equal(verify_build_token(new Request("http://x/api/projects"), secret), false);
});

test("Tailscale IP guard allows only Tailscale CGNAT and loopback addresses", () => {
  assert.equal(is_tailscale_or_loopback("127.0.0.1"), true);
  assert.equal(is_tailscale_or_loopback("::1"), true);
  assert.equal(is_tailscale_or_loopback("::ffff:127.0.0.1"), true);
  assert.equal(is_tailscale_or_loopback("100.64.0.1"), true);
  assert.equal(is_tailscale_or_loopback("100.82.120.98"), true);
  assert.equal(is_tailscale_or_loopback("::ffff:100.127.255.254"), true);
  assert.equal(is_tailscale_or_loopback("fd7a:115c:a1e0::b401:78fa"), true);
  assert.equal(is_tailscale_or_loopback("100.63.255.255"), false);
  assert.equal(is_tailscale_or_loopback("100.128.0.1"), false);
  assert.equal(is_tailscale_or_loopback("192.168.1.50"), false);
  assert.equal(is_tailscale_or_loopback("8.8.8.8"), false);
  assert.equal(is_tailscale_or_loopback(undefined), false);
});

test("Tailscale status JSON lists self first, then online peers, then offline peers", () => {
  const sample = JSON.stringify({
    BackendState: "Running",
    Self: { ID: "self1", HostName: "Vrushal", DNSName: "vrushal.tail.ts.net.", TailscaleIPs: ["100.82.120.98"], OS: "windows" },
    Peer: {
      k1: { ID: "p1", HostName: "OfflineBox", DNSName: "offline.tail.ts.net.", TailscaleIPs: ["100.82.120.10"], OS: "linux", Online: false },
      k2: { ID: "p2", HostName: "MacBook", DNSName: "macbook.tail.ts.net.", TailscaleIPs: ["100.82.120.99"], OS: "macOS", Online: true },
    },
  });
  const parsed = parse_tailscale_status(sample);
  assert.equal(parsed.running, true);
  assert.equal(parsed.devices.length, 3);
  assert.equal(parsed.devices[0].hostname, "Vrushal");
  assert.equal(parsed.devices[0].is_self, true);
  assert.equal(parsed.devices[1].hostname, "MacBook");
  assert.equal(parsed.devices[1].online, true);
  assert.equal(parsed.devices[2].hostname, "OfflineBox");
  assert.equal(parsed.devices[2].online, false);
});

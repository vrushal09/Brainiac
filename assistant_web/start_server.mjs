import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import path from "node:path";
import next from "next";

const HOST = "127.0.0.1";
const PORT = 3210;
const CERT_DIR = path.resolve(process.cwd(), "..", "assistant_db", "certs");
const CERT_FILE = path.join(CERT_DIR, "localhost.pem");
const KEY_FILE = path.join(CERT_DIR, "localhost-key.pem");

// Slack only accepts https redirect URLs, so the app serves https when a local certificate exists.
const use_https = existsSync(CERT_FILE) && existsSync(KEY_FILE);

// --dev: hot reload, no build step. Same https server, so sign-in works either way.
const dev = process.argv.includes("--dev");

const app = next({ dev, hostname: HOST, port: PORT });
const handle = app.getRequestHandler();
await app.prepare();

const listener = (request, response) => handle(request, response);
const server = use_https
  ? https.createServer({ key: readFileSync(KEY_FILE), cert: readFileSync(CERT_FILE) }, listener)
  : http.createServer(listener);

server.listen(PORT, HOST, () => {
  console.log(`Assistant ready on ${use_https ? "https" : "http"}://localhost:${PORT}`);
  if (!use_https) console.log("No certificate found: Slack sign-in needs https. Run assistant_extra\\make_cert.cmd");
});

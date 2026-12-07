const api = window.assistantBuild;

const $ = (id) => document.getElementById(id);
let latest = null;
let logs = [];

function setBadge(el, text, kind) {
  el.textContent = text;
  el.className = `badge badge-${kind}`;
}

function renderLogs() {
  const view = $("logView");
  view.textContent = logs.length
    ? logs.map((e) => `${e.at.slice(11, 19)}  ${e.line}`).join("\n")
    : "Waiting for engine activity...";
  view.scrollTop = view.scrollHeight;
}

function render(data) {
  latest = data;
  setBadge($("engineBadge"), "Online", "ok");
  $("subtitle").textContent = `${data.device_name} · ${data.os} · port ${data.port}`;
  $("deviceName").textContent = data.device_name;
  $("apiUrl").textContent = data.primary_url;

  const ts = data.tailscale;
  if (ts?.running && ts.self) {
    setBadge($("tsBadge"), "Connected", "ok");
    $("tsIp").textContent = ts.self.ip;
    $("tsDns").textContent = ts.self.dns_name || "—";
  } else if (ts?.installed) {
    setBadge($("tsBadge"), "Not running", "warn");
    $("tsIp").textContent = "Start Tailscale";
    $("tsDns").textContent = ts.error || "—";
  } else {
    setBadge($("tsBadge"), "Not installed", "err");
    $("tsIp").textContent = "Install Tailscale";
    $("tsDns").textContent = "—";
  }

  const claude = data.claude;
  const loginBtn = $("claudeLoginBtn");
  if (claude?.status === "ok") {
    setBadge($("claudeBadge"), data.claude_paused ? "Paused" : "Connected", data.claude_paused ? "warn" : "ok");
    $("claudeAccount").textContent = claude.account ? `Signed in as ${claude.account}` : "Claude CLI is ready on this device.";
    loginBtn.classList.add("hidden");
  } else if (claude?.status === "down") {
    setBadge($("claudeBadge"), "Disconnected", "err");
    $("claudeAccount").textContent = claude.reason || "Claude CLI is not signed in.";
    loginBtn.classList.toggle("hidden", claude.fix !== "login");
  } else {
    setBadge($("claudeBadge"), "Checking", "muted");
    $("claudeAccount").textContent = "Checking Claude CLI...";
    loginBtn.classList.add("hidden");
  }

  const w = data.workers || { heavy: 0, light: 0, active_jobs: 0 };
  const active = w.heavy + w.light;
  setBadge($("workerBadge"), active > 0 ? `${active} running` : "Idle", active > 0 ? "warn" : "ok");
  const count = (data.projects || []).length;
  $("workerMeta").textContent = `${count} ${count === 1 ? "project" : "projects"} · polls Plane In Progress tasks every 2m`;

  if (data.env?.plane_configured) {
    setBadge($("planeEnvBadge"), "Configured", "ok");
  } else {
    setBadge($("planeEnvBadge"), "Not set", "muted");
  }
  const slugInput = $("planeSlugInput");
  if (!slugInput.value && data.env?.plane_workspace_slug) {
    slugInput.value = data.env.plane_workspace_slug;
  }

  if (Array.isArray(data.logs)) {
    logs = data.logs;
    renderLogs();
  }
}

async function refresh() {
  try {
    const data = await api.getStatus();
    render(data);
  } catch (err) {
    setBadge($("engineBadge"), "Starting", "warn");
    $("subtitle").textContent = err.message || "Waiting for engine...";
  }
}

$("copyKeyBtn").addEventListener("click", async () => {
  if (!latest?.pairing_key) return;
  await api.copy(latest.pairing_key);
  $("copyHint").textContent = "Pairing key copied! Paste it in Assistant Web -> Devices if not using auto-setup.";
  setTimeout(() => { $("copyHint").textContent = ""; }, 4000);
});

$("rotateBtn").addEventListener("click", async () => {
  const data = await api.rotateToken();
  render(data);
  $("copyHint").textContent = "Access key rotated. Existing Web clients will re-pair cleanly.";
  setTimeout(() => { $("copyHint").textContent = ""; }, 4000);
});

$("openDataBtn").addEventListener("click", () => api.openDataDir());

$("checkClaudeBtn").addEventListener("click", async () => {
  $("checkClaudeBtn").disabled = true;
  try {
    render(await api.checkClaude());
  } finally {
    $("checkClaudeBtn").disabled = false;
  }
});

$("claudeLoginBtn").addEventListener("click", () => api.claudeLogin());

$("syncPlaneBtn").addEventListener("click", async () => {
  $("syncPlaneBtn").disabled = true;
  try {
    render(await api.syncPlane());
  } finally {
    $("syncPlaneBtn").disabled = false;
  }
});

$("savePlaneBtn").addEventListener("click", async () => {
  const slug = $("planeSlugInput").value.trim();
  const key = $("planeKeyInput").value.trim();
  $("savePlaneBtn").disabled = true;
  try {
    const data = await api.savePlaneEnv({ plane_workspace_slug: slug, plane_api_key: key });
    $("planeKeyInput").value = "";
    render(data);
    $("planeFeedback").textContent = "Saved Plane settings to .env.local.";
    setTimeout(() => { $("planeFeedback").textContent = ""; }, 4000);
  } catch (err) {
    $("planeFeedback").textContent = err.message || "Could not save.";
  } finally {
    $("savePlaneBtn").disabled = false;
  }
});

api.onLog((entry) => {
  logs.push(entry);
  if (logs.length > 200) logs.shift();
  renderLogs();
});

api.onReady(() => void refresh());

void refresh();
setInterval(() => void refresh(), 5_000);

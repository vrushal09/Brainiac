import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { Client as SshClient, type ConnectConfig } from "ssh2";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function find_engine_bundle(): string | null {
  const candidates = [
    path.resolve(process.cwd(), "..", "assistant_build", "dist", "engine.mjs"),
    path.resolve(process.cwd(), "assistant_build", "dist", "engine.mjs"),
  ];
  for (const file of candidates) {
    if (existsSync(file)) return file;
  }
  return null;
}

export function suggest_ssh_username(hostname: string): string {
  const apostrophe = /^([A-Za-z0-9._-]+)['’]s\b/.exec(hostname.trim());
  if (apostrophe) return apostrophe[1].toLowerCase();
  const token = /^([A-Za-z0-9._-]+)/.exec(hostname.trim());
  if (token && token[1].length >= 2) return token[1].toLowerCase();
  return os.userInfo().username;
}

export function is_tcp_open(host: string, port: number, timeout_ms = 2_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout_ms);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
  });
}

async function wait_for_build(url: string, timeout_ms = 16_000): Promise<boolean> {
  const deadline = Date.now() + timeout_ms;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/build/discover`, {
        cache: "no-store",
        signal: AbortSignal.timeout(2_000),
      });
      if (res.ok) return true;
    } catch {
      // keep waiting
    }
    await sleep(600);
  }
  return false;
}

// Starts Assistant Build locally on THIS PC (installed desktop app if present, else bundled engine.mjs).
export async function start_local_build(port: number): Promise<boolean> {
  const url = `http://127.0.0.1:${port}`;
  if (await wait_for_build(url, 1_200)) return true;

  const installed =
    process.platform === "win32"
      ? [
          path.join(process.env.LOCALAPPDATA ?? "", "Programs", "Assistant Build", "Assistant Build.exe"),
          path.join(process.env.LOCALAPPDATA ?? "", "Programs", "assistant-build", "Assistant Build.exe"),
        ]
      : ["/Applications/Assistant Build.app/Contents/MacOS/Assistant Build"];

  const exe = installed.find((p) => p && existsSync(p));
  if (exe) {
    const child = spawn(exe, [], { detached: true, stdio: "ignore", windowsHide: false });
    child.unref();
    if (await wait_for_build(url, 15_000)) return true;
  }

  const engine = find_engine_bundle();
  if (!engine) return false;
  const child = spawn(process.execPath, [engine], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    env: { ...process.env, ASSISTANT_BUILD_PORT: String(port) },
  });
  child.unref();
  return wait_for_build(url, 12_000);
}

function load_local_ssh_keys(): Buffer[] {
  const dir = path.join(os.homedir(), ".ssh");
  if (!existsSync(dir)) return [];
  const keys: Buffer[] = [];
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".pub") || name.endsWith(".ppk") || name.startsWith("known_hosts") || name === "config") continue;
    try {
      const raw = readFileSync(path.join(dir, name));
      if (raw.toString("utf8", 0, 64).includes("PRIVATE KEY")) keys.push(raw);
    } catch {
      // skip unreadable file
    }
  }
  return keys;
}

function ssh_connect(config: ConnectConfig): Promise<SshClient> {
  return new Promise((resolve, reject) => {
    const client = new SshClient();
    client.once("ready", () => resolve(client));
    client.once("error", (err) => {
      client.end();
      reject(err);
    });
    client.connect({ readyTimeout: 10_000, ...config });
  });
}

function ssh_exec(client: SshClient, command: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    client.exec(command, (err, stream) => {
      if (err) return reject(err);
      let stdout = "";
      let stderr = "";
      stream.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
      stream.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
      stream.once("close", (code: number | null) => resolve({ code: code ?? 0, stdout, stderr }));
    });
  });
}

function sftp_upload(client: SshClient, local_file: string, remote_path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    client.sftp((err, sftp) => {
      if (err) return reject(err);
      const data = readFileSync(local_file);
      const stream = sftp.createWriteStream(remote_path);
      stream.once("error", reject);
      stream.once("close", () => resolve());
      stream.end(data);
    });
  });
}

const NODE_FALLBACK_VERSION = "v22.21.1";
const GH_FALLBACK_VERSION = "2.74.0";

function unix_start_script(port: number): string {
  // Runs under /bin/sh (avoids zsh NOMATCH glob errors on macOS).
  // Automatically ensures ALL Build dependencies are installed with zero sudo:
  //   1. Node.js 22+ (into ~/.assistant-build/node if missing)
  //   2. GitHub CLI `gh` (into ~/.assistant-build/bin/gh if missing)
  //   3. Claude Code CLI `claude` (into ~/.assistant-build/node/bin/claude via npm if missing)
  // Then starts ~/.assistant-build/engine.mjs persistently via launchd (macOS) or nohup (Linux).
  const body = [
    'set -e',
    'DIR="$HOME/.assistant-build"',
    'mkdir -p "$DIR/data" "$DIR/bin"',
    'OS_RAW="$(uname -s)"',
    'ARCH_RAW="$(uname -m)"',
    'case "$OS_RAW" in Darwin) OS_TAG="darwin"; GH_OS="macOS"; GH_EXT="zip" ;; Linux) OS_TAG="linux"; GH_OS="linux"; GH_EXT="tar.gz" ;; *) echo "Unsupported OS: $OS_RAW" >&2; exit 43 ;; esac',
    'case "$ARCH_RAW" in arm64|aarch64) ARCH_TAG="arm64"; GH_ARCH="arm64" ;; x86_64|amd64) ARCH_TAG="x64"; GH_ARCH="amd64" ;; *) echo "Unsupported arch: $ARCH_RAW" >&2; exit 43 ;; esac',
    '',
    '# 1. Ensure Node.js 22+',
    'NODE_BIN=""',
    'is_node22() {',
    '  [ -n "$1" ] && [ -x "$1" ] || return 1',
    '  MAJOR=$("$1" -p "Number(process.versions.node.split(\'.\')[0])" 2>/dev/null || echo 0)',
    '  [ "$MAJOR" -ge 22 ] 2>/dev/null',
    '}',
    'SHELL_NODE="$(/bin/zsh -lc "command -v node" 2>/dev/null || /bin/bash -lc "command -v node" 2>/dev/null || command -v node 2>/dev/null || true)"',
    'for c in "$DIR/node/bin/node" "$SHELL_NODE" /opt/homebrew/bin/node /opt/homebrew/opt/node@22/bin/node /usr/local/bin/node "$HOME/.volta/bin/node" /usr/bin/node; do',
    '  if is_node22 "$c"; then NODE_BIN="$c"; break; fi',
    'done',
    'if [ -z "$NODE_BIN" ] && [ -d "$HOME/.nvm/versions/node" ]; then',
    '  for d in "$HOME/.nvm/versions/node"/*; do',
    '    if is_node22 "$d/bin/node"; then NODE_BIN="$d/bin/node"; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ] && [ -d "$HOME/.fnm/node-versions" ]; then',
    '  for d in "$HOME/.fnm/node-versions"/*; do',
    '    if is_node22 "$d/installation/bin/node"; then NODE_BIN="$d/installation/bin/node"; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ] && [ -d "$HOME/.local/share/mise/installs/node" ]; then',
    '  for d in "$HOME/.local/share/mise/installs/node"/*; do',
    '    if is_node22 "$d/bin/node"; then NODE_BIN="$d/bin/node"; fi',
    '  done',
    'fi',
    'if [ -z "$NODE_BIN" ]; then',
    `  TAR_NAME="node-${NODE_FALLBACK_VERSION}-$OS_TAG-$ARCH_TAG"`,
    `  URL="https://nodejs.org/dist/${NODE_FALLBACK_VERSION}/$TAR_NAME.tar.gz"`,
    '  rm -rf "$DIR/node" "$DIR/node_tmp"',
    '  mkdir -p "$DIR/node_tmp"',
    '  curl -fsSL "$URL" | tar -xz -C "$DIR/node_tmp"',
    '  mv "$DIR/node_tmp/$TAR_NAME" "$DIR/node"',
    '  rm -rf "$DIR/node_tmp"',
    '  NODE_BIN="$DIR/node/bin/node"',
    'fi',
    'if ! is_node22 "$NODE_BIN"; then echo "NODE_INSTALL_FAILED" >&2; exit 42; fi',
    'NODE_DIR="$(dirname "$NODE_BIN")"',
    'export PATH="$DIR/bin:$DIR/node/bin:$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/Applications/Tailscale.app/Contents/MacOS:$PATH"',
    '',
    '# 2. Ensure GitHub CLI (gh)',
    'if ! command -v gh >/dev/null 2>&1; then',
    `  GH_BASE="gh_${GH_FALLBACK_VERSION}_\${GH_OS}_\${GH_ARCH}"`,
    `  GH_URL="https://github.com/cli/cli/releases/download/v${GH_FALLBACK_VERSION}/\${GH_BASE}.\${GH_EXT}"`,
    '  rm -rf "$DIR/gh_tmp" && mkdir -p "$DIR/gh_tmp"',
    '  if [ "$GH_EXT" = "zip" ]; then',
    '    curl -fsSL "$GH_URL" -o "$DIR/gh_tmp/gh.zip" && unzip -q -o "$DIR/gh_tmp/gh.zip" -d "$DIR/gh_tmp" || true',
    '  else',
    '    curl -fsSL "$GH_URL" | tar -xz -C "$DIR/gh_tmp" || true',
    '  fi',
    '  if [ -f "$DIR/gh_tmp/$GH_BASE/bin/gh" ]; then',
    '    cp "$DIR/gh_tmp/$GH_BASE/bin/gh" "$DIR/bin/gh" && chmod +x "$DIR/bin/gh"',
    '  fi',
    '  rm -rf "$DIR/gh_tmp"',
    'fi',
    '',
    '# 3. Ensure Claude Code CLI (claude)',
    'if ! command -v claude >/dev/null 2>&1; then',
    '  if [ -x "$NODE_DIR/npm" ]; then',
    '    NPM_CONFIG_PREFIX="$DIR/tools" "$NODE_DIR/npm" install -g @anthropic-ai/claude-code >/dev/null 2>&1 || true',
    '    if [ -x "$DIR/tools/bin/claude" ]; then ln -sf "$DIR/tools/bin/claude" "$DIR/bin/claude"; fi',
    '  fi',
    'fi',
    '',
    '# 4. Launch Assistant Build engine persistently',
    'pkill -f "$DIR/engine.mjs" 2>/dev/null || true',
    `export ASSISTANT_BUILD_PORT=${port}`,
    'export ASSISTANT_DATA_DIR="$DIR/data"',
    'FULL_PATH="$DIR/bin:$DIR/tools/bin:$DIR/node/bin:$NODE_DIR:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:/Applications/Tailscale.app/Contents/MacOS:/usr/bin:/bin"',
    'if [ "$OS_TAG" = "darwin" ]; then',
    '  PLIST="$HOME/Library/LaunchAgents/dev.assistant.build.plist"',
    '  mkdir -p "$HOME/Library/LaunchAgents"',
    '  launchctl unload "$PLIST" 2>/dev/null || true',
    '  cat > "$PLIST" <<PLISTEOF',
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0"><dict>',
    '  <key>Label</key><string>dev.assistant.build</string>',
    '  <key>ProgramArguments</key><array><string>__NODE_BIN__</string><string>__DIR__/engine.mjs</string></array>',
    '  <key>EnvironmentVariables</key><dict>',
    `    <key>ASSISTANT_BUILD_PORT</key><string>${port}</string>`,
    '    <key>ASSISTANT_DATA_DIR</key><string>__DIR__/data</string>',
    '    <key>PATH</key><string>__FULL_PATH__</string>',
    '  </dict>',
    '  <key>RunAtLoad</key><true/>',
    '  <key>KeepAlive</key><true/>',
    '  <key>StandardOutPath</key><string>__DIR__/build.log</string>',
    '  <key>StandardErrorPath</key><string>__DIR__/build.log</string>',
    '</dict></plist>',
    'PLISTEOF',
    '  sed -i "" "s|__NODE_BIN__|$NODE_BIN|g; s|__DIR__|$DIR|g; s|__FULL_PATH__|$FULL_PATH|g" "$PLIST"',
    '  launchctl load -w "$PLIST" 2>/dev/null || (PATH="$FULL_PATH" nohup "$NODE_BIN" "$DIR/engine.mjs" > "$DIR/build.log" 2>&1 < /dev/null &)',
    'else',
    '  PATH="$FULL_PATH" nohup "$NODE_BIN" "$DIR/engine.mjs" > "$DIR/build.log" 2>&1 < /dev/null &',
    'fi',
    'echo "STARTED:$NODE_BIN"',
  ].join("\n");
  return `/bin/sh <<'__ASST_REMOTE_EOF__'\n${body}\n__ASST_REMOTE_EOF__`;
}

function windows_start_command(port: number): string {
  const script = [
    '$dir = Join-Path $env:USERPROFILE ".assistant-build"',
    '$data = Join-Path $dir "data"',
    '$bin = Join-Path $dir "bin"',
    'New-Item -ItemType Directory -Force $data, $bin | Out-Null',
    '$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source',
    'if (-not $node) { $localNode = Join-Path $dir "node\\node.exe"; if (Test-Path $localNode) { $node = $localNode } }',
    'if (-not $node) {',
    `  $ver = "${NODE_FALLBACK_VERSION}"`,
    '  $zip = Join-Path $dir "node.zip"',
    '  $tmp = Join-Path $dir "node_tmp"',
    '  Invoke-WebRequest -Uri "https://nodejs.org/dist/$ver/node-$ver-win-x64.zip" -OutFile $zip',
    '  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue',
    '  Expand-Archive -Path $zip -DestinationPath $tmp -Force',
    '  Move-Item (Join-Path $tmp "node-$ver-win-x64") (Join-Path $dir "node") -Force',
    '  Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue',
    '  $node = Join-Path $dir "node\\node.exe"',
    '}',
    '$nodeDir = Split-Path -Parent $node',
    '$env:PATH = "$bin;$dir\\tools;$nodeDir;$env:PATH"',
    'if (-not (Get-Command gh.exe -ErrorAction SilentlyContinue)) {',
    '  try {',
    `    $ghUrl = "https://github.com/cli/cli/releases/download/v${GH_FALLBACK_VERSION}/gh_${GH_FALLBACK_VERSION}_windows_amd64.zip"`,
    '    $ghZip = Join-Path $dir "gh.zip"; $ghTmp = Join-Path $dir "gh_tmp"',
    '    Invoke-WebRequest -Uri $ghUrl -OutFile $ghZip',
    '    Expand-Archive -Path $ghZip -DestinationPath $ghTmp -Force',
    '    Copy-Item (Join-Path $ghTmp "bin\\gh.exe") (Join-Path $bin "gh.exe") -Force',
    '    Remove-Item $ghZip, $ghTmp -Recurse -Force -ErrorAction SilentlyContinue',
    '  } catch {}',
    '}',
    'if (-not (Get-Command claude.exe -ErrorAction SilentlyContinue) -and -not (Get-Command claude.cmd -ErrorAction SilentlyContinue)) {',
    '  try { $env:NPM_CONFIG_PREFIX = Join-Path $dir "tools"; & (Join-Path $nodeDir "npm.cmd") install -g @anthropic-ai/claude-code | Out-Null } catch {}',
    '}',
    '$env:ASSISTANT_BUILD_PORT = "' + port + '"',
    '$env:ASSISTANT_DATA_DIR = $data',
    'Start-Process -FilePath $node -ArgumentList "`"$dir\\engine.mjs`"" -WindowStyle Hidden',
  ].join("; ");
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  return `powershell.exe -NoProfile -NonInteractive -EncodedCommand ${encoded}`;
}

export type remote_deploy_input = {
  host: string;
  os_name: string;
  port: number;
  username?: string;
  password?: string;
};

export type remote_deploy_result =
  | { ok: true }
  | { ok: false; needs_credentials: boolean; reason: string };

// One-time zero-touch remote setup over Tailscale SSH: uploads engine.mjs and starts Assistant Build on the remote PC.
export async function deploy_remote_build(input: remote_deploy_input): Promise<remote_deploy_result> {
  const bundle = find_engine_bundle();
  if (!bundle) {
    return { ok: false, needs_credentials: false, reason: "Engine bundle (assistant_build/dist/engine.mjs) was not found on this machine. Run npm run build:engine in assistant_build." };
  }

  const ssh_open = await is_tcp_open(input.host, 22, 2_500);
  if (!ssh_open) {
    return {
      ok: false,
      needs_credentials: false,
      reason: `Port 22 (SSH) is closed on ${input.host}. Enable Remote Login / SSH on that device or start Assistant Build there.`,
    };
  }

  const user = input.username?.trim();
  const candidates: ConnectConfig[] = [];
  if (user && input.password) {
    candidates.push({ host: input.host, port: 22, username: user, password: input.password });
  }
  const keys = load_local_ssh_keys();
  const try_users = [...new Set([user, os.userInfo().username].filter((u): u is string => Boolean(u)))];
  for (const u of try_users) {
    for (const key of keys) {
      candidates.push({ host: input.host, port: 22, username: u, privateKey: key });
    }
  }

  if (!candidates.length) {
    return { ok: false, needs_credentials: true, reason: "Enter the remote computer's login username and password for one-time setup." };
  }

  let client: SshClient | null = null;
  let last_error = "";
  for (const cfg of candidates) {
    try {
      client = await ssh_connect(cfg);
      break;
    } catch (err) {
      last_error = (err as Error).message;
    }
  }

  if (!client) {
    return {
      ok: false,
      needs_credentials: true,
      reason: input.password ? `SSH login failed: ${last_error}` : "Enter the remote computer's username and password for one-time auto-setup.",
    };
  }

  try {
    const is_win = input.os_name.toLowerCase().includes("win");
    if (is_win) {
      await ssh_exec(client, 'powershell.exe -NoProfile -Command "New-Item -ItemType Directory -Force (Join-Path $env:USERPROFILE \'.assistant-build\') | Out-Null"');
      const home_res = await ssh_exec(client, 'powershell.exe -NoProfile -Command "[Console]::Out.Write($env:USERPROFILE)"');
      const remote_home = home_res.stdout.trim().replace(/\\/g, "/");
      await sftp_upload(client, bundle, `${remote_home}/.assistant-build/engine.mjs`);
      await ssh_exec(client, windows_start_command(input.port));
    } else {
      const home_res = await ssh_exec(client, 'mkdir -p "$HOME/.assistant-build/data" && printf "%s" "$HOME"');
      const remote_home = home_res.stdout.trim();
      if (!remote_home) return { ok: false, needs_credentials: false, reason: "Could not resolve home directory on remote device." };
      await sftp_upload(client, bundle, `${remote_home}/.assistant-build/engine.mjs`);
      const run_res = await ssh_exec(client, unix_start_script(input.port));
      if (run_res.code === 42 || run_res.stderr.includes("NODE_INSTALL_FAILED")) {
        return { ok: false, needs_credentials: false, reason: `Could not install Node.js 22 automatically on the remote device: ${(run_res.stderr || run_res.stdout).trim().slice(0, 200)}` };
      }
      if (run_res.code !== 0) {
        return { ok: false, needs_credentials: false, reason: `Remote start failed: ${(run_res.stderr || run_res.stdout).trim().slice(0, 240)}` };
      }
    }
  } finally {
    client.end();
  }

  const ready = await wait_for_build(`http://${input.host}:${input.port}`, 16_000);
  if (!ready) {
    return { ok: false, needs_credentials: false, reason: `Assistant Build was deployed to ${input.host}, but port ${input.port} did not answer yet. Check ~/.assistant-build/build.log on that device.` };
  }
  return { ok: true };
}

export type project_secret_kind = "env" | "file";

const ENV_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export function normalize_secret_file_path(raw: string): string {
  const clean = raw.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  if (!clean || clean.length > 200) throw new Error("File path is required (max 200 chars).");
  if (clean.includes("\0") || /^[A-Za-z]:/.test(clean)) throw new Error("File path must be relative to the project folder.");
  const parts = clean.split("/");
  if (parts.some((p) => !p || p === "." || p === ".." || p.toLowerCase() === ".git")) {
    throw new Error("File path must stay inside the project folder and cannot touch .git.");
  }
  return parts.join("/");
}

export function normalize_env_key(raw: string): string {
  const key = raw.trim();
  if (!ENV_KEY_PATTERN.test(key)) {
    throw new Error("Environment variable name must use letters, digits, and underscores (e.g. SUPABASE_SERVICE_KEY).");
  }
  return key;
}

export function mask_secret_hint(kind: project_secret_kind, value: string): string {
  if (kind === "file") {
    const bytes = Buffer.byteLength(value, "utf8");
    return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`;
  }
  const trimmed = value.trim();
  if (trimmed.length <= 6) return "••••";
  return `ends …${trimmed.slice(-4)}`;
}

// Parses a pasted .env block (supports comments, `export KEY=VAL`, single/double quotes, and `=` inside values).
export function parse_env_text(raw: string): { name: string; value: string }[] {
  const out = new Map<string, string>();
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const stripped = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed;
    const eq = stripped.indexOf("=");
    if (eq <= 0) continue;
    const key = stripped.slice(0, eq).trim();
    if (!ENV_KEY_PATTERN.test(key)) continue;
    let val = stripped.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out.set(key, val);
  }
  return [...out.entries()].map(([name, value]) => ({ name, value }));
}

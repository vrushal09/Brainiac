import Link from "next/link";

// The four logo tiles, each drawn in a 100 x 100 box: talk (Slack), tasks (Plane), code (sessions), done.
export const TILE_TALK = "M50 0A50 50 0 0 1 50 100H0V50A50 50 0 0 1 50 0Z";
export const TILE_TASKS = "M0 0H100V26H0ZM0 37H100V63H0ZM0 74H62V100H0Z";
export const TILE_CODE = "M0 0H46L100 50L46 100H0L54 50Z";
export const TILE_DONE = "M0 0H68A32 32 0 0 1 100 32V100H66V58L24 100L0 76L42 34H0Z";
const TILE_STEP = 106;

// Inline so the colours stay tokens, unlike the static logo.svg used for the favicon.
export function Logo_mark() {
  return (
    <svg className="logo_mark" viewBox="0 0 206 206" role="img" aria-label="Assistant">
      <path className="logo_talk" d={TILE_TALK} />
      <path className="logo_tasks" d={TILE_TASKS} transform={`translate(${TILE_STEP} 0)`} />
      <path className="logo_code" d={TILE_CODE} transform={`translate(0 ${TILE_STEP})`} />
      <path className="logo_done" d={TILE_DONE} transform={`translate(${TILE_STEP} ${TILE_STEP})`} />
    </svg>
  );
}

// The app's own logo plus wordmark, always linking home. Every screen that shows the brand uses this.
export function Brand_link({ on_click }: { on_click?: () => void }) {
  return (
    <Link className="logo_link" href="/projects" onClick={on_click}>
      <Logo_mark />
      <span className="wordmark">assistant</span>
    </Link>
  );
}

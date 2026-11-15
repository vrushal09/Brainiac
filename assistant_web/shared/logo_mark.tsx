import Link from "next/link";

// Four flat tiles drawn in a 100 x 100 box. They are no longer the logo, but they still make the brand pattern on the empty screens.
export const TILE_TALK = "M50 0A50 50 0 0 1 50 100H0V50A50 50 0 0 1 50 0Z";
export const TILE_TASKS = "M0 0H100V26H0ZM0 37H100V63H0ZM0 74H62V100H0Z";
export const TILE_CODE = "M0 0H46L100 50L46 100H0L54 50Z";
export const TILE_DONE = "M0 0H68A32 32 0 0 1 100 32V100H66V58L24 100L0 76L42 34H0Z";
const TILE_STEP = 106;

// The mark: two tilted pills, a face paying attention. Inline so the colours follow the theme (see .logo_bg and .logo_eye).
export function Logo_mark() {
  return (
    <svg className="logo_mark" viewBox="0 0 64 64" role="img" aria-label="Assistant">
      <rect className="logo_bg" width="64" height="64" rx="18" />
      <rect className="logo_eye" x="19" y="21" width="10" height="21" rx="5" transform="rotate(-14 24 31.5)" />
      <rect className="logo_eye" x="35" y="23" width="10" height="21" rx="5" transform="rotate(-14 40 33.5)" />
    </svg>
  );
}

// The app's own logo plus wordmark, always linking home (Today). Every screen that shows the brand uses this.
export function Brand_link({ on_click }: { on_click?: () => void }) {
  return (
    <Link className="logo_link" href="/" onClick={on_click}>
      <Logo_mark />
      <span className="wordmark">Assistant</span>
    </Link>
  );
}

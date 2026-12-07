import Link from "next/link";
import { useId } from "react";

// Four flat tiles drawn in a 100 x 100 box. Used for the subtle brand pattern on empty screens.
export const TILE_TALK = "M50 0A50 50 0 0 1 50 100H0V50A50 50 0 0 1 50 0Z";
export const TILE_TASKS = "M0 0H100V26H0ZM0 37H100V63H0ZM0 74H62V100H0Z";
export const TILE_CODE = "M0 0H46L100 50L46 100H0L54 50Z";
export const TILE_DONE = "M0 0H68A32 32 0 0 1 100 32V100H66V58L24 100L0 76L42 34H0Z";

// The mark: warm golden (#fdbb43) rounded tile with a friendly cloud character, dark eyes, and a sparkle.
export function Logo_mark() {
  const uid = useId().replace(/:/g, "");
  const grad_id = `asst-bg-${uid}`;
  const mask_id = `asst-cloud-${uid}`;
  return (
    <svg className="logo_mark" viewBox="0 0 100 100" role="img" aria-label="Assistant">
      <defs>
        <linearGradient id={grad_id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#f7a61c" />
          <stop offset="52%" stopColor="#fdbb43" />
          <stop offset="100%" stopColor="#ffd56b" />
        </linearGradient>
        <mask id={mask_id}>
          <rect width="100" height="100" fill="#000" />
          <g fill="#fff">
            <circle cx="29.5" cy="54.5" r="14" />
            <circle cx="40.5" cy="41.5" r="15" />
            <circle cx="57" cy="40" r="14.5" />
            <circle cx="70" cy="56" r="12.5" />
            <circle cx="42" cy="64" r="13.5" />
            <circle cx="58" cy="64.5" r="14" />
            <circle cx="50" cy="54" r="16.5" />
          </g>
          <circle cx="74" cy="33.5" r="13.5" fill="#000" />
        </mask>
      </defs>
      <rect width="100" height="100" rx="24" fill={`url(#${grad_id})`} />
      <rect width="100" height="100" fill="#ffffff" mask={`url(#${mask_id})`} />
      <path fill="#ffffff" d="M74.5 22.2 Q74.5 32.5 84.8 32.5 Q74.5 32.5 74.5 42.8 Q74.5 32.5 64.2 32.5 Q74.5 32.5 74.5 22.2 Z" />
      <rect x="40.6" y="45.8" width="7.2" height="14.4" rx="3.6" fill="#0d0d10" />
      <rect x="52.2" y="45.8" width="7.2" height="14.4" rx="3.6" fill="#0d0d10" />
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

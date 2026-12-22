import type { DesktopBridge } from '@yg/domain';

declare global {
  interface Window { ygDesktop?: DesktopBridge }
}

/** Set only inside the desktop app (apps/desktop). */
export const desktop = typeof window === 'undefined' ? null : window.ygDesktop ?? null;

/** Shown when a provider's sign-in page opens in the system browser and the flow ends there. */
export const FINISH_IN_BROWSER = 'Finish connecting in your browser. This page updates when you are done.';

/** The address of this app, for copied links. */
export const webOrigin = () => location.origin;

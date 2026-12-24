import type { DesktopBridge } from '@brainiac/domain';

declare global {
  interface Window { brainiacDesktop?: DesktopBridge }
}

/** Set only inside the desktop app (apps/desktop). */
export const desktop = typeof window === 'undefined' ? null : window.brainiacDesktop ?? null;

/** Shown when a provider's sign-in page opens in the system browser and the flow ends there. */
export const FINISH_IN_BROWSER = 'Finish connecting in your browser. This page updates when you are done.';

/** The address of this app, for copied links. */
export const webOrigin = () => location.origin;

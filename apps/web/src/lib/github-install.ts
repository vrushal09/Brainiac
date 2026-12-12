/**
 * Choosing repositories happens on GitHub's install page. GitHub then returns to vBot's Setup URL (the site root),
 * so the page to come back to is remembered in this tab. Nothing GitHub puts in that URL is trusted or used:
 * the repositories are read again through the normal sign-in.
 */
const KEY = 'yg.githubInstall';

export function goToGithubInstall(installUrl: string) {
  sessionStorage.setItem(KEY, window.location.pathname);
  window.location.assign(installUrl);
}

export const githubInstallTried = () => sessionStorage.getItem(KEY) !== null;
export const clearGithubInstall = () => sessionStorage.removeItem(KEY);

/** Run before the app renders. */
export function resumeGithubInstall() {
  const back = sessionStorage.getItem(KEY);
  if (!back || !new URLSearchParams(window.location.search).has('setup_action')) return;
  if (/^\/[A-Za-z0-9_-]+\/settings\/integrations$/.test(back)) window.history.replaceState(null, '', `${back}?githubInstalled=1`);
}

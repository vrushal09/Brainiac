/** Public HTTPS origin of this server (a tunnel set in BRAINIAC_PUBLIC_URL), used in links that leave the PC, or null. */
export function publicHookBase(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.BRAINIAC_PUBLIC_URL?.trim();
  return explicit && /^https:\/\/[a-z0-9.-]+$/i.test(explicit) ? explicit : null;
}

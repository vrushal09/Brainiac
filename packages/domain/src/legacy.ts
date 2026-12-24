/**
 * Names Brainiac used before its rename. They are only read, so that existing tokens, records, settings and scripts
 * keep working. Nothing new is written with them, except the second webhook header for existing receivers.
 */
export const LEGACY = {
  apiToken: 'ygp_',
  deviceToken: 'ygd_',
  oauthAccess: 'ygo_',
  oauthRefresh: 'ygr_',
  agentHeader: 'x-yg-agent',
  webhookHeader: 'YG-Signature',
  workspaceExport: 'yg-workspace',
  runnerFolder: '.yg-runner',
  storagePrefix: 'yg.',
  envPrefix: 'YG_',
} as const;

/** Makes settings given under the old variable names visible under the new ones. */
export function aliasOldEnv(env: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(env)) {
    if (name.startsWith(LEGACY.envPrefix)) env[`BRAINIAC_${name.slice(LEGACY.envPrefix.length)}`] ??= value;
  }
}

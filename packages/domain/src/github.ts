import { z } from 'zod';
import { idSchema } from './model.js';

const action = <A extends string>(name: A) => z.object({ action: z.literal(name), workspaceId: idSchema });

/** The GitHub connection of a workspace (Settings → Integrations). */
export const githubActionSchema = z.union([
  action('status'), action('poll'), action('repos'), action('disconnect'),
  action('start').extend({ clientId: z.string().trim().regex(/^[A-Za-z0-9_.]{10,80}$/, 'That is not a GitHub client ID').optional() }),
]);
export type GithubAction = z.input<typeof githubActionSchema>;

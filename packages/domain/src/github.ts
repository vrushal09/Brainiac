import { z } from 'zod';
import { idSchema } from './model.js';

const action = <A extends string>(name: A) => z.object({ action: z.literal(name), workspaceId: idSchema });

/** The GitHub connection of a workspace (Settings → Integrations). */
export const githubActionSchema = z.union([
  action('status'), action('connect').extend({ token: z.string().min(1).max(500).optional() }), action('repos'), action('disconnect'),
]);
export type GithubAction = z.input<typeof githubActionSchema>;

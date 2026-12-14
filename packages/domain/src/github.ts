import { z } from 'zod';
import { idSchema } from './model.js';

const action = <A extends string>(name: A) => z.object({ action: z.literal(name), workspaceId: idSchema });

/** Whether the signed-in GitHub account may push to a repository. `unknown`: it could not be checked. */
export type RepoAccess = 'push' | 'read' | 'none' | 'unknown';

/** The person's own GitHub connection on this PC (Profile → Integrations) and what it may do in a workspace. */
export const githubActionSchema = z.union([
  action('status'), action('connect').extend({ token: z.string().min(1).max(500).optional() }), action('repos'), action('disconnect'),
  action('access').extend({ repoUrls: z.array(z.string().max(300)).max(50) }),
]);
export type GithubAction = z.input<typeof githubActionSchema>;

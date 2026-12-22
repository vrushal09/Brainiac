/** First-run setup: the chosen mode, the team key and the cloud setup steps. */
import { z } from 'zod';

const line = z.string().trim().min(1).max(200).regex(/^\S+$/);

export const firebaseWebSchema = z.object({
  apiKey: line.regex(/^[A-Za-z0-9_-]+$/),
  authDomain: line.regex(/^[a-z0-9.-]+$/),
  // It goes into a command line, so only the characters Firebase allows.
  projectId: z.string().trim().regex(/^[a-z][a-z0-9-]{4,29}$/),
  appId: line.regex(/^1:\d+:web:[a-f0-9]+$/),
});
export type FirebaseWeb = z.infer<typeof firebaseWebSchema>;

export const imagekitSchema = z.object({
  publicKey: line,
  privateKey: line,
  urlEndpoint: z.string().trim().url().startsWith('https://').max(200),
});
export type ImagekitKeys = z.infer<typeof imagekitSchema>;

const connectedSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('local') }),
  z.object({ mode: z.literal('cloud'), firebase: firebaseWebSchema, imagekit: imagekitSchema.optional() }),
]);
/** `ask` is a disconnected PC; `previous` is what it can go back to. */
export const modeFileSchema = z.union([connectedSchema, z.object({ mode: z.literal('ask'), previous: connectedSchema.optional() })]);
export { connectedSchema };
export type ModeFile = z.infer<typeof modeFileSchema>;
export type Connection = z.infer<typeof connectedSchema>;

const KEY_PREFIX = 'brainiac1.';

/** What teammates paste to join: the public Firebase web values, never ImageKit's keys. */
export function teamKey(firebase: FirebaseWeb): string {
  const { apiKey, authDomain, projectId, appId } = firebase;
  return KEY_PREFIX + btoa(JSON.stringify([apiKey, authDomain, projectId, appId])).replace(/=+$/, '').replaceAll('+', '-').replaceAll('/', '_');
}

export function readTeamKey(key: string): FirebaseWeb | null {
  const text = key.trim();
  if (!text.startsWith(KEY_PREFIX) || text.length > 2000) return null;
  try {
    const [apiKey, authDomain, projectId, appId] = JSON.parse(atob(text.slice(KEY_PREFIX.length).replaceAll('-', '+').replaceAll('_', '/'))) as string[];
    return firebaseWebSchema.safeParse({ apiKey, authDomain, projectId, appId }).data ?? null;
  } catch {
    return null;
  }
}

/** Accepts the `firebaseConfig = { ... }` block as the Firebase console shows it. */
export function readFirebaseBlock(text: string): Partial<FirebaseWeb> {
  const found: Partial<FirebaseWeb> = {};
  for (const name of ['apiKey', 'authDomain', 'projectId', 'appId'] as const) {
    const value = new RegExp(`${name}["']?\\s*:\\s*["']([^"']+)["']`).exec(text)?.[1];
    if (value) found[name] = value;
  }
  return found;
}

export type SetupStepId = 'node' | 'tools' | 'login' | 'project' | 'values' | 'database' | 'google' | 'publish' | 'imagekit';

export interface SetupStep {
  id: SetupStepId;
  title: string;
  help: string;
  /** Shown with Copy, and run as it is by the desktop app. `<id>` is the project ID. */
  command?: string;
  /** A console page; `<id>` is the project ID. */
  link?: string;
  optional?: boolean;
}

export const SETUP_STEPS: SetupStep[] = [
  { id: 'node', title: 'Install Node.js', help: 'Needed by the Firebase tools.', command: 'winget install OpenJS.NodeJS.LTS' },
  { id: 'tools', title: 'Install Firebase tools', help: 'Uploads the sign-in page and security rules.', command: 'npm install -g firebase-tools' },
  { id: 'login', title: 'Log in to Firebase', help: 'Use the Google account that will own the project.', command: 'firebase login' },
  { id: 'project', title: 'Create the project', help: 'Add a project, then add a web app to it and tick Firebase Hosting.', link: 'https://console.firebase.google.com/' },
  { id: 'values', title: 'Paste the web app settings', help: 'Project settings, General, Your apps. Paste the whole firebaseConfig block.', link: 'https://console.firebase.google.com/project/_/settings/general' },
  { id: 'database', title: 'Create the database', help: 'Firestore Database, Create database, production mode.', link: 'https://console.firebase.google.com/project/<id>/firestore' },
  { id: 'google', title: 'Turn on Google sign-in', help: 'Authentication, Sign-in method, Google. For invitation emails also turn on Email link.', link: 'https://console.firebase.google.com/project/<id>/authentication/providers' },
  { id: 'publish', title: 'Publish the rules and sign-in page', help: 'Run it again after an update that changes them.', command: 'firebase deploy --only "firestore,hosting" --project <id>' },
  { id: 'imagekit', title: 'File backup with ImageKit', help: 'Developer options on imagekit.io. These keys stay on this PC.', link: 'https://imagekit.io/dashboard/developer/api-keys', optional: true },
];

export const forProject = (text: string, projectId: string) => text.replaceAll('<id>', projectId);

export interface SetupStatus {
  /** The first screen is due. */
  needed: boolean;
  mode: 'local' | 'cloud' | null;
  /** What a disconnected PC was connected to. */
  previous: 'local' | 'cloud' | null;
  /** To hand to teammates. */
  key: string | null;
  /** False when an env file decides the project. */
  canDisconnect: boolean;
  /** Run buttons work on Windows only. */
  canRun: boolean;
}

export interface SetupInput {
  firebase?: FirebaseWeb;
  imagekit?: ImagekitKeys;
}
export interface SetupResult { ok: boolean; message: string }

export interface SetupBridge {
  status(): Promise<SetupStatus>;
  check(step: SetupStepId, input: SetupInput): Promise<SetupResult>;
  run(step: SetupStepId, input: SetupInput): Promise<SetupResult>;
  save(choice: Connection): Promise<SetupStatus>;
  /** Shows the first screen again after a restart. Nothing is deleted and no workspace is left. */
  disconnect(): Promise<void>;
  /** Goes back to what was disconnected. */
  reconnect(): Promise<void>;
  restart(): Promise<void>;
}

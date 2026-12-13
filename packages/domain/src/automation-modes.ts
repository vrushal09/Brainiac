/** What happens when a task is assigned to someone who has connected an AI agent. */
export const AUTO_START_MODES = ['off', 'ask', 'auto'] as const;
export type AutoStartMode = (typeof AUTO_START_MODES)[number];
export const AUTO_START_LABEL: Record<AutoStartMode, string> = { off: 'Off', ask: 'Ask me first', auto: 'Start automatically' };

/** Most runs one person may have working at once (the limit they can set). */
export const MAX_USER_PARALLEL = 8;
/** Used until the person chooses. */
export const DEFAULT_USER_PARALLEL = 2;

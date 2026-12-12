/** What happens when a task is assigned to someone who has connected an AI agent. */
export const AUTO_START_MODES = ['off', 'ask', 'auto'] as const;
export type AutoStartMode = (typeof AUTO_START_MODES)[number];
export const AUTO_START_LABEL: Record<AutoStartMode, string> = { off: 'Off', ask: 'Ask me first', auto: 'Start automatically' };

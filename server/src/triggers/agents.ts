import { onSchedule } from '../platform/events.js';
import { REGION } from '../core/admin.js';
import { sweepStaleRuns } from '../services/agents.js';
import { sweepOpenPrs } from '../services/pull-requests.js';

/**
 * Puts claimed-but-never-started agent runs back in the queue (device crashed or went offline before
 * launching the agent). One bounded collection-group query every 5 minutes; no writes when nothing is stale.
 */
export const agentRunsSweep = onSchedule({ schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  const { requeued, failed } = await sweepStaleRuns();
  if (requeued || failed) console.info('Agent runs swept', { requeued, failed });
});

/** Checks of open pull requests (bounded query; one GitHub look per open PR). */
export const agentPrChecks = onSchedule({ schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  await sweepOpenPrs();
});

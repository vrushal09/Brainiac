import { onSchedule } from '../platform/events.js';
import { REGION } from '../core/admin.js';
import { sweepGithubIssues } from '../github/issues.js';
import { sweepStaleRuns } from '../services/agents.js';
import { sweepMergedBuilds, sweepOpenPrs } from '../services/pull-requests.js';

/**
 * Puts claimed-but-never-started agent runs back in the queue (device crashed or went offline before
 * launching the agent). One bounded collection-group query every 5 minutes; no writes when nothing is stale.
 */
export const agentRunsSweep = onSchedule({ schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  const { requeued, failed } = await sweepStaleRuns();
  if (requeued || failed) console.info('Agent runs swept', { requeued, failed });
});

/** Checks of open pull requests and builds of merged ones (bounded queries). */
export const agentPrChecks = onSchedule({ schedule: 'every 5 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  await sweepOpenPrs();
  await sweepMergedBuilds();
});

/** Live sync of GitHub issues for connected repositories (every 1 minute, incremental after first sync). */
export const githubIssuesSync = onSchedule({ schedule: 'every 1 minutes', region: REGION, timeoutSeconds: 120 }, async () => {
  await sweepGithubIssues();
});

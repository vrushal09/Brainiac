import { onSchedule } from '../platform/events.js';
import { REGION } from '../core/admin.js';
import { runDueWorkflows } from '../services/workflows.js';

export const runWorkflows = onSchedule({ schedule: 'every 1 minutes', region: REGION }, async () => { await runDueWorkflows(); });

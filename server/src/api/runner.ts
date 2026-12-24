/**
 * Runner protocol for registered devices (`brainiac-runner`, packages/runner). Authenticated with a device
 * token (`brd_…`), never a user token, and limited to the device's own runs:
 *
 *   POST /api/v1/runner/heartbeat           → device config + runs to stop
 *   POST /api/v1/runner/claim               → the next queued run (or null)
 *   POST /api/v1/runner/runs/{runId}/report → progress, PR, preview, final status
 *   POST /api/v1/runner/runs/{runId}/files  → a picture or video one of the run's documents shows
 *   POST /api/v1/runner/picks/{issueId}     → which repository the device's agent chose for a task
 *   POST /api/v1/runner/runs/{runId}/messages → what the agent said and did; whether it is waiting
 *   POST /api/v1/runner/runs/{runId}/input    → replies the agent hasn't seen
 */
import type { Request, Response } from '../platform/https.js';
import { idSchema } from '@brainiac/domain';
import { answerPick } from '../services/auto-start.js';
import { addMessages, takeInput } from '../services/run-chat.js';
import { AppError, parse } from '../core/errors.js';
import { rateLimit, recordAuthFailure } from '../core/ratelimit.js';
import { authenticateDevice, claim, heartbeat, report } from '../services/agents.js';
import { addRunFile } from '../services/run-files.js';

export const RUNNER_PREFIX = '/api/v1/runner/';

export function isRunnerPath(path: string) {
  return path.startsWith(RUNNER_PREFIX);
}

export async function runnerHandler(req: Request, res: Response) {
  // Devices are not browsers: refuse cross-origin use outright.
  if (req.get('Origin')) throw new AppError('permission-denied', 'Origin is not allowed');
  if (req.method !== 'POST') throw new AppError('not-found', 'Route not found');
  const device = await authenticateDevice(req.get('Authorization')).catch(async (error: unknown) => {
    if (error instanceof AppError && error.code === 'unauthenticated') await recordAuthFailure(req);
    throw error;
  });
  await rateLimit(`runner:${device.workspaceId}:${device.deviceId}`, 240, 60_000);
  const path = req.path.replace(/\/$/, '');
  const body: unknown = req.body ?? {};
  if (path === '/api/v1/runner/heartbeat') {
    res.status(200).json({ data: await heartbeat(device, body) });
    return;
  }
  if (path === '/api/v1/runner/claim') {
    res.status(200).json({ data: await claim(device) });
    return;
  }
  const m = /^\/api\/v1\/runner\/runs\/([^/]+)\/report$/.exec(path);
  if (m) {
    const runId = parse(idSchema, m[1]);
    res.status(200).json({ data: await report(device, runId, body) });
    return;
  }
  const file = /^\/api\/v1\/runner\/runs\/([^/]+)\/files$/.exec(path);
  if (file) {
    res.status(200).json({ data: await addRunFile(device, parse(idSchema, file[1]), body) });
    return;
  }
  const chat = /^\/api\/v1\/runner\/runs\/([^/]+)\/(messages|input)$/.exec(path);
  if (chat) {
    const runId = parse(idSchema, chat[1]);
    res.status(200).json({ data: chat[2] === 'messages' ? await addMessages(device, runId, body) : await takeInput(device, runId) });
    return;
  }
  const pick = /^\/api\/v1\/runner\/picks\/([^/]+)$/.exec(path);
  if (pick) {
    const answer = typeof (body as { answer?: unknown }).answer === 'string' ? (body as { answer: string }).answer.slice(0, 8000) : '';
    res.status(200).json({ data: await answerPick(device, parse(idSchema, pick[1]), answer) });
    return;
  }
  throw new AppError('not-found', 'Route not found');
}

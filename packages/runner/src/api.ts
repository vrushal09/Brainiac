import type { AgentKind, ClaimedRun, DeviceAdapter, DeviceRepoMapping, RunnerHeartbeat, RunnerMessages, RunnerReport, ReplyOptions, RunFile } from '@brainiac/domain';

export interface HeartbeatResult {
  device: { id: string; name: string; adapter: DeviceAdapter; maxConcurrent: number; paused: boolean; repos: Record<string, DeviceRepoMapping> };
  stop: { runId: string; status: string; cancel: boolean }[];
  /** Merged runs whose worktrees this device removes. */
  cleanup?: string[];
  /** Tasks whose repository Brainiac could not decide; this device's agent is asked. */
  picks?: { issueId: string; agent: AgentKind; prompt: string }[];
  /** Runs with a reply waiting for this device. */
  inputs?: string[];
}

export interface RunnerApi {
  heartbeat(input: RunnerHeartbeat): Promise<HeartbeatResult>;
  claim(): Promise<ClaimedRun | null>;
  report(runId: string, input: RunnerReport): Promise<{ status: string; ignored?: boolean }>;
  /** A picture or video a document of the run shows; returns the address to show it from. */
  file(runId: string, input: RunFile): Promise<{ url: string }>;
  pick(issueId: string, answer: string): Promise<unknown>;
  messages(runId: string, input: RunnerMessages): Promise<unknown>;
  input(runId: string): Promise<{ text: string | null; preview?: boolean; retry?: boolean; options?: ReplyOptions }>;
}

export class RunnerApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export function createApi(apiUrl: string, token: string, fetchImpl: typeof fetch = fetch): RunnerApi {
  async function post<T>(path: string, body: unknown): Promise<T> {
    const res = await fetchImpl(`${apiUrl}/api/v1/runner/${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { code?: string; message?: string; details?: unknown } };
    if (!res.ok) {
      const details = Array.isArray(json.error?.details) ? ` ${JSON.stringify(json.error.details)}` : '';
      throw new RunnerApiError(res.status, json.error?.code ?? 'error', `${json.error?.message ?? `HTTP ${res.status}`}${details}`);
    }
    return json.data as T;
  }
  return {
    heartbeat: (input) => post('heartbeat', input),
    claim: () => post('claim', {}),
    report: (runId, input) => post(`runs/${encodeURIComponent(runId)}/report`, input),
    file: (runId, input) => post(`runs/${encodeURIComponent(runId)}/files`, input),
    pick: (issueId, answer) => post(`picks/${encodeURIComponent(issueId)}`, { answer }),
    messages: (runId, input) => post(`runs/${encodeURIComponent(runId)}/messages`, input),
    input: (runId) => post(`runs/${encodeURIComponent(runId)}/input`, {}),
  };
}

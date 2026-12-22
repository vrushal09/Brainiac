/** HTTP handlers: `onCall` (the app's own actions) and `onRequest` (REST, MCP, webhooks). */
import type { Request as ExpressRequest, Response } from 'express';

export type Request = ExpressRequest & { rawBody?: Buffer };
export type { Response };

const STATUS = {
  'invalid-argument': 400, 'failed-precondition': 400, unauthenticated: 401, 'permission-denied': 403, 'not-found': 404,
  'already-exists': 409, aborted: 409, 'resource-exhausted': 429, internal: 500, unavailable: 503,
} as const;

export class HttpsError extends Error {
  readonly httpStatus: number;
  constructor(readonly code: keyof typeof STATUS, message: string, readonly details?: unknown) {
    super(message);
    this.httpStatus = STATUS[code];
  }
}

export interface CallableRequest {
  data: unknown;
  auth?: { uid: string };
  rawRequest: Pick<Request, 'get'>;
}

export type Callable = ((request: CallableRequest) => Promise<unknown>) & { callable: true; run(request: CallableRequest): Promise<unknown> };

export function onCall(_options: object, handler: (request: CallableRequest) => Promise<unknown>): Callable {
  return Object.assign((request: CallableRequest) => handler(request), { callable: true as const, run: handler });
}

export function onRequest(_options: object, handler: (req: Request, res: Response) => unknown) {
  return handler;
}

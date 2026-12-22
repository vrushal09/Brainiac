import { onObjectFinalized } from '../platform/events.js';
import { REGION } from '../core/admin.js';
import { finalizeAttachment } from '../services/attachments.js';

// The production default bucket must be in a location compatible with asia-south1.
export const onAttachmentFinalized = onObjectFinalized(
  { region: REGION, retry: true, memory: '512MiB', concurrency: 2, maxInstances: 3 },
  async (event) => finalizeAttachment(event.data),
);

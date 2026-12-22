import { beforeAll, expect } from 'vitest';

// These files call triggers and tasks themselves, so background dispatch would race them.
const manual = /(webhooks|attachments|integrations|integrations-oauth|migration)\.test\.ts$/;

// Imported only where needed: loading the server early would defeat the unit tests' module mocks.
beforeAll(async () => {
  const path = expect.getState().testPath ?? '';
  if (!/[\\/]integration[\\/]/.test(path) || manual.test(path)) return undefined;
  const [server, { startTriggers }] = await Promise.all([import('../src/index.js'), import('../src/platform/events.js')]);
  return startTriggers(server);
});

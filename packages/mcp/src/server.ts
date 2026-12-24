import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { BrainiacClient } from './contracts.js';
import { toolsFor, untrustedContent, BrainiacError } from './tools.js';

export function createBrainiacServer(client: BrainiacClient, readOnly = false) {
  const server = new McpServer({ name: 'brainiac', version: '0.1.0' }, { instructions: untrustedContent });
  for (const tool of toolsFor(readOnly)) {
    server.registerTool(tool.name, {
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: {
        readOnlyHint: tool.readOnly,
        destructiveHint: ['manage_milestone', 'update_project', 'link_document'].includes(tool.name),
        openWorldHint: false,
      },
    }, async (args) => {
      try {
        const result = await tool.handler(client, args);
        const structuredContent = { trust: 'untrusted_user_data', ...result };
        return { structuredContent, content: [{ type: 'text', text: JSON.stringify(structuredContent) }] };
      } catch (error) {
        const detail = error instanceof BrainiacError ? { code: error.code, message: error.message }
          : error instanceof z.ZodError ? { code: 'invalid-argument', details: error.issues }
            : { code: 'internal', message: 'Internal error' };
        return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: detail }) }] };
      }
    });
  }
  return server;
}

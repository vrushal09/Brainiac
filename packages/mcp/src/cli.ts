import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createHttpClient } from './http-client.js';
import { createYgServer } from './server.js';

const apiUrl = process.env.YG_API_URL;
const token = process.env.YG_API_TOKEN;
if (!apiUrl || !token) {
  console.error('Set YG_API_URL to the /api/v1 base URL and YG_API_TOKEN to a scoped personal access token.');
  process.exitCode = 1;
} else {
  try {
    const client = createHttpClient(apiUrl, token);
    serveStdio(() => createYgServer(client));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Could not start Brainiac MCP');
    process.exitCode = 1;
  }
}

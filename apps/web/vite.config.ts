import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const devPort = Number(process.env.VITE_DEV_PORT) || 5173;
// Data, actions, files and APIs come from the Brainiac server (`npm run dev` starts both).
const server = `http://127.0.0.1:${Number(process.env.BRAINIAC_PORT) || 47100}`;
const proxy = Object.fromEntries(['/local', '/db', '/callable', '/files', '/api/', '/mcp', '/oauth', '/.well-known', '/hooks'].map((path) => [path, { target: server }]));

export default defineConfig({
  plugins: [react(), tailwindcss(), {
    // Lets the local dev app print a Connect command that starts in this checkout; empty in production builds.
    name: 'brainiac-repo-dir',
    config: (_: unknown, { command }: { command: string }) => ({ define: { __BRAINIAC_REPO_DIR__: JSON.stringify(command === 'serve' ? fileURLToPath(new URL('../..', import.meta.url)) : '') } }),
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: devPort, strictPort: true, proxy },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/(react-markdown|remark-|micromark|mdast|unified|hast|unist)/.test(id)) return 'markdown';
          return undefined;
        },
      },
    },
  },
  test: { environment: 'jsdom' },
} as never);

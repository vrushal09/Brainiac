import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';

const devPort = Number(process.env.VITE_MOBILE_PORT) || 5174;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  server: { port: devPort, strictPort: true, host: true },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks(id: string) {
          if (/node_modules\/(react|react-dom|react-router|scheduler)\//.test(id)) return 'react';
          if (/node_modules\/(firebase|@firebase)\//.test(id)) return 'firebase';
          if (/node_modules\/(react-markdown|remark-|micromark|mdast|unified|hast|unist)/.test(id)) return 'markdown';
          return undefined;
        },
      },
    },
  },
  test: { environment: 'jsdom' },
} as never);

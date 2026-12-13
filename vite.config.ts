import { defineConfig } from 'vitest/config';
import type { Plugin, ProxyOptions } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * Content-Security-Policy for production builds only (the dev server needs inline scripts for
 * React Refresh). The app makes no network calls and loads nothing from other origins. Inline
 * styles are needed: React sets style attributes and the canvas library positions nodes with them.
 * Hosts that can send headers should also send `frame-ancestors 'none'`, which a meta tag cannot.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join('; ');

const cspMeta = (): Plugin => ({
  name: 'csp-meta',
  apply: 'build',
  transformIndexHtml: (html) => html.replace('<meta charset="UTF-8" />', `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
});

/**
 * Dev/preview proxy to the API server. Keeps the browser's Host header (changeOrigin: false) because
 * the server's CSRF check compares it with Origin. When no API server is running, the health probe
 * gets a quiet 200 `{ ok: false }` instead of a proxy 500, so local-only mode logs no browser errors.
 */
const apiProxy: ProxyOptions = {
  target: 'http://localhost:8787',
  changeOrigin: false,
  configure: (proxy) =>
    proxy.on('error', (_err, req, res) => {
      if (!('writeHead' in res) || res.headersSent) return;
      const health = req.url?.startsWith('/api/health');
      res.writeHead(health ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(health ? { ok: false } : { error: 'The Architecture Lab server is not running.' }));
    }),
};

export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta()],
  // The project-root .env belongs to the API server (it sets NODE_ENV=development). Vite would read
  // it too and build React's development bundle with import.meta.env.DEV on (exposing window.__al).
  // The web app reads no env files, so point Vite at a folder that has none.
  envDir: 'web-env',
  // In development the API runs separately (npm run dev:server); proxying keeps it same-origin, like production.
  server: { proxy: { '/api': apiProxy } },
  preview: { proxy: { '/api': apiProxy } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|scheduler|zustand|use-sync-external-store|react-is)\//.test(id)) return 'react';
          if (id.includes('node_modules/@xyflow/')) return 'flow';
          if (/node_modules\/(recharts|d3-|victory-vendor)/.test(id)) return 'charts';
          // The lab registry (titles, challenges, teaching text) is needed by Home and progress;
          // the lab simulations themselves stay in the lazy LabView chunk.
          if (id.endsWith('/src/labs/index.ts')) return 'labs';
        },
      },
    },
  },
  test: {
    globals: true,
    environment: 'node',
    include: ['src/**/*.test.ts', 'server/**/*.test.ts'],
    setupFiles: ['src/test/yieldBetweenTests.ts'],
  },
});

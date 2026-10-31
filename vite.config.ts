import { defineConfig } from 'vitest/config';
import type { Plugin } from 'vite';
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

export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta()],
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
    include: ['src/**/*.test.ts'],
  },
});

import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

import { createShareHandler } from './server/share.mjs';
import { createWorksHandler } from './server/works.mjs';

const r = (p) => fileURLToPath(new URL(p, import.meta.url));

// [v3] The share endpoint (QR code -> download page) runs inside the dev / preview server, so `npm run dev` is still the only command.
const shareServer = () => {
  const handler = createShareHandler({ dir: r('./server/shared') });
  return {
    name: 'share-server',
    configureServer(s) { s.middlewares.use(handler); },
    configurePreviewServer(s) { s.middlewares.use(handler); }
  };
};

// [v46] Public gallery ledger endpoint (GET/POST /api/works), same middleware chain in dev / preview.
const worksServer = () => {
  const handler = createWorksHandler({ dir: r('./server/shared') });
  return {
    name: 'works-server',
    configureServer(s) { s.middlewares.use(handler); },
    configurePreviewServer(s) { s.middlewares.use(handler); }
  };
};

export default defineConfig({
  plugins: [shareServer(), worksServer()],
  base: '/',
  server: { host: true },
  optimizeDeps: { esbuildOptions: { target: 'esnext' } },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: { main: r('./index.html'), studio: r('./studio.html') }
    }
  }
});

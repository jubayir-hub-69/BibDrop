import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const sponsorTarget = process.env.VITE_SPONSOR_PROXY_TARGET || 'http://127.0.0.1:4000';
const sellerTarget = process.env.VITE_SELLER_PROXY_TARGET || 'http://127.0.0.1:4020';

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      // Seller Gallery (:4020) MUST be declared before the general /api rule.
      '/api/gallery': {
        target: sellerTarget,
        changeOrigin: false,
        ws: false,
      },
      // Dedicated SSE passthrough for live claim updates without compression or idle proxy timeout.
      '/api/claim/events': {
        target: sponsorTarget,
        changeOrigin: false,
        ws: false,
        timeout: 0,
        proxyTimeout: 0,
        configure: (proxy) => {
          proxy.on('proxyReq', (proxyReq) => {
            proxyReq.setHeader('accept-encoding', 'identity');
          });
          proxy.on('proxyRes', (proxyRes) => {
            proxyRes.headers['cache-control'] = 'no-cache, no-transform';
            proxyRes.headers['x-accel-buffering'] = 'no';
            delete proxyRes.headers['content-encoding'];
          });
        },
      },
      // Sponsor API (:4000)
      '/api': {
        target: sponsorTarget,
        changeOrigin: false,
        ws: false,
      },
    },
  },
  preview: {
    host: true,
    port: 4173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});

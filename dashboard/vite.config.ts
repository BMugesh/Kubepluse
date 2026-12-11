import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api/telemetry': {
        target: process.env.VITE_PROXY_TELEMETRY || 'http://127.0.0.1:8082',
        changeOrigin: true
      },
      '/socket.io': {
        target: process.env.VITE_PROXY_TELEMETRY || 'http://127.0.0.1:8082',
        ws: true,
        changeOrigin: true
      },
      '/api/chaos': {
        target: process.env.VITE_PROXY_CHAOS || 'http://127.0.0.1:8081',
        changeOrigin: true
      },
      '/api/remediation': {
        target: process.env.VITE_PROXY_REMEDIATION || 'http://127.0.0.1:8083',
        changeOrigin: true
      }
    }
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./tests/setup.ts']
  }
});

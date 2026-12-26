import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:18000',
      '/v1': 'http://127.0.0.1:18000',
      '/agents': 'http://127.0.0.1:18000',
      '/health': 'http://127.0.0.1:18000',
      '/.well-known': 'http://127.0.0.1:18000',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});

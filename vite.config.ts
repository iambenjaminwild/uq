import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  root: 'web',
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8484',
      '/media': 'http://localhost:8484',
      '/socket.io': { target: 'http://localhost:8484', ws: true },
    },
  },
  build: { outDir: 'dist' },
});

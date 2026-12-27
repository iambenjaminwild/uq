import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };

export default defineConfig({
  plugins: [react(), {
    name: 'uq-version',
    transform: (code: string, id: string) =>
      id.endsWith('diag.ts') ? code.replaceAll('__APP_VERSION__', JSON.stringify(pkg.version)) : null,
  }],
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

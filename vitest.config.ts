import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['server/**/*.test.ts', 'server/**/__tests__/**/*.ts', 'desktop/**/*.test.ts', 'web/**/*.test.ts'],
  },
});

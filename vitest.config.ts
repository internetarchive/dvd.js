import { playwright } from '@vitest/browser-playwright';
import { defineConfig } from 'vitest/config';
import { alias } from './vite.config.demo.ts';

export default defineConfig({
  // The demo imports the package by name; this is where its source is.
  resolve: { alias },
  // The dev server's dependency scan would otherwise start at the repository's HTML pages.
  optimizeDeps: { entries: [] },
  test: {
    restoreMocks: true,
    coverage: {
      // Every source file, including any that no test imports.
      include: ['src/**'],
      reporter: ['lcov', 'text-summary', 'html'],
      enabled: true,
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          include: ['test/**/*.test.ts'],
          exclude: ['test/**/*.browser.test.ts'],
        },
      },
      {
        // The player, in a real browser.
        extends: true,
        test: {
          name: 'browser',
          include: ['test/**/*.browser.test.ts'],
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright(),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});

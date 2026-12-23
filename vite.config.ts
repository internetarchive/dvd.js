import { globSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const src = resolve(import.meta.dirname, 'src');

// Library build: one output module per source module. `tsc` adds the .d.ts
// files (see tsconfig.build.json).
export default defineConfig({
  // A file that isn't there is a 404, which is how UrlSource learns that a
  // disc has no such mp4 or nav file.
  appType: 'mpa',
  // The dev server's dependency scan starts from the demo page alone.
  optimizeDeps: { entries: ['index.html'] },
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    minify: false,
    sourcemap: true,
    lib: {
      entry: globSync('**/*.ts', { cwd: src }).map(file => resolve(src, file)),
      formats: ['es'],
    },
    rolldownOptions: {
      output: {
        preserveModules: true,
        preserveModulesRoot: src,
        entryFileNames: '[name].js',
      },
    },
  },
});

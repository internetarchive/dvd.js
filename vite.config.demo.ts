import { defineConfig } from 'vite';

// The demo page (index.html) as a static site in dist-demo/. The relative base
// lets it be served from any directory.
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    outDir: 'dist-demo',
    emptyOutDir: true,
  },
});

import { resolve } from 'node:path';
import { defineConfig } from 'vite';

const root = import.meta.dirname;

// The demo imports the package by name, as a host page does; here that is the
// source in this repository.
export const alias = [
  { find: /^@internetarchive\/dvd\.js$/, replacement: resolve(root, 'src/index.ts') },
  { find: /^@internetarchive\/dvd\.js\/dvd\.css$/, replacement: resolve(root, 'dvd.css') },
];

// The demo (demo/): `pnpm dev` serves it, and a build is a static site in
// ghpages/. The relative base lets that be served from any directory.
export default defineConfig(({ command }) => ({
  root: resolve(root, 'demo'),
  base: './',
  // Discs to play from local files with ?videots=&mp4= go in work/, which the
  // dev server serves at its root. They are left out of builds.
  publicDir: command === 'serve' ? resolve(root, 'work') : false,
  // A file that isn't there is a 404, which is how UrlSource learns that a
  // disc has no such mp4 or nav file.
  appType: 'mpa',
  resolve: { alias },
  build: {
    target: 'es2022',
    outDir: resolve(root, 'ghpages'),
    emptyOutDir: true,
  },
}));

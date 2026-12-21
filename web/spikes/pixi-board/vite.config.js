import { defineConfig } from 'vite';
import { resolve } from 'node:path';

const root = import.meta.dirname;

// base './' -> relative asset URLs, so dist/ can be served from any sub-path (or a file share).
export default defineConfig({
  base: './',
  build: {
    target: 'es2022',
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        pixi: resolve(root, 'pixi.html'),
        svg: resolve(root, 'svg.html'),
      },
    },
  },
});

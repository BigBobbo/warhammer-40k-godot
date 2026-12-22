// Demo build: @w40k/engine's Node-only data loader (replay/node-data.ts reads
// src/data/generated with node:fs) is swapped for demo/browser-data.ts, which
// builds the same EngineData from the same JSON through Vite imports.
import { fileURLToPath } from 'node:url';

const shim = fileURLToPath(new URL('./browser-data.ts', import.meta.url));

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: { alias: [{ find: /^(\.\.?\/)+node-data\.ts$/, replacement: shim }] },
  build: { target: 'es2022', minify: false, chunkSizeWarningLimit: 8000 },
};

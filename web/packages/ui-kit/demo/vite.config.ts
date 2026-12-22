// Demo build: @w40k/engine's Node-only data loader (replay/node-data.ts reads
// src/data/generated with node:fs) is swapped for demo/browser-data.ts, which
// builds the same EngineData from the same JSON through Vite imports.
// (replay/godot-ui-effects.ts reaches Node only through node-data.ts since wave 7: no swap of its own.)
import { fileURLToPath } from 'node:url';

const shim = fileURLToPath(new URL('./browser-data.ts', import.meta.url));
// The web Combat Calc's attack math (Mathhammer adapter, mathhammer.ts): web/apps/calc after the app move.
const calcEngine = fileURLToPath(new URL('../../../../server/public/calc/engine.mjs', import.meta.url));

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: [
      { find: /^(\.\.?\/)+node-data\.ts$/, replacement: shim },
      { find: /^@w40k\/calc-engine$/, replacement: calcEngine },
    ],
  },
  build: { target: 'es2022', minify: false, chunkSizeWarningLimit: 8000 },
};

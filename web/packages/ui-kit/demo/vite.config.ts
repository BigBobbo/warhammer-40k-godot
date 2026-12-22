// Demo build: @w40k/engine's Node-only data loader (replay/node-data.ts reads
// src/data/generated with node:fs) is swapped for demo/browser-data.ts, which
// builds the same EngineData from the same JSON through Vite imports.
// replay/godot-ui-effects.ts (Node-only too, re-exported by @w40k/engine/replay)
// is swapped for demo/browser-ui-effects.ts.
import { fileURLToPath } from 'node:url';

const shim = fileURLToPath(new URL('./browser-data.ts', import.meta.url));
const uiEffects = fileURLToPath(new URL('./browser-ui-effects.ts', import.meta.url));
// The web Combat Calc's attack math (Mathhammer adapter, mathhammer.ts): web/apps/calc after the app move.
const calcEngine = fileURLToPath(new URL('../../../../server/public/calc/engine.mjs', import.meta.url));

export default {
  root: fileURLToPath(new URL('.', import.meta.url)),
  resolve: {
    alias: [
      { find: /^(\.\.?\/)+node-data\.ts$/, replacement: shim },
      { find: /^\.\/godot-ui-effects\.ts$/, replacement: uiEffects },
      { find: /^@w40k\/calc-engine$/, replacement: calcEngine },
    ],
  },
  build: { target: 'es2022', minify: false, chunkSizeWarningLimit: 8000 },
};

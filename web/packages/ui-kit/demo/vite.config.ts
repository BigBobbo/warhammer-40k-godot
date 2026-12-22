// Demo build: @w40k/engine's Node-only data loader (replay/node-data.ts reads
// src/data/generated with node:fs) is swapped for demo/browser-data.ts, which
// builds the same EngineData from the same JSON through Vite imports.
// replay/godot-ui-effects.ts (Node-only too, re-exported by @w40k/engine/replay)
// is swapped for demo/browser-ui-effects.ts.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const shim = fileURLToPath(new URL('./browser-data.ts', import.meta.url));
const uiEffects = fileURLToPath(new URL('./browser-ui-effects.ts', import.meta.url));
// The web Combat Calc's attack math (Mathhammer adapter, mathhammer.ts): web/apps/calc/src/engine.mjs since the
// Phase 0 S7 app move (6526a09f); server/public/calc/engine.mjs on a tree from before it.
const calcEngine = [new URL('../../../apps/calc/src/engine.mjs', import.meta.url), new URL('../../../../server/public/calc/engine.mjs', import.meta.url)]
  .map((u) => fileURLToPath(u))
  .find((p) => existsSync(p))!;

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

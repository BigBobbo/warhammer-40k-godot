// Writes demo/public/states.json (served by Vite, fetched at run time so the
// typecheck never needs it): the cf_g01 scenarios of test/scenarios.ts
// (engine states at recorded hash points + their game log), for the Vite demo
// and the e2e screenshots. `npm run demo:states -w @w40k/ui-kit`.
// Then the codex prompt scenarios of test/codex-scenarios.ts (g28, Space Wolves vs
// Adeptus Custodes; `game: 'g28'`) for scripts/e2e-codex.ts.

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scenarios } from '../test/scenarios.ts';
import { codexScenarios } from '../test/codex-scenarios.ts';
import { recordedPoints } from '../test/fixture.ts';

const dir = fileURLToPath(new URL('../demo/public/', import.meta.url));
mkdirSync(dir, { recursive: true });
const { scenarios: list } = scenarios();
const out = [
  ...list.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log })),
  // The recording's final state (meta.game_ended): the game-over dialog (game-over.ts, e2e-panels).
  ((): { id: string; title: string; step: number; viewer: number; selectedUnitId: null; state: unknown; log: unknown[] } => {
    const { points } = recordedPoints();
    const last = points[points.length - 1];
    return { id: 'game_over', title: 'Game over — cf_g01 final state', step: last.step, viewer: 1, selectedUnitId: null, state: last.state, log: [] };
  })(),
  ...codexScenarios().scenarios.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log, game: 'g28' })),
];
writeFileSync(`${dir}states.json`, JSON.stringify(out));
process.stdout.write(`wrote ${out.length} scenarios to ${dir}states.json\n`);

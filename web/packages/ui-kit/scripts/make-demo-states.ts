// Writes demo/public/states.json (served by Vite, fetched at run time so the
// typecheck never needs it): the cf_g01 scenarios of test/scenarios.ts
// (engine states at recorded hash points + their game log), for the Vite demo
// and the e2e screenshots. `npm run demo:states -w @w40k/ui-kit`.

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { scenarios } from '../test/scenarios.ts';

const dir = fileURLToPath(new URL('../demo/public/', import.meta.url));
mkdirSync(dir, { recursive: true });
const { scenarios: list } = scenarios();
const out = list.map((s) => ({ id: s.id, title: s.title, step: s.step, viewer: s.viewer, selectedUnitId: s.selectedUnitId, state: s.state, log: s.log }));
writeFileSync(`${dir}states.json`, JSON.stringify(out));
process.stdout.write(`wrote ${out.length} scenarios to ${dir}states.json\n`);

// The trained nets learned with these numbers about guns, so a better estimate for the shooting expert (facts/aimed.ts) must not
// change them. Pinned on a stored position with the code of 2026-12-31. To change them on purpose, train the nets again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { PX } from '../src/facts/geometry.ts';
import { tableOf } from '../src/facts/table.ts';
import { bodyGap, covered, hidden, nextTurn, volley } from '../src/facts/threat.ts';
import { readWorld } from '../src/facts/world.ts';
import { Rules } from '../src/rules.ts';
import { newRoom } from './support/game.ts';

test('the numbers about guns on the cards of the nets stay what they were', () => {
  const p = JSON.parse(gunzipSync(readFileSync(new URL('./positions/loaded-gunwagon.json.gz', import.meta.url))).toString());
  const rules = new Rules(newRoom({ board: 'A', first: 'orks', seed: 1 }).ctx.data as never, p.state);
  const w = readWorld(rules.ctx, p.state, tableOf(p.state.board));
  const all = [...w.bodies.values()].filter((b) => b.where === 'table');
  const sums = { now: 0, covered: 0, spread: 0, soon: 0 };
  for (const a of all) {
    for (const d of all) {
      if (d.owner === a.owner) continue;
      const now = volley(a, d, bodyGap(a, d) / PX, hidden(d, w.table) || covered(d, w.table));
      sums.now += now.mean;
      sums.spread += now.variance;
      sums.covered += volley(a, d, bodyGap(a, d) / PX, true).mean;
      sums.soon += nextTurn(a, d, w.table).shoot.mean;
    }
  }
  const was = { now: 91.0984567901, covered: 80.5584876543, spread: 135.4413265413, soon: 82.3893595679 };
  for (const k of Object.keys(was) as (keyof typeof was)[]) assert.ok(Math.abs(sums[k] - was[k]) < 1e-6, `${k}: ${sums[k]}, was ${was[k]}`);
});

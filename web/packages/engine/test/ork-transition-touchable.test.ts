// OrkAbilities11e.on_phase_transition copies and diffs only the units it can
// write (abilities.ts transitionTouchable + common.ts inPlaceDiffsOn). Exactness:
// on every Godot test board, and on each board with Ork flags / holder abilities
// planted on other units (seeded), over every phase transition, the restricted
// run gives the full deep-copy run's diffs, and never writes a live unit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { cloneValue } from '../src/core/diff.ts';
import { inPlaceDiffs, inPlaceDiffsOn } from '../src/codex/common.ts';
import { onPhaseTransitionInPlace, transitionTouchable } from '../src/codex/orks/abilities.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { DATA, makeCtx } from './support/stratagem-goldens.ts';
import { loadoutCtx } from './support/targeting-deps.ts';
import { REPO_40K } from './support/save-roundtrip.ts';

type O = Record<string, any>;
const SAVES = new URL('tests/saves/', REPO_40K);
const TRANSITIONS = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [11, 6]];
const PLANT_FLAGS: [string, unknown][] = [
  ['ork11e_ab_burna_bombed', { player: 1, armed: true }],
  ['ork11e_ab_riled', { player: 2, until: 'start_of_your_next_turn', set: ['waaagh_active', 'effect_invuln'], set_turn_key: 'x' }],
  ['ork11e_ab_engine', { player: 1, set: ['effect_fly'] }],
  ['ork11e_fod_source', 'One Last Kill'],
  ['ork11e_ab_found_em', true],
  ['ork11e_enh_infested', { player: 1, set_turn_key: 'x' }],
];
const PLANT_ABILITIES = ['Crude Surgery', 'Waaagh! Effigy', 'Super Runts', 'One Last Kill'];

test('the Ork phase-transition hook on its touchable units only gives the full-copy diffs and leaves the live units untouched', () => {
  const codex = registerCodexModules();
  let seed = 4242;
  const rand = (n: number): number => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed % n;
  };
  const tally = { boards: 0, cases: 0, nonEmpty: 0, touchable: 0, units: 0 };
  for (const f of readdirSync(SAVES).filter((x) => x.endsWith('.w40ksave'))) {
    let base: O;
    try {
      const r = loadSave(readFileSync(new URL(f, SAVES)), { codec: nodeGzipCodec }) as O;
      if (!r.ok || r.state?.units === undefined) continue;
      base = r.state;
    } catch {
      continue;
    }
    const planted = cloneValue(base) as O;
    const ids = Object.keys(planted.units);
    for (let i = 0; i < 3 && ids.length > 0; i++) {
      const u = planted.units[ids[rand(ids.length)]];
      const [k, v] = PLANT_FLAGS[rand(PLANT_FLAGS.length)];
      u.flags = { ...(u.flags ?? {}), [k]: cloneValue(v), effect_fly: true, waaagh_active: true };
      const h = planted.units[ids[rand(ids.length)]];
      h.meta = { ...(h.meta ?? {}), abilities: [...(h.meta?.abilities ?? []), { name: PLANT_ABILITIES[rand(PLANT_ABILITIES.length)] }] };
    }
    for (const board of [base, planted]) {
      tally.boards += 1;
      const touch = transitionTouchable(board);
      tally.touchable += touch.size;
      tally.units += Object.keys(board.units).length;
      for (const [o, n] of TRANSITIONS) {
        const s = cloneValue(board) as O;
        s.meta = { ...(s.meta ?? {}), phase: o };
        const mk = (st: O) => ({ ctx: makeCtx({ codex, seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), data: { ...DATA, loadout: loadoutCtx() } }), state: st });
        const full = inPlaceDiffs(cloneValue(s), (w) => onPhaseTransitionInPlace(w, o, n, mk(cloneValue(s)) as never));
        const live = cloneValue(s) as O;
        const unitsBefore = JSON.stringify(live.units);
        const part = inPlaceDiffsOn(live, transitionTouchable(live), (w) => onPhaseTransitionInPlace(w, o, n, mk(cloneValue(s)) as never));
        assert.deepEqual(part, full, `${f} ${board === base ? 'as saved' : 'planted'} ${o}->${n}`);
        assert.equal(JSON.stringify(live.units), unitsBefore, `${f} ${o}->${n}: a live unit was written`);
        tally.cases += 1;
        if (full.length > 0) tally.nonEmpty += 1;
      }
    }
  }
  console.log(`ork transition touchable: ${JSON.stringify(tally)}`);
  assert.ok(tally.nonEmpty > 50 && tally.touchable < tally.units, 'writes exercised; fewer units copied than in the game');
});

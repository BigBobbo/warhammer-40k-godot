// CustodesAbilities.on_phase_transition copies and diffs only the units it can
// write (abilities.ts transitionTouchable + common.ts inPlaceDiffsOn): the
// full deep-copy diffs on every Godot test board, as saved and with Custodes
// flags / Sweeping Advance planted (seeded), over every phase transition.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '../src/core/diff.ts';
import { F_DETECTED, F_DROPSHIP, F_FIGHT_ELIGIBLE, F_FIREBOMBED, F_MOMENT_SHACKLE, F_MUST_INGRESS, F_NO_CHARGE, onPhaseTransitionInPlace, transitionTouchable, transitionTouchSet } from '../src/codex/custodes/abilities.ts';
import { proveTouchable } from './support/touchable-proof.ts';

const TRANSITIONS = [[1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [7, 8], [8, 9], [9, 10], [10, 11], [11, 6]];
const PLANT: [string, unknown][] = [
  [F_MOMENT_SHACKLE, true], [F_DETECTED, true], [F_MUST_INGRESS, true], [F_NO_CHARGE, true], [F_DROPSHIP, true], [F_FIGHT_ELIGIBLE, true],
  [F_FIREBOMBED, { player: 1, armed: false }], [F_FIREBOMBED, { player: 2, armed: true }],
];

test('the Custodes phase-transition hook on its touchable units only gives the full-copy diffs and leaves the live units untouched', () => {
  const tally = proveTouchable({
    run: (w, _board, c) => {
      const [o, n] = c as number[];
      onPhaseTransitionInPlace(null, w, o, n);
    },
    touchable: (st) => transitionTouchable(st),
    cases: () => TRANSITIONS,
    plant: (b, rand) => {
      const ids = Object.keys(b.units);
      for (let i = 0; i < 4 && ids.length > 0; i++) {
        const u = b.units[ids[rand(ids.length)]];
        const [k, v] = PLANT[rand(PLANT.length)];
        u.flags = { ...(u.flags ?? {}), [k]: cloneValue(v), charged_this_turn: rand(2) === 0 };
        const h = b.units[ids[rand(ids.length)]];
        h.meta = { ...(h.meta ?? {}), abilities: [...(h.meta?.abilities ?? []), { name: 'Sweeping Advance' }] };
      }
    },
  });
  console.log(`custodes transition touchable: ${JSON.stringify(tally)}`);
  assert.ok(tally.nonEmpty > 50 && tally.touchable < tally.units * TRANSITIONS.length, 'writes exercised; fewer units copied than in the game');
});

test('the phase-aware touch set (transitionTouchSet: the units each transition writes) gives the full-copy diffs too, with fewer copies', () => {
  const plant = (b: { units: { [id: string]: { flags?: { [k: string]: unknown }; meta?: { abilities?: unknown[] } } } }, rand: (n: number) => number): void => {
    const ids = Object.keys(b.units);
    for (let i = 0; i < 4 && ids.length > 0; i++) {
      const u = b.units[ids[rand(ids.length)]];
      const [k, v] = PLANT[rand(PLANT.length)];
      u.flags = { ...(u.flags ?? {}), [k]: cloneValue(v), charged_this_turn: rand(2) === 0, cus11e_readied: true };
      const h = b.units[ids[rand(ids.length)]];
      h.meta = { ...(h.meta ?? {}), abilities: [...(h.meta?.abilities ?? []), { name: 'Sweeping Advance' }] };
    }
  };
  const run = (w: unknown, _board: unknown, c: unknown) => {
    const [o, n] = c as number[];
    onPhaseTransitionInPlace(null, w as never, o, n);
  };
  const narrow = proveTouchable({ run, touchable: (st, c) => transitionTouchSet(st, (c as number[])[0], (c as number[])[1]), cases: () => TRANSITIONS, plant: plant as never });
  const wide = proveTouchable({ run, touchable: (st) => transitionTouchable(st), cases: () => TRANSITIONS, plant: plant as never });
  console.log(`custodes transition touch set: ${JSON.stringify(narrow)} (phase-blind: ${wide.touchable} units copied)`);
  assert.ok(narrow.nonEmpty > 50, 'writes exercised');
  assert.ok(narrow.touchable < wide.touchable, `fewer units copied than the phase-blind set (${narrow.touchable} vs ${wide.touchable})`);
});

// GODOT DEFECT B-8 (#8): the 11e attack path never reads effect_reroll_saves (the target's "re-roll saving throws")
// or effect_plus_damage (the attacker's "+1 Damage"), and the ranged path never reads effect_crit_hit_on (melee does).
// A game that plays the fix consumes all three (05.03 saves, 05.04 damage, 05.01 critical hits).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { GodotRng } from '../src/rng/index.ts';
import { createContext, withGodotDefectsFixed, FIXED_DEFECT_IDS } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { applySavesViaAllocation11e } from '../src/damage/allocation-11e.ts';
import * as A from '../src/attack/index.ts';
import { caseEnv } from './support/attack-goldens.ts';

type O = { [k: string]: any };

/** rollD6(n) pops the next n faces from `faces`. */
const scripted = (faces: number[]): any => ({ rollD6: (n: number) => faces.splice(0, n) });

function target(flags: O = {}): O {
  return {
    id: 'U_T', owner: 2, flags,
    meta: { name: 'Target', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 } },
    models: [0, 1, 2, 3, 4].map((i) => ({ id: `t${i}`, alive: true, wounds: 2, current_wounds: 2, base_mm: 32, base_type: 'circular', position: { x: 100, y: 100 + i * 35 } })),
  };
}

function saves(fixed: boolean, targetFlags: O, actorFlags: O): { fails: number; damage: number; rerolled: number } {
  const ctx = createContext({ registry: new PhaseRegistry([]) });
  if (fixed) withGodotDefectsFixed(ctx, 'B-8');
  const t = target(targetFlags);
  const board = { units: { U_T: t }, meta: {} };
  const result = { diffs: [], dice: [] as O[] };
  // the batch [1,2,2,3,6] vs 3+ (AP 0): 1, 2, 2 fail; each re-roll is a 6.
  const out = applySavesViaAllocation11e({ ctx, state: board } as any, result, t, 'U_T', 5, 0, 0, '1', scripted([1, 2, 2, 3, 6, 6, 6, 6]), { actor_unit: { id: 'U_A', flags: actorFlags } });
  const save = result.dice.find((d) => d.context === 'save')!;
  const events = save.allocation_11e.events as O[];
  return { fails: save.fails, damage: out.damage_applied, rerolled: events.filter((e) => 'reroll_from' in e).length };
}

test('faithful (Godot): effect_reroll_saves and effect_plus_damage are ignored by the 11e allocation', () => {
  assert.deepEqual(saves(false, { effect_reroll_saves: 'all' }, {}), { fails: 3, damage: 3, rerolled: 0 });
  assert.deepEqual(saves(false, {}, { effect_plus_damage: 1 }), { fails: 3, damage: 3, rerolled: 0 });
});

// fixed: B-8. 05.03: the failed saves are re-rolled; 05.04: +1 Damage per failed save.
test('fixed: B-8 (re-roll failed saves; +1 Damage)', () => {
  assert.deepEqual(saves(true, { effect_reroll_saves: 'all' }, {}), { fails: 0, damage: 0, rerolled: 3 });
  assert.deepEqual(saves(true, { effect_reroll_saves: 'ones' }, {}), { fails: 2, damage: 2, rerolled: 1 });
  assert.deepEqual(saves(true, {}, { effect_plus_damage: 1 }), { fails: 3, damage: 6, rerolled: 0 });
  assert.deepEqual(saves(true, {}, {}), { fails: 3, damage: 3, rerolled: 0 }, 'no effect: as before');
  assert.ok((FIXED_DEFECT_IDS as readonly string[]).includes('B-8'));
});

const G = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/godot-attack-pipeline-goldens-11e.json.gz', import.meta.url))).toString('utf8')) as O;
function rangedCritThreshold(fixed: boolean, critOn: number): O {
  const c = (G.cases as O[]).find((x) => x.key === 'until_wounds|ranged.plain|seed11')!;
  const board = cloneValue(c.input.board) as O;
  board.units.U_SHOOTER.flags = { ...(board.units.U_SHOOTER.flags ?? {}), effect_crit_hit_on: critOn };
  const env = caseEnv(c, board);
  if (fixed) withGodotDefectsFixed(env.ctx, 'B-8');
  const r = A.resolveAssignmentHits(env, c.input.action.payload.assignments[0], 'U_SHOOTER', board, new GodotRng(11n), 'staged');
  return r.hit_context;
}

test('faithful (Godot): ranged ignores effect_crit_hit_on; fixed: B-8 lowers the critical hit threshold', () => {
  const key = (h: O): number => Number(h.critical_hit_threshold ?? h.crit_threshold ?? -1);
  assert.equal(key(rangedCritThreshold(false, 5)), 6);
  assert.equal(key(rangedCritThreshold(true, 5)), 5);
});

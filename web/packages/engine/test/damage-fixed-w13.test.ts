// GODOT DEFECT D-DMG-1 / D-DMG-2, faithful and fixed (ctx.settings.godotDefects without the id).
//   D-DMG-1: RulesEngine.apply_mortal_wounds (the pool path: Deadly Demise, emergency-disembark hazards, stratagem
//            mortal wounds) takes any wounded model first, then the lowest index, so a CHARACTER model can take the
//            mortal wounds before its bodyguard. Fixed (06.02: a wounded non-CHARACTER model first, else a
//            non-CHARACTER model; docs/rules/40k_11th_edition_core_rules.txt:1037-1056): the order
//            apply_mortal_wounds_to_unit uses.
//   D-DMG-2: resolve_allocation_batch_11e (the interactive / human save path) budgets MELTA over wounds_to_save only;
//            a devastating crit gets no melta bonus. Fixed (24.25 MELTA "add X to that weapon's D characteristic",
//            txt:3833-3847; 24.10 DEVASTATING WOUNDS mortal wounds "equal to the D characteristic", txt:3664-3676):
//            the budget covers the devastating crits too, as on the auto path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GodotRng } from '../src/rng/index.ts';
import { createContext } from '../src/engine/index.ts';
import { PhaseRegistry } from '../src/core/index.ts';
import { applyChanges } from '../src/core/diff.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';
import { applyMortalWounds } from '../src/damage/mortal-wounds.ts';
import { resolveAllocationBatch11e } from '../src/damage/allocation-11e.ts';

type O = { [k: string]: any };
const faithfulCtx = () => createContext({ registry: new PhaseRegistry([]) });
const fixedCtx = (id: 'D-DMG-1' | 'D-DMG-2') => withGodotDefectsFixed(createContext({ registry: new PhaseRegistry([]) }), id);

// A unit whose CHARACTER model is listed first (an attached leader folded in, or a datasheet with a champion).
function mwBoard(charWounds = 3): O {
  const m = (id: string, wounds: number, current: number, extra: O = {}): O => ({ id, alive: true, wounds, current_wounds: current, base_mm: 32, position: { x: 100, y: 100 }, ...extra });
  return {
    meta: { phase: 10 },
    units: {
      U_T: { id: 'U_T', owner: 2, flags: {}, meta: { name: 'Squad', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } },
        models: [m('c1', 3, charWounds, { is_character: true }), m('m1', 1, 1), m('m2', 1, 1)] },
    },
  };
}
const alive = (b: O): string[] => b.units.U_T.models.filter((x: O) => x.alive !== false).map((x: O) => `${x.id}:${x.current_wounds}`);

test('faithful (Godot, D-DMG-1): the pool path hits the CHARACTER first (lowest index; a wounded one before anyone)', () => {
  const b = mwBoard();
  const out = applyMortalWounds({ ctx: faithfulCtx(), state: b }, 'U_T', 2, b, null);
  applyChanges(b, out.diffs);
  assert.deepEqual(alive(b), ['c1:1', 'm1:1', 'm2:1'], 'both mortal wounds on the CHARACTER');
  const w = mwBoard(2);
  applyChanges(w, applyMortalWounds({ ctx: faithfulCtx(), state: w }, 'U_T', 1, w, null).diffs);
  assert.deepEqual(alive(w), ['c1:1', 'm1:1', 'm2:1'], 'the wounded CHARACTER first');
});

// fixed: D-DMG-1. 06.02 (txt:1037-1056): wounded non-CHARACTER, then non-CHARACTER, the CHARACTER last.
test('fixed: D-DMG-1 (pool mortal wounds use the 06.02 order: the bodyguard before the CHARACTER)', () => {
  const b = mwBoard();
  const out = applyMortalWounds({ ctx: fixedCtx('D-DMG-1'), state: b }, 'U_T', 2, b, null);
  applyChanges(b, out.diffs);
  assert.deepEqual(alive(b), ['c1:3'], 'the two non-CHARACTER models die; the CHARACTER is untouched');
  assert.equal(out.casualties, 2);
  assert.equal(out.wounds_applied, 2);
  const w = mwBoard(2);
  applyChanges(w, applyMortalWounds({ ctx: fixedCtx('D-DMG-1'), state: w }, 'U_T', 1, w, null).diffs);
  assert.deepEqual(alive(w), ['c1:2', 'm2:1'], 'a wounded CHARACTER still waits for the bodyguard');
  const spill = mwBoard();
  applyChanges(spill, applyMortalWounds({ ctx: fixedCtx('D-DMG-1'), state: spill }, 'U_T', 4, spill, null).diffs);
  assert.deepEqual(alive(spill), ['c1:1'], 'the rest spills onto the CHARACTER once the others are gone');
});

// One devastating crit (no saves) from a melta weapon fired within half range at a 5-wound model.
function meltaCase(ctx: ReturnType<typeof faithfulCtx>): number {
  const board: O = {
    meta: { phase: 8 },
    units: {
      U_S: { id: 'U_S', owner: 1, flags: {}, meta: { name: 'Shooter', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 1 } }, models: [{ id: 's1', alive: true, wounds: 1, current_wounds: 1, position: { x: 0, y: 0 } }] },
      U_T: { id: 'U_T', owner: 2, flags: {}, meta: { name: 'Target', keywords: ['VEHICLE'], stats: { toughness: 9, save: 3, wounds: 5 } }, models: [{ id: 't1', alive: true, wounds: 5, current_wounds: 5, position: { x: 200, y: 0 } }] },
    },
  };
  const sd = { target_unit_id: 'U_T', shooter_unit_id: 'U_S', weapon_name: 'Melta gun', wounds_to_save: 0, total_wounds: 1, ap: -4, damage: 1, damage_raw: '1', base_save: 3, is_psychic: false,
    has_devastating_wounds: true, devastating_wounds: 1, melta_bonus: 2, melta_models_in_half_range: 1, melta_total_models: 1, is_melee: false };
  const batch = resolveAllocationBatch11e({ ctx, state: board }, sd, [], board, new GodotRng(1n));
  applyChanges(board, batch.diffs);
  return board.units.U_T.models[0].current_wounds;
}

test('faithful (Godot, D-DMG-2): a devastating crit in half range gets no melta (the batch budgets wounds_to_save only)', () => {
  assert.equal(meltaCase(faithfulCtx()), 4, 'D1: 5 -> 4');
});

// fixed: D-DMG-2. 24.25 (txt:3833-3847) + 24.10 (txt:3664-3676): the mortal wounds equal D, which melta raised.
test('fixed: D-DMG-2 (the melta budget covers devastating crits: D1 + MELTA 2 = 3 mortal wounds)', () => {
  assert.equal(meltaCase(fixedCtx('D-DMG-2')), 2, 'D3: 5 -> 2');
});

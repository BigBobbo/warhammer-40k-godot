// Defect fix wave 2 (.llm/defect-fix-plan.md §1; the user's rules calls via C1), Shooting: Y4-7 and D-VS-1 played
// FIXED. Data: ork11e_orks_active's Meganobz (MEGA ARMOUR, 3 models, each with a Kustom Shoota – Aimed and a Kustom
// Shoota – Point Blank [CLOSE QUARTERS]) and Trukk (a transport with Firing Deck). Godot-faithful behaviour (the
// default) is asserted next to each fixed case.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';
import { generateWeaponId } from '../src/data/index.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { computeFiringDeckPlan } from '../src/phases/shooting/firing-deck.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { ScenarioRun } from './support/scenarios/harness.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- Godot-shaped JSON state
type Dict = { [k: string]: any };

function run(): { ctx: Dict; state: Dict } {
  return new ScenarioRun({ id: 'wave2', fixture: 'ork11e_orks_active', rng_seed: 1, steps: [] } as never) as unknown as { ctx: Dict; state: Dict };
}

describe('fixed: Y4-7', () => {
  // 24.14 FIRING DECK X: "Select up to X models embarked within this TRANSPORT" (txt:3713-3717): every model is one of
  // the X, whatever its keywords. Godot's auto plan charges MEGA ARMOUR / JUMP PACK models 2 slots.
  function plan(godotDefects: ReadonlySet<never> | typeof GODOT_FAITHFUL): number {
    const r = run();
    const st = r.state;
    st.units.U_MEGANOBZ_A.embarked_in = 'U_TRUKK_A';
    for (const m of st.units.U_MEGANOBZ_A.models) m.position = null;
    st.units.U_TRUKK_A.transport_data.embarked_units = ['U_MEGANOBZ_A'];
    st.units.U_TRUKK_A.transport_data.firing_deck = 2;
    const ctx = { ...r.ctx, settings: { ...r.ctx.settings, godotDefects } };
    return computeFiringDeckPlan(shootingFor(ctx as never, st as never, null), 'U_TRUKK_A', ['U_MEGANOBZ_A']).loans.length;
  }
  test('Firing Deck 2 lends 2 MEGA ARMOUR models a gun', () => assert.equal(plan(godotDefectsWithout('Y4-7') as never), 2));
  test('Godot-faithful: a MEGA ARMOUR model takes 2 slots, so only 1 fits', () => assert.equal(plan(GODOT_FAITHFUL), 1));
});

describe('fixed: D-VS-1', () => {
  // 24.07 [PISTOL]: a model firing a Pistol cannot fire its other weapons (txt:3659-3665), except in close-quarters
  // shooting; 24.27: [PISTOL] and [CLOSE-QUARTERS] are identical for all rules purposes (txt:3836-3838).
  const CQ = generateWeaponId('Kustom Shoota – Point Blank', 'Ranged');
  const AIMED = generateWeaponId('Kustom Shoota – Aimed', 'Ranged');
  function exclusivity(fixed: boolean, shootingType = ''): string[] {
    const r = run();
    const st = r.state;
    if (fixed) st.meta.rules_profile = { fixed: ['D-VS-1'] };
    const m1 = String(st.units.U_MEGANOBZ_A.models[0].id);
    const payload: Dict = { assignments: [{ weapon_id: CQ, target_unit_id: 'U_CUSTODIAN_GUARD_C', model_ids: [m1] }, { weapon_id: AIMED, target_unit_id: 'U_CUSTODIAN_GUARD_C', model_ids: [m1] }] };
    if (shootingType !== '') payload.shooting_type = shootingType;
    const v = validateShoot({ type: 'SHOOT', actor_unit_id: 'U_MEGANOBZ_A', payload }, st, shootingFor(r.ctx as never, st as never, null).targeting);
    return v.errors.filter((e) => /Pistol and non-Pistol/.test(e));
  }
  test('a model with a [CLOSE QUARTERS] gun and another gun may not fire both', () => {
    assert.equal(exclusivity(true).length, 1, 'one model refused');
  });
  test('in close-quarters shooting it may (24.07 excludes it)', () => {
    assert.deepEqual(exclusivity(true, 'close_quarters'), []);
  });
  test('Godot-faithful: [CLOSE-QUARTERS] is not a pistol, both fire', () => {
    assert.deepEqual(exclusivity(false), []);
  });
});

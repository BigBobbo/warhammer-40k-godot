// GODOT DEFECT Y5-5 (wave 13, fixed): ChargePhase._process_apply_heroic_intervention_move completes the phase (FIGHT
// entry) before its result's move diffs are applied, so FightPhase's entry (the 11e FightSequencer's
// engaged_at_step_start, the units' is_engaged / was_eligible_to_fight / fight_priority stamps) never sees the
// counter-charged unit. Godot-faithful profile: copied (the move lands after the entry: neither unit counts as engaged);
// fixed profile: the move lands first, so the FIGHT entry sees the Heroic Intervention unit engaged and eligible.
// (Its fight_priority stays NORMAL: FightPhase._get_fight_priority gives a heroic_intervention unit no Fights First —
// a separate rule, not this defect.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { State } from '../src/core/registry.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { GodotRng } from '../src/rng/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { engineDataTables } from '../src/replay/engine-data.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { godotDefectsWithout, GODOT_FAITHFUL } from '../src/engine/defects.ts';

type Dict = { [key: string]: any };
const PX = 40.0;
const R32 = ((32.0 / 25.4) * 40.0) / 2.0;
const gapPx = (edge: number): number => edge * PX + 2.0 * R32;
const SEED_BY_TOTAL: { [total: number]: number } = {};
for (let s = 0; s < 200; s++) {
  const d = new GodotRng(s).rollD6(2);
  const t = d[0] + d[1];
  if (!(t in SEED_BY_TOTAL)) SEED_BY_TOTAL[t] = s;
}
const model = (id: string, x: number, y: number): Dict => ({ id, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
const unit = (id: string, owner: number, p: [number, number]): Dict => ({
  id, squad_id: id, owner, status: UnitStatus.DEPLOYED, flags: {}, attached_to: null, attachment_data: { attached_characters: [] },
  meta: { name: id, keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 4, wounds: 1 }, weapons: [{ name: 'blade', type: 'Melee', range: 'Melee', attacks: '2', weapon_skill: '3', strength: '4', ap: '0', damage: '1' }] },
  models: [model('m1', p[0], p[1])], embarked_in: null,
});

function heroicIntervention(fixed: boolean): { state: State; success: boolean } {
  const ctx = createContext({ registry: engineRegistry(), data: engineDataTables(), seeds: new SeedSource({ testModeSeed: 5 }), codex: new CodexHooks(), settings: { godotDefects: fixed ? godotDefectsWithout('Y5-5') : GODOT_FAITHFUL } as never });
  ctx.stratagemRules = liveStratagemRules(ctx);
  // P1 charged U_EN this turn; P2's U_HI is 3" away: END_CHARGE opens the end-of-phase Heroic Intervention window
  const hi: [number, number] = [700.0, 600.0];
  const units: Dict = { U_HI: unit('U_HI', 2, hi), U_EN: unit('U_EN', 1, [hi[0] + gapPx(3.0), hi[1]]) };
  units.U_EN.flags.charged_this_turn = true;
  const state = { meta: { phase: Phase.CHARGE, active_player: 1, battle_round: 2, turn_number: 2, game_id: 'y55' }, units, players: { '1': { cp: 3, vp: 0 }, '2': { cp: 3, vp: 0 } }, board: { terrain: [], objectives: [{ id: 'obj_far', position: { x: 3000, y: 3000 }, radius_mm: 40 }] }, phase_log: [] } as State;
  assert.ok(startPhase(ctx, state).success);
  assert.ok(dispatch(ctx, state, { type: 'END_CHARGE' } as never).success);
  assert.ok(dispatch(ctx, state, { type: 'USE_HEROIC_INTERVENTION', unit_id: 'U_HI', player: 2, mode: 'leap_to_defend', payload: { rng_seed: SEED_BY_TOTAL[6] } } as never).success);
  const r = dispatch(ctx, state, { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: 'U_HI', player: 2, payload: { per_model_paths: { m1: [hi, [hi[0] + 2.95 * PX, hi[1]]] } } } as never);
  return { state, success: r.success };
}

for (const fixed of [false, true]) {
  const profile = fixed ? 'fixed' : 'faithful';
  test(`Y5-5 ${profile}: after the Heroic Intervention move the Fight phase ${fixed ? 'enters with the counter-charged unit engaged and eligible' : 'entered before the move landed (Godot copied)'}`, () => {
    const { state, success } = heroicIntervention(fixed);
    assert.equal(success, true);
    assert.equal(state.meta.phase, Phase.FIGHT);
    // the move itself is in the final state either way
    assert.deepEqual(state.units.U_HI.models[0].position, { x: 818, y: 600 });
    assert.equal(state.units.U_HI.flags.charged_this_turn, true);
    assert.equal(state.units.U_HI.flags.heroic_intervention, true);
    const seq = (state.phase_state as Dict).fight.sequencer_11e as Dict;
    if (fixed) {
      assert.deepEqual(seq.engaged_at_step_start, { U_HI: true, U_EN: true }, 'the sequencer saw the combat');
      assert.equal(state.units.U_HI.flags.is_engaged, true);
      assert.equal(state.units.U_HI.flags.was_eligible_to_fight, true);
      assert.equal(state.units.U_HI.flags.fight_priority, 1, 'NORMAL (no Fights First for a Heroic Intervention unit)');
      assert.equal(state.units.U_EN.flags.fight_priority, 0, 'the charger fights first');
    } else {
      assert.deepEqual(seq.engaged_at_step_start, { U_HI: false, U_EN: false }, 'Godot: the entry saw the units 3" apart');
      assert.equal(state.units.U_HI.flags.was_eligible_to_fight, undefined);
      assert.equal(state.units.U_HI.flags.is_engaged, undefined);
    }
  });
}

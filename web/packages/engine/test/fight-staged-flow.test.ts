// Godot test port (fight parity audit): tests/test_staged_fight_phase_flow.gd — the STAGED
// melee sequence of FightPhase's action machine:
//   ROLL_DICE               -> staged_pause "hits"
//   USE_FIGHT_REROLL (hits) -> one die re-rolled, 1 CP spent, once per phase
//   CONTINUE_TO_WOUNDS      -> staged_pause "wounds" (or the sequence advances on 0 wounds)
//   CONTINUE_TO_SAVES       -> saves resolved, activation end
// Godot's fight_stage_paused / dice_rolled signals: the engine returns the pause in the
// action result (staged_pause + its payload) and emits dice_rolled events; the "complete"
// pause is the attacks_resolved event (UI signals in Godot, no engine member).
// Godot activates the fighter by member pokes and calls process_action for CONFIRM: g.live.
// Godot parity: the Godot test is in tests/ci/direct_known_failures.txt ("20/3"): with
// SettingsService.auto_allocate_wounds at its default (false) a human defender rolls their own
// melee saves, so CONTINUE_TO_SAVES pauses at "saves_pending" and the test's last three checks
// fail in Godot. Ported as two games: auto-allocate ON (the test's intent, every check) and the
// default (Godot's actual outcome: saves pending, then the defender's APPLY_MELEE_SAVES).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectToFight } from '../src/rules/fight-sequencer.ts';
import { processConfirmAndResolveAttacks } from '../src/phases/fight/flow.ts';
import { fightGame } from './support/fight-harness.ts';
import type { Obj } from './support/fight-harness.ts';

/** The last dispatch's events as plain dicts (EngineEvent is a union; the checks read kind-specific keys). */
const evs = (g: { last: { events: unknown[] } | null }): Obj[] => (g.last?.events ?? []) as Obj[];

function units(): Obj {
  const fighterModels = [0, 1, 2].map((i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 }));
  const targetModels = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 5 } }));
  return {
    U_FIGHTER: {
      id: 'U_FIGHTER', owner: 1, flags: { charged_this_turn: true },
      meta: {
        name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 },
        weapons: [{ name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '5', ap: '-1', damage: '1', special_rules: '' }],
      },
      models: fighterModels,
    },
    U_TARGET: { id: 'U_TARGET', owner: 2, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: targetModels },
  };
}

function stagedRun(autoAllocateWounds: boolean): void {
  const g = fightGame(units(), { activePlayer: 1, battleRound: 2, cp: [3, 3], autoAllocateWounds });
  const alive = (id: string): number => (g.state.units[id].models as Obj[]).filter((m) => m.alive !== false).length;
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_FIGHTER';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
    rt.L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_TARGET', weapon: 'test_choppa_melee', models: ['0', '1', '2'] }];
  });
  const confirm = g.live((rt) => processConfirmAndResolveAttacks(rt));
  assert.ok(confirm.success, JSON.stringify(confirm));

  assert.equal(g.exec({ type: 'CONTINUE_TO_WOUNDS', player: 1 }).success, false, 'CONTINUE_TO_WOUNDS rejected before ROLL_DICE');

  const roll = g.exec({ type: 'ROLL_DICE', player: 1 });
  assert.ok(roll.success, String(roll.error ?? ''));
  assert.equal(roll.staged_pause, 'hits', 'ROLL_DICE paused at hits');
  assert.ok((roll.hit_rolls as unknown[]).length > 0, 'hits pause carries hit_rolls');
  assert.equal(roll.reroll_available, true, 'hits pause offers Command Re-roll (3 CP available)');
  const dice = evs(g).filter((e: Obj) => e.type === 'dice_rolled').map((e: Obj) => String(e.dice?.context ?? ''));
  assert.ok(dice.includes('hit_roll_melee'), `hit_roll_melee dice block emitted: ${JSON.stringify(dice)}`);

  assert.equal(g.exec({ type: 'CONTINUE_TO_SAVES', player: 1 }).success, false, 'CONTINUE_TO_SAVES rejected at hits stage');
  assert.equal(g.exec({ type: 'USE_FIGHT_REROLL', player: 1, payload: { stage: 'wounds', die_index: 0 } }).success, false, 'USE_FIGHT_REROLL(wounds) rejected at hits stage');

  const cpBefore = Number(g.state.players['1'].cp);
  const rr = g.exec({ type: 'USE_FIGHT_REROLL', player: 1, payload: { stage: 'hits', die_index: 0 } });
  assert.ok(rr.success, String(rr.error ?? ''));
  assert.equal(Number(g.state.players['1'].cp), cpBefore - 1, 'Command Re-roll spent 1 CP');
  assert.equal(rr.reroll_used, true, 're-roll reports reroll_used');
  assert.ok(rr.staged_pause === 'hits' && rr.reroll_available === false, 'pause re-emitted with reroll_available=false');

  assert.equal(g.exec({ type: 'USE_FIGHT_REROLL', player: 1, payload: { stage: 'hits', die_index: 1 } }).success, false, 'second Command Re-roll refused (once per phase)');

  const before = alive('U_TARGET');
  const wounds = g.exec({ type: 'CONTINUE_TO_WOUNDS', player: 1 });
  assert.ok(wounds.success, String(wounds.error ?? ''));
  if (wounds.staged_pause === 'wounds') {
    assert.ok((wounds.wounds as number) > 0 || (wounds.dice as unknown[]).length > 0, 'wounds pause carries the wound roll');
    const saves = g.exec({ type: 'CONTINUE_TO_SAVES', player: 1 });
    assert.ok(saves.success, String(saves.error ?? ''));
    if (!autoAllocateWounds) {
      // Godot parity (the known failure): the human defender is asked for their saves.
      assert.ok(saves.awaiting_melee_saves === true && g.fp().staged_fight_state.stage === 'saves_pending', JSON.stringify(Object.keys(saves)));
      const asked = evs(g).filter((e: Obj) => e.type === 'decision_required' && e.kind === 'saves');
      assert.ok(asked.length === 1 && asked[0].player === 2, 'the defender (player 2) is asked');
      // The defender answers through the engine's ALLOCATE_SAVES flow: no payload.allocations
      // entry = the computer allocates that batch (resolveAllocateSaves with {}).
      const applied = g.exec({ type: 'APPLY_MELEE_SAVES', player: 2, payload: {} });
      assert.ok(applied.success, String(applied.error ?? ''));
      assert.equal(g.fp().awaiting_melee_saves, false, 'awaiting_melee_saves cleared');
      const saveDice = evs(g).filter((e: Obj) => e.type === 'dice_rolled' && /save/.test(String(e.dice?.context ?? '')));
      assert.ok(saveDice.length > 0, `the save rolls were made: ${JSON.stringify(evs(g).map((e: Obj) => e.dice?.context ?? e.type))}`);
    }
  } else {
    console.log('(wound roll caused 0 wounds: sequence auto-advanced)');
  }
  assert.deepEqual(g.fp().staged_fight_state, {}, 'staged state cleared after sequence');
  const resolved = evs(g).filter((e: Obj) => e.type === 'attacks_resolved');
  assert.ok(resolved.length === 1 && resolved[0].unitId === 'U_FIGHTER', `sequence completion ("complete" pause / attacks_resolved): ${JSON.stringify(resolved)}`);
  assert.equal(g.state.units.U_FIGHTER.flags.has_fought, true, 'fighter flagged has_fought');
  console.log(`(target models alive: ${before} -> ${alive('U_TARGET')})`);
  assert.equal(g.exec({ type: 'CONTINUE_TO_WOUNDS', player: 1 }).success, false, 'no further staged actions accepted');
}

test('test_staged_fight_phase_flow (auto_allocate_wounds on): ROLL_DICE / USE_FIGHT_REROLL / CONTINUE_TO_WOUNDS / CONTINUE_TO_SAVES', () => stagedRun(true));
test('test_staged_fight_phase_flow (Godot default, a known failure there): the human defender\'s saves, then APPLY_MELEE_SAVES', () => stagedRun(false));

// ── tests/test_melee_defender_allocation_11e.gd (the APPLY_MELEE_SAVES phase part) ──

import { GodotRng } from '../src/rng/index.ts';
import { resolveAllocationBatch11e } from '../src/damage/allocation-11e.ts';

test('test_melee_defender_allocation_11e: APPLY_MELEE_SAVES applies the 11e overlay summary, its save Command Re-roll and ends the activation', () => {
  const mk = (id: string, owner: number, count: number, x0: number): Obj => ({
    id, owner, flags: {}, meta: { name: id, keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1, move: 6 } },
    models: Array.from({ length: count }, (_, i) => ({ id: `m${i + 1}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: x0 + i * 45, y: 400 } })),
  });
  const sd = (wounds: number): Obj => ({
    target_unit_id: 'U_BOYZ', target_unit_name: 'Boyz', shooter_unit_id: 'U_KOMMANDOS', weapon_name: 'Choppa',
    wounds_to_save: wounds, total_wounds: wounds, ap: -10, damage: 1, damage_raw: '1', base_save: 5,
    is_psychic: false, has_devastating_wounds: false, devastating_wounds: 0, melta_bonus: 0,
  });
  const g = fightGame({ U_KOMMANDOS: mk('U_KOMMANDOS', 1, 5, 300), U_BOYZ: mk('U_BOYZ', 2, 10, 900) }, { activePlayer: 1, cp: [3, 3] });
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_KOMMANDOS';
    rt.L.confirmed_attacks = [{ target: 'U_BOYZ', weapon_id: 'choppa', model_ids: ['m1'] }];
    rt.L.awaiting_melee_saves = true;
    rt.L.pending_melee_save_data = [sd(2)];
    rt.L.pending_melee_hit_wound_result = {};
  });
  // Defender-resolved batch: 2 wounds at AP-10 vs Sv5+, both fail; the defender picked models 7 and 8 and used a save re-roll.
  const summary = resolveAllocationBatch11e({ ctx: g.ctx, state: g.state }, sd(2) as never, [], g.state, new GodotRng(11n), { forced_save_rolls: [3, 4], preferred_targets: [7, 8] }) as Obj;
  assert.equal(Number(summary.saves_failed), 2, 'batch: both saves failed');
  assert.deepEqual(summary.models_destroyed, [7, 8], 'batch: chosen models 7,8 destroyed');
  summary.command_reroll = { used: true, player: 2, die_index: 0, original: 2, new: 3 };
  const result = g.exec({ type: 'APPLY_MELEE_SAVES', player: 2, payload: { save_results_list: [summary] } });
  assert.ok(result.success, String(result.error ?? ''));
  assert.equal(g.fp().awaiting_melee_saves, false, 'awaiting_melee_saves cleared');
  const models = g.state.units.U_BOYZ.models as Obj[];
  assert.equal(models.filter((m) => m.alive !== false).length, 8, 'defender-chosen casualties applied (8 alive)');
  assert.ok(models[7].alive === false && models[0].alive !== false, "model 7 dead / model 0 alive (defender's pick honored)");
  assert.equal(Number(g.state.players['2'].cp), 2, 'save Command Re-roll deducted (CP 3 -> 2)');
  assert.equal(g.state.units.U_KOMMANDOS.flags.has_fought, true, 'activation finished (has_fought)');
  // FightPhase.gd:2280 normalize_allocation_11e_dice: the batch's save blocks reach the log as save_roll.
  const ctxs = evs(g).filter((e: Obj) => e.type === 'dice_rolled').map((e: Obj) => String(e.dice?.context ?? ''));
  assert.ok(ctxs.includes('save_roll'), `normalized save_roll block emitted: ${JSON.stringify(ctxs)}`);
});

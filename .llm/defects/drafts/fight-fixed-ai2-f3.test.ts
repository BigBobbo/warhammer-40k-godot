// GODOT DEFECT AI2-F3 (.llm/defect-fix-plan.md, wave 1; fight parity audit AI-1): AIDecisionMaker._decide_fight's
// P0-58 melee-saves fallback (AIDecisionMaker.gd:20423-20433) answers a pending APPLY_MELEE_SAVES with
// `payload: { save_results_list: [] }`. An empty summary list applies no damage and ends the activation.
// Core rules 05.03 SAVE ROLLS: "The opposing player makes one save roll for each attack that wounded the
// target" (txt:801), then 05.04 INFLICT DAMAGE (txt:805): a wounding attack whose save fails inflicts damage.
//   faithful (the default, Godot's): the AI sends the empty list; the wounds vanish;
//   fixed (AI2-F3 off): the AI defender rolls its saves through ALLOCATE_SAVES {} (the save overlay's auto mode,
//   as the driver's #answerAiDefenderSaves already does for a non-active defender) and failed saves kill models.
//
// Reach (measured): the engine pauses for melee saves only when it sees the defender as human
// (staged.ts interactive_saves). With per-seat / room drivers the engine's seats are human while a driver
// plays the defender. When that defender is the ACTIVE player (the other player's unit fights in its
// turn), #answerAiDefenderSaves skips it (d === active) and the driver reaches this fallback.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import type { Action, DispatchResult } from '@w40k/engine/core';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { selectToFight } from '../../engine/src/rules/fight-sequencer.ts';
import { processConfirmAndResolveAttacks } from '../../engine/src/phases/fight/flow.ts';
import { fightGame, type Obj } from '../../engine/test/support/fight-harness.ts';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { withDefectFixed } from './support/defects.ts';

const DATA = loadAiData();

/** P2's 3 fighters (A3 WS3+ S5 AP-1 D1) charged P1's 6 one-wound 5+ models; P1 is active. */
function units(): Obj {
  const fm = [0, 1, 2].map((i) => ({ id: `mf${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 }));
  const tm = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 5 } }));
  return {
    U_FIGHTER: { id: 'U_FIGHTER', owner: 2, flags: { charged_this_turn: true }, meta: { name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 }, weapons: [{ name: 'Test Choppa', type: 'Melee', range: 'Melee', attacks: '3', weapon_skill: '3', strength: '5', ap: '-1', damage: '1', special_rules: '' }] }, models: fm },
    U_TARGET: { id: 'U_TARGET', owner: 1, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 } }, models: tm },
  };
}

/**
 * Drives P2's staged melee to the defender's saves (the engine's seats are human, as in a room), then lets the
 * AI driver of P1 (active, the defender) answer. Seed 1: the wound roll causes wounds and saves are pending.
 */
function answer(fixed: boolean): { submitted: Obj[]; aliveBefore: number; aliveAfter: number; woundsToSave: number; fp: Obj; hasFought: boolean } {
  const g = fightGame(units(), { activePlayer: 1, battleRound: 2, cp: [3, 3], autoAllocateWounds: false, ai: [], testSeed: 1 });
  g.live((rt) => {
    rt.L.active_fighter_id = 'U_FIGHTER';
    if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = selectToFight(rt.moveEnv, rt.L.sequencer_11e, 'U_FIGHTER', rt.state).state;
    rt.L.pending_attacks = [{ attacker: 'U_FIGHTER', target: 'U_TARGET', weapon: 'test_choppa_melee', models: ['0', '1', '2'] }];
  });
  assert.ok(g.live((rt) => processConfirmAndResolveAttacks(rt)).success);
  assert.ok(g.exec({ type: 'ROLL_DICE', player: 2 }).success);
  assert.equal(g.exec({ type: 'CONTINUE_TO_WOUNDS', player: 2 }).staged_pause, 'wounds');
  assert.equal(g.exec({ type: 'CONTINUE_TO_SAVES', player: 2 }).awaiting_melee_saves, true, 'the defender is asked for its melee saves');
  assert.deepEqual(g.available().map((a) => a.type), ['APPLY_MELEE_SAVES']);
  const woundsToSave = (g.fp().pending_melee_save_data as Obj[]).reduce((n, sd) => n + Number(sd.wounds_to_save ?? 0), 0);
  const alive = (): number => (g.state.units.U_TARGET.models as Obj[]).filter((m) => m.alive !== false).length;
  const aliveBefore = alive();
  const submitted: Obj[] = [];
  const engine = fixed ? withDefectFixed(g.ctx, 'AI2-F3') : g.ctx;
  const drv = new AiDriver({
    engine, state: g.state, mem: seededAiMemory(DATA, 1), data: DATA, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(),
    isAi: (p) => p === 1,
    dispatch: (a) => {
      submitted.push(a as Obj);
      const r = g.exec(a as Action);
      return { success: r.success, events: [], changes: [] } as unknown as DispatchResult;
    },
  });
  assert.equal(drv.step(), 'acted');
  drv.drainDeferred();
  return { submitted, aliveBefore, aliveAfter: alive(), woundsToSave, fp: g.fp(), hasFought: g.state.units.U_FIGHTER.flags.has_fought === true };
}

describe('faithful: AI2-F3 (Godot)', () => {
  test('the AI answers the melee saves with an empty summary list: no damage, the activation ends', () => {
    const r = answer(false);
    assert.equal(r.submitted.length, 1);
    assert.deepEqual({ type: r.submitted[0].type, payload: r.submitted[0].payload }, { type: 'APPLY_MELEE_SAVES', payload: { save_results_list: [] } });
    assert.ok(r.woundsToSave > 0);
    assert.equal(r.aliveAfter, r.aliveBefore, 'no model is removed');
    assert.equal(r.fp.awaiting_melee_saves, false);
    assert.equal(r.hasFought, true);
  });
});

describe('fixed: AI2-F3 (05.03 SAVE ROLLS / 05.04 INFLICT DAMAGE)', () => {
  test('the AI defender rolls its saves (ALLOCATE_SAVES, computer allocation) and failed saves remove models', () => {
    const r = answer(true);
    assert.equal(r.submitted.length, 1);
    assert.deepEqual({ type: r.submitted[0].type, player: r.submitted[0].player, payload: r.submitted[0].payload },
      { type: 'ALLOCATE_SAVES', player: 1, payload: {} }, 'the defender is the target\'s owner (P1, the active player)');
    assert.ok(r.woundsToSave > 0);
    assert.ok(r.aliveAfter < r.aliveBefore, `failed saves remove models (${r.aliveBefore} -> ${r.aliveAfter})`);
    assert.equal(r.fp.awaiting_melee_saves, false);
    assert.equal(r.hasFought, true);
  });
});

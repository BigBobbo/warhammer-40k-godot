// GODOT DEFECT AI2-F3 (.llm/defect-fix-plan.md, wave 1; fight parity audit AI-1): AIDecisionMaker._decide_fight's
// P0-58 melee-saves fallback (AIDecisionMaker.gd:20423-20433) answers a pending APPLY_MELEE_SAVES with
// `payload: { save_results_list: [] }`. An empty summary list applies no damage and ends the activation.
// Core rules 05.03 SAVE ROLLS: "The opposing player makes one save roll for each attack that wounded the
// target" (txt:801), then 05.04 INFLICT DAMAGE (txt:805): a wounding attack whose save fails inflicts damage.
//   faithful (the default, Godot's): the AI sends the empty list; the wounds vanish;
//   fixed (AI2-F3 off): the AI defender rolls its saves through ALLOCATE_SAVES {} (the save overlay's auto mode,
//   as the driver's #answerAiDefenderSaves already does for a non-active defender) and failed saves kill models.
//
// Reach (measured, .llm/defects/ai2-wave1.md): the engine pauses for melee saves only when it sees the
// defender as human (staged interactive_saves). The AI decides them only when a driver plays BOTH seats over an
// engine context whose seats are human: the active fighter's owner (here P2) is the deciding seat. apps/game's
// vs-AI room marks its AI seat in the engine (lockstepContext), so the app does not reach this branch.
// The game below is played through the engine's public dispatch, both seats human to the engine; the AI driver
// (both seats) answers when P1 (active) owes the saves of P2's attack.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { dispatch, startPhase, type Action, type DispatchResult, type EngineContext, type State } from '@w40k/engine/core';
import { godotDefectsWithout } from '@w40k/engine/engine';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { fightAvailableActionsFor } from '@w40k/engine/phases/fight';
import { Phase } from '@w40k/engine/state';
import { AiDriver } from '../src/driver/loop.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const SOURCE = fromBundle(readBundle(FILE), FILE);
const DATA = loadAiData();

const melee = (name: string, a: string, ws: string, s: string, ap: string) => ({ name, type: 'Melee', range: 'Melee', attacks: a, weapon_skill: ws, strength: s, ap, damage: '1', special_rules: '' });

/** P1 (active): 6 one-wound 5+ models in base contact with P2's 3 two-wound fighters (A6 WS2+ S8 AP-1). */
function fightBoard(): State {
  const fm = [0, 1, 2].map((i) => ({ id: `mf${i}`, position: { x: 400, y: 400 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 }));
  const tm = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `mt${i}`, position: { x: 440, y: 400 + i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 5 } }));
  return {
    meta: { game_id: '', deployment_type: 'hammer_anvil', turn_number: 3, battle_round: 2, active_player: 1, phase: Phase.FIGHT, created_at: 0, version: '1.1.0' },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    units: {
      U_FIGHTER: { id: 'U_FIGHTER', owner: 2, status: 4, flags: { charged_this_turn: true }, meta: { name: 'Fighters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3, wounds: 2 }, weapons: [melee('Test Choppa', '6', '2', '8', '-1')] }, models: fm },
      U_TARGET: { id: 'U_TARGET', owner: 1, status: 4, flags: {}, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1 }, weapons: [melee('Target Knife', '1', '4', '3', '0')] }, models: tm },
    },
    players: { '1': { cp: 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 }, '2': { cp: 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 } },
    factions: {}, phase_state: {}, phase_log: [], history: [],
  } as unknown as State;
}

const WEAPON: Obj = { U_FIGHTER: 'test_choppa_melee', U_TARGET: 'target_knife_melee' };
const ENEMY: Obj = { U_FIGHTER: 'U_TARGET', U_TARGET: 'U_FIGHTER' };

/** Plays the fight phase as two human seats until P1 (active) owes the saves of P2's attack. */
function toActiveDefenderSaves(ctx: EngineContext, state: State): void {
  const owner = (u: string): number => Number((state.units as Obj)[u].owner);
  for (let i = 0; i < 40; i++) {
    const fp = (state.phase_state as Obj).fight as Obj;
    const av = fightAvailableActionsFor(ctx, state) as Obj[];
    let act: Obj;
    if (av.some((a) => a.type === 'APPLY_MELEE_SAVES')) {
      if ((fp.pending_melee_save_data as Obj[])[0].target_unit_id === 'U_TARGET') return;
      act = { type: 'ALLOCATE_SAVES', player: 2, payload: {} }; // P1's attack: P2 (human) rolls its saves
    } else {
      const order = ['DECLINE_COUNTER_OFFENSIVE', 'SELECT_FIGHTER', 'END_PILE_IN', 'ROLL_DICE', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'CONFIRM_AND_RESOLVE_ATTACKS', 'ASSIGN_ATTACKS_UI'];
      const pick = order.map((t) => av.find((a) => a.type === t)).find((a) => a !== undefined);
      assert.ok(pick, `no expected step among ${JSON.stringify(av.map((a) => a.type))}`);
      const u = String(fp.active_fighter_id ?? '');
      act = pick.type === 'ASSIGN_ATTACKS_UI'
        ? { type: 'ASSIGN_ATTACKS', unit_id: u, target_id: ENEMY[u], weapon_id: WEAPON[u], player: owner(u) }
        : { ...pick, player: pick.player ?? (u !== '' ? owner(u) : 1) };
    }
    const r = dispatch(ctx, state, act as Action);
    assert.ok(r.success, `${String(act.type)}: ${String(r.error ?? '')}`);
  }
  assert.fail('P1 never owed the saves of P2\'s attack');
}

function answer(fixed: boolean): { submitted: Obj[]; woundsToSave: number; aliveBefore: number; aliveAfter: number; fp: Obj; hasFought: boolean } {
  const ctx = engineContextFor(SOURCE);
  // Both seats are human to the engine (so it pauses for the defender's saves); the driver plays both seats.
  ctx.seats = { ...ctx.seats, isAi: () => false, networked: false };
  ctx.settings = { ...ctx.settings, autoAllocateWounds: false, ...(fixed ? { godotDefects: godotDefectsWithout('AI2-F3') } : {}) };
  const state = fightBoard();
  startPhase(ctx, state);
  toActiveDefenderSaves(ctx, state);
  const fp0 = (state.phase_state as Obj).fight as Obj;
  const woundsToSave = (fp0.pending_melee_save_data as Obj[]).reduce((n, sd) => n + Number(sd.wounds_to_save ?? 0), 0);
  const alive = (): number => ((state.units as Obj).U_TARGET.models as Obj[]).filter((m) => m.alive !== false).length;
  const aliveBefore = alive();
  const submitted: Obj[] = [];
  const drv = new AiDriver({
    engine: ctx, state, mem: seededAiMemory(DATA, 1), data: DATA, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(),
    isAi: () => true,
    dispatch: (a) => {
      submitted.push(a as Obj);
      return dispatch(ctx, state, a as Action) as DispatchResult;
    },
  });
  assert.equal(drv.step(), 'acted');
  drv.drainDeferred();
  return { submitted, woundsToSave, aliveBefore, aliveAfter: alive(), fp: (state.phase_state as Obj).fight as Obj, hasFought: (state.units as Obj).U_FIGHTER.flags.has_fought === true };
}

describe('faithful: AI2-F3 (Godot)', () => {
  test('the AI answers the active defender\'s melee saves with an empty summary list: no damage, the activation ends', () => {
    const r = answer(false);
    assert.equal(r.submitted.length, 1);
    assert.deepEqual({ type: r.submitted[0].type, player: r.submitted[0].player, payload: r.submitted[0].payload }, { type: 'APPLY_MELEE_SAVES', player: 2, payload: { save_results_list: [] } }, 'Godot: sent by the deciding (attacking) seat');
    assert.ok(r.woundsToSave > 0, 'P2\'s attack wounded');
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
    assert.ok(r.woundsToSave > 0, 'P2\'s attack wounded');
    assert.ok(r.aliveAfter < r.aliveBefore, `failed saves remove models (${r.aliveBefore} -> ${r.aliveAfter})`);
    assert.equal(r.fp.awaiting_melee_saves, false);
    assert.equal(r.hasFought, true);
  });
});

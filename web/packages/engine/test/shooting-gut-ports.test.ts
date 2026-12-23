// Ports of the rules asserts of six Godot Shooting-phase test scripts (checklist
// 2.13) onto the TS ShootingPhase (src/phases/shooting/*.ts). One describe per
// Godot file, one test per Godot scenario, and inside it one subtest per Godot
// _check whose name is the _check label (a failed check does not stop the
// following ones, as in Godot). Godot leaves the RNG
// unseeded in several of them and loops over attempts until the roll shape it
// needs appears; the loops are kept, with a SeedSource whose freshSeed is a
// counter so each run is reproducible.
//
// Mapping: Godot `phase.process_action(a)` -> sp.process(a) on a Tx-bound
// ShootingPhase (shootingFor); `phase.execute_action(a)` / PhaseManager ->
// dispatch(ctx, state, a) with engineRegistry(); the Node members
// (`phase.resolution_state`, ...) -> sp.L.<same name> inside a Tx, or
// state.phase_state.shooting.<same name> between dispatches; private helpers
// -> the exported functions of src/phases/shooting/interactive.ts.
//
// NOT PORTED (and why):
//   test_shooting_sequential_pause.gd       - nothing skipped. ("RulesEngine autoload reachable" guard:
//       no autoloads in the engine.)
//   test_staged_shooting_reroll.gd          - nothing skipped (RulesEngine statics -> src/attack/ranged.ts,
//       src/attack/reroll.ts). ("RulesEngine autoload reachable" guard: no autoloads.)
//   test_weapon_order_cancel.gd             - "GameState / PhaseManager / StratagemManager / RulesEngine
//       autoloads live" and "ShootingPhase instance ... has_method(weapon_order_cancel_block_reason)":
//       Godot scene-tree guards, no engine equivalent (the instance is shootingFor()). Everything else
//       ported; the `weapon_order_cancelled` signal is the tx event phase_signal/weapon_order_cancelled.
//       GameConstants.edition = 11 is the engine's only edition.
//   test_split_fire_per_model.gd            - nothing skipped.
//   test_attached_char_shoot_gate_11e.gd    - "autoloads present": scene-tree guard.
//       "_get_enemy_units still sees the attached character", "_get_shootable_enemy_units excludes the
//       attached character", "focus-fire plan never assigns a weapon to the attached character":
//       AIDecisionMaker (packages/ai, AI1's area — not engine behaviour).
//       "grenade eligible targets exclude the attached character": RulesEngine.get_grenade_eligible_targets
//       is only called by AIDecisionMaker and the GrenadeTargetDialog UI and has no engine port
//       (src/stratagems/core/shooting-command.ts ports get_grenade_eligible_UNITS only).
//   test_save_broadcast_reliability.gd      - sections 2/3 are source-text pins on ShootingPhase.gd (stamp
//       call before emit, >=2 stamp sites): ported as BEHAVIOUR instead — every save_data_list the
//       phase hands out (RESOLVE_SHOOTING, _resolve_next_weapon, staged CONTINUE_TO_SAVES, the AI
//       atomic SHOOT's interactive saves) carries a save_broadcast_id, distinct per broadcast.
//       Sections 4-7 (ShootingController _shown_save_broadcast_ids dedupe, MAX_SAVE_RETRY_ATTEMPTS,
//       retry timer, NetworkManager send_save_dialog_ack / _receive_save_dialog_ack / relay
//       dispatcher, stale-ack early return): ShootingController (UI node) and NetworkManager
//       (transport) source pins — no engine objects (plan §5.1: transport concern).
//   10e-only checks (edition < 11, plan §10.1): none of the six files has one (test_weapon_order_cancel
//       and test_attached_char_shoot_gate_11e force edition 11; the others run at the default 11).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createContext } from '../src/engine/context.ts';
import type { Action, EngineContext } from '../src/core/registry.ts';
import { PhaseRegistry } from '../src/core/registry.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges } from '../src/core/diff.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import type { DispatchResult } from '../src/core/pipeline.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { engineRegistry } from '../src/replay/registry.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { Phase } from '../src/state/schema.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import type { ShootingPhase } from '../src/phases/shooting/phase.ts';
import * as I from '../src/phases/shooting/interactive.ts';
import { availableActions } from '../src/phases/shooting/queries.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import type { AttackEnv } from '../src/attack/env.ts';
import { resolveShootHits, resolveShootUntilWounds, resolveShootWounds } from '../src/attack/ranged.ts';
import { rerollHitDie, rerollWoundDie } from '../src/attack/reroll.ts';
import { loadoutOf } from '../src/phases/shooting/ports.ts';
import { generateWeaponId } from '../src/data/loadout/stamping.ts';
import { getEligibleShooterModels, filterEligibleModelIds, getEligibleTargets } from '../src/rules/targeting.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { attachCharacter } from '../src/rules/attachments.ts';
import { usageCount } from '../src/stratagems/registry.ts';

type Dict = { [key: string]: any };

// Deterministic stand-in for Godot's unseeded randi(): every fresh seed is the next counter value.
let seedCounter = 1;
function mkCtx(registry: PhaseRegistry = new PhaseRegistry()): EngineContext {
  return createContext({
    registry,
    data: nodeEngineData(),
    codex: registerCodexModules(),
    seeds: new SeedSource({ freshSeed: () => seedCounter++ }),
    seats: { isAi: () => false, networked: false },
  });
}

/** Godot's _check(label, cond): one subtest per check, later checks still run when one fails. */
type Check = (label: string, fn: () => void) => Promise<void>;
interface SubtestContext {
  test(name: string, fn: () => void | Promise<void>): Promise<unknown>;
}
const checker = (t: { name: string }): Check => async (label, fn) => {
  await (t as unknown as SubtestContext).test(label, fn);
};

const hasCtx = (dice: unknown, c: string): boolean => Array.isArray(dice) && dice.some((d: Dict) => (d?.context ?? '') === c);
const findCtx = (dice: unknown, c: string): Dict => (Array.isArray(dice) ? (dice.find((d: Dict) => (d?.context ?? '') === c) ?? {}) : {});
const arr = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const dup = <T>(v: T): T => structuredClone(v);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_shooting_sequential_pause.gd
// ═══════════════════════════════════════════════════════════════════════

describe('test_shooting_sequential_pause.gd', () => {
  /** _board(target_toughness, target_save, attacks) (+ meta.phase, battle_round, status DEPLOYED). */
  function board(t: number, sv: number): Dict {
    const sm: Dict[] = [];
    for (let i = 0; i < 3; i++) sm.push({ id: `ms${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 });
    const tm: Dict[] = [];
    for (let i = 0; i < 8; i++) tm.push({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: t, save: sv } });
    return {
      meta: { active_player: 1, turn_number: 1, phase: Phase.SHOOTING, battle_round: 1 },
      players: { '1': { cp: 5 }, '2': { cp: 5 } },
      units: {
        U_S: { id: 'U_S', owner: 1, status: 2, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3 } }, models: sm, flags: {} },
        U_T: { id: 'U_T', owner: 2, status: 2, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: t, save: sv } }, models: tm, flags: {} },
      },
      phase_state: { shooting: {} },
    };
  }
  const assign = (attacks: number): Dict => ({ weapon_id: 'bolt_rifle', target_unit_id: 'U_T', model_ids: ['ms0', 'ms1', 'ms2'], attacks_override: attacks });
  /** _new_phase(board, order): a fresh Node (not entered) with the shooter + a sequential resolution_state. */
  function newPhase(b: Dict, order: Dict[]): ShootingPhase {
    const sp = shootingFor(mkCtx(), b, new Tx(b));
    sp.L.active_shooter_id = 'U_S';
    sp.L.confirmed_assignments = dup(order);
    sp.L.resolution_state = { mode: 'sequential', weapon_order: dup(order), current_index: 0, completed_weapons: [], awaiting_saves: false };
    return sp;
  }

  test('wounds case: T1 Sv6 vs 40 attacks -> saves pause', async (t) => {
    const check = checker(t);
    let woundsOk = false;
    for (let attempt = 0; attempt < 3; attempt++) {
      const sp = newPhase(board(1, 6), [assign(40), assign(40)]);
      const res = I.resolveNextWeapon(sp);
      const sdl = arr(res.save_data_list);
      if (sdl.length > 0) {
        woundsOk = true;
        await check('wounds: result.success', () => assert.equal(res.success, true, 'wounds: result.success'));
        await check('wounds: save_data_list present', () => assert.ok(sdl.length > 0, 'wounds: save_data_list present'));
        await check('wounds: awaiting_saves set', () => assert.equal(sp.L.resolution_state.awaiting_saves, true, 'wounds: awaiting_saves set'));
        await check('wounds: dice has to_hit', () => assert.ok(hasCtx(res.dice, 'to_hit'), 'wounds: dice has to_hit'));
        await check('wounds: dice has to_wound', () => assert.ok(hasCtx(res.dice, 'to_wound'), 'wounds: dice has to_wound'));
        await check('wounds: sequence_context stamped on save_data', () => assert.ok(sdl[0].sequence_context !== undefined && sdl[0].sequence_context.total_weapons === 2, 'wounds: sequence_context stamped on save_data'));
        break;
      }
    }
    await check('wounds: reached a wounds result within 3 attempts', () => assert.ok(woundsOk, 'wounds: reached a wounds result within 3 attempts'));
  });

  test('no-wounds case: T12 Sv2 vs 1 attack -> sequential_pause', async (t) => {
    const check = checker(t);
    let missOk = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      const sp = newPhase(board(12, 2), [assign(1), assign(1)]);
      const res = I.resolveNextWeapon(sp);
      if (res.sequential_pause === true) {
        missOk = true;
        await check('no-wounds: result.success', () => assert.equal(res.success, true, 'no-wounds: result.success'));
        await check('no-wounds: sequential_pause=true', () => assert.equal(res.sequential_pause, true, 'no-wounds: sequential_pause=true'));
        await check('no-wounds: completed_weapons grew', () => assert.ok(arr(sp.L.resolution_state.completed_weapons).length >= 1, 'no-wounds: completed_weapons grew'));
        await check('no-wounds: current_index advanced', () => assert.equal(Math.trunc(Number(sp.L.resolution_state.current_index ?? 0)), 1, 'no-wounds: current_index advanced'));
        await check('no-wounds: remaining_weapons present', () => assert.ok(Object.prototype.hasOwnProperty.call(res, 'remaining_weapons'), 'no-wounds: remaining_weapons present'));
        break;
      }
    }
    await check('no-wounds: reached a sequential_pause within 6 attempts', () => assert.ok(missOk, 'no-wounds: reached a sequential_pause within 6 attempts'));
  });

  test('GODOT DEFECT Y4-13: after the last weapon paused (sequential_pause, remaining_weapons []) RESOLVE_SHOOTING is still offered and validates', async (t) => {
    const check = checker(t);
    let paused = false;
    for (let attempt = 0; attempt < 12 && !paused; attempt++) {
      const sp = newPhase(board(12, 2), [assign(1)]);
      const res = I.resolveNextWeapon(sp);
      if (res.sequential_pause !== true || arr(res.remaining_weapons).length !== 0) continue;
      paused = true;
      // ShootingPhase.get_available_actions offers RESOLVE_SHOOTING while confirmed_assignments is
      // non-empty, and _validate_resolve_shooting only checks that: both still hold here, so Godot
      // would re-resolve the whole attack. Copied as-is (an AI driver must take CONTINUE / COMPLETE).
      const offered = availableActions(sp).map((a) => a.type);
      await check('confirmed_assignments kept through the pause', () => assert.equal(arr(sp.L.confirmed_assignments).length, 1));
      await check('RESOLVE_SHOOTING offered', () => assert.ok(offered.includes('RESOLVE_SHOOTING'), JSON.stringify(offered)));
      await check('RESOLVE_SHOOTING validates', () => assert.equal(sp.validate({ type: 'RESOLVE_SHOOTING', actor_unit_id: 'U_S' }).valid, true));
    }
    await check('reached a final-weapon sequential_pause', () => assert.ok(paused));
  });

  test('staged progression: hits pause -> wounds pause -> saves', async (t) => {
    const check = checker(t);
    let stagedOk = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const sp = newPhase(board(1, 6), [assign(40)]);
      sp.L.resolution_state.mode = 'sequential_staged';
      const r1 = I.resolveNextWeapon(sp);
      if (r1.staged_pause !== 'hits') continue;
      await check('staged: first result is a hits pause', () => assert.equal(r1.staged_pause, 'hits', 'staged: first result is a hits pause'));
      await check('staged: stage == hits_pending', () => assert.equal(sp.L.resolution_state.stage, 'hits_pending', 'staged: stage == hits_pending'));
      await check('staged: to_hit emitted, no to_wound yet', () => assert.ok(hasCtx(r1.dice, 'to_hit') && !hasCtx(r1.dice, 'to_wound'), 'staged: to_hit emitted, no to_wound yet'));
      await check('staged: progress message names the weapon', () => assert.ok(String(r1.weapon_name ?? '').length > 0, 'staged: progress message names the weapon'));
      const r2 = sp.process({ type: 'CONTINUE_TO_WOUNDS' });
      if (r2.staged_pause === 'wounds') {
        stagedOk = true;
        await check('staged: second result is a wounds pause', () => assert.equal(r2.staged_pause, 'wounds', 'staged: second result is a wounds pause'));
        await check('staged: stage == wounds_pending', () => assert.equal(sp.L.resolution_state.stage, 'wounds_pending', 'staged: stage == wounds_pending'));
        await check('staged: to_wound now present', () => assert.ok(hasCtx(sp.L.resolution_state.staged_dice, 'to_wound'), 'staged: to_wound now present'));
        const r3 = sp.process({ type: 'CONTINUE_TO_SAVES' });
        await check('staged: continue-to-saves yields save_data_list', () => assert.ok(arr(r3.save_data_list).length > 0, 'staged: continue-to-saves yields save_data_list'));
        await check('staged: awaiting_saves set after saves stage', () => assert.equal(sp.L.resolution_state.awaiting_saves, true, 'staged: awaiting_saves set after saves stage'));
        break;
      }
    }
    await check('staged: reached hits->wounds->saves progression', () => assert.ok(stagedOk, 'staged: reached hits->wounds->saves progression'));
  });

  test('staged Command Re-roll at the hit stage: spends CP, updates the roll, once per phase', async (t) => {
    const check = checker(t);
    const b = board(1, 6);
    const sp = newPhase(b, [assign(20)]);
    sp.L.resolution_state.mode = 'sequential_staged';
    const rr1 = I.resolveNextWeapon(sp);
    const cpBefore = Number(b.players['1'].cp);
    // Godot skips the block (printing a note) when no hits pause / no CP; with T1 + 5 CP both hold.
    assert.equal(rr1.staged_pause, 'hits', 'precondition: hits pause reached');
    assert.ok(cpBefore > 0, 'precondition: attacker has CP');
    const rrRes = sp.process({ type: 'USE_SHOOTING_REROLL', payload: { stage: 'hits', die_index: 0 } });
    await check('reroll: USE_SHOOTING_REROLL succeeded', () => assert.equal(rrRes.success, true, `reroll: USE_SHOOTING_REROLL succeeded (${String(rrRes.error ?? '')})`));
    await check('reroll: CP was spent (1 CP)', () => assert.equal(Number(b.players['1'].cp), cpBefore - 1, `reroll: CP was spent (1 CP) before=${cpBefore} after=${b.players['1'].cp}`));
    await check('reroll: a second re-roll is now unavailable (once per phase)', () => assert.equal(I.shootingRerollAvailable(sp), false, 'reroll: a second re-roll is now unavailable (once per phase)'));
    const rrRes2 = sp.process({ type: 'USE_SHOOTING_REROLL', payload: { stage: 'hits', die_index: 1 } });
    await check('reroll: second re-roll rejected (once per phase)', () => assert.equal(rrRes2.success, false, 'reroll: second re-roll rejected (once per phase)'));
  });

  test('stagedPauseInfo reads back the shooting_stage_paused info (hits, re-roll used, wounds; null after)', async (t) => {
    const check = checker(t);
    const paused = (sp: ShootingPhase): Dict | undefined => [...(sp.tx.events as Dict[])].reverse().find((e) => e.type === 'phase_signal' && e.name === 'shooting_stage_paused')?.data;
    const keys = (stage: string): string[] => (stage === 'hits' ? ['stage', 'reroll_available', 'reroll_label', 'hit_rolls', 'modified_rolls', 'die_evals', 'hits', 'threshold', 'modifier_ledger', 'weapon_name', 'target_name', 'current_index', 'total_weapons'] : ['stage', 'reroll_available', 'reroll_label', 'wound_rolls', 'die_evals', 'wounds', 'threshold', 'modifier_ledger', 'target_name', 'current_index', 'total_weapons']);
    const same = (info: Dict | null, sig: Dict | undefined, stage: string): void => {
      assert.ok(info !== null && sig !== undefined);
      for (const k of keys(stage)) assert.deepEqual(info![k], sig![k], `${stage}.${k}`);
    };
    let wounds = false;
    for (let attempt = 0; attempt < 4 && !wounds; attempt++) {
      const b = board(1, 6);
      const sp = newPhase(b, [assign(20)]);
      sp.L.resolution_state.mode = 'sequential_staged';
      await check('not paused yet: null', () => assert.equal(sp.stagedPauseInfo(), null));
      if (I.resolveNextWeapon(sp).staged_pause !== 'hits') continue;
      await check('hits pause: every field the signal carried', () => same(sp.stagedPauseInfo(), paused(sp), 'hits'));
      await check('hits pause: a Command Re-roll is available (5 CP)', () => assert.equal(sp.stagedPauseInfo()!.reroll_available, true));
      assert.equal(sp.process({ type: 'USE_SHOOTING_REROLL', payload: { stage: 'hits', die_index: 0 } }).success, true);
      // The signal after a re-roll carries a subset (reroll_available false, the updated dice).
      const after = paused(sp)!;
      await check('after the re-roll: no second re-roll, the updated dice and evals', () => {
        const info = sp.stagedPauseInfo()!;
        assert.equal(info.reroll_available, false);
        for (const k of ['hit_rolls', 'modified_rolls', 'die_evals', 'hits', 'modifier_ledger']) assert.deepEqual(info[k], after[k], k);
        assert.ok((info.die_evals as Dict[])[0]?.rerolled === true || JSON.stringify(info.die_evals).includes('reroll'), JSON.stringify(info.die_evals));
      });
      const r2 = sp.process({ type: 'CONTINUE_TO_WOUNDS' });
      if (r2.staged_pause !== 'wounds') continue;
      wounds = true;
      await check('wounds pause: every field the signal carried (Command Re-roll spent this phase: false)', () => {
        same(sp.stagedPauseInfo(), paused(sp), 'wounds');
        assert.equal(sp.stagedPauseInfo()!.reroll_available, false);
      });
      sp.process({ type: 'CONTINUE_TO_SAVES' });
      await check('past the pauses: null', () => assert.equal(sp.stagedPauseInfo(), null));
    }
    await check('reached hits -> re-roll -> wounds', () => assert.ok(wounds));
  });

  test('staged guards: CONTINUE_TO_SAVES rejected at hits stage', async (t) => {
    const check = checker(t);
    const sp = newPhase(board(1, 6), [assign(40)]);
    sp.L.resolution_state.mode = 'sequential_staged';
    I.resolveNextWeapon(sp); // now at hits_pending
    const bad = sp.process({ type: 'CONTINUE_TO_SAVES' });
    await check('staged: CONTINUE_TO_SAVES rejected at hits stage', () => assert.equal(bad.success, false, 'staged: CONTINUE_TO_SAVES rejected at hits stage'));
  });

  test('split-fire regression: APPLY_SAVES in sequential_staged mode continues the sequence', async (t) => {
    const check = checker(t);
    let sfOk = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const sp = newPhase(board(1, 6), [assign(40), assign(40)]);
      sp.L.resolution_state.mode = 'sequential_staged';
      const s1 = I.resolveNextWeapon(sp);
      if (s1.staged_pause !== 'hits') continue;
      const s2 = sp.process({ type: 'CONTINUE_TO_WOUNDS' });
      if (s2.staged_pause !== 'wounds') continue;
      const s3 = sp.process({ type: 'CONTINUE_TO_SAVES' });
      if (arr(s3.save_data_list).length === 0) continue;
      sfOk = true;
      const applyRes = sp.process({
        type: 'APPLY_SAVES',
        payload: { save_results_list: [{ is_allocation_11e: true, diffs: [], casualties: 0, saves_passed: 1, saves_failed: 0, order_used: [] }] },
      });
      await check('split-fire: APPLY_SAVES succeeded', () => assert.equal(applyRes.success, true, 'split-fire: APPLY_SAVES succeeded'));
      await check('split-fire: result pauses for next weapon (sequential_pause)', () => assert.equal(applyRes.sequential_pause, true, 'split-fire: result pauses for next weapon (sequential_pause)'));
      await check('split-fire: current_index advanced to 1', () => assert.equal(Math.trunc(Number(sp.L.resolution_state.current_index ?? -1)), 1, 'split-fire: current_index advanced to 1'));
      await check('split-fire: remaining_weapons carries the 2nd assignment', () => assert.equal(arr(applyRes.remaining_weapons).length, 1, 'split-fire: remaining_weapons carries the 2nd assignment'));
      await check('split-fire: mode still sequential_staged', () => assert.equal(sp.L.resolution_state.mode, 'sequential_staged', 'split-fire: mode still sequential_staged'));
      const cont = sp.process({ type: 'CONTINUE_SEQUENCE' });
      await check('split-fire: CONTINUE_SEQUENCE accepted in staged mode', () => assert.equal(cont.success, true, `split-fire: CONTINUE_SEQUENCE accepted in staged mode (${JSON.stringify(cont.errors ?? [])})`));
      await check('split-fire: weapon 2 begins at a hits pause', () => assert.equal(cont.staged_pause, 'hits', 'split-fire: weapon 2 begins at a hits pause'));
      break;
    }
    await check('split-fire: reached the APPLY_SAVES continuation within 4 attempts', () => assert.ok(sfOk, 'split-fire: reached the APPLY_SAVES continuation within 4 attempts'));
  });

  // Extra (not in Godot): the engine's ALLOCATE_SAVES (defender dice rolled by the engine,
  // port-inventory §6 N19) on the same split-fire step continues the sequence the same way.
  test('extra: ALLOCATE_SAVES in sequential_staged mode continues the sequence (engine-rolled saves)', async (t) => {
    const check = checker(t);
    let ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      // 6 attacks against 8 W1 models: the target survives the batch, so weapon 2 stays in the order.
      const b = board(1, 6);
      const sp = newPhase(b, [assign(6), assign(6)]);
      sp.L.resolution_state.mode = 'sequential_staged';
      if (I.resolveNextWeapon(sp).staged_pause !== 'hits') continue;
      if (sp.process({ type: 'CONTINUE_TO_WOUNDS' }).staged_pause !== 'wounds') continue;
      const s3 = sp.process({ type: 'CONTINUE_TO_SAVES' });
      if (arr(s3.save_data_list).length === 0) continue;
      ok = true;
      const wounds = Number(arr(s3.save_data_list)[0].wounds_to_save ?? 0);
      await check('ALLOCATE_SAVES validates while saves are pending', () => assert.equal(sp.validate({ type: 'ALLOCATE_SAVES', payload: { rng_seed: 12345 } }).valid, true));
      const r = sp.process({ type: 'ALLOCATE_SAVES', payload: { rng_seed: 12345 } });
      const killed = arr(r.changes).filter((d: Dict) => String(d.path ?? '').startsWith('units.U_T.') && String(d.path).endsWith('.alive') && d.value === false).length;
      const done = arr(sp.L.resolution_state.completed_weapons);
      await check('ALLOCATE_SAVES succeeded', () => assert.equal(r.success, true, String(r.error ?? '')));
      await check('pauses for the next weapon (sequential_pause)', () => assert.equal(r.sequential_pause, true));
      await check('current_index advanced to 1', () => assert.equal(Math.trunc(Number(sp.L.resolution_state.current_index ?? -1)), 1));
      await check('remaining_weapons carries the 2nd assignment', () => assert.equal(arr(r.remaining_weapons).length, 1));
      await check('pending_save_data cleared', () => assert.equal(sp.L.pending_save_data.length, 0));
      await check('completed weapon records the casualties the diffs kill (W1 models)', () => assert.equal(Number(done[0]?.casualties ?? -1), killed));
      await check('casualties <= wounds to save, a save roll dice block emitted', () => {
        assert.ok(killed <= wounds, `killed ${killed} > wounds ${wounds}`);
        assert.ok(arr(r.dice).length > 0, 'save dice block present');
      });
      await check('the same rng_seed rolls the same saves (deterministic replay)', () => {
        const b2 = board(1, 6);
        const sp2 = shootingFor(mkCtx(), b2, new Tx(b2));
        sp2.L.active_shooter_id = 'U_S';
        sp2.L.resolution_state = dup(sp.L.resolution_state);
        sp2.L.resolution_state.current_index = 0;
        sp2.L.pending_save_data = dup(arr(s3.save_data_list));
        const r2 = sp2.process({ type: 'ALLOCATE_SAVES', payload: { rng_seed: 12345 } });
        assert.deepEqual(r2.changes, r.changes);
      });
    }
    await check('reached the ALLOCATE_SAVES continuation within 4 attempts', () => assert.ok(ok));
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_staged_shooting_reroll.gd (RulesEngine statics)
// ═══════════════════════════════════════════════════════════════════════

describe('test_staged_shooting_reroll.gd', () => {
  function makeBoard(): Dict {
    const shooterModels: Dict[] = [];
    for (let i = 0; i < 5; i++) shooterModels.push({ id: `ms${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 });
    const targetModels: Dict[] = [];
    for (let i = 0; i < 10; i++) targetModels.push({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 4 } });
    return {
      units: {
        U_SHOOTER: { id: 'U_SHOOTER', owner: 1, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3 } }, models: shooterModels, flags: {} },
        U_TARGET: { id: 'U_TARGET', owner: 2, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 4, save: 4 } }, models: targetModels, flags: {} },
      },
    };
  }
  const action = (): Dict => ({
    type: 'SHOOT',
    actor_unit_id: 'U_SHOOTER',
    payload: { assignments: [{ weapon_id: 'bolt_rifle', target_unit_id: 'U_TARGET', model_ids: ['ms0', 'ms1', 'ms2', 'ms3', 'ms4'], attacks_override: 12 }] },
  });
  const envFor = (b: Dict): AttackEnv => {
    const ctx = mkCtx();
    return createAttackEnv(ctx, b, loadoutOf(ctx));
  };
  const rng = (seed: number): GodotRng => new GodotRng(BigInt(seed));
  const SEED = 424242;
  const countDiff = (a: Dict[], b: Dict[]): number => {
    let n = 0;
    for (let i = 0; i < Math.min(a.length, b.length); i++) if (!sameJson(a[i], b[i])) n += 1;
    return n;
  };
  const countHits = (evals: Dict[]): number => evals.filter((e) => e.is_hit === true).length;

  test('A) equivalence: monolith vs staged with the same seed', async (t) => {
    const check = checker(t);
    const b1 = makeBoard();
    const mono = resolveShootUntilWounds(envFor(b1), action(), b1, rng(SEED)) as Dict;
    const monoHit = findCtx(mono.dice, 'to_hit');
    const monoWound = findCtx(mono.dice, 'to_wound');
    const stagedRng = rng(SEED);
    const board2 = makeBoard();
    const env2 = envFor(board2);
    const hitsRes = resolveShootHits(env2, action(), board2, stagedRng);
    const woundsRes = resolveShootWounds(env2, hitsRes.hit_context ?? {}, board2, stagedRng);
    const stagedHit = findCtx(hitsRes.dice, 'to_hit');
    const stagedWound = findCtx(woundsRes.dice, 'to_wound');
    await check('A: monolith produced a to_hit record', () => assert.ok(Object.keys(monoHit).length > 0, 'A: monolith produced a to_hit record'));
    await check('A: monolith produced a to_wound record', () => assert.ok(Object.keys(monoWound).length > 0, 'A: monolith produced a to_wound record'));
    await check('A: staged hit rolls == monolith hit rolls', () => assert.deepEqual(stagedHit.rolls_raw ?? [], monoHit.rolls_raw ?? [], 'A: staged hit rolls == monolith hit rolls'));
    await check('A: staged hit successes == monolith', () => assert.equal(stagedHit.successes ?? -1, monoHit.successes ?? -2, 'A: staged hit successes == monolith'));
    await check('A: staged wound rolls == monolith wound rolls', () => assert.deepEqual(stagedWound.rolls_raw ?? [], monoWound.rolls_raw ?? [], 'A: staged wound rolls == monolith wound rolls'));
    await check('A: staged wound successes == monolith', () => assert.equal(stagedWound.successes ?? -1, monoWound.successes ?? -2, 'A: staged wound successes == monolith'));
  });

  test('B) hits stage returns ONLY the hit roll + a hit_context; C) reroll_hit_die', async (t) => {
    const check = checker(t);
    const b = makeBoard();
    const hitsOnly = resolveShootHits(envFor(b), action(), b, rng(SEED));
    await check('B: hits stage has to_hit record', () => assert.ok(Object.keys(findCtx(hitsOnly.dice, 'to_hit')).length > 0, 'B: hits stage has to_hit record'));
    await check('B: hits stage has NO to_wound record', () => assert.equal(Object.keys(findCtx(hitsOnly.dice, 'to_wound')).length, 0, 'B: hits stage has NO to_wound record'));
    await check('B: hits stage returns a hit_context', () => assert.ok(hitsOnly.hit_context !== undefined && Object.keys(hitsOnly.hit_context).length > 0, 'B: hits stage returns a hit_context'));

    const hc = hitsOnly.hit_context as Dict;
    const evalsBefore = dup(arr(hc.hit_evals)) as Dict[];
    let idx = 0; // pick a failed die if present, else 0
    for (let i = 0; i < evalsBefore.length; i++) {
      if (evalsBefore[i].is_hit !== true) {
        idx = i;
        break;
      }
    }
    const rr = rerollHitDie(hc, idx, rng(99));
    await check('C: reroll_hit_die succeeded', () => assert.equal(rr.success, true, `C: reroll_hit_die succeeded (${String(rr.error ?? '')})`));
    await check('C: exactly one hit die changed', () => assert.equal(countDiff(evalsBefore, arr(hc.hit_evals)), 1, 'C: exactly one hit die changed'));
    await check('C: total_hits_for_wounds == hits + sustained', () => assert.equal(Math.trunc(Number(hc.total_hits_for_wounds ?? -1)), Math.trunc(Number(hc.hits ?? 0)) + Math.trunc(Number(hc.sustained_bonus_hits ?? 0)), 'C: total_hits_for_wounds == hits + sustained'));
    await check('C: hits recomputed consistently with evals', () => assert.equal(Math.trunc(Number(hc.hits ?? -1)), countHits(arr(hc.hit_evals)), 'C: hits recomputed consistently with evals'));
  });

  test('D) reroll_wound_die: rebuild wounds + save_data', async (t) => {
    const check = checker(t);
    const dRng = rng(SEED);
    const dBoard = makeBoard();
    const env = envFor(dBoard);
    const dHits = resolveShootHits(env, action(), dBoard, dRng);
    const dWounds = resolveShootWounds(env, dHits.hit_context ?? {}, dBoard, dRng);
    // Godot prints "(no wounds this seed — D skipped)" otherwise; this seed wounds (A asserts the same rolls).
    assert.ok(dWounds.wound_context !== undefined && arr(dWounds.save_data_list).length > 0, 'precondition: wounds this seed');
    const wc = dWounds.wound_context as Dict;
    const wevBefore = dup(arr(wc.wound_evals)) as Dict[];
    const wRr = rerollWoundDie(env, wc, 0, dBoard, rng(7));
    await check('D: reroll_wound_die succeeded', () => assert.equal(wRr.success, true, `D: reroll_wound_die succeeded (${String(wRr.error ?? '')})`));
    await check('D: exactly one wound die changed', () => assert.equal(countDiff(wevBefore, arr(wc.wound_evals)), 1, 'D: exactly one wound die changed'));
    await check('D: rebuilt save_data has wounds_to_save == wounds_caused', () => assert.ok(
      Math.trunc(Number(wRr.save_data?.wounds_to_save ?? -1)) === Math.trunc(Number(wRr.wounds_caused ?? -2)) || Math.trunc(Number(wRr.wounds_caused ?? 0)) === 0,
      'D: rebuilt save_data has wounds_to_save == wounds_caused',
    ));
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_weapon_order_cancel.gd (full dispatch through engineRegistry)
// ═══════════════════════════════════════════════════════════════════════

describe('test_weapon_order_cancel.gd', () => {
  const BOLTER = generateWeaponId('Bolter', 'Ranged');
  const PLASMA = generateWeaponId('Plasma gun', 'Ranged');

  /** _board(smoke): shooter at (1360,400), INFANTRY target 15" away at (1360,1000). */
  function units(smoke: boolean): Dict {
    const weapons = [
      { name: 'Bolter', type: 'Ranged', range: '24', attacks: '2', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' },
      { name: 'Plasma gun', type: 'Ranged', range: '24', attacks: '1', ballistic_skill: '3', strength: '7', ap: '-2', damage: '2', special_rules: '' },
    ];
    const m = (id: string, x: number, y: number): Dict => ({ id, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x, y } });
    return {
      U_GUN: { id: 'U_GUN', owner: 1, status: 2, flags: {}, meta: { name: 'Gunners', keywords: ['INFANTRY'], stats: { move: 6, toughness: 4, save: 3, wounds: 1 }, weapons }, models: [m('m1', 1360, 400), m('m2', 1320, 400)] },
      U_FOE: { id: 'U_FOE', owner: 2, status: 2, flags: {}, meta: { name: 'Foe Squad', keywords: smoke ? ['INFANTRY', 'SMOKE'] : ['INFANTRY'], stats: { move: 6, toughness: 4, save: 5, wounds: 1 } }, models: [m('f0', 1360, 1000), m('f1', 1320, 1000)] },
    };
  }

  interface Rig {
    ctx: EngineContext;
    state: Dict;
    cancelSignals: string[];
    run(a: Dict): DispatchResult;
    L(): Dict;
  }

  /** _setup(gs, pm, defender_cp, smoke): units, no terrain, player 1 active, PhaseManager.transition_to_phase(SHOOTING). */
  function setup(defenderCp: number, smoke = false): Rig {
    const ctx = mkCtx(engineRegistry());
    const state: Dict = {
      meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1, turn_number: 1 },
      board: { size: { width: 44, height: 60 }, terrain_features: [], objectives: [], deployment_zones: [] },
      terrain_features: [],
      players: { '1': { cp: 0, vp: 0 }, '2': { cp: defenderCp, vp: 0 } },
      units: units(smoke),
      factions: {},
      phase_log: [],
    };
    const cancelSignals: string[] = [];
    const collect = (r: DispatchResult): DispatchResult => {
      for (const e of r.events as Dict[]) if (e.type === 'phase_signal' && e.name === 'weapon_order_cancelled') cancelSignals.push(String(e.data?.shooter_id ?? ''));
      return r;
    };
    const st = startPhase(ctx, state);
    assert.equal(st.success, true, 'shooting phase entered');
    return {
      ctx,
      state,
      cancelSignals,
      run: (a: Dict) => collect(dispatch(ctx, state, dup(a) as Action)),
      L: () => state.phase_state?.shooting ?? {},
    };
  }

  const errOf = (r: DispatchResult): string => String(r.error ?? r.result?.error ?? '');

  /** _declare(sp, rules): SELECT_SHOOTER + one assignment per weapon (m1 bolter, m2 plasma). */
  async function declare(rig: Rig, check: Check): Promise<Dict[]> {
    const rSel = rig.run({ type: 'SELECT_SHOOTER', actor_unit_id: 'U_GUN', player: 1, payload: { shooting_type: 'normal' } });
    await check('SELECT_SHOOTER succeeds', () => assert.equal(rSel.success, true, `SELECT_SHOOTER succeeds (${errOf(rSel)})`));
    const declared = [
      { weapon_id: BOLTER, target_unit_id: 'U_FOE', model_ids: ['m1'] },
      { weapon_id: PLASMA, target_unit_id: 'U_FOE', model_ids: ['m2'] },
    ];
    for (const a of declared) {
      const rAs = rig.run({ type: 'ASSIGN_TARGET', actor_unit_id: 'U_GUN', player: 1, payload: dup(a) });
      await check(`ASSIGN_TARGET ${a.weapon_id} succeeds`, () => assert.equal(rAs.success, true, `ASSIGN_TARGET ${a.weapon_id} succeeds (${errOf(rAs)})`));
    }
    return declared;
  }

  function sameDeclaration(got: Dict[], want: Dict[]): boolean {
    if (got.length !== want.length) return false;
    for (let i = 0; i < want.length; i++) {
      if (String(got[i].weapon_id ?? '') !== want[i].weapon_id || String(got[i].target_unit_id ?? '') !== want[i].target_unit_id) return false;
      if (!sameJson(arr(got[i].model_ids), want[i].model_ids)) return false;
    }
    return true;
  }

  /** _decline_reactive(sp): the defender's reactive window (if any) declined. */
  async function declineReactive(rig: Rig, check: Check): Promise<void> {
    if (rig.L().awaiting_reactive_stratagem === true) {
      const r = rig.run({ type: 'DECLINE_REACTIVE_STRATAGEM', player: 2 });
      await check('defender declines the reactive window', () => assert.equal(r.success, true, `defender declines the reactive window (${errOf(r)})`));
    }
  }

  const blockReason = (rig: Rig): string => I.weaponOrderCancelBlockReason(shootingFor(rig.ctx, rig.state, null));
  const validateCancel = (rig: Rig) => rig.ctx.registry.get(Phase.SHOOTING)!.validate(rig.ctx, rig.state, { type: 'CANCEL_WEAPON_ORDER', player: 1 });

  test('StratagemManager.usage_count reads the per-player history', async (t) => {
    const check = checker(t);
    const state: Dict = { stratagem_manager: { usage_history: { '1': [], '2': [{ stratagem_id: 'x' }, { stratagem_id: 'y' }] } } };
    await check('usage_count reads each player\'s history (0 / 2)', () => assert.ok(usageCount(state, 1) === 0 && usageCount(state, 2) === 2, `usage_count reads each player's history (0 / 2): ${usageCount(state, 1)} / ${usageCount(state, 2)}`));
  });

  test('CONFIRM -> weapon-order step -> CANCEL_WEAPON_ORDER -> re-confirm -> Start Sequence', async (t) => {
    const check = checker(t);
    const rig = setup(0);
    const early = validateCancel(rig);
    await check('no shooter yet: CANCEL_WEAPON_ORDER rejected', () => assert.equal(early.valid, false, `no shooter yet: CANCEL_WEAPON_ORDER rejected (${JSON.stringify(early)})`));
    const declared = await declare(rig, check);
    const beforeConfirm = rig.run({ type: 'CANCEL_WEAPON_ORDER', player: 1 });
    await check('targets not confirmed yet: CANCEL_WEAPON_ORDER rejected', () => assert.ok(!beforeConfirm.success && errOf(beforeConfirm).toLowerCase().includes('no weapon order'), `targets not confirmed yet: CANCEL_WEAPON_ORDER rejected (${errOf(beforeConfirm)})`));

    const rCf = rig.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_GUN', player: 1 });
    await check('CONFIRM_TARGETS succeeds', () => assert.equal(rCf.success, true, `CONFIRM_TARGETS succeeds (${errOf(rCf)})`));
    await declineReactive(rig, check);
    await check('two weapon types: the phase waits in the weapon-order step', () => assert.equal(String(rig.L().resolution_state?.phase ?? ''), 'awaiting_weapon_order', `two weapon types: the phase waits in the weapon-order step (${JSON.stringify(rig.L().resolution_state)})`));
    await check('confirmed list holds both weapons, pending is empty', () => assert.ok(arr(rig.L().confirmed_assignments).length === 2 && arr(rig.L().pending_assignments).length === 0, 'confirmed list holds both weapons, pending is empty'));
    await check('the step can still go back (no block reason)', () => assert.equal(blockReason(rig), '', 'the step can still go back (no block reason)'));

    const shotBefore = dup(arr(rig.L().units_that_shot));
    const unitsBefore = dup(rig.state.units);
    const rCancel = rig.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_GUN', player: 1 });
    await check('CANCEL_WEAPON_ORDER succeeds in the step', () => assert.equal(rCancel.success, true, `CANCEL_WEAPON_ORDER succeeds in the step (${errOf(rCancel)})`));
    await check('result flags weapon_order_cancelled', () => assert.equal(rCancel.result?.weapon_order_cancelled, true, 'result flags weapon_order_cancelled'));
    const stateChanges = rCancel.batches.filter((b) => b.source === 'result' || b.source === 'mid_action').flatMap((b) => b.changes);
    await check('no game-state changes (nothing rolled)', () => assert.deepEqual(stateChanges, [], 'no game-state changes (nothing rolled)'));
    await check('the declaration comes back unchanged (weapon, target, bearers, order)', () => assert.ok(sameDeclaration(arr(rig.L().pending_assignments), declared), `the declaration comes back unchanged (weapon, target, bearers, order): ${JSON.stringify(rig.L().pending_assignments)}`));
    await check('confirmed list and resolution_state cleared', () => assert.ok(arr(rig.L().confirmed_assignments).length === 0 && Object.keys(rig.L().resolution_state ?? {}).length === 0, 'confirmed list and resolution_state cleared'));
    await check('the shooter stays selected', () => assert.equal(rig.L().active_shooter_id, 'U_GUN', 'the shooter stays selected'));
    await check('the unit has not shot', () => assert.ok(sameJson(arr(rig.L().units_that_shot), shotBefore) && !arr(rig.L().units_that_shot).includes('U_GUN'), 'the unit has not shot'));
    await check('units untouched (no wounds, no flags from a roll)', () => assert.deepEqual(rig.state.units, unitsBefore, 'units untouched (no wounds, no flags from a roll)'));
    await check('weapon_order_cancelled fired once with the shooter', () => assert.deepEqual(rig.cancelSignals, ['U_GUN'], 'weapon_order_cancelled fired once with the shooter'));

    const again = rig.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_GUN', player: 1 });
    await check('a second CANCEL_WEAPON_ORDER is rejected (no step open)', () => assert.equal(again.success, false, 'a second CANCEL_WEAPON_ORDER is rejected (no step open)'));

    const rCf2 = rig.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_GUN', player: 1 });
    await check('re-confirming the handed-back declaration succeeds', () => assert.equal(rCf2.success, true, `re-confirming the handed-back declaration succeeds (${errOf(rCf2)})`));
    await declineReactive(rig, check);
    await check('... and opens the weapon-order step again', () => assert.ok(String(rig.L().resolution_state?.phase ?? '') === 'awaiting_weapon_order' && arr(rig.L().confirmed_assignments).length === 2, '... and opens the weapon-order step again'));
    const rSeq = rig.run({ type: 'RESOLVE_WEAPON_SEQUENCE', actor_unit_id: 'U_GUN', player: 1, payload: { weapon_order: dup(rig.L().confirmed_assignments), fast_roll: false } });
    await check('Start Sequence (RESOLVE_WEAPON_SEQUENCE) still resolves after a cancel', () => assert.equal(rSeq.success, true, `Start Sequence (RESOLVE_WEAPON_SEQUENCE) still resolves after a cancel (${errOf(rSeq)})`));
    await check('... into the staged sequence (the step is over)', () => assert.ok(
      String(rig.L().resolution_state?.phase ?? '') !== 'awaiting_weapon_order' && String(rig.L().resolution_state?.mode ?? '') === 'sequential_staged',
      `... into the staged sequence (the step is over): mode=${String(rig.L().resolution_state?.mode ?? '?')}`,
    ));
    const late = validateCancel(rig);
    await check('once dice are rolling CANCEL_WEAPON_ORDER is rejected', () => assert.equal(late.valid, false, 'once dice are rolling CANCEL_WEAPON_ORDER is rejected'));
  });

  test('a stratagem used against the declared targets locks them in', async (t) => {
    const check = checker(t);
    const rig = setup(3, true);
    await declare(rig, check);
    const cpBefore = Number(rig.state.players['2'].cp);
    const rCf = rig.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_GUN', player: 1 });
    await check('CONFIRM_TARGETS succeeds (defender has CP)', () => assert.equal(rCf.success, true, `CONFIRM_TARGETS succeeds (defender has CP) (${errOf(rCf)})`));
    await check('targeting the SMOKE unit pauses on the defender\'s reactive window', () => assert.equal(rig.L().awaiting_reactive_stratagem, true, 'targeting the SMOKE unit pauses on the defender\'s reactive window'));
    let offer: Dict = {};
    for (const entry of arr(rCf.result?.available_stratagems)) {
      const us = arr(entry.eligible_units);
      if (us.length > 0) {
        offer = { stratagem_id: String(entry.stratagem?.id ?? ''), target_unit_id: String(us[0]) };
        break;
      }
    }
    await check('a reactive stratagem is offered to the defender', () => assert.ok(Object.keys(offer).length > 0, `a reactive stratagem is offered to the defender (${JSON.stringify(rCf.result?.available_stratagems ?? [])})`));
    const rUse = rig.run({ type: 'USE_REACTIVE_STRATAGEM', player: 2, stratagem_id: offer.stratagem_id, target_unit_id: offer.target_unit_id });
    await check(`the defender uses ${offer.stratagem_id} on ${offer.target_unit_id} (CP spent)`, () => assert.ok(rUse.success && Number(rig.state.players['2'].cp) < cpBefore, `the defender uses ${offer.stratagem_id} on ${offer.target_unit_id} (CP spent): ${errOf(rUse)} cp ${cpBefore} -> ${rig.state.players['2'].cp}`));
    if (rig.L().awaiting_reactive_stratagem === true) await declineReactive(rig, check);
    await check('the phase waits in the weapon-order step', () => assert.equal(String(rig.L().resolution_state?.phase ?? ''), 'awaiting_weapon_order', 'the phase waits in the weapon-order step'));
    const reason = blockReason(rig);
    await check('the step is locked in, naming the opponent\'s stratagem', () => assert.ok(reason.includes('opponent') && reason.includes('stratagem'), `the step is locked in, naming the opponent's stratagem: ${reason}`));
    const rCancel = rig.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_GUN', player: 1 });
    await check('CANCEL_WEAPON_ORDER is rejected with that reason', () => assert.ok(!rCancel.success && errOf(rCancel).includes(reason), `CANCEL_WEAPON_ORDER is rejected with that reason (${errOf(rCancel)})`));
    await check('the confirmed targets stand', () => assert.ok(arr(rig.L().confirmed_assignments).length === 2 && arr(rig.L().pending_assignments).length === 0, 'the confirmed targets stand'));
  });

  test('a die rolled at confirm (Unpredictable Genius) locks the targets in', async (t) => {
    const check = checker(t);
    const rig = setup(0);
    await declare(rig, check);
    rig.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_GUN', player: 1 });
    await declineReactive(rig, check);
    await check('step open and cancellable before the roll', () => assert.equal(blockReason(rig), '', 'step open and cancellable before the roll'));
    // The CONFIRM_TARGETS hook sets this when OrkDetachments11e.ug_on_targets_confirmed reports applied.
    // Replace the section by key (stored state may be an owned, frozen value: W40K_OWNED_FREEZE=1).
    rig.state.phase_state.shooting = { ...rig.state.phase_state.shooting, _wo_lock_reason: 'Unpredictable Genius has already been rolled against these targets' };
    const rCancel = rig.run({ type: 'CANCEL_WEAPON_ORDER', actor_unit_id: 'U_GUN', player: 1 });
    await check('CANCEL_WEAPON_ORDER is rejected once a die was rolled for the targets', () => assert.ok(!rCancel.success && errOf(rCancel).includes('Unpredictable Genius'), `CANCEL_WEAPON_ORDER is rejected once a die was rolled for the targets (${errOf(rCancel)})`));
    // A fresh confirm (new declaration) clears the previous lock.
    rig.state.phase_state.shooting = { ...rig.state.phase_state.shooting, resolution_state: {}, confirmed_assignments: [] };
    await declare(rig, check);
    rig.run({ type: 'CONFIRM_TARGETS', actor_unit_id: 'U_GUN', player: 1 });
    await declineReactive(rig, check);
    await check('a new declaration starts unlocked', () => assert.equal(blockReason(rig), '', 'a new declaration starts unlocked'));
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_split_fire_per_model.gd
// ═══════════════════════════════════════════════════════════════════════

describe('test_split_fire_per_model.gd', () => {
  /** _make_board(): slugga (12") bearers m1..m4 in a row, NEAR row 5" above, FAR model to the right. */
  function makeBoard(): Dict {
    const OX = 1000.0;
    const OY = 1000.0;
    const shooters: Dict[] = [];
    for (let i = 0; i < 4; i++) shooters.push({ id: `m${i + 1}`, position: { x: OX + i * 200, y: OY }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 });
    const near: Dict[] = [];
    for (let i = 0; i < 4; i++) near.push({ id: `mn${i}`, position: { x: OX + i * 200, y: OY - 200.0 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 4 } });
    const far = [{ id: 'mf0', position: { x: OX + 1000.0, y: OY }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1, stats: { toughness: 4, save: 4 } }];
    return {
      units: {
        U_BOYZ_A: { id: 'U_BOYZ_A', owner: 1, status: 2, meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, flags: {}, models: shooters },
        U_TARGET_NEAR: { id: 'U_TARGET_NEAR', owner: 2, status: 2, meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, flags: {}, models: near },
        U_TARGET_FAR: { id: 'U_TARGET_FAR', owner: 2, status: 2, meta: { keywords: ['INFANTRY'], stats: { toughness: 4, save: 4, wounds: 1 } }, flags: {}, models: far },
      },
      meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1 },
      players: { '1': { cp: 0 }, '2': { cp: 0 } },
      terrain_features: [],
      phase_state: { shooting: {} },
    };
  }
  const targeting = (b: Dict) => shootingFor(mkCtx(), b, null).targeting;
  /** A fresh (not entered) ShootingPhase over the board with U_BOYZ_A as the active shooter. */
  function newPhase(b: Dict): ShootingPhase {
    const sp = shootingFor(mkCtx(), b, new Tx(b));
    sp.L.active_shooter_id = 'U_BOYZ_A';
    return sp;
  }
  const assignAt = (sp: ShootingPhase, target: string, ids: string[]) => sp.process({ type: 'ASSIGN_TARGET', payload: { weapon_id: 'slugga', target_unit_id: target, model_ids: ids } });

  test('1. eligibility: all 4 bearers in range of NEAR target', async (t) => {
    const check = checker(t);
    const b = makeBoard();
    const r = getEligibleShooterModels('U_BOYZ_A', 'slugga', 'U_TARGET_NEAR', b, targeting(b));
    await check('near: 4 eligible shooters', () => assert.equal(r.eligible.length, 4, `near: 4 eligible shooters: ${JSON.stringify(r)}`));
  });

  test('2. eligibility: FAR target only reachable by some bearers', async (t) => {
    const check = checker(t);
    const b = makeBoard();
    const r = getEligibleShooterModels('U_BOYZ_A', 'slugga', 'U_TARGET_FAR', b, targeting(b));
    await check('far: at least one but fewer than 4 eligible', () => assert.ok(r.eligible.length >= 1 && r.eligible.length < 4, `far: at least one but fewer than 4 eligible: ${JSON.stringify(r)}`));
    await check('far: at least one bearer flagged out_of_range', () => assert.ok(Object.values(r.reasons).some((x) => x === 'out_of_range'), `far: at least one bearer flagged out_of_range: ${JSON.stringify(r.reasons)}`));
  });

  test('3. _filter_eligible_model_ids drops ineligible ids', async (t) => {
    const check = checker(t);
    const b = makeBoard();
    const all = ['m1', 'm2', 'm3', 'm4'];
    const f = filterEligibleModelIds(all, 'U_BOYZ_A', 'slugga', 'U_TARGET_FAR', b, targeting(b));
    await check('filter: kept.size() < 4 (some dropped)', () => assert.ok(f.kept.length < 4, `filter: kept.size() < 4 (some dropped): ${JSON.stringify(f)}`));
    await check('filter: kept ∪ dropped == input', () => assert.equal(f.kept.length + f.dropped.length, all.length, 'filter: kept ∪ dropped == input'));
  });

  test('4. phase: same weapon -> two targets -> two pending assignments', async (t) => {
    const check = checker(t);
    const sp = newPhase(makeBoard());
    assignAt(sp, 'U_TARGET_NEAR', ['m1', 'm2']);
    assignAt(sp, 'U_TARGET_FAR', ['m3', 'm4']);
    await check('phase: 2 pending_assignments after split', () => assert.equal(sp.L.pending_assignments.length, 2, `phase: 2 pending_assignments after split: ${JSON.stringify(sp.L.pending_assignments)}`));
  });

  test('5. phase: assigning overlapping model_ids strips the dup', async (t) => {
    const check = checker(t);
    const sp = newPhase(makeBoard());
    assignAt(sp, 'U_TARGET_NEAR', ['m1', 'm2']);
    assignAt(sp, 'U_TARGET_FAR', ['m2', 'm3']);
    let farAlloc: unknown[] = [];
    for (const a of sp.L.pending_assignments as Dict[]) {
      if (a.target_unit_id === 'U_TARGET_FAR') {
        farAlloc = arr(a.model_ids);
        break;
      }
    }
    await check('phase: FAR allocation excludes already-assigned m2', () => assert.ok(!farAlloc.includes('m2') && farAlloc.includes('m3'), `phase: FAR allocation excludes already-assigned m2: ${JSON.stringify(farAlloc)}`));
  });

  test('6. phase: per-target CLEAR_ASSIGNMENT removes one slice only', async (t) => {
    const check = checker(t);
    const sp = newPhase(makeBoard());
    assignAt(sp, 'U_TARGET_NEAR', ['m1', 'm2']);
    assignAt(sp, 'U_TARGET_FAR', ['m3', 'm4']);
    sp.process({ type: 'CLEAR_ASSIGNMENT', payload: { weapon_id: 'slugga', target_unit_id: 'U_TARGET_FAR' } });
    await check('phase: 1 pending_assignment remaining after per-target clear', () => assert.equal(sp.L.pending_assignments.length, 1, `phase: 1 pending_assignment remaining after per-target clear: ${JSON.stringify(sp.L.pending_assignments)}`));
    await check('phase: remaining assignment is NEAR (the one we kept)', () => assert.equal((sp.L.pending_assignments[0] as Dict).target_unit_id, 'U_TARGET_NEAR', 'phase: remaining assignment is NEAR (the one we kept)'));
  });

  test('7. phase: confirm produces 2 confirmed_assignments', async (t) => {
    const check = checker(t);
    const sp = newPhase(makeBoard());
    assignAt(sp, 'U_TARGET_NEAR', ['m1', 'm2']);
    assignAt(sp, 'U_TARGET_FAR', ['m3', 'm4']);
    sp.process({ type: 'CONFIRM_TARGETS', payload: {} });
    await check('phase: 2 confirmed_assignments after confirm', () => assert.equal(sp.L.confirmed_assignments.length, 2, `phase: 2 confirmed_assignments after confirm (got ${sp.L.confirmed_assignments.length})`));
    await check('phase: pending_assignments cleared on confirm', () => assert.equal(sp.L.pending_assignments.length, 0, 'phase: pending_assignments cleared on confirm'));
  });

  test('8. resolve-time: dead model is dropped before contributing attacks', async (t) => {
    const check = checker(t);
    const b = makeBoard();
    b.units.U_BOYZ_A.models[2].alive = false;
    b.units.U_BOYZ_A.models[3].alive = false;
    const f = filterEligibleModelIds(['m1', 'm2', 'm3', 'm4'], 'U_BOYZ_A', 'slugga', 'U_TARGET_NEAR', b, targeting(b));
    await check('resolve: dead models dropped, only m1/m2 kept', () => assert.ok(f.kept.length === 2 && f.kept.includes('m1') && f.kept.includes('m2'), `resolve: dead models dropped, only m1/m2 kept: ${JSON.stringify(f)}`));
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_attached_char_shoot_gate_11e.gd
// ═══════════════════════════════════════════════════════════════════════

describe('test_attached_char_shoot_gate_11e.gd', () => {
  const model = (id: string, x: number, y: number, wounds = 4): Dict => ({ id, alive: true, wounds, current_wounds: wounds, base_mm: 40, base_type: 'circular', position: { x, y } });

  function fixture(): { ctx: EngineContext; state: Dict } {
    const state: Dict = {
      meta: { phase: Phase.SHOOTING, active_player: 2, battle_round: 1 },
      players: { '1': { cp: 0 }, '2': { cp: 0 } },
      board: { terrain_features: [] },
      terrain_features: [],
      units: {
        U_SHOOTER_SG: {
          id: 'U_SHOOTER_SG', owner: 2, status: 2, flags: {},
          meta: { name: 'Shoota Grots', keywords: ['INFANTRY'], stats: { toughness: 4, save: 5, wounds: 1, move: 6 },
            weapons: [{ name: 'Test shoota', type: 'Ranged', range: '36', attacks: '2', ballistic_skill: '4', strength: '4', ap: '0', damage: '1', keywords: [], special_rules: '' }] },
          models: [model('sg0', 800.0, 1100.0, 1)],
        },
        U_BG_SG: {
          id: 'U_BG_SG', owner: 1, status: 2, flags: {},
          meta: { name: 'Guard Squad', keywords: ['INFANTRY', 'CUSTODIAN GUARD'], stats: { toughness: 6, save: 2, wounds: 4, move: 6 } },
          models: [model('b0', 800.0, 300.0), model('b1', 840.0, 300.0)],
        },
        U_CHAR_SG: {
          id: 'U_CHAR_SG', owner: 1, status: 2, flags: {}, attached_to: null,
          meta: { name: 'Blade Champion T', keywords: ['CHARACTER', 'INFANTRY'], leader_data: { can_lead: ['CUSTODIAN GUARD'] }, stats: { toughness: 6, save: 2, wounds: 6, move: 6 } },
          models: [model('c0', 880.0, 300.0, 6)],
        },
        U_LONER_SG: {
          id: 'U_LONER_SG', owner: 1, status: 2, flags: {}, attached_to: null,
          meta: { name: 'Standalone Champion T', keywords: ['CHARACTER', 'INFANTRY'], stats: { toughness: 6, save: 2, wounds: 6, move: 6 } },
          models: [model('l0', 700.0, 300.0, 6)],
        },
      },
    };
    const ctx = mkCtx();
    // cam.attach_character("U_CHAR_SG", "U_BG_SG")
    const att = attachCharacter({ ctx, state }, 'U_CHAR_SG', 'U_BG_SG');
    applyChanges(state, att.diffs);
    return { ctx, state };
  }

  const shootAt = (target: string): Dict => ({
    type: 'SHOOT', actor_unit_id: 'U_SHOOTER_SG',
    payload: { assignments: [{ weapon_id: 'test_shoota_ranged', target_unit_id: target, model_ids: ['sg0'] }] },
  });

  test('fixture: character attached to bodyguard', async (t) => {
    const check = checker(t);
    const { state } = fixture();
    await check('fixture: character attached to bodyguard', () => assert.equal(state.units.U_CHAR_SG.attached_to, 'U_BG_SG', 'fixture: character attached to bodyguard'));
  });

  test('validate_shoot gate (19.02)', async (t) => {
    const check = checker(t);
    const { ctx, state } = fixture();
    const deps = shootingFor(ctx, state, null).targeting;
    const v1 = validateShoot(shootAt('U_CHAR_SG'), state, deps);
    await check('SHOOT at attached character is rejected', () => assert.equal(v1.valid, false, `SHOOT at attached character is rejected: ${JSON.stringify(v1)}`));
    await check('rejection names the attached-character rule', () => assert.ok(arr(v1.errors).some((e) => String(e).includes('attached character')), `rejection names the attached-character rule: ${JSON.stringify(v1.errors)}`));
    const v2 = validateShoot(shootAt('U_BG_SG'), state, deps);
    await check('SHOOT at the bodyguard unit is still valid', () => assert.equal(v2.valid, true, `SHOOT at the bodyguard unit is still valid: ${JSON.stringify(v2)}`));
    const v3 = validateShoot(shootAt('U_LONER_SG'), state, deps);
    await check('SHOOT at an unattached character is still valid', () => assert.equal(v3.valid, true, `SHOOT at an unattached character is still valid: ${JSON.stringify(v3)}`));
  });

  test('eligibility mirrors the gate', async (t) => {
    const check = checker(t);
    const { ctx, state } = fixture();
    const elig = getEligibleTargets('U_SHOOTER_SG', state, shootingFor(ctx, state, null).targeting);
    const keys = Object.keys(elig);
    await check('get_eligible_targets omits the attached character', () => assert.ok(!keys.includes('U_CHAR_SG') && keys.includes('U_BG_SG') && keys.includes('U_LONER_SG'), `get_eligible_targets omits the attached character: ${JSON.stringify(keys)}`));
  });
});

// ═══════════════════════════════════════════════════════════════════════
// 40k/tests/test_save_broadcast_reliability.gd
// ═══════════════════════════════════════════════════════════════════════

describe('test_save_broadcast_reliability.gd', () => {
  function bareSp(): ShootingPhase {
    const s: Dict = { meta: { phase: Phase.SHOOTING, active_player: 1, battle_round: 1 }, units: {}, players: {}, phase_state: { shooting: {} } };
    return shootingFor(mkCtx(), s, new Tx(s));
  }

  test('1. _stamp_save_broadcast_id stamps once, idempotent on retry; generator ids distinct', async (t) => {
    const check = checker(t);
    const entries: Dict[] = [
      { target_unit_id: 'U_A', weapon_name: 'Bolter' },
      { target_unit_id: 'U_A', weapon_name: 'Bolter' },
    ];
    const firstId = 'sbid-test-1';
    I.stampSaveBroadcastId(entries, firstId);
    await check('First entry stamped with broadcast id', () => assert.equal(entries[0].save_broadcast_id, firstId, 'First entry stamped with broadcast id'));
    await check('Second entry stamped with the same broadcast id', () => assert.equal(entries[1].save_broadcast_id, firstId, 'Second entry stamped with the same broadcast id'));
    I.stampSaveBroadcastId(entries, 'sbid-test-2');
    await check("Re-stamp does NOT overwrite first entry's id", () => assert.equal(entries[0].save_broadcast_id, firstId, "Re-stamp does NOT overwrite first entry's id"));
    await check("Re-stamp does NOT overwrite second entry's id", () => assert.equal(entries[1].save_broadcast_id, firstId, "Re-stamp does NOT overwrite second entry's id"));
    const sp = bareSp();
    const idA = I.generateSaveBroadcastId(sp);
    const idB = I.generateSaveBroadcastId(sp);
    await check('Generator returns non-empty ids', () => assert.ok(idA !== '' && idB !== '', `Generator returns non-empty ids: '${idA}' and '${idB}'`));
    await check('Generator returns distinct ids on consecutive calls', () => assert.notEqual(idA, idB, 'Generator returns distinct ids on consecutive calls'));
  });

  // Sections 2/3 (source pins "both saves_required emit sites stamp first") as behaviour.

  function board(): Dict {
    const sm: Dict[] = [];
    for (let i = 0; i < 3; i++) sm.push({ id: `ms${i}`, position: { x: 0, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 2, current_wounds: 2 });
    const tm: Dict[] = [];
    for (let i = 0; i < 8; i++) tm.push({ id: `mt${i}`, position: { x: 40, y: i * 35 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 1, current_wounds: 1 });
    return {
      meta: { active_player: 1, turn_number: 1, phase: Phase.SHOOTING, battle_round: 1 },
      players: { '1': { cp: 5 }, '2': { cp: 5 } },
      units: {
        U_S: { id: 'U_S', owner: 1, status: 2, meta: { name: 'Shooters', keywords: ['INFANTRY'], stats: { toughness: 4, save: 3 } }, models: sm, flags: {} },
        U_T: { id: 'U_T', owner: 2, status: 2, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: 1, save: 6 } }, models: tm, flags: {} },
      },
      phase_state: { shooting: {} },
    };
  }
  const assign = (): Dict => ({ weapon_id: 'bolt_rifle', target_unit_id: 'U_T', model_ids: ['ms0', 'ms1', 'ms2'], attacks_override: 40 });
  const stampedIds = (r: Dict): string[] => arr(r.save_data_list).map((sd: Dict) => String(sd.save_broadcast_id ?? ''));

  test('_process_resolve_shooting: the saves_required save_data_list carries a save_broadcast_id', async (t) => {
    const check = checker(t);
    let ok = false;
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      const b = board();
      const sp = shootingFor(mkCtx(), b, new Tx(b));
      sp.L.active_shooter_id = 'U_S';
      sp.L.confirmed_assignments = [assign()];
      sp.L.resolution_state = { current_assignment: 0, phase: 'ready', mode: '' };
      const r = I.processResolveShooting(sp, {});
      if (arr(r.save_data_list).length === 0) continue;
      ok = true;
      const ids = stampedIds(r);
      await check('every save_data entry stamped', () => assert.ok(ids.every((id) => id !== ''), `every save_data entry stamped: ${JSON.stringify(ids)}`));
      await check('the pending batch (what a retry resends) carries the same id', () => assert.ok(arr(sp.L.pending_save_data).every((sd: Dict) => String(sd.save_broadcast_id ?? '') === ids[0]), 'the pending batch (what a retry resends) carries the same id'));
      const signals = sp.tx.events.filter((e: Dict) => e.type === 'phase_signal' && e.name === 'saves_required') as Dict[];
      await check('saves_required emitted once', () => assert.equal(signals.length, 1, 'saves_required emitted once'));
      await check('the emitted list is stamped (stamp before emit)', () => assert.ok(arr(signals[0].data.save_data_list).every((sd: Dict) => sd.save_broadcast_id === ids[0]), 'the emitted list is stamped (stamp before emit)'));
    }
    await check('reached a saves result within 3 attempts', () => assert.ok(ok, 'reached a saves result within 3 attempts'));
  });

  test('_resolve_next_weapon (sequential + staged): each broadcast stamped, a new id per broadcast', async (t) => {
    const check = checker(t);
    let ok = false;
    for (let attempt = 0; attempt < 4 && !ok; attempt++) {
      const b = board();
      const sp = shootingFor(mkCtx(), b, new Tx(b));
      sp.L.active_shooter_id = 'U_S';
      sp.L.confirmed_assignments = [assign(), assign()];
      sp.L.resolution_state = { mode: 'sequential', weapon_order: [assign(), assign()], current_index: 0, completed_weapons: [], awaiting_saves: false };
      const r1 = I.resolveNextWeapon(sp);
      if (arr(r1.save_data_list).length === 0) continue;
      const ids1 = stampedIds(r1);
      await check('sequential weapon 1: every save_data entry stamped', () => assert.ok(ids1.every((id) => id !== ''), `sequential weapon 1: every save_data entry stamped: ${JSON.stringify(ids1)}`));
      const ap = sp.process({ type: 'APPLY_SAVES', payload: { save_results_list: [{ is_allocation_11e: true, diffs: [], casualties: 0, saves_passed: 1, saves_failed: 0, order_used: [] }] } });
      await check('APPLY_SAVES succeeds', () => assert.equal(ap.success, true, 'APPLY_SAVES succeeds'));
      const r2 = sp.process({ type: 'CONTINUE_SEQUENCE' });
      if (arr(r2.save_data_list).length === 0) continue;
      ok = true;
      const ids2 = stampedIds(r2);
      await check('sequential weapon 2: every save_data entry stamped', () => assert.ok(ids2.every((id) => id !== ''), 'sequential weapon 2: every save_data entry stamped'));
      await check('a new broadcast gets a new id (the defender dedupes per broadcast)', () => assert.notEqual(ids2[0], ids1[0], 'a new broadcast gets a new id (the defender dedupes per broadcast)'));
    }
    await check('reached two saves broadcasts within 4 attempts', () => assert.ok(ok, 'reached two saves broadcasts within 4 attempts'));

    let staged = false;
    for (let attempt = 0; attempt < 4 && !staged; attempt++) {
      const b = board();
      const sp = shootingFor(mkCtx(), b, new Tx(b));
      sp.L.active_shooter_id = 'U_S';
      sp.L.resolution_state = { mode: 'sequential_staged', weapon_order: [assign()], current_index: 0, completed_weapons: [], awaiting_saves: false, stage: '' };
      if (I.resolveNextWeapon(sp).staged_pause !== 'hits') continue;
      if (sp.process({ type: 'CONTINUE_TO_WOUNDS' }).staged_pause !== 'wounds') continue;
      const r3 = sp.process({ type: 'CONTINUE_TO_SAVES' });
      if (arr(r3.save_data_list).length === 0) continue;
      staged = true;
      await check('staged CONTINUE_TO_SAVES: every save_data entry stamped', () => assert.ok(stampedIds(r3).every((id) => id !== ''), 'staged CONTINUE_TO_SAVES: every save_data entry stamped'));
    }
    await check('reached a staged saves broadcast within 4 attempts', () => assert.ok(staged, 'reached a staged saves broadcast within 4 attempts'));
  });

  test('the AI atomic SHOOT\'s human-defender saves: each batch broadcast stamped with its own id', async (t) => {
    const check = checker(t);
    const b = board();
    const sp = shootingFor(mkCtx(), b, new Tx(b));
    sp.L.active_shooter_id = 'U_S';
    const sdl = [
      { target_unit_id: 'U_T', target_unit_name: 'Targets', weapon_name: 'Bolt Rifle', wounds_to_save: 1 },
      { target_unit_id: 'U_T', target_unit_name: 'Targets', weapon_name: 'Bolt Rifle', wounds_to_save: 1 },
    ];
    const r1 = I.beginAiInteractiveSaves(sp, 'U_S', -1, { save_data_list: sdl }, []);
    const id1 = stampedIds(r1);
    await check('_begin_ai_interactive_saves: the first batch is stamped', () => assert.ok(id1.length === 1 && id1[0] !== '', JSON.stringify(id1)));
    const r2 = sp.process({ type: 'APPLY_SAVES', payload: { save_results_list: [{ is_allocation_11e: true, diffs: [], casualties: 0, saves_passed: 1, saves_failed: 0, order_used: [] }] } });
    const id2 = stampedIds(r2);
    await check('_process_apply_saves_ai_atomic: the next batch is stamped', () => assert.ok(r2.success === true && id2.length === 1 && id2[0] !== '', JSON.stringify(r2.save_data_list)));
    await check('... with a new id', () => assert.notEqual(id2[0], id1[0]));
  });
});

// The Command phase (checklist 2.11, src/phases/command).
//
//   * EXIT ORACLE: every COMMAND segment of the 4 codex-free games, replayed
//     from Godot's own state at its entry, is exact up to its exit into the
//     unported MOVEMENT (both hashes + RNG counter at every hash point, no wrong
//     exit write). Both mission halves are Y1's real ports (src/missions/secondary,
//     src/missions/primary, wired as the default CommandMissions port); only the
//     AI's when-drawn answers (Phase 4) come from the recording
//     (test/support/recorded-missions.ts `responder`).
//   * With no ctx.services at all, the segments that need no AI answer are exact.
//   * Engine-mode full replay goes past COMMAND into MOVEMENT.
//   * Ports of the Godot tests of the 2.11 row: test_command_phase_start_once,
//     test_cp_grant_382, test_iss065_at_half_battleshock, unit/test_battle_shock
//     (its CommandPhase parts), test_secondary_swap_draw_11e (through the phase).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createContext } from '../src/engine/context.ts';
import { godotDefectsWithout } from '../src/engine/defects.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { engineRegistry, formatReport, formatSegment, fromBundle, replay, replaySegments } from '../src/replay/index.ts';
import { readReplayFile } from '../src/replay/cli.ts';
import { applyTokenLoadoutStamping } from '../src/replay/godot-ui-effects.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { commandAvailableActions, commandMissionsOf, commandPhase, commandQueries, getBattleShockQueue } from '../src/phases/command/index.ts';
import { Tx } from '../src/core/tx.ts';
import { applyInsaneBravery } from '../src/phases/command/battle-shock.ts';
import type { CommandMissionsPort } from '../src/phases/command/index.ts';
import { getActiveMissions, getDeckSize, secondaryStateDefaults } from '../src/missions/secondary/index.ts';
import { missionStateDefaults } from '../src/missions/state.ts';
import { recordedMissions } from './support/recorded-missions.ts';

type Obj = { [key: string]: any };

const DIR = new URL('./fixtures/replay/', import.meta.url);
const CF = readdirSync(fileURLToPath(DIR)).filter((f) => /^cf_.*\.json\.gz$/.test(f)).sort();
const load = (f: string) => fromBundle(readReplayFile(fileURLToPath(new URL(f, DIR))) as Obj, f);
const UI = { beforeAction: (s: Obj) => void applyTokenLoadoutStamping(s) };

// ── the exit oracle ──────────────────────────────────────────────────────

for (const file of CF) {
  test(`every COMMAND segment is exact, through its exit into MOVEMENT, in ${file}`, () => {
    const source = load(file);
    const rm = recordedMissions(source);
    const reps = replaySegments(source, Phase.COMMAND, rm.options(UI));
    assert.equal(reps.length, 10, 'five rounds, two player turns each');
    for (const r of reps) {
      // MOVEMENT (2.12) is registered: the exit transition itself is now checked against Godot's hashes.
      assert.equal(r.status, 'exact', formatSegment(r));
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      assert.equal(r.exitPhase, Phase.MOVEMENT);
      assert.equal(r.phaseChangesMatched, 2, 'the COMMAND entry and the exit into MOVEMENT');
    }
    // Only the AI's when-drawn answers came from the recording: every 2.10 call (deck, draws, 11e primary) ran the real port.
    assert.deepEqual(rm.calls.filter((c) => !c.startsWith('respond:')), []);
  });
}

test('with no stand-in at all, every COMMAND segment that needs no AI when-drawn answer is exact (real 2.10 primary + secondary)', () => {
  for (const file of CF) {
    const source = load(file);
    const reps = replaySegments(source, Phase.COMMAND, UI);
    assert.equal(reps.length, 10);
    for (const r of reps) {
      if (r.status === 'exact') continue;
      // the only thing the engine still lacks here is the Phase 4 AI answer to a when-drawn card
      assert.equal(r.stop?.reason, 'unported_rule', formatSegment(r));
      assert.match(r.stop!.detail, /4 AI \(session AI4\)\): AIPlayer\._on_secondary_requires_interaction/, formatSegment(r));
    }
    assert.ok(reps.filter((r) => r.status === 'exact').length >= 4, `${file}: ${reps.map(formatSegment).join('\n')}`);
  }
});

test('an AI seat that must answer a when-drawn card stops at the Phase 4 responder', () => {
  // cf_g01 COMMAND#2: P1 replaces a card and draws Beacon (drawer_selects_unit; both seats AI).
  const source = load(CF[0]);
  const rm = recordedMissions(source);
  const opts = rm.options(UI);
  const ctxFor = opts.ctxFor!;
  const reps = replaySegments(source, Phase.COMMAND, {
    ...opts,
    ctxFor: (src, entry) => {
      const ctx = ctxFor(src, entry);
      return { ...ctx, services: { ...ctx.services, SecondaryInteractionResponder: undefined } };
    },
  });
  const stopped = reps.filter((r) => r.status !== 'exact' && r.status !== 'exact_to_exit');
  assert.ok(stopped.length >= 1);
  for (const r of stopped) {
    assert.equal(r.stop?.reason, 'unported_rule', formatSegment(r));
    assert.match(r.stop!.detail, /4 AI \(session AI4\)\): AIPlayer\._on_secondary_requires_interaction/);
  }
});

test('engine-mode full replay goes past every phase: all four codex-free games complete', () => {
  for (const file of CF) {
    const source = load(file);
    const rm = recordedMissions(source);
    const r = replay(source, rm.replayOptions(UI));
    // With SHOOTING (2.13), CHARGE (2.14), FIGHT (2.15) and SCORING ported, every phase of every
    // round has a handler: FORMATIONS..SCOUT, then five battle rounds of COMMAND (unrecorded
    // END_COMMAND), MOVEMENT (unrecorded END_MOVEMENT), SHOOTING, CHARGE (unrecorded END_CHARGE),
    // FIGHT and SCORING, every action and phase change hash-exact (both hashes) to the game end.
    // cf_g08 (Orks P1 vs Custodes P2) used to stop at P1's END_SCORING of round 3 (action 608):
    // mission_manager.kills_per_round._3_counted held the same 7 units in another order, because
    // MissionManager.count_destroyed_units_this_round walks GameState.state.units in the save's
    // insertion order and the bundle's state had sorted keys. C1 1f44982f7 (the replay's initial
    // units in Godot's insertion order) closes it: 845/845, 64 phase changes, like the other three.
    assert.equal(r.status, 'complete', formatReport(r));
    assert.equal(r.actionsReplayed, r.totalActions, formatReport(r));
    assert.equal(r.phaseChangesMatched, 64, formatReport(r));
  }
});

// ── unit-level set-up ─────────────────────────────────────────────────────

/** These unit tests do not exercise MissionManager's 11e primary half (its own tests: test/primary-*.test.ts). */
const PRIMARY_NOOP: Partial<CommandMissionsPort> = {
  on_turn_start_11e: () => {},
  score_primary_objectives: () => {},
  get_pending_condemn_choice_11e: () => ({}),
  get_pending_relic_setup_11e: () => ({}),
};

function ctxWith(parts: Partial<Parameters<typeof createContext>[0]> = {}): EngineContext {
  return createContext({ registry: engineRegistry(), data: nodeEngineData(), seeds: new SeedSource({ testModeSeed: 7 }), services: { CommandMissions: PRIMARY_NOOP }, ...parts });
}

function model(id: string, alive: boolean, wounds = 1, current = wounds): Obj {
  return { id, alive, wounds, current_wounds: alive ? current : 0, base_mm: 32, base_type: 'circular', position: { x: 400, y: 400 } };
}

function unit(id: string, owner: number, total: number, alive: number, extra: Obj = {}): Obj {
  const models = Array.from({ length: total }, (_, i) => model(`${id}_m${i}`, i < alive));
  return { id, owner, status: UnitStatus.DEPLOYED, flags: {}, meta: { name: id, keywords: ['INFANTRY'], abilities: [], stats: { leadership: 7 } }, models, ...extra };
}

function commandState(units: Obj, opts: { round?: number; active?: number; ftp?: number; cp?: [number, number] } = {}): Obj {
  return {
    meta: { phase: Phase.COMMAND, battle_round: opts.round ?? 2, active_player: opts.active ?? 1, first_turn_player: opts.ftp ?? 1, game_config: {} },
    board: { objectives: [{ id: 'obj_center', position: { x: 880, y: 1200 }, zone: 'no_mans_land' }], terrain_features: [], deployment_zones: [] },
    units,
    players: {
      '1': { cp: opts.cp?.[0] ?? 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
      '2': { cp: opts.cp?.[1] ?? 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
    },
    factions: {},
    mission_manager: missionStateDefaults(),
    secondary_missions: secondaryStateDefaults(),
    stratagem_manager: { usage_history: { '1': [], '2': [] }, active_effects: [], player_faction_stratagems: { '1': [], '2': [] } },
    phase_log: [],
    history: [],
  };
}

const cp = (s: Obj, p: number): number => Number(s.players[String(p)].cp);
const hand = (s: Obj, p: number): number => getActiveMissions(s, p).length;
const enter = (ctx: EngineContext, s: Obj) => startPhase(ctx, s);
const act = (ctx: EngineContext, s: Obj, a: Obj) => dispatch(ctx, s, { player: Number(s.meta.active_player), ...a } as never);

// ── test_command_phase_start_once.gd ──────────────────────────────────────

test('test_command_phase_start_once: the start-of-Command steps run once per player turn', () => {
  const ctx = ctxWith();
  const s = commandState({}, { round: 2, active: 1, ftp: 1, cp: [3, 3] });
  enter(ctx, s);
  assert.deepEqual([cp(s, 1), cp(s, 2)], [4, 4], 'CP +1 for both players (3 -> 4)');
  const handAfterFirst = hand(s, 1);
  assert.equal(handAfterFirst, 2, '11e: P1 draws 2 secondaries');
  assert.equal(s.meta.command_start_resolved, 'R2P1', 'marker R2P1 recorded in meta');

  // re-entering the same turn's Command phase applies nothing again
  enter(ctx, s);
  assert.deepEqual([cp(s, 1), cp(s, 2)], [4, 4], 'CP unchanged on re-entry');
  assert.equal(hand(s, 1), handAfterFirst, 'no second draw on re-entry');

  // a save restored mid-Command phase (the marker is saved with the game)
  const restored = structuredClone(s);
  enter(ctx, restored);
  assert.deepEqual([cp(restored, 1), cp(restored, 2)], [4, 4], 'restored Command phase: CP unchanged');
  assert.equal(hand(restored, 1), handAfterFirst, 'restored Command phase: no extra cards');

  // an unmarked Command-phase save runs the start steps once, then never again that turn
  const unmarked = structuredClone(s);
  delete unmarked.meta.command_start_resolved;
  const handBefore = hand(unmarked, 1);
  enter(ctx, unmarked);
  assert.deepEqual([cp(unmarked, 1), cp(unmarked, 2)], [5, 5], 'unmarked save: CP +1 for both (4 -> 5)');
  assert.equal(hand(unmarked, 1), handBefore + 2, 'unmarked save: P1 draws 2');
  assert.equal(unmarked.meta.command_start_resolved, 'R2P1');
  enter(ctx, unmarked);
  assert.deepEqual([cp(unmarked, 1), cp(unmarked, 2)], [5, 5], 'unmarked save, re-entered: CP unchanged');
  assert.equal(hand(unmarked, 1), handBefore + 2, 'unmarked save, re-entered: no extra cards');

  // the next player's turn still runs its own steps
  unmarked.meta.active_player = 2;
  enter(ctx, unmarked);
  assert.deepEqual([cp(unmarked, 1), cp(unmarked, 2)], [6, 6], "P2's Command phase: CP +1 for both (5 -> 6)");
  assert.equal(hand(unmarked, 2), 2, 'P2 draws 2 secondaries');
  assert.equal(unmarked.meta.command_start_resolved, 'R2P2');
});

// ── test_cp_grant_382.gd ──────────────────────────────────────────────────

test('test_cp_grant_382: both players gain 1 CP at the start of every Command phase', () => {
  const ctx = ctxWith();
  const s = commandState({}, { round: 1, active: 2, ftp: 1, cp: [5, 7] });
  const r = enter(ctx, s);
  assert.deepEqual([cp(s, 1), cp(s, 2)], [6, 8], 'P1 5 -> 6, P2 7 -> 8');
  const cpDiffs = r.changes.filter((c) => /^players\.[12]\.cp$/.test(String(c.path)));
  assert.deepEqual(cpDiffs.map((c) => [c.path, (c as Obj).value]), [['players.1.cp', 6], ['players.2.cp', 8]], 'one diff per player, in order');
  // not the first-turn player's Command phase: no per-round resets
  assert.ok(!r.changes.some((c) => String(c.path).endsWith('bonus_cp_gained_this_round')));
});

// ── test_iss065_at_half_battleshock.gd ────────────────────────────────────

test('test_iss065_at_half_battleshock: at / below half strength, odd starting strength, combined units', () => {
  const Q = commandQueries;
  const multi = (total: number, alive: number): Obj => ({ models: Array.from({ length: total }, (_, i) => model(`m${i}`, i < alive)) });
  const single = (maxw: number, cur: number): Obj => ({ models: [model('m0', cur > 0, maxw, cur)] });
  assert.equal(Q.isAtHalfStrength(multi(10, 10)), false, '10/10: not at half');
  assert.equal(Q.isAtHalfStrength(multi(10, 6)), false, '6/10: not at half');
  assert.equal(Q.isAtHalfStrength(multi(10, 5)), true, '5/10: AT half');
  assert.equal(Q.isAtHalfStrength(multi(10, 4)), false, '4/10: not at half');
  assert.equal(Q.isAtHalfStrength(multi(10, 0)), false, '0/10: not at half');
  assert.equal(Q.isAtHalfStrength(multi(9, 5)), false, '5/9: NOT at half (odd)');
  assert.ok(!Q.isAtHalfStrength(multi(9, 4)) && Q.isBelowHalfStrength(multi(9, 4)), '4/9: below, not at');
  assert.equal(Q.isAtHalfStrength(single(2, 1)), true, 'W2 @ 1: AT half');
  assert.equal(Q.isAtHalfStrength(single(4, 2)), true, 'W4 @ 2: AT half');
  assert.ok(!Q.isAtHalfStrength(single(3, 1)) && Q.isBelowHalfStrength(single(3, 1)), 'W3 @ 1: below, not at');
  assert.equal(Q.isAtHalfStrength(single(4, 3)), false, 'W4 @ 3: not at half');

  const bg = unit('U_BG', 1, 5, 5, { attachment_data: { attached_characters: ['U_CAP'] } });
  const cap = { ...unit('U_CAP', 1, 1, 1, { attached_to: 'U_BG' }), models: [model('cap', true, 4, 4)] };
  const st = { units: { U_BG: bg, U_CAP: cap } };
  assert.equal(Q.isAtHalfStrengthCombined(st, 'U_BG'), false, 'combined 6/6: not at half');
  for (let i = 0; i < 3; i++) bg.models[i].alive = false;
  assert.equal(Q.isAtHalfStrengthCombined(st, 'U_BG'), true, 'combined 3/6: AT half');
  assert.equal(Q.isBelowHalfStrengthCombined(st, 'U_BG'), false, 'combined 3/6: not below');
  bg.models[3].alive = false;
  assert.ok(Q.isBelowHalfStrengthCombined(st, 'U_BG') && !Q.isAtHalfStrengthCombined(st, 'U_BG'), 'combined 2/6: below, not at');

  // the real Command phase queues an AT-half unit (11e)
  const ctx = ctxWith();
  const s = commandState({ U_HALF: unit('U_HALF', 1, 10, 5), U_BELOW: unit('U_BELOW', 1, 10, 4), U_FULL: unit('U_FULL', 1, 10, 10), U_ODD: unit('U_ODD', 1, 9, 5) });
  enter(ctx, s);
  const need: string[] = s.phase_state.command._units_needing_test;
  assert.ok(need.includes('U_HALF'), 'AT-half unit queued');
  assert.ok(need.includes('U_BELOW'), 'below-half unit queued');
  assert.ok(!need.includes('U_FULL'), 'full unit not queued');
  assert.ok(!need.includes('U_ODD'), 'odd-9-at-5 unit not queued');
});

// ── unit/test_battle_shock.gd (CommandPhase parts) ────────────────────────

test('unit/test_battle_shock: below-half detection (GameState.is_below_half_strength)', () => {
  const Q = commandQueries;
  const u = (total: number, alive: number): Obj => ({ models: Array.from({ length: total }, (_, i) => model(`m${i}`, i < alive)) });
  const w = (maxw: number, cur: number): Obj => ({ models: [model('m0', true, maxw, cur)] });
  assert.equal(Q.isBelowHalfStrength(u(10, 10)), false, 'full strength');
  assert.equal(Q.isBelowHalfStrength(u(10, 5)), false, 'exactly half is not below');
  assert.equal(Q.isBelowHalfStrength(u(10, 4)), true, '4/10 below');
  assert.equal(Q.isBelowHalfStrength(u(2, 1)), false, '1/2 at half, not below');
  // The GUT file's local helper calls 0/2 "below half"; GameState (the rule the phase uses) treats a destroyed unit as gone.
  assert.equal(Q.isBelowHalfStrength(u(2, 0)), false, 'destroyed: not below half (GameState)');
  assert.equal(Q.isBelowHalfStrength(u(5, 2)), true, '2/5 below');
  assert.equal(Q.isBelowHalfStrength(u(5, 3)), false, '3/5 not below');
  assert.equal(Q.isBelowHalfStrength(w(12, 12)), false, '12/12 W');
  assert.equal(Q.isBelowHalfStrength(w(12, 5)), true, '5/12 W');
  assert.equal(Q.isBelowHalfStrength(w(12, 6)), false, '6/12 W at half');
  assert.equal(Q.isBelowHalfStrength(w(12, 1)), true, '1/12 W');
  assert.equal(Q.isBelowHalfStrength(u(7, 3)), true, '3/7 below');
  assert.equal(Q.isBelowHalfStrength(u(7, 4)), false, '4/7 not below');
  assert.equal(Q.isBelowHalfStrength(w(14, 6)), true, 'vehicle 6/14 W');
  assert.equal(Q.isBelowHalfStrength(w(1, 1)), false, 'single 1W model');
  assert.equal(Q.isBelowHalfStrength(u(20, 10)), false, '10/20 not below');
  assert.equal(Q.isBelowHalfStrength(u(20, 9)), true, '9/20 below');
  assert.equal(Q.isBelowHalfStrength(u(3, 1)), true, '1/3 below');
  assert.equal(Q.isBelowHalfStrength(u(3, 2)), false, '2/3 not below');
});

test('unit/test_battle_shock: 2D6 >= Ld passes; a failed test battle-shocks the unit', () => {
  for (const [roll, ld, pass] of [[[3, 4], 7, true], [[4, 5], 7, true], [[2, 3], 7, false], [[6, 6], 12, true], [[1, 1], 6, false], [[3, 3], 6, true], [[2, 3], 6, false], [[4, 4], 8, true], [[3, 4], 8, false]] as const) {
    const ctx = ctxWith();
    const u = unit('U_T', 1, 10, 4);
    u.meta.stats.leadership = ld;
    const s = commandState({ U_T: u });
    enter(ctx, s);
    const r = act(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_T', dice_roll: [...roll] });
    assert.equal(r.success, true, r.error);
    assert.equal((r.result as Obj).test_passed, pass, `${roll} vs Ld ${ld}`);
    assert.equal(!!s.units.U_T.flags.battle_shocked, !pass, `${roll} vs Ld ${ld}: battle_shocked`);
    assert.ok(s.phase_state.command._units_tested.includes('U_T'));
  }
});

test('unit/test_battle_shock: CommandPhase validation, available actions, no auto-complete', () => {
  const ctx = ctxWith();
  const s = commandState({});
  enter(ctx, s);
  assert.equal(commandPhase.phase, Phase.COMMAND, 'COMMAND phase type');
  assert.equal(commandPhase.validate(ctx, s, { type: 'END_COMMAND' }).valid, true, 'END_COMMAND valid');
  assert.equal(commandPhase.validate(ctx, s, { type: 'UNKNOWN_ACTION' }).valid, false, 'unknown action invalid');
  assert.ok(commandAvailableActions(ctx, s).some((a) => a.type === 'END_COMMAND'), 'END_COMMAND offered');
  assert.equal(commandPhase.shouldComplete?.(ctx, s) ?? false, false, 'does not auto-complete');
});

test('unit/test_battle_shock: FEARLESS / ATSKNF (keyword or ability) skip the test; a regular unit tests', () => {
  const ctx = ctxWith();
  const fearless = unit('U_F', 1, 10, 4);
  fearless.meta.keywords = ['INFANTRY', 'FEARLESS', 'IMPERIUM'];
  const atsknf = unit('U_A', 1, 10, 4);
  atsknf.meta.keywords = ['INFANTRY', 'AND THEY SHALL KNOW NO FEAR', 'ADEPTUS ASTARTES'];
  const ability = unit('U_AB', 1, 10, 4);
  ability.meta.abilities = [{ name: 'Fearless', type: 'core' }];
  const regular = unit('U_R', 1, 10, 4);
  const s = commandState({ U_F: fearless, U_A: atsknf, U_AB: ability, U_R: regular });
  enter(ctx, s);
  assert.deepEqual(s.phase_state.command._units_needing_test, ['U_R']);
  assert.deepEqual(getBattleShockQueue(ctx, s).map((q) => [q.unit_id, q.reason]), [['U_R', 'below_half']]);
});

test('11e 08.03: a battle-shocked unit tests even at full strength and recovers on a pass; END_COMMAND auto-resolves', () => {
  const ctx = ctxWith();
  const shocked = unit('U_S', 1, 5, 5);
  shocked.flags.battle_shocked = true;
  const weak = unit('U_W', 1, 10, 3);
  weak.meta.stats.leadership = 13; // cannot pass: the END_COMMAND auto-resolve makes it battle-shocked
  const s = commandState({ U_S: shocked, U_W: weak });
  enter(ctx, s);
  assert.deepEqual(s.phase_state.command._units_needing_test, ['U_S', 'U_W']);
  const r = act(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_S', dice_roll: [6, 6] });
  assert.equal((r.result as Obj).test_passed, true);
  assert.equal(s.units.U_S.flags.battle_shocked, false, 'recovered');
  const end = act(ctx, s, { type: 'END_COMMAND' });
  assert.equal(end.success, true, end.error);
  assert.equal(s.meta.phase, Phase.MOVEMENT, 'END_COMMAND completes the phase');
  assert.equal(s.units.U_W.flags.battle_shocked, true, 'auto-resolved failure is battle-shocked');
  assert.equal(s.phase_state?.command, undefined, 'phase-local state removed on exit');
});

test('Command Re-roll pauses a failed test; declining resolves the original roll, using it re-rolls from the persistent stream', () => {
  const ctx = ctxWith();
  const u = unit('U_T', 1, 10, 4);
  u.meta.stats.leadership = 12;
  const s = commandState({ U_T: u, U_X: unit('U_X', 1, 10, 4) }, { cp: [3, 3] });
  s.units.U_X.meta.stats.leadership = 12;
  enter(ctx, s);
  const counter = ctx.seeds.counter;
  const t = act(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_T' });
  assert.equal((t.result as Obj).awaiting_reroll, true, 'paused for the decision');
  assert.ok(t.events.some((e) => e.type === 'decision_required' && (e as Obj).kind === 'command_reroll'));
  assert.deepEqual(commandAvailableActions(ctx, s).map((a) => a.type), ['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);
  assert.equal(commandPhase.validate(ctx, s, { type: 'END_COMMAND' }).valid, true, 'Godot does not block other actions');
  const d = act(ctx, s, { type: 'DECLINE_COMMAND_REROLL' });
  assert.equal((d.result as Obj).test_passed, false);
  assert.equal(s.units.U_T.flags.battle_shocked, true);
  const t2 = act(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_X' });
  assert.equal((t2.result as Obj).awaiting_reroll, true);
  const used = act(ctx, s, { type: 'USE_COMMAND_REROLL' });
  assert.equal(used.success, true, used.error);
  assert.equal(cp(s, 1), 3, 'Command Re-roll costs 1 CP (4 -> 3)');
  assert.equal(ctx.seeds.counter, counter, 'the persistent _rng: no test-seed counter tick');
});

describe('fixed: Y2-1', () => {
  // 08.03 (core rules txt:1243): the active player makes one battle-shock roll per unit; 15.02 Command Re-roll
  // (txt:2651-2672) re-rolls that roll. While its decision waits nothing else may happen (Godot accepts END_COMMAND,
  // leaving the paused test behind for a second roll: GODOT DEFECT Y2-1).
  test('the re-roll pause refuses every action but USE_COMMAND_REROLL / DECLINE_COMMAND_REROLL', () => {
    const ctx = ctxWith({ settings: { godotDefects: godotDefectsWithout('Y2-1') } as never });
    const u = unit('U_T', 1, 10, 4);
    u.meta.stats.leadership = 12;
    const s = commandState({ U_T: u, U_X: unit('U_X', 1, 10, 4) }, { cp: [3, 3] });
    enter(ctx, s);
    const t = act(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_T' });
    assert.equal((t.result as Obj).awaiting_reroll, true, 'paused for the decision');
    for (const a of [{ type: 'END_COMMAND' }, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_X' }, { type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: 'U_X' }]) {
      const v = commandPhase.validate(ctx, s, a);
      assert.equal(v.valid, false, `${a.type} refused during the decision`);
      assert.match(String(v.errors?.[0] ?? ''), /Command Re-roll decision/);
    }
    assert.equal(commandPhase.validate(ctx, s, { type: 'DECLINE_COMMAND_REROLL' }).valid, true);
    assert.equal(commandPhase.validate(ctx, s, { type: 'USE_COMMAND_REROLL' }).valid, true);
    const d = act(ctx, s, { type: 'DECLINE_COMMAND_REROLL' });
    assert.equal(d.success, true, d.error);
    assert.equal(commandPhase.validate(ctx, s, { type: 'END_COMMAND' }).valid, true, 'once decided, the phase goes on');
  });
});

describe('fixed: Y2-2', () => {
  // 15.04 INSANE BRAVERY: "That battle-shock roll is automatically successful". Godot appends the unit to
  // _units_tested / _units_auto_passed with no duplicate check and logs the RAW Leadership (GODOT DEFECT Y2-2);
  // fixed: each list holds the unit once and the log / result carry the effective Leadership the test was against.
  const braveUnit = (): Obj => {
    const u = unit('U_T', 1, 10, 4);
    u.flags.effect_improve_leadership = 1; // Ld 7+ -> 6+ (queries.ts effectiveLeadership)
    return u;
  };
  test('the log and the result report the effective Leadership', () => {
    const ctx = ctxWith({ settings: { godotDefects: godotDefectsWithout('Y2-2') } as never });
    const s = commandState({ U_T: braveUnit() }, { cp: [3, 3] });
    enter(ctx, s);
    const r = act(ctx, s, { type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: 'U_T' });
    assert.equal(r.success, true, r.error);
    const entry = (s.phase_log as Obj[]).find((e) => e.type === 'BATTLE_SHOCK_TEST' && e.unit_id === 'U_T')!;
    assert.equal(entry.leadership, 6, 'effective Ld in the phase log');
    assert.equal(entry.stratagem, 'insane_bravery');
  });
  test('faithful mode keeps Godot\'s raw Leadership', () => {
    const ctx = ctxWith();
    const s = commandState({ U_T: braveUnit() }, { cp: [3, 3] });
    enter(ctx, s);
    act(ctx, s, { type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: 'U_T' });
    const entry = (s.phase_log as Obj[]).find((e) => e.type === 'BATTLE_SHOCK_TEST' && e.unit_id === 'U_T')!;
    assert.equal(entry.leadership, 7);
  });
  test('a second application does not list the unit twice', () => {
    for (const [fixed, want] of [[true, ['U_T']], [false, ['U_T', 'U_T']]] as const) {
      const ctx = ctxWith(fixed ? { settings: { godotDefects: godotDefectsWithout('Y2-2') } as never } : {});
      const s = commandState({ U_T: braveUnit() }, { cp: [3, 3] });
      enter(ctx, s);
      const tx = new Tx(s);
      const r1 = applyInsaneBravery(ctx, s as never, tx, 'U_T', {});
      const r2 = applyInsaneBravery(ctx, s as never, tx, 'U_T', {});
      assert.equal(r1.leadership, fixed ? 6 : 7);
      assert.equal(r2.success, true);
      assert.deepEqual(s.phase_state.command._units_tested, want, `${fixed ? 'fixed' : 'faithful'}: _units_tested`);
      assert.deepEqual(s.phase_state.command._units_auto_passed, want, `${fixed ? 'fixed' : 'faithful'}: _units_auto_passed`);
    }
  });
});

test('Insane Bravery auto-passes a queued test (no dice, no flag change)', () => {
  const ctx = ctxWith();
  const s = commandState({ U_T: unit('U_T', 1, 10, 4) }, { cp: [3, 3] });
  enter(ctx, s);
  const r = act(ctx, s, { type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: 'U_T' });
  assert.equal(r.success, true, r.error);
  assert.equal((r.result as Obj).auto_passed, true);
  assert.deepEqual(s.phase_state.command._units_auto_passed, ['U_T']);
  assert.equal(cp(s, 1), 3, '1 CP (4 -> 3)');
  assert.equal(commandPhase.validate(ctx, s, { type: 'BATTLE_SHOCK_TEST', unit_id: 'U_T' }).valid, false, 'already tested');
});

// ── test_secondary_swap_draw_11e.gd (through the Command phase) ───────────

test('test_secondary_swap_draw_11e: the 1CP REPLACE_SECONDARY_MISSION and the New Orders swap are 1-for-1', () => {
  const ctx = ctxWith();
  const s = commandState({}, { round: 2, cp: [4, 4] });
  enter(ctx, s);
  assert.equal(hand(s, 1), 2, 'turn draw deals exactly 2 cards at 11e');
  assert.deepEqual(s.phase_state.command._newly_drawn_missions.length, 2);
  const st = s.secondary_missions.player_state['1'];

  const deckBefore = getDeckSize(s, 1);
  const discardBefore = st.discard.length;
  const r = act(ctx, s, { type: 'REPLACE_SECONDARY_MISSION', mission_index: 0 });
  assert.equal(r.success, true, r.error);
  const res = r.result as Obj;
  assert.equal(hand(s, 1), 2, 'replace draws exactly ONE card (hand stays 2)');
  const whenDrawnDiscards = s.secondary_missions.player_state['1'].discard.length - discardBefore;
  assert.equal(getDeckSize(s, 1), deckBefore - whenDrawnDiscards, 'deck unchanged (one out, one back in)');
  assert.ok(s.secondary_missions.player_state['1'].deck.includes(res.replaced_id), 'the replaced card went back into the deck');
  assert.ok(!s.secondary_missions.player_state['1'].discard.includes(res.replaced_id));
  assert.notEqual(res.drawn, res.replaced, 'replacement differs');
  assert.equal(cp(s, 1), 4, '1 CP (5 -> 4)');
  assert.deepEqual(s.phase_state.command._newly_drawn_missions, [], 'one replacement per Command phase');
  assert.equal(commandAvailableActions(ctx, s).filter((a) => a.type === 'REPLACE_SECONDARY_MISSION').length, 0);

  // 11e: the NEW ORDERS stratagem is retired (StratagemManager refuses it), so the phase rejects USE_NEW_ORDERS ...
  const n = act(ctx, s, { type: 'USE_NEW_ORDERS', mission_index: 0 });
  assert.equal(n.success, false);
  assert.match(String(n.error), /NEW ORDERS was retired/);
  assert.equal(commandAvailableActions(ctx, s).filter((a) => a.type === 'USE_NEW_ORDERS').length, 0, 'not offered at 11e');
  // ... and the manager's New Orders swap (what Godot's test calls directly) is 1-for-1 through the port.
  const deck2 = getDeckSize(s, 1);
  const discard2 = s.secondary_missions.player_state['1'].discard.length;
  const before = getActiveMissions(s, 1).map((m) => m.id);
  const tx = new Tx(s);
  const no = commandMissionsOf(ctx).use_new_orders(ctx, s, tx, 1, 0);
  assert.equal(no.success, true, JSON.stringify(no));
  assert.equal(hand(s, 1), 2, 'New Orders draws exactly ONE card');
  const delta = s.secondary_missions.player_state['1'].discard.length - discard2;
  assert.ok(delta >= 1 && getDeckSize(s, 1) === deck2 - delta, 'deck shrinks by the discards');
  assert.ok(s.secondary_missions.player_state['1'].discard.includes(before[0]) && !s.secondary_missions.player_state['1'].deck.includes(before[0]), 'the New Orders card is discarded');
});

// ── codex games: the Ork Waaagh! through the phase (Z1's src/codex/orks/phases/command.ts) ──

test('every COMMAND segment with a CALL_WAAAGH is exact through the exit into MOVEMENT (Ork codex games)', () => {
  const files = readdirSync(fileURLToPath(DIR)).filter((f) => /^g\d+_ov/.test(f)).sort();
  let seen = 0;
  for (const file of files) {
    const source = load(file);
    const reps = replaySegments(source, Phase.COMMAND, recordedMissions(source).options(UI));
    for (const r of reps) {
      const steps = source.steps.slice(r.entry.enterStep, (r.exitStep ?? source.steps.length - 1) + 1);
      if (!steps.some((s) => s.action?.type === 'CALL_WAAAGH')) continue;
      seen += 1;
      assert.equal(r.status, 'exact', formatSegment(r));
    }
  }
  assert.ok(seen >= 10, `CALL_WAAAGH segments: ${seen}`);
});

// ── ctx.services.CommandPhase (CommandPhase statics other modules call) ───

test('engineContextFor binds ctx.services.CommandPhase: effective Leadership and battle-shock immunity', async () => {
  const { engineContextFor } = await import('../src/replay/engine-context.ts');
  const { commandPhaseQueries } = await import('../src/codex/custodes/common.ts');
  const source = load(CF[0]);
  const ctx = engineContextFor(source);
  const q = commandPhaseQueries({ ctx, state: source.initialState });
  assert.equal(q, ctx.services.CommandPhase, 'the Custodes codex reads the injected service');
  const bg = unit('U_BG', 1, 5, 5, { attachment_data: { attached_characters: ['U_CAP'] } });
  bg.meta.stats.leadership = 7;
  const cap = unit('U_CAP', 1, 1, 1, { attached_to: 'U_BG' });
  cap.meta.stats.leadership = 6;
  const state = { units: { U_BG: bg, U_CAP: cap } };
  // Issue #369: the Attached unit uses the highest Ld value (7 vs 6 here), then effect_improve_leadership lowers it.
  assert.equal(q._get_effective_leadership(state, 'U_BG'), 7);
  bg.flags.effect_improve_leadership = 1;
  assert.equal(q._get_effective_leadership(state, 'U_BG'), 6);
  assert.equal(q._has_battle_shock_immunity(['INFANTRY', 'Fearless'], []), true, 'keyword, case-insensitive');
  assert.equal(q._has_battle_shock_immunity([], [{ name: 'And They Shall Know No Fear' }]), true, 'ability');
  assert.equal(q._has_battle_shock_immunity(['INFANTRY'], [{ name: 'Deep Strike' }]), false);
  // An injected service wins.
  const mine = { _get_effective_leadership: () => 99, _has_battle_shock_immunity: () => false };
  assert.equal(engineContextFor(source, { services: { CommandPhase: mine } }).services.CommandPhase, mine);
});

// ── a segment entered through COMMAND's unrecorded END_COMMAND ────────────
// Godot's snapshot carries no CommandPhase members. A MOVEMENT segment completes COMMAND with
// the unrecorded END_COMMAND; with fresh members it re-opened the battle_shock_step_start /
// command_phase_main windows that Godot had already opened at an earlier recorded
// BATTLE_SHOCK_TEST (g21 window #84 at action 420), so the scripted decider diverged
// ("recorded unit_selected_to_move, engine opened command_phase_main"). segments.ts now
// rebuilds the leaving phase's phase_state first (re-entry from Godot's post-entry state, as a
// mid-phase load, then its recorded actions; segment report `leavingLocal`).

for (const file of ['g04_ovo_disruption_vs_reconnaissance_2_4004.json.gz', 'g21_cvc_reconnaissance_vs_reconnaissance_1_4021.json.gz']) {
  test(`MOVEMENT segments complete COMMAND with its rebuilt members, no extra Command window (${file.slice(0, 7)})`, () => {
    const source = load(file);
    const reps = replaySegments(source, Phase.MOVEMENT, recordedMissions(source).options(UI));
    assert.equal(reps.length, 10);
    for (const r of reps) {
      assert.ok(r.status === 'exact' || r.status === 'exact_to_exit', formatSegment(r));
      assert.equal(r.actionsReplayed, r.actions, formatSegment(r));
      assert.ok(r.leavingLocal === 'rebuilt' || r.leavingLocal === 'unavailable', formatSegment(r));
    }
    // Custodes g21 #2: its COMMAND stretch has UNLEASH THE LIONS (Z4, unported) — the only fallback.
    assert.ok(reps.filter((r) => r.leavingLocal === 'rebuilt').length >= 9);
    const g21 = file.startsWith('g21');
    if (g21) {
      const r4 = reps[4];
      assert.equal(r4.leavingLocal, 'rebuilt', 'the COMMAND stretch with the recorded BATTLE_SHOCK_TEST that opened command_phase_main');
    }
  });
}

test('the registered COMMAND handler exposes availableActions (CommandPhase.get_available_actions) for the AI driver', () => {
  const ctx = ctxWith();
  const h = ctx.registry.get(Phase.COMMAND) as unknown as { availableActions?: (c: EngineContext, s: Obj) => Obj[] };
  assert.equal(typeof h.availableActions, 'function');
  const s = commandState({ U_T: unit('U_T', 1, 10, 4) }, { cp: [3, 3] });
  enter(ctx, s);
  const viaHandler = h.availableActions!(ctx, s);
  assert.deepEqual(viaHandler, commandAvailableActions(ctx, s));
  assert.deepEqual(viaHandler.map((a) => a.type), ['BATTLE_SHOCK_TEST', 'USE_STRATAGEM', 'REPLACE_SECONDARY_MISSION', 'REPLACE_SECONDARY_MISSION', 'END_COMMAND']);
  assert.equal(viaHandler[1].stratagem_id, 'insane_bravery');
  // every offered action validates
  for (const a of viaHandler) assert.equal(commandPhase.validate(ctx, s, a as never).valid, true, `${a.type} ${a.description}`);
});

// ── a when-drawn card the AI finds no candidate for ───────────────────────

test('AI seats, a decider with no candidate: the drawn card stays pending and the Command phase goes on (as Godot)', () => {
  // The card data and when-drawn rule of A Tempting Target (opponent_selects_objective; an NML objective exists).
  const deckWith = (s: Obj): void => {
    const ps = s.secondary_missions.player_state['1'];
    Object.assign(ps, { initialized: true, mode: 'tactical', deck: ['a_tempting_target', 'behind_enemy_lines', 'engage_on_all_fronts'], active: [], discard: [] });
    const p2 = s.secondary_missions.player_state['2'];
    Object.assign(p2, { initialized: true, mode: 'tactical', deck: ['behind_enemy_lines', 'engage_on_all_fronts'], active: [], discard: [] });
  };
  const asked: Obj[] = [];
  const decider = { decide: (_s: Obj, req: Obj) => { asked.push(req); return { kind: 'none' }; } };
  const seats = { isAi: () => true, networked: false };
  const ctx = ctxWith({ seats, decider });
  const s = commandState({ U_T: unit('U_T', 1, 10, 10), U_E: unit('U_E', 2, 10, 10) }, { round: 2 });
  deckWith(s);
  const r = enter(ctx, s);
  const tt = getActiveMissions(s, 1).find((m) => m.id === 'a_tempting_target');
  assert.ok(tt !== undefined, 'drawn');
  assert.equal(tt!.pending_interaction, true, 'left pending: the AI found no candidate');
  assert.equal(asked.filter((q) => q.kind === 'secondary_interaction' && (q.data as Obj).mission_id === 'a_tempting_target').length, 1, 'the decider was asked once, inside the draw');
  assert.equal(r.events.filter((e) => e.type === 'decision_required' && (e as Obj).kind === 'secondary_interaction').length, 1, 'one decision_required');
  // ... and the phase ends normally (the END_COMMAND auto-resolve picks the first NML objective, as Godot).
  const end = act(ctx, s, { type: 'END_COMMAND' });
  assert.equal(end.success, true, end.error);
  assert.equal(getActiveMissions(s, 1).find((m) => m.id === 'a_tempting_target')!.pending_interaction, false);
  // Without a decider an AI seat that must answer still stops (AIPlayer is Phase 4).
  const s2 = commandState({ U_T: unit('U_T', 1, 10, 10), U_E: unit('U_E', 2, 10, 10) }, { round: 2 });
  deckWith(s2);
  assert.throws(() => enter(ctxWith({ seats }), s2), /4 AI \(session AI4\)\): AIPlayer\._on_secondary_requires_interaction/);
});

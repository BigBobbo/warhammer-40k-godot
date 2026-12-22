// Port of 40k/tests/test_sm11e_stratagems_b.gd: the 24 stratagems of the
// eight WP-M2b generic Codex: Space Marines (11e) detachments (SMCodexB +
// SMCodexBCombat / SMCodexBAction), driven through the stratagem framework
// (src/stratagems: offers / can_use / use / expiry -> ctx.codex -> the
// SMCodex11e dispatcher) against the real Godot fixtures
//   sm11e_m3b_active   P1 Space Marines ACTIVE vs P2 Orks
//   sm11e_m3b_reactive P1 Orks ACTIVE vs P2 Space Marines
// (the Space Marines player gets all eight detachments, set in-test).
//
// NOT PORTED (and why) — each Godot check that needs code no session has
// ported yet; the equivalent dispatcher / hook check is ported where one exists:
//   - the "real hook" phase drives (END_COMMAND opening command_phase_main /
//     command_phase_opponent and BEGIN_NORMAL_MOVE opening UPSTOPPABLE ADVANCE
//     ARE driven through the real phases, on a copy of the staged state):
//     SELECT_FIGHTER / pile-in / _ork11e_fod_intercept (FightPhase, 2.15),
//     SELECT_SHOOTER / SHOOT / ORK11E_REACTIVE_MOVE_* (ShootingPhase, 2.13),
//     the reactive-move follow-ups (MovementPhase, 2.12), the follow-up
//     execution (strategic reserves placement, HAIL OF VENGEANCE shot): the
//     window offers and the follow-up dicts are asserted instead;
//   - SUPPRESSION VOLLEYS / ADAMANTINE TERROR battle-shock rolls read
//     CommandPhase._get_effective_leadership / _has_battle_shock_immunity as
//     ctx.services.CommandPhase (2.11, src/phases/command/services.ts):
//     without the service they raise UnportedRuleError naming it; with
//     commandPhaseService(ctx) injected the rolls are asserted;
//   - the GameEventLog (UI) line counts: the logger lines are asserted;
//   - section I (AIDecisionMaker.decide_window_stratagem, AIPlayer): Phase 4.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexDispatcherFor } from '../src/codex/dispatcher.ts';
import { codexDispatchers } from '../src/codex/stratagem-dispatchers.ts';
import { SM_DISPATCHER, validate as dispatcherValidate } from '../src/codex/space_marines/codex.ts';
import * as B from '../src/codex/space_marines/codex-b.ts';
import { mobileHelps, smCodexBAction, suppressedActive } from '../src/codex/space_marines/codex-b-action.ts';
import { fodRoll, smCodexBCombat } from '../src/codex/space_marines/codex-b-combat.ts';
import { objectiveSecuredBy, groupDistanceInches } from '../src/codex/astartes/common.ts';
import { Tx } from '../src/core/tx.ts';
import { cloneValue } from '../src/core/diff.ts';
import { ork11eAbMods } from '../src/attack/faction.ts';
import { forceBattleShockTest } from '../src/abilities/faction.ts';
import { commandPhaseService } from '../src/phases/command/services.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { getEffectMinusDamage, getEffectWorsenAp } from '../src/effects/query.ts';
import { modelOc } from '../src/missions/oc.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { applyStateChanges } from '../src/core/index.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { CloseQuartersShooting } from '../src/rules/shootingtypes/close-quarters.ts';
import { getEligibleTargets } from '../src/rules/targeting.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { canUseStratagem, getFactionStratagemsForPlayer, getStratagem, getWindowOffers, loadFactionStratagems, onPhaseEnd, onTurnStart, useStratagem } from '../src/stratagems/index.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { act, declineWindows, enterPhase, env, flagsOf, loadFixture, phaseCtx, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import { getPendingStratagemWindow } from '../src/engine/windows/state.ts';
import type { Obj } from './support/sm11e.ts';

const ACTIVE = 'sm11e_m3b_active';
const REACTIVE = 'sm11e_m3b_reactive';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_CHARGE = 9;
const PHASE_FIGHT = 10;
const PX = 40.0;
const DETS = ['Terminator Storm Force', 'Assault Brethren', 'Gravis Linebreaker Force', 'Devastator Brethren', 'Gravis Siege Force', 'Tactical Brethren', 'Ironclad Champions', 'Tacticus Firestorm Force'];

const CSV_TDF = 'tactical-dreadnought-fortitude-terminator-storm-force';
const CSV_MERCILESS = 'merciless-veterans-terminator-storm-force';
const CSV_GUNSHIP = 'gunship-extraction-terminator-storm-force';
const CSV_AOC_AB = 'armour-of-contempt-assault-brethren';
const CSV_DUTY = 'duty-in-death-assault-brethren';
const CSV_GENE = 'gene-wrought-might-assault-brethren';
const CSV_IMPACT = 'armoured-impact-gravis-linebreaker-force';
const CSV_ANNIH_GLF = 'annihilating-force-gravis-linebreaker-force';
const CSV_PUSH = 'purgation-push-gravis-linebreaker-force';
const CSV_AOC_DB = 'armour-of-contempt-devastator-brethren';
const CSV_HAIL = 'hail-of-vengeance-devastator-brethren';
const CSV_STORM = 'storm-of-fire-devastator-brethren';
const CSV_SUPPRESSION = 'suppression-volleys-gravis-siege-force';
const CSV_STAND = 'stand-unyielding-gravis-siege-force';
const CSV_ANNIH_GSF = 'annihilating-force-gravis-siege-force';
const CSV_AOC_TB = 'armour-of-contempt-tactical-brethren';
const CSV_DOMINATION = 'domination-fire-tactical-brethren';
const CSV_MASTERFUL = 'masterful-tactics-tactical-brethren';
const CSV_ADAMANTINE = 'adamantine-terror-ironclad-champions';
const CSV_UPSTOPPABLE = 'upstoppable-advance-ironclad-champions';
const CSV_MERCY = 'mercy-is-weakness-ironclad-champions';
const CSV_POINT_BLANK = 'point-blank-brutality-tacticus-firestorm-force';
const CSV_EMPEROR = 'for-the-emperor-tacticus-firestorm-force';
const CSV_RELENTLESS = 'relentless-assault-tacticus-firestorm-force';

const TARGETS2 = ['enemy_targets_unit_shooting', 'enemy_targets_unit_fight'];
const SHOOT_FIGHT = ['unit_selected_to_shoot', 'unit_selected_to_fight'];
const EXPECTED_WINDOWS: Obj = {
  [CSV_TDF]: TARGETS2, [CSV_MERCILESS]: ['unit_selected_to_shoot'], [CSV_GUNSHIP]: ['fight_phase_end'],
  [CSV_AOC_AB]: TARGETS2, [CSV_DUTY]: ['enemy_targets_unit_fight'], [CSV_GENE]: ['unit_selected_to_fight'],
  [CSV_IMPACT]: ['unit_ended_charge_move'], [CSV_ANNIH_GLF]: SHOOT_FIGHT, [CSV_PUSH]: ['unit_has_shot'],
  [CSV_AOC_DB]: TARGETS2, [CSV_HAIL]: ['enemy_has_shot'], [CSV_STORM]: ['unit_selected_to_shoot'],
  [CSV_SUPPRESSION]: ['unit_has_shot'], [CSV_STAND]: ['movement_phase_end'], [CSV_ANNIH_GSF]: SHOOT_FIGHT,
  [CSV_AOC_TB]: TARGETS2, [CSV_DOMINATION]: ['unit_has_shot'], [CSV_MASTERFUL]: ['enemy_ended_move'],
  [CSV_ADAMANTINE]: ['fight_phase_start'], [CSV_UPSTOPPABLE]: ['unit_selected_to_move', 'unit_declares_charge'],
  [CSV_MERCY]: SHOOT_FIGHT, [CSV_POINT_BLANK]: ['unit_selected_to_shoot'],
  [CSV_EMPEROR]: ['command_phase_main', 'command_phase_opponent'], [CSV_RELENTLESS]: SHOOT_FIGHT,
};
const EXPECTED_CP: Obj = { [CSV_TDF]: 2, [CSV_HAIL]: 2 };

// ---------------------------------------------------------------------------
// harness (the Godot test's helpers)
// ---------------------------------------------------------------------------

const logger = recordingLogger();
const ctx = smCtx({ logger, seeds: new SeedSource({ testModeSeed: 7 }) });
// RulesEngine queries the stratagem layer reaches (ported in src/rules).
ctx.stratagemRules = {
  is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board),
  check_units_in_engagement_range: (a: Obj, b: Obj, board: Obj) => checkUnitsInEngagementRange(a, b, board),
  make_rng: () => {
    const r = ctx.seeds.make();
    return { roll_d6: (n: number) => r.rollD6(n) };
  },
};

let S: Obj = {};
let SMP = 1;

/** _stage_fixture: load, the SM player takes the eight detachments, faction stratagems loaded, usage reset. */
function stage(fixture: string, factionName = ''): Obj {
  S = loadFixture(fixture);
  SMP = fixture === ACTIVE ? 1 : 2;
  const f = S.factions[String(SMP)];
  if (factionName !== '') f.name = factionName;
  f.detachment = DETS[0];
  f.detachments = [...DETS];
  S.stratagem_manager.player_faction_stratagems[String(SMP)] = loadFactionStratagems(ctx, S, SMP).map((s) => String(s.id));
  resetUsage();
  return S;
}

function resetUsage(cp = 8): void {
  S.stratagem_manager.usage_history = { '1': [], '2': [] };
  S.stratagem_manager.active_effects = [];
  S.players['1'].cp = cp;
  S.players['2'].cp = cp;
}

/**
 * _phase: reset usage and enter the phase (meta.phase; a fresh phase_state
 * with the Fight phase members). Entering the Shooting phase also writes what
 * ShootingPhase._compute_engagement_flags (ShootingPhase.gd:470-495) writes on
 * enter — flags.in_engagement on every deployed unit — because the phase
 * itself (2.13) is not ported yet: TEST SETUP standing in for the phase enter.
 */
function phase(p: number): void {
  resetUsage();
  S.meta.phase = p;
  S.phase_state = { phase: p, fight: { units_that_fought: [], active_fighter_id: '', _ork11e_selected_to_fight: {} } };
  if (p === PHASE_SHOOTING) {
    const all = S.units;
    for (const uid of Object.keys(all)) {
      const u = all[uid];
      if (Number(u.status ?? 0) !== 2) continue;
      let eng = false;
      for (const oid of Object.keys(all)) {
        const o = all[oid];
        if (oid === uid || o.owner === u.owner || Number(o.status ?? 0) !== 2) continue;
        if (checkUnitsInEngagementRange(u, o, S)) {
          eng = true;
          break;
        }
      }
      u.flags = u.flags ?? {};
      u.flags.in_engagement = eng;
    }
  }
}

function sid(player: number, csv: string): string {
  for (const s of getFactionStratagemsForPlayer(ctx, S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
  return '';
}

const cp = (p: number): number => Number(S.players[String(p)].cp);
const unit = (uid: string): Obj => unitOf(S, uid);
const flags = (uid: string): Obj => flagsOf(S, uid);
const offers = (player: number, windowId: string, wctx: Obj): Obj[] => getWindowOffers(ctx, S, player, windowId, wctx) as Obj[];
const offerIds = (o: Obj[]): string[] => o.map((x) => String(x.stratagem_id ?? ''));
const offerTargets = (o: Obj[], id: string): string[] => (o.find((x) => x.stratagem_id === id)?.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
const offerEntry = (o: Obj[], id: string, uid: string): Obj => (o.find((x) => x.stratagem_id === id)?.targets ?? []).find((t: Obj) => t.unit_id === uid) ?? {};
const can = (p: number, id: string, target: string, c: Obj = {}): Obj => canUseStratagem(ctx, S, p, id, target, c) as unknown as Obj;
const use = (p: number, id: string, target: string, c: Obj = {}): Obj => useStratagem(ctx, S, new Tx(S), p, id, target, c) as Obj;
const phaseEnd = (p: number): void => {
  onPhaseEnd(ctx, S, new Tx(S), p);
};
const mods = (actor: Obj, target: Obj, melee: boolean, weapon: Obj = {}): Obj => ork11eAbMods({ ctx, state: S }, actor, target, weapon, melee, S);
/** Run `fn` with ctx.services.CommandPhase injected (and the seed set: RE.set_test_seed). */
function withCommandPhase<T>(seed: number, fn: () => T): T {
  const saved = ctx.services;
  const savedSeeds = ctx.seeds;
  ctx.services = { ...saved, CommandPhase: commandPhaseService(ctx) };
  ctx.seeds = new SeedSource({ testModeSeed: seed });
  try {
    return fn();
  } finally {
    ctx.services = saved;
    ctx.seeds = savedSeeds;
  }
}

const logCount = (fragment: string): number => logger.lines.filter((l) => l.includes(fragment)).length;

function translate(uid: string, dxIn: number, dyIn: number): void {
  for (const m of unit(uid).models ?? []) if (m.position) m.position = { x: Number(m.position.x) + dxIn * PX, y: Number(m.position.y) + dyIn * PX };
}

function wounds(uid: string): number {
  let n = 0;
  for (const m of unit(uid).models ?? []) if (m.alive ?? true) n += Number(m.current_wounds ?? m.wounds ?? 1);
  return n;
}

/** Synthetic attack board for A/B: attackers U_ATK (owner 1) vs U_TGT (owner 2). */
function board(attFlags: Obj, weapon: Obj, nAtt: number, tgtKw: string[] = ['INFANTRY'], tgtFlags: Obj = {}, tgtSave = 7, tgtT = 4, tgtWounds = 3): Obj {
  const atk: Obj[] = [];
  for (let i = 0; i < nAtt; i++) atk.push({ id: `ma${i}`, position: { x: 10.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  const tgt: Obj[] = [];
  for (let i = 0; i < 6; i++) tgt.push({ id: `mt${i}`, position: { x: 45.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: tgtWounds, current_wounds: tgtWounds });
  return {
    units: {
      U_ATK: { id: 'U_ATK', owner: 1, status: 2, meta: { name: 'Attackers', keywords: ['ADEPTUS ASTARTES', 'INFANTRY'], stats: { toughness: 4, save: 6, wounds: 3 }, abilities: [], weapons: [weapon] }, flags: attFlags, models: atk },
      U_TGT: { id: 'U_TGT', owner: 2, status: 2, meta: { name: 'Targets', keywords: tgtKw, stats: { toughness: tgtT, save: tgtSave, wounds: tgtWounds }, abilities: [] }, flags: tgtFlags, models: tgt },
    },
    meta: { phase: 10, active_player: 1, battle_round: 2 },
  };
}

const meleeWeapon = (ws: string, s: string, d: string, a = '4', ap = '0', rules = ''): Obj => ({ name: 'Test Blade', type: 'Melee', range: 'Melee', attacks: a, weapon_skill: ws, strength: s, ap, damage: d, special_rules: rules });
const loadout = (): never => ctx.data.loadout as never;

function melee(bd: Obj, seed: number): Obj {
  return resolveMeleeAttacks(createAttackEnv(ctx, bd, loadout()), { type: 'FIGHT', actor_unit_id: 'U_ATK', payload: { assignments: [{ attacker: 'U_ATK', target: 'U_TGT', weapon: 'Test Blade' }] } }, bd, new GodotRng(BigInt(seed)));
}

function woundsLost(result: Obj, bd: Obj): number {
  const final: Obj = {};
  for (const d of result.diffs ?? []) {
    const path = String(d.path ?? '');
    if (path.startsWith('units.U_TGT.models.') && path.endsWith('.current_wounds')) final[path] = Number(d.value ?? 0);
  }
  let lost = 0;
  for (const path of Object.keys(final)) lost += Number(bd.units.U_TGT.models[Number(path.split('.')[3])].wounds ?? 1) - final[path];
  return lost;
}

/** Melee A/B over seeds: wounds the target lost [off, on]. */
function abMelee(off: Obj, on: Obj, seeds: number[]): [number, number] {
  const out: [number, number] = [0, 0];
  for (const sd of seeds) {
    out[0] += woundsLost(melee(cloneValue(off) as Obj, sd), off);
    out[1] += woundsLost(melee(cloneValue(on) as Obj, sd), on);
  }
  return out;
}

const range = (a: number, b: number): number[] => Array.from({ length: b - a }, (_, i) => a + i);

function targeting(): ReturnType<typeof createAttackEnv>['targeting'] {
  return createAttackEnv(ctx, S, loadout()).targeting;
}

// ---------------------------------------------------------------------------
// A. registry / data
// ---------------------------------------------------------------------------

test('A. registry / data: 24 ids, implemented, windows, CP, routing, non-SM refused, Space Wolves fallback', () => {
  stage(ACTIVE);
  const union = [...smCodexBCombat.ids, ...smCodexBAction.ids].sort();
  const facade = B.handledIds().sort();
  assert.equal(facade.length, 24);
  assert.deepEqual(facade, union, 'SMCodexB.IDS (24) == SMCodexBCombat.IDS + SMCodexBAction.IDS');
  assert.ok(B.IDS.every((k) => B.IMPLEMENTED[k] === true) && Object.keys(B.IMPLEMENTED).length === 24, 'every id IMPLEMENTED');
  const dispIds = SM_DISPATCHER.allImplementedIds();
  assert.ok(B.IDS.every((k) => dispIds.includes(k)) && dispIds.length === 48, `the dispatcher registers SMCodexB's 24 ids (48 with M3a's): ${dispIds.length}`);
  const all = codexDispatchers(DATA.stratagems.core);
  let loaded = 0;
  for (const s of getFactionStratagemsForPlayer(ctx, S, 1)) {
    const csv = String(s.csv_id ?? '');
    if (!B.IDS.includes(csv)) continue;
    loaded += 1;
    assert.ok(s.implemented === true && codexDispatcherFor(s, all) === SM_DISPATCHER, `${csv}: implemented, routed to the custom:sm11e dispatcher`);
    assert.ok(ctx.codex.any('handles', env(ctx, S), s), `${csv}: ctx.codex handles`);
    assert.deepEqual(s.timing?.windows, EXPECTED_WINDOWS[csv], `${csv} windows`);
    assert.equal(Number(s.cp_cost ?? -1), EXPECTED_CP[csv] ?? 1, `${csv} costs`);
  }
  assert.equal(loaded, 24, 'all 24 loaded for P1 (8 detachments)');
  const strat = getStratagem(ctx, S, sid(1, CSV_ADAMANTINE));
  const v = dispatcherValidate(env(ctx, S), strat, 2, 'U_MEGANOBZ_A', { window_id: 'fight_phase_start' });
  assert.ok(!v.ok && String(v.reason).includes('Space Marines'), `a non-Space Marines army (Orks) is refused: ${JSON.stringify(v)}`);
  assert.equal(B.smCodexB.validate!(env(ctx, S), strat, 2, 'U_MEGANOBZ_A', {}).ok, false, 'the facade itself refuses a non-SM army');
  // A Space Wolves army taking these detachments gets the SM rows (loader fallback).
  stage(ACTIVE, 'Space Wolves');
  const swLoaded = getFactionStratagemsForPlayer(ctx, S, 1).filter((s) => B.IDS.includes(String(s.csv_id ?? '')) && s.implemented === true).length;
  assert.equal(swLoaded, 24, 'a Space Wolves army with the 8 detachments gets all 24 SM rows');
  phase(PHASE_FIGHT);
  const swOffers = offers(1, 'fight_phase_start', { phase: 'fight' });
  assert.ok(offerTargets(swOffers, sid(1, CSV_ADAMANTINE)).includes('U_REDEMPTOR_DREADNOUGHT_A'), `…and they are offered (ADAMANTINE TERROR on the Redemptor): ${offerIds(swOffers)}`);
});

// ---------------------------------------------------------------------------
// B. FOR THE EMPEROR!
// ---------------------------------------------------------------------------

test('B. FOR THE EMPEROR! (command_phase_main / command_phase_opponent): +1 OC, once per phase, turn-stamp expiry', () => {
  stage(ACTIVE);
  const fe = sid(1, CSV_EMPEROR);
  phase(PHASE_COMMAND);
  const t = offerTargets(offers(1, 'command_phase_main', { phase: 'command' }), fe);
  assert.ok(t.includes('U_ASSAULT_INTERCESSOR_SQUAD_A'), `offered on the Assault Intercessors (TACTICUS, within range of obj_home_2): ${t}`);
  assert.ok(!t.includes('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A'), 'not on the Eradicators (GRAVIS, not TACTICUS)');
  assert.ok(!t.includes('U_HELLBLASTER_SQUAD_A'), 'not on the Hellblasters (TACTICUS, no objective in range)');
  assert.ok(!offerIds(offers(1, 'battle_shock_step_start', { phase: 'command' })).includes(fe), 'not offered in another window');
  const ai = unit('U_ASSAULT_INTERCESSOR_SQUAD_A');
  const ocModel = ai.models[0];
  const oc0 = modelOc(ai, ocModel, ctx, S);
  // The real END_COMMAND opens command_phase_main for P1 (on a copy: the window use below runs on S).
  {
    const T = cloneValue(S);
    const pctx = phaseCtx({ logger });
    enterPhase(pctx, T, PHASE_COMMAND);
    const r = act(pctx, T, { type: 'END_COMMAND', player: 1 });
    const pend = getPendingStratagemWindow(T) ?? {};
    assert.ok(String(pend.window_id ?? '') === 'command_phase_main' && Number(pend.player ?? 0) === 1, `END_COMMAND opens command_phase_main for P1: ${r.error ?? ''} / ${pend.window_id}`);
    assert.ok(offerIds(pend.offers ?? []).includes(fe), `…offering FOR THE EMPEROR!: ${offerIds(pend.offers ?? [])}`);
  }
  // The window use itself:
  const cp0 = cp(1);
  const u = use(1, fe, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { window_id: 'command_phase_main', phase: 'command' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE FOR THE EMPEROR! succeeds, CP -1: ${u.error ?? ''}`);
  assert.deepEqual(u.followup, { type: 'ork11e_reoffer', player: 1, window_id: 'command_phase_main', ctx: { phase: 'command' } }, 're-offer follow-up (the Command-phase windows continue)');
  assert.equal(modelOc(unit('U_ASSAULT_INTERCESSOR_SQUAD_A'), ocModel, ctx, S), oc0 + 1, `+1 OC per model (${oc0} -> ${oc0 + 1})`);
  assert.equal(offers(1, 'command_phase_main', { phase: 'command' }).length, 0, 'after the use FOR THE EMPEROR! is no longer offered');
  assert.equal(can(1, fe, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { window_id: 'command_phase_main' }).can_use, false, 'once per phase: refused again');
  assert.ok(logCount('FOR THE EMPEROR!') >= 1, 'the log names it');
  // Expiry: the turn stamp.
  S.meta.active_player = 2;
  assert.equal(modelOc(unit('U_ASSAULT_INTERCESSOR_SQUAD_A'), ocModel, ctx, S), oc0, 'the +1 OC ends with the turn (turn stamp)');
  S.meta.active_player = 1;
  onTurnStart(ctx, S, new Tx(S), 2);
  assert.ok(!Object.hasOwn(flags('U_ASSAULT_INTERCESSOR_SQUAD_A'), 'sm11e_for_the_emperor'), 'the end-of-turn expiry clears the flag');
  // The opponent's Command phase (Orks active).
  stage(REACTIVE);
  const fe2 = sid(2, CSV_EMPEROR);
  phase(PHASE_COMMAND);
  assert.ok(!offerIds(offers(2, 'command_phase_main', { phase: 'command' })).includes(fe2), 'command_phase_main is NOT offered to the non-active SM player');
  const oppT = offerTargets(offers(2, 'command_phase_opponent', { phase: 'command' }), fe2);
  assert.ok(oppT.includes('U_ASSAULT_INTERCESSOR_SQUAD_A'), `command_phase_opponent offers it to the SM player in the Ork Command phase: ${oppT}`);
  assert.equal(can(1, fe2, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { window_id: 'command_phase_opponent' }).can_use, false, '…but never to the active player');
  // The window entry CommandPhase opens after END_COMMAND (SMCodexB.opponent_command_window_entries).
  const entries = ctx.codex.concat('opponent_command_window_entries', env(ctx, S), 1) as Obj[];
  assert.deepEqual(entries.map((e) => [e.player, e.window_id]), [[2, 'command_phase_opponent']], 'END_COMMAND (Orks): command_phase_opponent entry for P2');
  {
    // The real END_COMMAND (Orks active): decline until P2's command_phase_opponent (Godot _decline_until).
    const T = cloneValue(S);
    const pctx = phaseCtx({ logger });
    enterPhase(pctx, T, PHASE_COMMAND);
    act(pctx, T, { type: 'END_COMMAND', player: 1 });
    for (let n = 0; n < 8; n++) {
      const w = getPendingStratagemWindow(T) ?? {};
      if (Object.keys(w).length === 0 || (Number(w.player) === 2 && w.window_id === 'command_phase_opponent')) break;
      act(pctx, T, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id) });
    }
    const pend = getPendingStratagemWindow(T) ?? {};
    assert.ok(pend.window_id === 'command_phase_opponent' && Number(pend.player) === 2, `END_COMMAND (Orks) opens command_phase_opponent for P2: ${pend.window_id}`);
  }
  const c2 = cp(2);
  const u2 = use(2, fe2, 'U_ASSAULT_INTERCESSOR_SQUAD_A', { window_id: 'command_phase_opponent', phase: 'command' });
  assert.ok(u2.success && cp(2) === c2 - 1, `USE in the opponent's Command phase succeeds, CP -1: ${u2.error ?? ''}`);
  assert.equal(modelOc(unit('U_ASSAULT_INTERCESSOR_SQUAD_A'), unit('U_ASSAULT_INTERCESSOR_SQUAD_A').models[0], ctx, S), oc0 + 1, "+1 OC during the opponent's turn");
});

// ---------------------------------------------------------------------------
// C. Fight buffs
// ---------------------------------------------------------------------------

test('C. GENE-WROUGHT MIGHT / ANNIHILATING FORCE / MERCY IS WEAKNESS / RELENTLESS ASSAULT (unit_selected_to_fight)', () => {
  stage(ACTIVE);
  const gw = sid(1, CSV_GENE);
  const af = sid(1, CSV_ANNIH_GLF);
  const af2 = sid(1, CSV_ANNIH_GSF);
  const mw = sid(1, CSV_MERCY);
  const ra = sid(1, CSV_RELENTLESS);
  phase(PHASE_FIGHT);
  const w = 'unit_selected_to_fight';
  const hi = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A' }));
  assert.ok(hi.includes(gw) && hi.includes(af) && hi.includes(af2) && !hi.includes(mw), `Heavy Intercessors: GENE-WROUGHT + both ANNIHILATING FORCE offered; MERCY not: ${hi}`);
  const rd = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_REDEMPTOR_DREADNOUGHT_A' }));
  assert.ok(rd.includes(mw) && rd.includes(gw) && !rd.includes(af) && !rd.includes(ra), `Redemptor (DREADNOUGHT): MERCY + GENE-WROUGHT offered; ANNIHILATING / RELENTLESS not: ${rd}`);
  const it = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_INTERCESSOR_SQUAD_A' }));
  assert.ok(it.includes(ra), `Intercessors (TACTICUS): RELENTLESS offered: ${it}`);
  assert.ok(!offerIds(offers(2, w, { phase: 'fight', unit_id: 'U_NOBZ_A' })).includes(gw), 'nothing offered to P2 (Orks)');
  assert.ok(!offerIds(offers(1, 'unit_selected_to_move', { unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A', move_type: 'normal' })).includes(gw), 'not in unit_selected_to_move');
  const mercyE = offerEntry(offers(1, w, { phase: 'fight', unit_id: 'U_REDEMPTOR_DREADNOUGHT_A' }), mw, 'U_REDEMPTOR_DREADNOUGHT_A');
  assert.ok(mercyE.require_variant === true && (mercyE.variants ?? []).length === 2, `MERCY IS WEAKNESS: a choice is required: ${JSON.stringify(mercyE)}`);
  // SELECT_FIGHTER (FightPhase, 2.15) opening the window: NOT PORTED; the window use itself:
  const cp0 = cp(1);
  S.factions['1'].sw11e_doctrine = 'assault';
  const u = use(1, gw, 'U_HEAVY_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE GENE-WROUGHT MIGHT succeeds, CP -1: ${u.error ?? ''}`);
  let f = flags('U_HEAVY_INTERCESSOR_SQUAD_A');
  assert.ok(f.effect_grant_lance === true && f.sm11e_gene_wrought === true, `melee [LANCE] grant + marker: ${JSON.stringify(f)}`);
  const hu = unit('U_HEAVY_INTERCESSOR_SQUAD_A');
  assert.ok(Number(mods(hu, unit('U_NOBZ_A'), true).ap ?? 0) === 1 && Number(mods(hu, unit('U_NOBZ_A'), false).ap ?? 0) === 0, 'assault doctrine: +1 AP on melee only');
  S.factions['1'].sw11e_doctrine = '';
  assert.equal(Number(mods(hu, unit('U_NOBZ_A'), true).ap ?? 0), 0, 'no assault doctrine: no +1 AP');
  assert.equal(can(1, af, 'U_HEAVY_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A' }).can_use, false, '15.01: ANNIHILATING FORCE refused on the same unit this phase');
  assert.equal(can(1, gw, 'U_TERMINATOR_SQUAD_A', { window_id: w, unit_id: 'U_TERMINATOR_SQUAD_A' }).can_use, false, 'once per phase: GENE-WROUGHT refused on another unit');
  phaseEnd(PHASE_FIGHT);
  f = flags('U_HEAVY_INTERCESSOR_SQUAD_A');
  assert.ok(!Object.hasOwn(f, 'effect_grant_lance') && !Object.hasOwn(f, 'sm11e_gene_wrought'), `expiry: [LANCE] grant and marker cleared: ${JSON.stringify(f)}`);
  // A/B GENE-WROUGHT: 4+ save target, AP 0 blade.
  const wpn = meleeWeapon('3', '5', '1', '6');
  let ab = abMelee(board({}, wpn, 3, ['INFANTRY'], {}, 4), board({ sm11e_gene_wrought: true, effect_grant_lance: true }, wpn, 3, ['INFANTRY'], {}, 4), range(9100, 9130));
  assert.equal(ab[0], ab[1], `A/B GENE-WROUGHT without a charge / doctrine changes nothing (same seeds): ${ab}`);
  ab = abMelee(board({ charged_this_turn: true }, wpn, 3, ['INFANTRY'], {}, 4, 6), board({ charged_this_turn: true, sm11e_gene_wrought: true, effect_grant_lance: true }, wpn, 3, ['INFANTRY'], {}, 4, 6), range(9130, 9160));
  assert.ok(ab[1] > ab[0], `A/B GENE-WROUGHT after a charge move: [LANCE] +1 to wound -> more wounds: ${ab}`);
  // ANNIHILATING FORCE.
  resetUsage();
  const r2 = use(1, af, 'U_HEAVY_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A' });
  assert.ok(r2.success, `ANNIHILATING FORCE (GLF) direct use succeeds: ${r2.error ?? ''}`);
  assert.ok(mods(hu, unit('U_NOBZ_A'), true).lethal === true && mods(hu, unit('U_NOBZ_A'), false).lethal === true, '…[LETHAL HITS] melee and ranged');
  const w4 = meleeWeapon('3', '4', '1', '6');
  ab = abMelee(board({}, w4, 3, ['VEHICLE'], {}, 7, 10), board({ sm11e_annihilating: true }, w4, 3, ['VEHICLE'], {}, 7, 10), range(9200, 9230));
  assert.ok(ab[1] > ab[0], `A/B ANNIHILATING FORCE: more wounds on T10: ${ab}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_HEAVY_INTERCESSOR_SQUAD_A'), 'sm11e_annihilating'), 'expiry: sm11e_annihilating cleared');
  // MERCY IS WEAKNESS variants.
  resetUsage();
  assert.equal(can(1, mw, 'U_REDEMPTOR_DREADNOUGHT_A', { window_id: w, unit_id: 'U_REDEMPTOR_DREADNOUGHT_A', variant_id: 'bogus' }).can_use, false, 'MERCY: an unknown choice is refused');
  const r3 = use(1, mw, 'U_REDEMPTOR_DREADNOUGHT_A', { window_id: w, unit_id: 'U_REDEMPTOR_DREADNOUGHT_A', variant_id: 'sustained' });
  assert.ok(r3.success, `MERCY (sustained) succeeds: ${r3.error ?? ''}`);
  const rdu = unit('U_REDEMPTOR_DREADNOUGHT_A');
  assert.ok(Number(mods(rdu, unit('U_MEGANOBZ_A'), true).sustained ?? 0) === 1 && mods(rdu, unit('U_MEGANOBZ_A'), true).lethal !== true, '…[SUSTAINED HITS 1], not lethal');
  ab = abMelee(board({}, w4, 3), board({ sm11e_mercy: 'sustained' }, w4, 3), range(9300, 9330));
  assert.ok(ab[1] > ab[0], `A/B MERCY sustained: more wounds: ${ab}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_REDEMPTOR_DREADNOUGHT_A'), 'sm11e_mercy'), 'expiry: sm11e_mercy cleared');
  // RELENTLESS ASSAULT conditional keywords.
  resetUsage();
  const r4 = use(1, ra, 'U_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_INTERCESSOR_SQUAD_A', variant_id: 'sustained' });
  assert.ok(r4.success, `RELENTLESS (sustained: non-MONSTER/VEHICLE) succeeds: ${r4.error ?? ''}`);
  const iu = unit('U_INTERCESSOR_SQUAD_A');
  const veh = { id: 'X', meta: { keywords: ['VEHICLE'] } };
  assert.equal(Number(mods(iu, unit('U_GRETCHIN_C'), true).sustained ?? 0), 1, '…[SUSTAINED HITS 1] vs Gretchin (INFANTRY)');
  assert.equal(Number(mods(iu, veh, true).sustained ?? 0), 0, '…none vs a VEHICLE');
  flags('U_INTERCESSOR_SQUAD_A').sm11e_relentless = 'lethal';
  assert.ok(mods(iu, veh, true).lethal === true && mods(iu, unit('U_GRETCHIN_C'), true).lethal !== true, 'lethal variant: [LETHAL HITS] vs a VEHICLE only');
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_INTERCESSOR_SQUAD_A'), 'sm11e_relentless'), 'expiry: sm11e_relentless cleared');
});

// ---------------------------------------------------------------------------
// D. Shooting buffs
// ---------------------------------------------------------------------------

test('D. MERCILESS VETERANS / STORM OF FIRE / ANNIHILATING / POINT-BLANK BRUTALITY (unit_selected_to_shoot)', () => {
  stage(ACTIVE);
  let mv = sid(1, CSV_MERCILESS);
  let sf = sid(1, CSV_STORM);
  let pb = sid(1, CSV_POINT_BLANK);
  const af = sid(1, CSV_ANNIH_GSF);
  phase(PHASE_SHOOTING);
  const w = 'unit_selected_to_shoot';
  const ts = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_TERMINATOR_SQUAD_A' }));
  assert.ok(ts.includes(mv) && ts.includes(sf), `Terminator Squad: MERCILESS VETERANS + STORM OF FIRE offered: ${ts}`);
  const hb = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_HELLBLASTER_SQUAD_A' }));
  assert.ok(!hb.includes(mv) && !hb.includes(pb) && hb.includes(sf), `Hellblasters: MERCILESS not; POINT-BLANK not (unengaged): ${hb}`);
  const it = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_INTERCESSOR_SQUAD_A' }));
  assert.ok(it.includes(pb), `Intercessors (engaged TACTICUS): POINT-BLANK BRUTALITY offered: ${it}`);
  const ag = offerIds(offers(1, w, { phase: 'shooting', unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A' }));
  assert.ok(ag.includes(af), `Eradicators HB (GRAVIS): ANNIHILATING FORCE offered: ${ag}`);
  stage(REACTIVE);
  phase(PHASE_SHOOTING);
  assert.equal(can(2, sid(2, CSV_MERCILESS), 'U_TERMINATOR_SQUAD_A', { window_id: w, unit_id: 'U_TERMINATOR_SQUAD_A' }).can_use, false, "not in the opponent's Shooting phase");
  stage(ACTIVE);
  mv = sid(1, CSV_MERCILESS);
  sf = sid(1, CSV_STORM);
  pb = sid(1, CSV_POINT_BLANK);
  phase(PHASE_SHOOTING);
  // SELECT_SHOOTER (ShootingPhase, 2.13): NOT PORTED; the window use itself:
  S.factions['1'].sw11e_doctrine = 'devastator';
  const cp0 = cp(1);
  const u = use(1, sf, 'U_HELLBLASTER_SQUAD_A', { window_id: w, unit_id: 'U_HELLBLASTER_SQUAD_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE STORM OF FIRE succeeds, CP -1: ${u.error ?? ''}`);
  const hbu = unit('U_HELLBLASTER_SQUAD_A');
  let m = mods(hbu, unit('U_FLASH_GITZ_A'), false);
  assert.ok(m.ignores_cover === true && Number(m.ap) === 1, `ranged [IGNORES COVER] + devastator doctrine +1 AP: ${JSON.stringify(m)}`);
  assert.ok(mods(hbu, unit('U_FLASH_GITZ_A'), true).ignores_cover !== true && Number(mods(hbu, unit('U_FLASH_GITZ_A'), true).ap ?? 0) === 0, 'melee: neither');
  S.factions['1'].sw11e_doctrine = '';
  assert.equal(Number(mods(hbu, unit('U_FLASH_GITZ_A'), false).ap ?? 0), 0, 'no devastator doctrine: [IGNORES COVER] only');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!Object.hasOwn(flags('U_HELLBLASTER_SQUAD_A'), 'sm11e_storm_of_fire'), 'expiry: sm11e_storm_of_fire cleared at the end of the phase');
  // MERCILESS VETERANS.
  stage(ACTIVE);
  mv = sid(1, CSV_MERCILESS);
  pb = sid(1, CSV_POINT_BLANK);
  phase(PHASE_SHOOTING);
  const r2 = use(1, mv, 'U_TERMINATOR_SQUAD_A', { window_id: w, unit_id: 'U_TERMINATOR_SQUAD_A' });
  assert.ok(r2.success, `MERCILESS VETERANS succeeds: ${r2.error ?? ''}`);
  const tsu = unit('U_TERMINATOR_SQUAD_A');
  m = mods(tsu, unit('U_BOYZ_B'), false);
  assert.ok(m.lethal === true && Number(m.sustained) === 1, `ranged [LETHAL HITS] + [SUSTAINED HITS 1]: ${JSON.stringify(m)}`);
  assert.ok(mods(tsu, unit('U_BOYZ_B'), true).lethal !== true, 'not melee');
  // POINT-BLANK BRUTALITY: [CLOSE-QUARTERS] grant on the engaged Intercessors.
  const iu = unit('U_INTERCESSOR_SQUAD_A');
  let boltRifle: Obj = {};
  let blastW: Obj = {};
  for (const wp of iu.meta.weapons) {
    if (String(wp.name ?? '').startsWith('Bolt Rifle') && Object.keys(boltRifle).length === 0) boltRifle = wp;
    if (String(wp.special_rules ?? '').toLowerCase().includes('blast') && Object.keys(blastW).length === 0) blastW = wp;
  }
  assert.equal(CloseQuartersShooting.weaponAllowed(boltRifle, iu, S, targeting()).allowed, false, 'before: the bolt rifle is not allowed in close-quarters shooting');
  const wir0: string[] = getEligibleTargets('U_INTERCESSOR_SQUAD_A', S, targeting()).U_GRETCHIN_C?.weapons_in_range ?? [];
  assert.ok(wir0.includes('bolt_pistol_ranged') && !wir0.some((x) => x.startsWith('bolt_rifle')), `engaged: the bolt pistol can target the engaged Gretchin, the bolt rifle not: ${wir0}`);
  const vs0 = validateShoot({ type: 'SHOOT', actor_unit_id: 'U_INTERCESSOR_SQUAD_A', payload: { assignments: [{ weapon_id: 'bolt_pistol_ranged', target_unit_id: 'U_GRETCHIN_C', model_ids: ['m1'] }] } }, S, targeting());
  assert.ok(vs0.valid, `engaged: the atomic SHOOT accepts the [CLOSE-QUARTERS] bolt pistol: ${JSON.stringify(vs0.errors)}`);
  const vsr = validateShoot({ type: 'SHOOT', actor_unit_id: 'U_INTERCESSOR_SQUAD_A', payload: { assignments: [{ weapon_id: 'bolt_rifle___focused_fire_ranged', target_unit_id: 'U_GRETCHIN_C', model_ids: ['m1'] }] } }, S, targeting());
  assert.equal(vsr.valid, false, 'engaged: …and refuses a bolt rifle (no stratagem)');
  const r3 = use(1, pb, 'U_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_INTERCESSOR_SQUAD_A' });
  assert.ok(r3.success, `POINT-BLANK BRUTALITY succeeds: ${r3.error ?? ''}`);
  assert.ok(CloseQuartersShooting.weaponAllowed(boltRifle, iu, S, targeting()).allowed, 'after: the bolt rifle has [CLOSE-QUARTERS] (allowed)');
  const rifleId = (getUnitWeapons('U_INTERCESSOR_SQUAD_A', S, loadout()).m1 ?? []).find((x: string) => x.startsWith('bolt_rifle')) ?? '';
  const vs = validateShoot({ type: 'SHOOT', actor_unit_id: 'U_INTERCESSOR_SQUAD_A', payload: { assignments: [{ weapon_id: rifleId, target_unit_id: 'U_GRETCHIN_C', model_ids: ['m1'] }] } }, S, targeting());
  assert.ok(vs.valid, `after: the atomic SHOOT accepts the bolt rifle while engaged: ${rifleId} ${JSON.stringify(vs.errors)}`);
  const wir1: string[] = getEligibleTargets('U_INTERCESSOR_SQUAD_A', S, targeting()).U_GRETCHIN_C?.weapons_in_range ?? [];
  assert.ok(wir1.some((x) => x.startsWith('bolt_rifle')), `after: the bolt rifle can target the engaged Gretchin: ${wir1}`);
  if (Object.keys(blastW).length > 0) assert.equal(CloseQuartersShooting.weaponAllowed(blastW, iu, S, targeting()).allowed, false, 'a [BLAST] weapon is excluded');
  assert.ok(CloseQuartersShooting.eligible('U_INTERCESSOR_SQUAD_A', S, targeting()).eligible, 'close-quarters shooting eligible');
  m = mods(iu, unit('U_GRETCHIN_C'), false, boltRifle);
  assert.equal(m.ignores_cover, true, `non-[BLAST] ranged attacks: [IGNORES COVER]: ${JSON.stringify(m)}`);
  if (Object.keys(blastW).length > 0) assert.notEqual(mods(iu, unit('U_GRETCHIN_C'), false, blastW).ignores_cover, true, '[BLAST] attacks: no ignores cover');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!Object.hasOwn(flags('U_INTERCESSOR_SQUAD_A'), 'sm11e_point_blank') && !CloseQuartersShooting.weaponAllowed(boltRifle, iu, S, targeting()).allowed, 'expiry: sm11e_point_blank cleared');
  assert.equal(can(1, pb, 'U_HELLBLASTER_SQUAD_A', { window_id: w, unit_id: 'U_HELLBLASTER_SQUAD_A' }).can_use, false, 'POINT-BLANK refused on an unengaged TACTICUS unit');
  // Ranged A/B MERCILESS: lethal + sustained.
  const gun = { name: 'Test Gun', type: 'Ranged', range: '24', attacks: '4', ballistic_skill: '3', strength: '4', ap: '0', damage: '1', special_rules: '' };
  let off = 0;
  let on = 0;
  for (const sd of range(9400, 9425)) {
    for (const [fl, isOn] of [[{}, false], [{ sm11e_merciless: true }, true]] as Array<[Obj, boolean]>) {
      const bd = board(fl, gun, 3, ['VEHICLE'], {}, 7, 8);
      bd.meta.phase = PHASE_SHOOTING;
      const res = resolveShoot(createAttackEnv(ctx, bd, loadout()), { type: 'SHOOT', actor_unit_id: 'U_ATK', payload: { assignments: [{ weapon_id: 'Test Gun', target_unit_id: 'U_TGT', model_ids: ['ma0', 'ma1', 'ma2'] }] } }, bd, new GodotRng(BigInt(sd))) as unknown as Obj;
      if (isOn) on += woundsLost(res, bd);
      else off += woundsLost(res, bd);
    }
  }
  assert.ok(on > off, `A/B MERCILESS VETERANS ranged: more wounds on T8 (${off} -> ${on})`);
});

// ---------------------------------------------------------------------------
// E. Defensive
// ---------------------------------------------------------------------------

test('E. TACTICAL DREADNOUGHT FORTITUDE / ARMOUR OF CONTEMPT / DUTY IN DEATH', () => {
  stage(REACTIVE);
  const tdf = sid(2, CSV_TDF);
  const aoc = sid(2, CSV_AOC_AB);
  const aocDb = sid(2, CSV_AOC_DB);
  const aocTb = sid(2, CSV_AOC_TB);
  let dd = sid(2, CSV_DUTY);
  phase(PHASE_FIGHT);
  const wf = 'enemy_targets_unit_fight';
  const c: Obj = { phase: 'fight', attacker_unit_id: 'U_BOYZ_B', target_unit_ids: ['U_TERMINATOR_SQUAD_A'] };
  const o = offers(2, wf, c);
  for (const id of [tdf, aoc, aocDb, aocTb, dd]) assert.ok(offerIds(o).includes(id), `Boyz target the Terminator Squad: ${id} offered (${offerIds(o)})`);
  const o2 = offers(2, wf, { phase: 'fight', attacker_unit_id: 'U_NOBZ_A', target_unit_ids: ['U_HEAVY_INTERCESSOR_SQUAD_A'] });
  assert.ok(offerIds(o2).includes(aoc) && !offerIds(o2).includes(tdf), `Heavy Intercessors targeted: ARMOUR OF CONTEMPT yes, TDF no: ${offerIds(o2)}`);
  assert.deepEqual(offerTargets(o, aoc), ['U_TERMINATOR_SQUAD_A'], 'only the targeted unit is offered');
  let cp0 = cp(2);
  let r = use(2, tdf, 'U_TERMINATOR_SQUAD_A', { ...c, window_id: wf });
  assert.ok(r.success && cp(2) === cp0 - 2, `USE TACTICAL DREADNOUGHT FORTITUDE succeeds, CP -2: ${r.error ?? ''}`);
  const E = { ctx, state: S };
  assert.equal(getEffectMinusDamage(unit('U_TERMINATOR_SQUAD_A'), E), 1, '-1 D on attacks that target the unit');
  assert.equal(can(2, aoc, 'U_TERMINATOR_SQUAD_A', { ...c, window_id: wf }).can_use, false, '15.01: a second stratagem on the same unit this phase is refused');
  resetUsage();
  cp0 = cp(2);
  r = use(2, aoc, 'U_TERMINATOR_SQUAD_A', { ...c, window_id: wf });
  assert.ok(r.success && cp(2) === cp0 - 1, `USE ARMOUR OF CONTEMPT (Assault Brethren) succeeds, CP -1: ${r.error ?? ''}`);
  assert.equal(getEffectWorsenAp(unit('U_TERMINATOR_SQUAD_A'), E), 1, '-1 AP on attacks that target the unit');
  assert.ok(getEffectMinusDamage(unit('U_HEAVY_INTERCESSOR_SQUAD_A'), E) === 0 && getEffectWorsenAp(unit('U_HEAVY_INTERCESSOR_SQUAD_A'), E) === 0, 'another unit unaffected');
  applyStateChanges(S, ctx.codex.each('on_unit_has_attacked', env(ctx, S), 'U_NOBZ_A'));
  assert.ok(Object.hasOwn(flags('U_TERMINATOR_SQUAD_A'), 'sm11e_tdf_fortitude') && Object.hasOwn(flags('U_TERMINATOR_SQUAD_A'), 'sm11e_aoc'), 'another attacker finishing does not end them');
  applyStateChanges(S, ctx.codex.each('on_unit_has_attacked', env(ctx, S), 'U_BOYZ_B'));
  assert.ok(!Object.hasOwn(flags('U_TERMINATOR_SQUAD_A'), 'sm11e_tdf_fortitude') && !Object.hasOwn(flags('U_TERMINATOR_SQUAD_A'), 'sm11e_aoc'), 'both end once the Boyz have attacked');
  // A/B: -1 D and -1 AP (melee, same seeds).
  const wpn = meleeWeapon('3', '5', '2', '6', '-2');
  let ab = abMelee(board({}, wpn, 3, ['INFANTRY'], {}, 3, 4, 3), board({}, wpn, 3, ['INFANTRY'], { sm11e_tdf_fortitude: { attacker_ids: ['U_ATK'] } }, 3, 4, 3), range(9500, 9530));
  assert.ok(ab[1] < ab[0], `A/B TDF: fewer wounds lost: ${ab}`);
  ab = abMelee(board({}, wpn, 3, ['INFANTRY'], {}, 3, 4, 3), board({}, wpn, 3, ['INFANTRY'], { sm11e_aoc: { attacker_ids: ['U_ATK'] } }, 3, 4, 3), range(9600, 9630));
  assert.ok(ab[1] < ab[0], `A/B ARMOUR OF CONTEMPT: fewer wounds lost: ${ab}`);
  // Shooting window: only in the opponent's Shooting phase.
  resetUsage();
  const ws = 'enemy_targets_unit_shooting';
  const sctx = { phase: 'shooting', attacker_unit_id: 'U_FLASH_GITZ_A', target_unit_ids: ['U_TERMINATOR_SQUAD_A'], window_id: ws };
  assert.ok(can(2, aocDb, 'U_TERMINATOR_SQUAD_A', sctx).can_use, `ARMOUR OF CONTEMPT usable in the opponent's Shooting phase: ${JSON.stringify(can(2, aocDb, 'U_TERMINATOR_SQUAD_A', sctx))}`);
  assert.equal(can(2, dd, 'U_TERMINATOR_SQUAD_A', sctx).can_use, false, 'DUTY IN DEATH never in the Shooting phase');
  stage(ACTIVE);
  phase(PHASE_SHOOTING);
  assert.equal(can(1, sid(1, CSV_TDF), 'U_TERMINATOR_SQUAD_A', { window_id: ws, target_unit_ids: ['U_TERMINATOR_SQUAD_A'], attacker_unit_id: 'U_FLASH_GITZ_A' }).can_use, false, 'TDF refused in your own Shooting phase');
  phase(PHASE_FIGHT);
  assert.ok(can(1, sid(1, CSV_AOC_TB), 'U_TERMINATOR_SQUAD_A', { window_id: wf, target_unit_ids: ['U_TERMINATOR_SQUAD_A'], attacker_unit_id: 'U_BOYZ_B' }).can_use, 'ARMOUR OF CONTEMPT allowed in YOUR Fight phase');
  // DUTY IN DEATH: the Fight On Death mode + roll (FightPhase._ork11e_fod_intercept, 2.15: NOT PORTED).
  stage(REACTIVE);
  dd = sid(2, CSV_DUTY);
  phase(PHASE_FIGHT);
  r = use(2, dd, 'U_TERMINATOR_SQUAD_A', { ...c, window_id: wf });
  assert.ok(r.success, `USE DUTY IN DEATH succeeds: ${r.error ?? ''}`);
  assert.equal(flags('U_TERMINATOR_SQUAD_A').ork11e_fod_mode, 'sm11e_duty_in_death', 'Fight On Death mode written');
  assert.ok(ctx.codex.any('is_fod_mode', env(ctx, S), 'sm11e_duty_in_death'), 'is_fod_mode(sm11e_duty_in_death)');
  // B.fod_roll, as the Godot test (and FightPhase.gd:3135-3136, after SMCodexB.is_fod_mode) calls it.
  const B_fod = (): Obj => fodRoll(S, 'U_TERMINATOR_SQUAD_A', 0);
  assert.deepEqual(B_fod(), { mod: 0, note: '', pass: 4 }, '4+, no modifier without the assault doctrine');
  S.factions['2'].sw11e_doctrine = 'assault';
  assert.equal(Number(B_fod().mod ?? 0), 1, '+1 with the assault doctrine');
  S.factions['2'].sw11e_doctrine = '';
  S.phase_state.fight._ork11e_selected_to_fight.U_TERMINATOR_SQUAD_A = true;
  const selV = dispatcherValidate(env(ctx, S), getStratagem(ctx, S, dd), 2, 'U_TERMINATOR_SQUAD_A', { ...c, window_id: wf });
  assert.ok(!selV.ok && String(selV.reason).includes('selected to fight'), `DUTY IN DEATH refused on a unit already selected to fight: ${JSON.stringify(selV)}`);
  delete S.phase_state.fight._ork11e_selected_to_fight.U_TERMINATOR_SQUAD_A;
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_TERMINATOR_SQUAD_A'), 'ork11e_fod_mode'), 'expiry: the Fight On Death mode is cleared');
});

// ---------------------------------------------------------------------------
// F. Post-shot
// ---------------------------------------------------------------------------

test('F. PURGATION PUSH / SUPPRESSION VOLLEYS / DOMINATION FIRE (unit_has_shot) / HAIL OF VENGEANCE (enemy_has_shot)', () => {
  stage(ACTIVE);
  const pp = sid(1, CSV_PUSH);
  const sv = sid(1, CSV_SUPPRESSION);
  const df = sid(1, CSV_DOMINATION);
  const w = 'unit_has_shot';
  phase(PHASE_SHOOTING);
  const base = { phase: 'shooting', unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hit_unit_ids: ['U_FLASH_GITZ_A'] };
  const o = offers(1, w, base);
  assert.ok(offerIds(o).includes(pp) && offerIds(o).includes(sv) && offerIds(o).includes(df), `Eradicators HB: PURGATION PUSH, SUPPRESSION VOLLEYS, DOMINATION FIRE offered: ${offerIds(o)}`);
  const svE = offerEntry(o, sv, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A');
  assert.deepEqual((svE.secondary?.options ?? []).map((x: Obj) => String(x.id)), ['U_FLASH_GITZ_A'], 'SUPPRESSION VOLLEYS: a secondary pick among the units hit');
  assert.ok(!offerIds(offers(1, w, { ...base, hit_unit_ids: [] })).includes(sv), 'nothing hit: SUPPRESSION / DOMINATION not offered');
  const hbo = offerIds(offers(1, w, { unit_id: 'U_HELLBLASTER_SQUAD_A', hit_unit_ids: ['U_FLASH_GITZ_A'] }));
  assert.ok(!hbo.includes(pp) && hbo.includes(df), `Hellblasters (not GRAVIS): PURGATION PUSH not; DOMINATION yes: ${hbo}`);
  assert.equal(can(1, pp, 'U_HEAVY_INTERCESSOR_SQUAD_A', { window_id: w, unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A', hit_unit_ids: ['U_NOBZ_A'] }).can_use, false, 'PURGATION PUSH not on an engaged GRAVIS unit');
  // The real SHOOT hook (ShootingPhase, 2.13): NOT PORTED. The window use after the shot:
  translate('U_FLASH_GITZ_A', 0, 16);
  const cp0 = cp(1);
  const use1 = use(1, pp, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', { window_id: w, phase: 'shooting', unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hit_unit_ids: ['U_FLASH_GITZ_A'] });
  assert.ok(use1.success && cp(1) === cp0 - 1, `USE PURGATION PUSH succeeds, CP -1: ${use1.error ?? ''}`);
  const fu = use1.followup ?? {};
  assert.ok(fu.type === 'reactive_normal_move' && Number(fu.max_inches) === 5.0 && fu.end_condition === 'within_objective_range', `normal-move follow-up: up to 5", must end within range of an objective: ${JSON.stringify(fu)}`);
  assert.equal(flags('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A').cannot_charge, true, 'not eligible to declare a charge this turn (cannot_charge)');
  assert.ok(ctx.codex.any('embark_blocked', env(ctx, S), unit('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A')), 'not eligible to embark this turn');
  S.meta.active_player = 2;
  assert.equal(ctx.codex.any('embark_blocked', env(ctx, S), unit('U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A')), false, 'the embark block ends with the turn');
  S.meta.active_player = 1;
  // SUPPRESSION VOLLEYS: the battle-shock roll needs the Command phase's effective Leadership (2.11).
  resetUsage();
  assert.throws(
    () => use(1, sv, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', { window_id: w, unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hit_unit_ids: ['U_FLASH_GITZ_A'], secondary_id: 'U_FLASH_GITZ_A' }),
    (e: unknown) => e instanceof UnportedRuleError && /CommandPhase/.test(String((e as Error).message)),
    'SUPPRESSION VOLLEYS: UnportedRuleError naming the Command phase battle-shock dependency',
  );
  // r_sv: with the Command phase service.
  {
    resetUsage();
    delete flags('U_FLASH_GITZ_A').battle_shocked;
    const cpSv = cp(1);
    const r = withCommandPhase(77, () => use(1, sv, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', { window_id: w, unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hit_unit_ids: ['U_FLASH_GITZ_A'], secondary_id: 'U_FLASH_GITZ_A' }));
    assert.ok(r.success && cp(1) === cpSv - 1, `USE SUPPRESSION VOLLEYS succeeds, CP -1: ${r.error ?? ''}`);
    assert.ok(logCount('SUPPRESSION VOLLEYS: ') >= 1 && logCount('battle-shock roll') >= 1, 'Game Log: a battle-shock roll at -1');
    const line = logger.lines.filter((l) => l.includes('SUPPRESSION VOLLEYS: ') && l.includes('makes a battle-shock roll')).at(-1) ?? '';
    const m = /makes a battle-shock roll: \[(\d), (\d)\] -1 = (-?\d+) vs Ld (\d+) — (passed|FAILED, battle-shocked)/.exec(line);
    assert.ok(m !== null, `the roll line: ${line}`);
    const [d1, d2, total, ld] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    assert.equal(total, d1 + d2 - 1, '2D6 -1');
    assert.equal(flags('U_FLASH_GITZ_A').battle_shocked === true, total < ld, 'battle-shocked exactly when the roll fails');
    // -1 applied: over seeds the failure rate is higher than an unmodified test.
    let failsMod = 0;
    let failsPlain = 0;
    const gitz = unit('U_FLASH_GITZ_A');
    for (let sd = 500; sd < 560; sd++) {
      for (const mod of [-1, 0]) {
        delete flags('U_FLASH_GITZ_A').battle_shocked;
        const seeds = new SeedSource({ testModeSeed: sd });
        let g: ReturnType<typeof seeds.make> | null = null;
        const rng = { randi_range: (a: number, b: number): number => (g ??= seeds.make()).randiRange(a, b) };
        const fr = forceBattleShockTest(ctx, S, new Tx(S), 'U_FLASH_GITZ_A', commandPhaseService(ctx)._get_effective_leadership(S, 'U_FLASH_GITZ_A'), rng, mod, 't');
        if (!fr.passed) mod === -1 ? failsMod++ : failsPlain++;
      }
    }
    delete flags('U_FLASH_GITZ_A').battle_shocked;
    assert.ok(failsMod >= failsPlain && failsMod > 0, `the -1 makes battle-shock more likely (${failsMod} vs ${failsPlain} fails / 60)`);
    // Immune (FEARLESS / AND THEY SHALL KNOW NO FEAR, CommandPhase.gd:437): no roll, no change.
    resetUsage();
    const kw = gitz.meta.keywords;
    gitz.meta.keywords = [...(kw ?? []), 'FEARLESS'];
    const before = cloneValue(S.units['U_FLASH_GITZ_A']);
    const ri = withCommandPhase(77, () => use(1, sv, 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', { window_id: w, unit_id: 'U_ERADICATOR_SQUAD_WITH_HEAVY_BOLTERS_A', hit_unit_ids: ['U_FLASH_GITZ_A'], secondary_id: 'U_FLASH_GITZ_A' }));
    assert.ok(ri.success && logCount('is immune to battle-shock — no roll') >= 1, `immune: SUPPRESSION VOLLEYS still used, no roll: ${ri.error ?? ''}`);
    assert.deepEqual(S.units['U_FLASH_GITZ_A'], before, 'immune: the unit is unchanged');
    gitz.meta.keywords = kw;
  }
  // DOMINATION FIRE.
  stage(ACTIVE);
  phase(PHASE_SHOOTING);
  const df2 = sid(1, CSV_DOMINATION);
  const dctx = { window_id: w, unit_id: 'U_HELLBLASTER_SQUAD_A', hit_unit_ids: ['U_FLASH_GITZ_A', 'U_KOMMANDOS_A'], secondary_id: 'U_KOMMANDOS_A' };
  assert.equal(can(1, df2, 'U_HELLBLASTER_SQUAD_A', { ...dctx, secondary_id: 'U_BOYZ_B' }).can_use, false, 'DOMINATION FIRE: an enemy unit not hit is refused');
  const r = use(1, df2, 'U_HELLBLASTER_SQUAD_A', dctx);
  assert.ok(r.success, `USE DOMINATION FIRE on the Kommandos succeeds: ${r.error ?? ''}`);
  const ku = unit('U_KOMMANDOS_A');
  assert.ok(mods(ku, unit('U_HELLBLASTER_SQUAD_A'), false).hit_minus === true && mods(ku, unit('U_HELLBLASTER_SQUAD_A'), true).hit_minus === true, "the Kommandos' attacks have -1 to hit");
  assert.notEqual(mods(unit('U_FLASH_GITZ_A'), unit('U_HELLBLASTER_SQUAD_A'), false).hit_minus, true, 'the Flash Gitz (not picked) are not suppressed');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(suppressedActive(S, ku), 'the end of the Shooting phase does not end the suppression');
  S.meta.active_player = 2;
  assert.ok(suppressedActive(S, ku), "still suppressed in the opponent's turn (same round)");
  S.meta.battle_round = Number(S.meta.battle_round) + 1;
  S.meta.active_player = 1;
  assert.ok(!suppressedActive(S, ku), "ends at the start of P1's next turn");
  S.meta.battle_round = Number(S.meta.battle_round) - 1;
  // HAIL OF VENGEANCE (reactive).
  stage(REACTIVE);
  const hv = sid(2, CSV_HAIL);
  phase(PHASE_SHOOTING);
  const hctx = { phase: 'shooting', attacker_unit_id: 'U_FLASH_GITZ_A', hit_unit_ids: ['U_HELLBLASTER_SQUAD_A'], destroyed_unit_ids: ['U_HELLBLASTER_SQUAD_A'] };
  translate('U_FLASH_GITZ_A', 0, 3);
  assert.ok(offerTargets(offers(2, 'enemy_has_shot', hctx), hv).includes('U_HELLBLASTER_SQUAD_A'), 'HAIL OF VENGEANCE offered on the Hellblasters that lost a model');
  assert.ok(!offerIds(offers(2, 'enemy_has_shot', { ...hctx, destroyed_unit_ids: [] })).includes(hv), '…not when no model was destroyed');
  assert.equal(can(2, hv, 'U_TERMINATOR_SQUAD_A', { window_id: 'enemy_has_shot', attacker_unit_id: 'U_BOYZ_B', destroyed_unit_ids: ['U_TERMINATOR_SQUAD_A'] }).can_use, false, '…not on an engaged unit (normal shooting)');
  // The real shot / enemy_has_shot window (ShootingPhase, 2.13) and the follow-up shot: NOT PORTED.
  const c2 = cp(2);
  const hu = use(2, hv, 'U_HELLBLASTER_SQUAD_A', { ...hctx, window_id: 'enemy_has_shot' });
  assert.ok(hu.success && cp(2) === c2 - 2, `USE HAIL OF VENGEANCE succeeds, CP -2: ${hu.error ?? ''}`);
  assert.deepEqual(hu.followup, { type: 'shoot', unit_id: 'U_HELLBLASTER_SQUAD_A', forced_target_id: 'U_FLASH_GITZ_A', source: 'HAIL OF VENGEANCE' }, 'the Hellblasters shoot back at the Flash Gitz (follow-up)');
  assert.ok(logCount('HAIL OF VENGEANCE') >= 1, 'the log names HAIL OF VENGEANCE');
});

// ---------------------------------------------------------------------------
// G. Movement
// ---------------------------------------------------------------------------

test('G. STAND UNYIELDING / UPSTOPPABLE ADVANCE / MASTERFUL TACTICS', () => {
  stage(ACTIVE);
  const su = sid(1, CSV_STAND);
  phase(PHASE_MOVEMENT);
  applyStateChanges(S, checkAllObjectives(S, ctx).changes);
  const o = offers(1, 'movement_phase_end', { phase: 'movement' });
  const t = offerTargets(o, su);
  assert.ok(t.includes('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A'), `STAND UNYIELDING offered on the Eradicators (GRAVIS, on obj_home_2): ${t} control ${JSON.stringify(S.mission_manager.objective_control_state)}`);
  assert.ok(!t.includes('U_ASSAULT_INTERCESSOR_SQUAD_A'), '…not on the Assault Intercessors (not GRAVIS)');
  const e = offerEntry(o, su, 'U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A');
  assert.deepEqual((e.secondary?.options ?? []).map((x: Obj) => String(x.id)), ['obj_home_2'], 'secondary objective pick = obj_home_2');
  let cp0 = cp(1);
  const r = use(1, su, 'U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', { window_id: 'movement_phase_end', secondary_id: 'obj_home_2' });
  assert.ok(r.success && cp(1) === cp0 - 1, `USE STAND UNYIELDING succeeds, CP -1: ${r.error ?? ''}`);
  assert.equal(objectiveSecuredBy(S, 'obj_home_2'), 1, 'obj_home_2 is secured by P1');
  stage(REACTIVE);
  phase(PHASE_MOVEMENT);
  assert.equal(can(2, sid(2, CSV_STAND), 'U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A', { window_id: 'movement_phase_end', secondary_id: 'obj_home_2' }).can_use, false, "STAND UNYIELDING refused in the opponent's Movement phase");
  // UPSTOPPABLE ADVANCE — the real BEGIN_NORMAL_MOVE opens unit_selected_to_move (on a copy).
  stage(ACTIVE);
  const ua = sid(1, CSV_UPSTOPPABLE);
  {
    const T = cloneValue(S);
    const pctx = phaseCtx({ logger });
    enterPhase(pctx, T, PHASE_MOVEMENT);
    declineWindows(pctx, T, 6);
    const r2 = act(pctx, T, { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_BALLISTUS_DREADNOUGHT_A', player: 1 });
    const pend = getPendingStratagemWindow(T) ?? {};
    assert.ok(String(pend.window_id ?? '') === 'unit_selected_to_move' && offerIds(pend.offers ?? []).includes(ua), `BEGIN_NORMAL_MOVE Ballistus opens unit_selected_to_move with UPSTOPPABLE ADVANCE: ${r2.error ?? JSON.stringify(r2.errors ?? '')} / ${pend.window_id}`);
  }
  phase(PHASE_MOVEMENT);
  const mctx0 = { phase: 'movement', unit_id: 'U_BALLISTUS_DREADNOUGHT_A', move_type: 'normal' };
  assert.ok(offerIds(offers(1, 'unit_selected_to_move', mctx0)).includes(ua), 'unit_selected_to_move offers UPSTOPPABLE ADVANCE on the Ballistus');
  cp0 = cp(1);
  const u = use(1, ua, 'U_BALLISTUS_DREADNOUGHT_A', { ...mctx0, window_id: 'unit_selected_to_move' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE UPSTOPPABLE ADVANCE succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(flags('U_BALLISTUS_DREADNOUGHT_A').ork11e_mobile, true, 'MOBILE grant ork11e_mobile');
  assert.equal(can(1, ua, 'U_HELLBLASTER_SQUAD_A', { window_id: 'unit_selected_to_move', unit_id: 'U_HELLBLASTER_SQUAD_A' }).can_use, false, 'not on a non-DREADNOUGHT unit');
  phaseEnd(PHASE_MOVEMENT);
  assert.ok(!Object.hasOwn(flags('U_BALLISTUS_DREADNOUGHT_A'), 'ork11e_mobile'), 'expiry: MOBILE removed at the end of the phase');
  phase(PHASE_CHARGE);
  assert.ok(offerIds(offers(1, 'unit_declares_charge', { phase: 'charge', unit_id: 'U_BALLISTUS_DREADNOUGHT_A', target_unit_ids: ['U_KOMMANDOS_A'] })).includes(ua), 'unit_declares_charge: offered on a DREADNOUGHT');
  // MASTERFUL TACTICS (reactive).
  stage(REACTIVE);
  const mt = sid(2, CSV_MASTERFUL);
  phase(PHASE_MOVEMENT);
  translate('U_KOMMANDOS_A', 12, 14);
  const dK = groupDistanceInches(S, 'U_HELLBLASTER_SQUAD_A', 'U_KOMMANDOS_A');
  const mctx = { phase: 'movement', enemy_unit_id: 'U_KOMMANDOS_A', move_type: 'normal' };
  const mo = offers(2, 'enemy_ended_move', mctx);
  assert.ok(offerTargets(mo, mt).includes('U_HELLBLASTER_SQUAD_A'), `MASTERFUL TACTICS offered on the Hellblasters (within 8"): ${dK.toFixed(2)} ${offerTargets(mo, mt)}`);
  assert.ok(!offerTargets(mo, mt).includes('U_TERMINATOR_SQUAD_A'), '…not on the engaged Terminator Squad');
  assert.ok(!offerTargets(mo, mt).includes('U_REDEMPTOR_DREADNOUGHT_A'), '…not on the Redemptor (not INFANTRY/MOUNTED)');
  assert.ok(!offerTargets(mo, mt).includes('U_ERADICATOR_SQUAD_WITH_MELTA_RIFLES_A'), '…not on a unit more than 8" away (Eradicators)');
  S.factions['2'].sw11e_doctrine = 'tactical';
  cp0 = cp(2);
  const um = use(2, mt, 'U_HELLBLASTER_SQUAD_A', { ...mctx, window_id: 'enemy_ended_move' });
  assert.ok(um.success && cp(2) === cp0 - 1, `USE MASTERFUL TACTICS succeeds, CP -1: ${um.error ?? ''}`);
  assert.ok(um.followup?.type === 'reactive_normal_move' && Number(um.followup?.max_inches) === 6.0, `tactical doctrine: a normal move of up to 6" (no roll): ${JSON.stringify(um.followup)}`);
  S.factions['2'].sw11e_doctrine = '';
  assert.ok(logCount('MASTERFUL TACTICS') >= 1, 'the log names MASTERFUL TACTICS');
});

// ---------------------------------------------------------------------------
// H. ARMOURED IMPACT / ADAMANTINE TERROR / GUNSHIP EXTRACTION
// ---------------------------------------------------------------------------

test('H. ARMOURED IMPACT / ADAMANTINE TERROR / GUNSHIP EXTRACTION', () => {
  stage(ACTIVE);
  const ai = sid(1, CSV_IMPACT);
  const at = sid(1, CSV_ADAMANTINE);
  phase(PHASE_CHARGE);
  const o = offers(1, 'unit_ended_charge_move', { phase: 'charge', unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A' });
  assert.ok(offerTargets(o, ai).includes('U_HEAVY_INTERCESSOR_SQUAD_A'), `ARMOURED IMPACT offered on the Heavy Intercessors: ${offerIds(o)}`);
  const e = offerEntry(o, ai, 'U_HEAVY_INTERCESSOR_SQUAD_A');
  assert.deepEqual((e.secondary?.options ?? []).map((x: Obj) => String(x.id)), ['U_NOBZ_A'], `secondary pick: the Nobz: ${JSON.stringify(e)}`);
  assert.ok(!offerIds(offers(1, 'unit_ended_charge_move', { phase: 'charge', unit_id: 'U_TERMINATOR_SQUAD_A' })).includes(ai), 'not on the Terminator Squad (not GRAVIS)');
  const n0 = wounds('U_NOBZ_A');
  let cp0 = cp(1);
  const r = use(1, ai, 'U_HEAVY_INTERCESSOR_SQUAD_A', { window_id: 'unit_ended_charge_move', unit_id: 'U_HEAVY_INTERCESSOR_SQUAD_A', secondary_id: 'U_NOBZ_A' });
  assert.ok(r.success && cp(1) === cp0 - 1, `USE ARMOURED IMPACT succeeds, CP -1: ${r.error ?? ''}`);
  assert.ok(wounds('U_NOBZ_A') < n0 && logCount('ARMOURED IMPACT') >= 1, `mortal wounds dealt to the Nobz (one D6 per engaged model, 3+): ${n0} -> ${wounds('U_NOBZ_A')}`);
  // ADAMANTINE TERROR (fight_phase_start, either player's).
  phase(PHASE_FIGHT);
  const fo = offers(1, 'fight_phase_start', { phase: 'fight' });
  assert.ok(offerTargets(fo, at).includes('U_REDEMPTOR_DREADNOUGHT_A'), `ADAMANTINE TERROR offered on the Redemptor: ${offerTargets(fo, at)}`);
  assert.ok(!offerTargets(fo, at).includes('U_BALLISTUS_DREADNOUGHT_A'), '…not on the unengaged Ballistus');
  assert.throws(
    () => use(1, at, 'U_REDEMPTOR_DREADNOUGHT_A', { window_id: 'fight_phase_start' }),
    (err: unknown) => err instanceof UnportedRuleError && /CommandPhase/.test(String((err as Error).message)),
    'ADAMANTINE TERROR: the battle-shock roll raises UnportedRuleError (Command phase, 2.11)',
  );
  {
    resetUsage();
    delete flags('U_MEGANOBZ_A').battle_shocked;
    const n = logCount('ADAMANTINE TERROR: ');
    const r2 = withCommandPhase(77, () => use(1, at, 'U_REDEMPTOR_DREADNOUGHT_A', { window_id: 'fight_phase_start' }));
    assert.ok(r2.success, `USE ADAMANTINE TERROR succeeds: ${r2.error ?? ''}`);
    assert.ok(logCount('ADAMANTINE TERROR: ') > n && logCount('Meganobz') >= 1, 'the Meganobz made a battle-shock roll at -1 (Game Log)');
    const line = logger.lines.filter((l) => l.includes('ADAMANTINE TERROR: ') && l.includes('battle-shock roll')).at(-1) ?? '';
    const m = /\[(\d), (\d)\] -1 = (-?\d+) vs Ld (\d+)/.exec(line);
    assert.ok(m !== null, `the roll line: ${line}`);
    assert.equal(flags('U_MEGANOBZ_A').battle_shocked === true, Number(m[3]) < Number(m[4]), 'battle-shocked exactly when the roll fails');
  }
  stage(REACTIVE);
  phase(PHASE_FIGHT);
  assert.ok(offerTargets(offers(2, 'fight_phase_start', { phase: 'fight' }), sid(2, CSV_ADAMANTINE)).includes('U_REDEMPTOR_DREADNOUGHT_A'), "ADAMANTINE TERROR also in the opponent's Fight phase");
  // GUNSHIP EXTRACTION (end of the opponent's Fight phase).
  const ge = sid(2, CSV_GUNSHIP);
  phase(PHASE_FIGHT);
  const gt = offerTargets(offers(2, 'fight_phase_end', { phase: 'fight' }), ge);
  assert.ok(gt.includes('U_TERMINATOR_ASSAULT_SQUAD_A'), `GUNSHIP EXTRACTION offered on the unengaged Terminator Assault Squad: ${gt}`);
  assert.ok(!gt.includes('U_TERMINATOR_SQUAD_A'), '…not on the engaged Terminator Squad');
  assert.ok(!gt.includes('U_HELLBLASTER_SQUAD_A'), '…not on the Hellblasters (not TERMINATOR)');
  cp0 = cp(2);
  const u = use(2, ge, 'U_TERMINATOR_ASSAULT_SQUAD_A', { window_id: 'fight_phase_end', phase: 'fight' });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE GUNSHIP EXTRACTION succeeds, CP -1: ${u.error ?? ''}`);
  // The placement in strategic reserves is FightPhase's follow-up (2.15): NOT PORTED; the follow-up:
  assert.deepEqual(u.followup, { type: 'strategic_reserves', unit_id: 'U_TERMINATOR_ASSAULT_SQUAD_A', source: 'GUNSHIP EXTRACTION' }, 'strategic_reserves follow-up');
  stage(ACTIVE);
  phase(PHASE_FIGHT);
  assert.equal(can(1, sid(1, CSV_GUNSHIP), 'U_TERMINATOR_ASSAULT_SQUAD_A', { window_id: 'fight_phase_end' }).can_use, false, 'GUNSHIP EXTRACTION refused at the end of your own Fight phase');
});

// ---------------------------------------------------------------------------
// UPSTOPPABLE ADVANCE AI score: SMCodexBAction._mobile_helps (:792) reads
// TerrainManager.terrain_features (height / dense) — a dense blocker between
// the unit and its destination that MOBILE passes.
// ---------------------------------------------------------------------------

test('UPSTOPPABLE ADVANCE: _mobile_helps sees a dense blocker (TerrainManager.can_move_through_11e)', () => {
  stage(ACTIVE);
  const uid = 'U_BALLISTUS_DREADNOUGHT_A';
  const dest = 'U_FLASH_GITZ_A';
  const centre = (id: string): { x: number; y: number } => {
    const ms = (unit(id).models as Obj[]).filter((m) => m.alive !== false && m.position);
    return { x: ms.reduce((a, m) => a + Number(m.position.x), 0) / ms.length, y: ms.reduce((a, m) => a + Number(m.position.y), 0) / ms.length };
  };
  const a = centre(uid);
  const b = centre(dest);
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const ruin = (height: string): Obj => ({
    id: 'z5_ruin', type: 'ruins', height_category: height, piece_class: 'obstacle',
    polygon: [{ x: mid.x - 20, y: mid.y - 20 }, { x: mid.x + 20, y: mid.y - 20 }, { x: mid.x + 20, y: mid.y + 20 }, { x: mid.x - 20, y: mid.y + 20 }],
  });
  S.board = S.board ?? {};
  const kws = (unit(uid).meta.keywords ?? []).map((k: unknown) => String(k).toUpperCase());
  assert.ok(!kws.includes('INFANTRY') && !kws.includes('MOBILE'), `the Ballistus does not already pass dense terrain: ${kws}`);
  S.board.terrain_features = [];
  assert.equal(mobileHelps(S, uid, dest), false, 'open ground: MOBILE does not help');
  S.board.terrain_features = [ruin('tall')];
  assert.equal(mobileHelps(S, uid, dest), true, 'a tall dense ruin across the line: blocked without MOBILE, passable with it');
  const score = smCodexBAction.aiScore!(env(ctx, S), getStratagem(ctx, S, sid(1, CSV_UPSTOPPABLE)), 1, uid, 'unit_selected_to_move', { target_unit_ids: [dest] });
  assert.equal(score, 2.2, 'UPSTOPPABLE ADVANCE AI score 2.2 with the blocker');
  S.board.terrain_features = [ruin('low')];
  assert.equal(mobileHelps(S, uid, dest), false, 'a low (1.5") ruin is not a solid blocker');
});

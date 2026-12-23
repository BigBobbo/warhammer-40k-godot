// Port of 40k/tests/test_sw11e_stratagems.gd: the 12 Codex: Space Marines
// (11e) SPACE WOLVES detachment stratagems (SWCodex11e + SWCodexCombat /
// SWCodexMovement / SWCodexCommand, src/codex/space_wolves), driven through
// the stratagem framework (src/stratagems: offers / can_use / use / expiry ->
// ctx.codex -> SW_DISPATCHER) against the real Godot fixtures
//   sw11e_s3_active   P1 Space Wolves ACTIVE vs P2 Orks
//   sw11e_s3_reactive P1 Orks ACTIVE vs P2 Space Wolves
// (the Space Wolves player gets all three detachments, set in-test).
//
// NOT PORTED (and why) — each Godot check that needs code no session has
// ported yet; the equivalent framework / hook check is ported where one exists:
//   - the "real hook" phase drives of phases not on this branch:
//     SELECT_FIGHTER / END_PILE_IN (FightPhase, 2.15), SHOOT +
//     ORK11E_REACTIVE_MOVE_AUTO/CONFIRM + the defender's reactive dialog
//     (_check_reactive_stratagems / USE_REACTIVE_STRATAGEM) (ShootingPhase,
//     2.13), CO-ORDINATED STRIKE's strategic-reserves placement (the FightPhase
//     follow-up): the window offers, the use and the follow-up dicts are
//     asserted instead. END_COMMAND opening command_phase_main and
//     BEGIN_NORMAL_MOVE opening unit_selected_to_move are window opens of the
//     ported Command / Movement phases: the framework's offers for the same
//     window are asserted (the phase-opened window is the same getWindowOffers
//     call);
//   - MovementPhase._terrain_rule_keywords: its TS twin is the charge / move
//     terrain keyword set (rules/charge.ts chargeTerrainKeywords reads the same
//     ork11e_mobile grant) — asserted through canMoveThrough11e's MOBILE pass;
//   - the GameEventLog (UI) line counts: the logger lines are asserted;
//   - section I (AIDecisionMaker.decide_window_stratagem, AIPlayer): Phase 4;
//     the SWCodex11e.ai_score values it ranks are asserted.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codexDispatcherFor } from '../src/codex/dispatcher.ts';
import { codexDispatchers } from '../src/codex/stratagem-dispatchers.ts';
import * as SW from '../src/codex/space_wolves/codex.ts';
import { swCodexCombat } from '../src/codex/space_wolves/codex-combat.ts';
import { swCodexMovement } from '../src/codex/space_wolves/codex-movement.ts';
import { swCodexCommand } from '../src/codex/space_wolves/codex-command.ts';
import { doctrineActiveId, groupDistanceInches, groupEdgeDistanceInches, groupPoints } from '../src/codex/astartes/common.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';
import { cloneValue } from '../src/core/diff.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot, resolveShootUntilWounds } from '../src/attack/ranged.ts';
import { getEffectMinusDamage, hasEffectPrecisionMelee } from '../src/effects/query.ts';
import { getUnitFnpVs } from '../src/damage/fnp.ts';
import { applyMortalWounds } from '../src/damage/mortal-wounds.ts';
import { applyWoundModifiers, HitModifier, WoundModifier } from '../src/rules/modifiers.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { canMoveThrough11e } from '../src/geometry/terrain.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { GodotRng } from '../src/rng/pcg32.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { canUseStratagem, getFactionStratagemsForPlayer, getStratagem, getWindowOffers, loadFactionStratagems, onPhaseEnd, onTurnStart, useStratagem } from '../src/stratagems/index.ts';
import { openStratagemWindow, validateWindowAction, windowCtx } from '../src/engine/windows/index.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { env, flagsOf, loadFixture, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const ACTIVE = 'sw11e_s3_active';
const REACTIVE = 'sw11e_s3_reactive';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_FIGHT = 10;
const PX = 40.0;
const DETS = ['Saga of the Great Wolf', 'Champions of Fenris', 'Saga of the Beastslayer'];

const CSV_BIRTH = 'birth-of-a-saga-champions-of-fenris';
const CSV_HEROIC = 'heroic-resolve-champions-of-fenris';
const CSV_GUIDANCE = 'champions-guidance-champions-of-fenris';
const CSV_UNBRIDLED = 'unbridled-ferocity-saga-of-the-beastslayer';
const CSV_STRIKE = 'co-ordinated-strike-saga-of-the-beastslayer';
const CSV_IMPET = 'impetuosity-saga-of-the-beastslayer';
const CSV_INSTINCTS = 'battle-instincts-saga-of-the-great-wolf';
const CSV_GRIMNAR = 'grimnars-command-saga-of-the-great-wolf';
const CSV_FEROCITY = 'fenrisian-ferocity-saga-of-the-great-wolf';
const CSV_FANGS = 'fangs-of-the-pack-saga-of-the-great-wolf';
const CSV_TOTEMS = 'wolf-totems-saga-of-the-great-wolf';
const CSV_EYE = 'eye-of-the-pack-saga-of-the-great-wolf';

const EXPECTED_WINDOWS: Obj = {
  [CSV_BIRTH]: ['command_phase_main'],
  [CSV_HEROIC]: ['enemy_targets_unit_shooting', 'enemy_targets_unit_fight'],
  [CSV_GUIDANCE]: ['unit_selected_to_fight'],
  [CSV_UNBRIDLED]: ['unit_selected_to_fight'],
  [CSV_STRIKE]: ['fight_phase_end'],
  [CSV_IMPET]: ['enemy_has_shot'],
  [CSV_INSTINCTS]: ['enemy_has_shot'],
  [CSV_GRIMNAR]: ['command_phase_main'],
  [CSV_FEROCITY]: ['unit_selected_to_move', 'unit_declares_charge'],
  [CSV_FANGS]: ['unit_selected_to_fight'],
  [CSV_TOTEMS]: [],
  [CSV_EYE]: ['unit_selected_to_shoot', 'unit_selected_to_fight'],
};

// ---------------------------------------------------------------------------
// harness (the Godot test's helpers)
// ---------------------------------------------------------------------------

const logger = recordingLogger();
const ctx = smCtx({ logger, seeds: new SeedSource({ testModeSeed: 7 }) });
ctx.stratagemRules = {
  is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board),
  check_units_in_engagement_range: (a: Obj, b: Obj, board: Obj) => checkUnitsInEngagementRange(a, b, board),
  make_rng: () => {
    const r = ctx.seeds.make();
    return { roll_d6: (n: number) => r.rollD6(n) };
  },
};

let S: Obj = {};

/** _stage_fixture: load, the SW player takes the three detachments, faction stratagems loaded, usage reset. */
function stage(fixture: string): Obj {
  S = loadFixture(fixture);
  const sw = fixture === ACTIVE ? 1 : 2;
  const f = S.factions[String(sw)];
  f.detachment = DETS[0];
  f.detachments = [...DETS];
  S.stratagem_manager.player_faction_stratagems[String(sw)] = loadFactionStratagems(ctx, S, sw).map((s) => String(s.id));
  resetUsage();
  return S;
}

function resetUsage(cp = 6): void {
  S.stratagem_manager.usage_history = { '1': [], '2': [] };
  S.stratagem_manager.active_effects = [];
  S.players['1'].cp = cp;
  S.players['2'].cp = cp;
}

/** _phase: reset usage and enter the phase (meta.phase + a fresh phase_state; TEST SETUP standing in for the phase enter). */
function phase(p: number): void {
  resetUsage();
  S.meta.phase = p;
  S.phase_state = { phase: p, fight: { units_that_fought: [], active_fighter_id: '', _ork11e_selected_to_fight: {} } };
}

function sid(player: number, csv: string): string {
  for (const s of getFactionStratagemsForPlayer(ctx, S, player)) if (String(s.csv_id ?? '') === csv) return String(s.id);
  return '';
}

const cp = (p: number): number => Number(S.players[String(p)].cp);
const unit = (uid: string): Obj => unitOf(S, uid);
const flags = (uid: string): Obj => flagsOf(S, uid);
const keywords = (uid: string): string[] => (unit(uid).meta?.keywords ?? []).map((k: unknown) => String(k).toUpperCase());
const offers = (player: number, windowId: string, wctx: Obj): Obj[] => getWindowOffers(ctx, S, player, windowId, wctx) as Obj[];
const offerIds = (o: Obj[]): string[] => o.map((x) => String(x.stratagem_id ?? ''));
const offerTargets = (o: Obj[], id: string): string[] => (o.find((x) => x.stratagem_id === id)?.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
const offerEntry = (o: Obj[], id: string, uid: string): Obj => (o.find((x) => x.stratagem_id === id)?.targets ?? []).find((t: Obj) => t.unit_id === uid) ?? {};
const can = (p: number, id: string, target = '', c: Obj = {}): Obj => canUseStratagem(ctx, S, p, id, target, c) as unknown as Obj;
const use = (p: number, id: string, target: string, c: Obj = {}): Obj => useStratagem(ctx, S, new Tx(S), p, id, target, c) as Obj;
const phaseEnd = (p: number): void => {
  onPhaseEnd(ctx, S, new Tx(S), p);
};
const turnStart = (p: number): void => {
  onTurnStart(ctx, S, new Tx(S), p);
};
const logCount = (fragment: string): number => logger.lines.filter((l) => l.includes(fragment)).length;
const E = (): ReturnType<typeof env> => env(ctx, S);

function translate(uid: string, dxIn: number, dyIn: number): void {
  for (const m of unit(uid).models ?? []) if (m.position) m.position = { x: Number(m.position.x) + dxIn * PX, y: Number(m.position.y) + dyIn * PX };
}

const meleeWeapon = (ws: string, s: string, d: string, a = '4', rules = ''): Obj => ({ name: 'Test Blade', type: 'Melee', range: 'Melee', attacks: a, weapon_skill: ws, strength: s, ap: '0', damage: d, special_rules: rules });

/** _melee_board: attackers U_ATK (owner 1) vs four U_TGT models (owner 2). */
function meleeBoard(attFlags: Obj, attKw: string[], weapon: Obj, nAtt: number, tgtT: number, tgtFlags: Obj = {}, tgtSave = 7, tgtWounds = 3): Obj {
  const atk: Obj[] = [];
  for (let i = 0; i < nAtt; i++) atk.push({ id: `ma${i}`, position: { x: 10.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: 3, current_wounds: 3 });
  const tgt: Obj[] = [];
  for (let i = 0; i < 4; i++) tgt.push({ id: `mt${i}`, position: { x: 30.0, y: 10.0 + i * 30 }, base_mm: 32, base_type: 'circular', alive: true, wounds: tgtWounds, current_wounds: tgtWounds });
  return {
    units: {
      U_ATK: { id: 'U_ATK', owner: 1, meta: { name: 'Attackers', keywords: attKw, stats: { toughness: 4, save: 6, wounds: 3 }, abilities: [], weapons: [weapon] }, flags: attFlags, models: atk },
      U_TGT: { id: 'U_TGT', owner: 2, meta: { name: 'Targets', keywords: ['INFANTRY'], stats: { toughness: tgtT, save: tgtSave, wounds: tgtWounds }, abilities: [] }, flags: tgtFlags, models: tgt },
    },
    meta: { phase: 10, active_player: 1, battle_round: 2 },
  };
}

const loadout = (): never => ctx.data.loadout as never;

function melee(bd: Obj, seed: number): Obj {
  return resolveMeleeAttacks(createAttackEnv(ctx, bd, loadout()), { type: 'FIGHT', actor_unit_id: 'U_ATK', payload: { assignments: [{ attacker: 'U_ATK', target: 'U_TGT', weapon: 'Test Blade' }] } }, bd, new GodotRng(BigInt(seed))) as Obj;
}

function block(result: Obj, ctxName: string): Obj {
  return (result.dice ?? []).find((d: Obj) => String(d.context ?? '') === ctxName) ?? {};
}

function sumSuccesses(dice: Obj[], c: string): number {
  return dice.filter((b) => String(b.context ?? '') === c).reduce((n, b) => n + Number(b.successes ?? 0), 0);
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

/** _ab: [hits_off, hits_on, wounds_off, wounds_on, lost_off, lost_on] over seeds. */
function ab(off: Obj, on: Obj, seeds: number[]): number[] {
  const out = [0, 0, 0, 0, 0, 0];
  for (const sd of seeds) {
    const a = melee(cloneValue(off) as Obj, sd);
    const b = melee(cloneValue(on) as Obj, sd);
    out[0] += Number(block(a, 'hit_roll_melee').successes ?? 0);
    out[1] += Number(block(b, 'hit_roll_melee').successes ?? 0);
    out[2] += Number(block(a, 'wound_roll_melee').successes ?? 0);
    out[3] += Number(block(b, 'wound_roll_melee').successes ?? 0);
    out[4] += woundsLost(a, off);
    out[5] += woundsLost(b, on);
  }
  return out;
}

const range = (a: number, b: number): number[] => Array.from({ length: b - a }, (_, i) => a + i);

// ---------------------------------------------------------------------------
// A. registry / data
// ---------------------------------------------------------------------------

test('A. registry / data: 12 ids implemented, windows, pinned bits, REROLL_ONES_TWOS, non-SW refused', () => {
  stage(ACTIVE);
  const impl = SW.SW_DISPATCHER.allImplementedIds();
  assert.ok(SW.SW_DISPATCHER.allRegisteredIds().length === 12 && impl.length === 12, `12 csv ids registered and implemented: ${impl}`);
  const all = codexDispatchers(DATA.stratagems.core);
  let loaded = 0;
  for (const s of getFactionStratagemsForPlayer(ctx, S, 1)) {
    if (!SW.SW_DISPATCHER.handles(s)) continue;
    loaded += 1;
    const csv = String(s.csv_id ?? '');
    assert.ok(s.implemented === true && SW.SW_DISPATCHER.isRegistered(s) && codexDispatcherFor(s, all) === SW.SW_DISPATCHER, `${csv}: implemented, marker custom:sw11e`);
    assert.ok(ctx.codex.any('handles', E(), s), `${csv}: ctx.codex handles`);
    assert.deepEqual(s.timing?.windows ?? [], EXPECTED_WINDOWS[csv], `${csv} windows`);
  }
  assert.equal(loaded, 12, 'all 12 Space Wolves stratagems loaded for P1 (3 detachments)');
  assert.equal(WoundModifier.REROLL_ONES_TWOS, SW.WOUND_REROLL_ONES_TWOS, 'WoundModifier.REROLL_ONES_TWOS pinned at 16');
  assert.ok(HitModifier.REROLL_ONES === SW.HIT_REROLL_ONES && WoundModifier.REROLL_ONES === SW.WOUND_REROLL_ONES, 'HitModifier / WoundModifier REROLL_ONES pinned at 1');
  // REROLL_ONES_TWOS semantics (apply_wound_modifiers): 1 and 2 re-rolled, a 2 that wounds (2+) kept.
  const rng = new GodotRng(5n);
  assert.ok(applyWoundModifiers(1, 16, 4, rng).rerolled, 're-roll 1s and 2s: a 1 is re-rolled');
  assert.ok(applyWoundModifiers(2, 16, 4, rng).rerolled, 're-roll 1s and 2s: a 2 is re-rolled vs 4+');
  assert.ok(!applyWoundModifiers(2, 16, 2, rng).rerolled, 're-roll 1s and 2s: a 2 that wounds (2+) is kept');
  assert.ok(!applyWoundModifiers(3, 16, 5, rng).rerolled, 're-roll 1s and 2s: a 3 is kept');
  const strat = getStratagem(ctx, S, sid(1, CSV_TOTEMS));
  const v = SW.validate(E(), strat, 2, 'U_BOYZ_B', {});
  assert.ok(!v.ok && String(v.reason).includes('Space Wolves'), `a non-Space Wolves army is refused: ${JSON.stringify(v)}`);
  // the groups own the 12 ids (SWCodex11e._groups order)
  assert.deepEqual([...swCodexCombat.ids, ...swCodexMovement.ids, ...swCodexCommand.ids].sort(), SW.SW_DISPATCHER.allRegisteredIds().sort());
});

// ---------------------------------------------------------------------------
// B. GRIMNAR'S COMMAND + BIRTH OF A SAGA
// ---------------------------------------------------------------------------

test("B. GRIMNAR'S COMMAND + BIRTH OF A SAGA (command_phase_main): variants, doctrine keys, CHARACTER, re-offer, once per phase, expiry", () => {
  stage(ACTIVE);
  const gc = sid(1, CSV_GRIMNAR);
  const bs = sid(1, CSV_BIRTH);
  assert.ok(gc !== '' && bs !== '', 'both loaded');
  phase(PHASE_COMMAND);
  const o = offers(1, 'command_phase_main', { phase: 'command' });
  const gcT = offerTargets(o, gc);
  const bsT = offerTargets(o, bs);
  assert.ok(gcT.includes('U_GREY_HUNTERS_B'), `GRIMNAR'S COMMAND offered on Grey Hunters B: ${gcT}`);
  assert.ok(!gcT.includes('U_VENERABLE_DREADNOUGHT_A'), "GRIMNAR'S COMMAND not on the Venerable Dreadnought (VEHICLE)");
  const entry = offerEntry(o, gc, 'U_GREY_HUNTERS_B');
  assert.ok((entry.variants ?? []).length === 3 && entry.require_variant === true, "GRIMNAR'S COMMAND offers the three doctrines, a choice required");
  assert.ok(bsT.includes('U_GREY_HUNTERS_B'), `BIRTH OF A SAGA offered on Grey Hunters B: ${bsT}`);
  assert.ok(!bsT.includes('U_LOGAN_GRIMNAR_A'), 'BIRTH OF A SAGA not on Logan Grimnar (already CHARACTER)');
  assert.ok(!bsT.includes('U_VENERABLE_DREADNOUGHT_A'), 'BIRTH OF A SAGA not on the Venerable Dreadnought (VEHICLE)');
  assert.ok(!offerIds(offers(2, 'command_phase_main', { phase: 'command' })).includes(gc), 'not offered to P2 (Orks)');
  assert.ok(!offerIds(offers(1, 'unit_selected_to_move', { unit_id: 'U_GREY_HUNTERS_B', move_type: 'normal' })).includes(gc), 'not offered in another window');
  const panel = can(1, gc);
  assert.ok(!panel.can_use && String(panel.reason).includes('Command phase'), `S panel: offered automatically in the Command phase: ${JSON.stringify(panel)}`);
  const wctx = { window_id: 'command_phase_main', phase: 'command' };
  // The window the phase opens (human seat: it pauses) refuses a use without a doctrine choice
  // (BasePhase._validate_window_action require_variant, src/engine/windows validateWindowAction).
  openStratagemWindow(windowCtx(ctx, S, new Tx(S), { phaseType: PHASE_COMMAND, executeFollowup: () => false }), 1, 'command_phase_main', { phase: 'command' }, '');
  const none = validateWindowAction(S, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'command_phase_main', stratagem_id: gc, target_unit_id: 'U_GREY_HUNTERS_B' });
  assert.ok(!none.valid && String(none.errors![0]).includes('needs one of its options to be chosen'), `GRIMNAR'S COMMAND without a doctrine choice refused: ${JSON.stringify(none)}`);
  const withV = validateWindowAction(S, { type: 'USE_WINDOW_STRATAGEM', player: 1, window_id: 'command_phase_main', stratagem_id: gc, target_unit_id: 'U_GREY_HUNTERS_B', context: { variant_id: 'assault' } });
  assert.ok(withV.valid, `…accepted with the Assault Doctrine chosen: ${JSON.stringify(withV)}`);
  delete S.phase_state.base._window_pending;
  let cp0 = cp(1);
  let u = use(1, gc, 'U_GREY_HUNTERS_B', { ...wctx, variant_id: 'assault' });
  assert.ok(u.success, `USE GRIMNAR'S COMMAND (Assault Doctrine) succeeds: ${u.error ?? ''}`);
  assert.equal(cp(1), cp0 - 1, 'CP -1');
  const f = flags('U_GREY_HUNTERS_B');
  assert.ok(f.sw11e_doctrine === 'assault' && Number(f.sw11e_doctrine_expires_player) === 1, `per-unit doctrine keys written (SWCommon contract): ${JSON.stringify(f)}`);
  assert.ok(doctrineActiveId(S, 'U_GREY_HUNTERS_B', 'assault') && !doctrineActiveId(S, 'U_GREY_HUNTERS_B', 'devastator'), 'SWCommon.doctrine_active: assault yes, devastator no');
  assert.ok(!doctrineActiveId(S, 'U_WOLF_GUARD_TERMINATORS_A', 'assault'), 'another unit: no doctrine');
  assert.ok(logCount("GRIMNAR'S COMMAND") >= 1 && logCount('Assault Doctrine') >= 1, 'the log names the stratagem and the doctrine');
  assert.deepEqual(u.followup, { type: 'ork11e_reoffer', player: 1, window_id: 'command_phase_main', ctx: { phase: 'command' } }, 'window re-offered after the use');
  const re = offers(1, 'command_phase_main', { phase: 'command' });
  assert.ok(offerIds(re).includes(bs) && !offerIds(re).includes(gc), `…BIRTH OF A SAGA still offered, GRIMNAR'S COMMAND not (once per phase): ${offerIds(re)}`);
  assert.ok(!offerTargets(re, bs).includes('U_GREY_HUNTERS_B'), '15.01: Grey Hunters B (already targeted this phase) not offered for BIRTH OF A SAGA');
  cp0 = cp(1);
  u = use(1, bs, 'U_WOLF_GUARD_TERMINATORS_A', wctx);
  assert.ok(u.success && cp(1) === cp0 - 1, `USE BIRTH OF A SAGA on the Wolf Guard Terminators succeeds, CP -1: ${u.error ?? ''}`);
  assert.ok(keywords('U_WOLF_GUARD_TERMINATORS_A').includes('CHARACTER'), 'the unit has the CHARACTER keyword');
  assert.equal(flags('U_WOLF_GUARD_TERMINATORS_A').sw11e_birth_of_a_saga, true, 'marker sw11e_birth_of_a_saga');
  // CHARACTER now makes the unit a HEROIC RESOLVE / CHAMPION'S GUIDANCE target.
  const hr = getStratagem(ctx, S, sid(1, CSV_HEROIC));
  const cg = getStratagem(ctx, S, sid(1, CSV_GUIDANCE));
  assert.ok(SW.validate(E(), hr, 1, 'U_WOLF_GUARD_TERMINATORS_A', { window_id: 'enemy_targets_unit_fight', target_unit_ids: ['U_WOLF_GUARD_TERMINATORS_A'] }).ok, 'BIRTH OF A SAGA unit is a CHARACTER unit for HEROIC RESOLVE');
  assert.ok(SW.validate(E(), cg, 1, 'U_WOLF_GUARD_TERMINATORS_A', { window_id: 'unit_selected_to_fight', unit_id: 'U_WOLF_GUARD_TERMINATORS_A' }).ok, "…and for CHAMPION'S GUIDANCE");
  assert.ok(!SW.validate(E(), cg, 1, 'U_GREY_HUNTERS_B', { window_id: 'unit_selected_to_fight', unit_id: 'U_GREY_HUNTERS_B' }).ok, "a unit without CHARACTER is refused CHAMPION'S GUIDANCE");
  // Expiry: the opponent's Command phase does not end them; the owner's does.
  turnStart(2);
  assert.ok(keywords('U_WOLF_GUARD_TERMINATORS_A').includes('CHARACTER') && doctrineActiveId(S, 'U_GREY_HUNTERS_B', 'assault'), "still active at the start of P2's turn");
  turnStart(1);
  assert.ok(!keywords('U_WOLF_GUARD_TERMINATORS_A').includes('CHARACTER') && !Object.hasOwn(flags('U_WOLF_GUARD_TERMINATORS_A'), 'sw11e_birth_of_a_saga'), "expired at the start of P1's next Command phase: CHARACTER removed");
  const g = flags('U_GREY_HUNTERS_B');
  assert.ok(!Object.hasOwn(g, 'sw11e_doctrine') && !Object.hasOwn(g, 'sw11e_grimnars_command') && !doctrineActiveId(S, 'U_GREY_HUNTERS_B', 'assault'), '…and the doctrine keys cleared');
  // A doctrine written by another rule after Grimnar's Command is not touched by its expiry.
  resetUsage();
  const u2 = use(1, gc, 'U_WOLF_GUARD_TERMINATORS_A', { ...wctx, variant_id: 'devastator' });
  assert.ok(u2.success, `direct use (devastator) succeeds: ${u2.error ?? ''}`);
  flags('U_WOLF_GUARD_TERMINATORS_A').sw11e_doctrine = 'tactical';
  turnStart(1);
  assert.equal(flags('U_WOLF_GUARD_TERMINATORS_A').sw11e_doctrine, 'tactical', 'a doctrine another rule wrote later survives the expiry');
  delete flags('U_WOLF_GUARD_TERMINATORS_A').sw11e_doctrine;
  const bad = can(1, gc, 'U_GREY_HUNTERS_B', { window_id: 'command_phase_main', variant_id: 'bogus' });
  assert.ok(!bad.can_use, `an unknown doctrine is refused: ${JSON.stringify(bad)}`);
});

// ---------------------------------------------------------------------------
// C. fight buffs
// ---------------------------------------------------------------------------

test("C. CHAMPION'S GUIDANCE / UNBRIDLED FEROCITY / FANGS OF THE PACK / EYE OF THE PACK", () => {
  stage(ACTIVE);
  const cg = sid(1, CSV_GUIDANCE);
  const uf = sid(1, CSV_UNBRIDLED);
  const fp = sid(1, CSV_FANGS);
  const ep = sid(1, CSV_EYE);
  phase(PHASE_FIGHT);
  const w = 'unit_selected_to_fight';
  const logan = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_LOGAN_GRIMNAR_A' }));
  assert.ok(logan.includes(cg) && logan.includes(fp) && logan.includes(ep) && !logan.includes(uf), `Logan (CHARACTER INFANTRY): GUIDANCE, FANGS, EYE offered; UNBRIDLED not: ${logan}`);
  const bc = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_BLOOD_CLAWS_A' }));
  assert.ok(bc.includes(uf) && bc.includes(fp) && bc.includes(ep) && !bc.includes(cg), `Blood Claws: UNBRIDLED, FANGS, EYE offered; GUIDANCE not: ${bc}`);
  const twc = offerIds(offers(1, w, { phase: 'fight', unit_id: 'U_THUNDERWOLF_CAVALRY_A' }));
  assert.ok(twc.includes(uf) && twc.includes(fp) && !twc.includes(ep), `Thunderwolf Cavalry (MOUNTED): UNBRIDLED, FANGS offered; EYE not: ${twc}`);
  const p2 = offerIds(offers(2, w, { phase: 'fight', unit_id: 'U_BOYZ_B' }));
  assert.ok(![cg, uf, fp, ep].some((x) => p2.includes(x)), `no Space Wolves stratagem offered to P2 (Orks): ${p2}`);
  assert.ok(!offerIds(offers(1, 'fight_phase_start', { phase: 'fight' })).includes(cg), 'not offered in fight_phase_start');
  // (SELECT_FIGHTER opening the window is FightPhase, 2.15: the use in that window.)
  let cp0 = cp(1);
  let u = use(1, cg, 'U_LOGAN_GRIMNAR_A', { window_id: w, phase: 'fight', unit_id: 'U_LOGAN_GRIMNAR_A' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE CHAMPION'S GUIDANCE succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(flags('U_LOGAN_GRIMNAR_A').sw11e_champions_guidance, true, 'flag sw11e_champions_guidance');
  assert.ok(!can(1, fp, 'U_LOGAN_GRIMNAR_A', { window_id: w, unit_id: 'U_LOGAN_GRIMNAR_A' }).can_use, '15.01: FANGS OF THE PACK refused on Logan this phase');
  assert.ok(!can(1, cg, 'U_WOLF_GUARD_BATTLE_LEADER_A', { window_id: w, unit_id: 'U_WOLF_GUARD_BATTLE_LEADER_A' }).can_use, "once per phase: CHAMPION'S GUIDANCE refused on another CHARACTER unit");
  // Engine consumers.
  const lu = unit('U_LOGAN_GRIMNAR_A');
  assert.ok((SW.applyHitBits(E(), 0, lu, {}, true, []) & 1) !== 0 && SW.applyHitBits(E(), 0, lu, {}, false, []) === 0, 'hit bits: re-roll 1s in melee only');
  assert.ok((SW.applyWoundBits(E(), 0, lu, {}, true, []) & 1) !== 0 && SW.applyWoundBits(E(), 0, lu, {}, false, []) === 0, 'wound bits: re-roll 1s in melee only');
  const kw = ['ADEPTUS ASTARTES', 'INFANTRY', 'CHARACTER'];
  let r = ab(meleeBoard({}, kw, meleeWeapon('4', '4', '1', '6'), 3, 4), meleeBoard({ sw11e_champions_guidance: true }, kw, meleeWeapon('4', '4', '1', '6'), 3, 4), range(7100, 7130));
  assert.ok(r[1] > r[0] && r[3] > r[2], `A/B CHAMPION'S GUIDANCE: more hits (${r[0]} -> ${r[1]}) and more wounds (${r[2]} -> ${r[3]}) over 30 seeds`);
  const ledger: Obj[] = [];
  SW.applyWoundBits(E(), 0, lu, {}, true, ledger);
  assert.ok(ledger.some((e) => e.source === "Champion's Guidance"), `named in the modifier ledger: ${JSON.stringify(ledger)}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_LOGAN_GRIMNAR_A'), 'sw11e_champions_guidance'), 'expiry: flag cleared at the end of the phase');

  // UNBRIDLED FEROCITY — melee [LANCE] (+1 to wound after a charge move).
  resetUsage();
  flags('U_BLOOD_CLAWS_A').charged_this_turn = true;
  u = use(1, uf, 'U_BLOOD_CLAWS_A', { window_id: w, phase: 'fight', unit_id: 'U_BLOOD_CLAWS_A' });
  assert.ok(u.success, `USE UNBRIDLED FEROCITY on the Blood Claws succeeds: ${u.error ?? ''}`);
  assert.ok(flags('U_BLOOD_CLAWS_A').effect_grant_lance === true && flags('U_BLOOD_CLAWS_A').sw11e_unbridled_ferocity === true, 'melee [LANCE] grant + marker');
  const bkw = ['ADEPTUS ASTARTES', 'INFANTRY', 'BLOOD CLAWS'];
  r = ab(meleeBoard({ charged_this_turn: true }, bkw, meleeWeapon('3', '4', '1', '6'), 3, 5), meleeBoard({ charged_this_turn: true, effect_grant_lance: true }, bkw, meleeWeapon('3', '4', '1', '6'), 3, 5), range(7200, 7220));
  assert.ok(r[0] === r[1] && r[3] > r[2], `A/B [LANCE] after a charge: same hits, more wounds (${r[2]} -> ${r[3]})`);
  const nc = ab(meleeBoard({}, bkw, meleeWeapon('3', '4', '1', '6'), 3, 5), meleeBoard({ effect_grant_lance: true }, bkw, meleeWeapon('3', '4', '1', '6'), 3, 5), range(7200, 7210));
  assert.equal(nc[2], nc[3], `A/B [LANCE] without a charge: no change ${nc}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_BLOOD_CLAWS_A'), 'effect_grant_lance') && !Object.hasOwn(flags('U_BLOOD_CLAWS_A'), 'sw11e_unbridled_ferocity'), 'expiry: [LANCE] grant + marker cleared');
  delete flags('U_BLOOD_CLAWS_A').charged_this_turn;

  // FANGS OF THE PACK — melee [PRECISION]; an earlier [PRECISION] grant survives the expiry.
  resetUsage();
  flags('U_THUNDERWOLF_CAVALRY_A').effect_precision_melee = true;
  u = use(1, fp, 'U_THUNDERWOLF_CAVALRY_A', { window_id: w, phase: 'fight', unit_id: 'U_THUNDERWOLF_CAVALRY_A' });
  assert.ok(u.success, `USE FANGS OF THE PACK on the Thunderwolf Cavalry succeeds: ${u.error ?? ''}`);
  assert.ok(hasEffectPrecisionMelee(unit('U_THUNDERWOLF_CAVALRY_A') as never), 'melee [PRECISION] (engine flag)');
  phaseEnd(PHASE_FIGHT);
  assert.ok(flags('U_THUNDERWOLF_CAVALRY_A').effect_precision_melee === true && !Object.hasOwn(flags('U_THUNDERWOLF_CAVALRY_A'), 'sw11e_fangs_of_the_pack'), 'expiry keeps a [PRECISION] the unit already had');
  delete flags('U_THUNDERWOLF_CAVALRY_A').effect_precision_melee;
  resetUsage();
  u = use(1, fp, 'U_GREY_HUNTERS_A', { window_id: w, phase: 'fight', unit_id: 'U_GREY_HUNTERS_A' });
  assert.ok(u.success && hasEffectPrecisionMelee(unit('U_GREY_HUNTERS_A') as never), `FANGS on Grey Hunters A: [PRECISION]: ${u.error ?? ''}`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_GREY_HUNTERS_A'), 'effect_precision_melee'), 'expiry removes the [PRECISION] it granted');

  // EYE OF THE PACK — melee (fight) and ranged (own Shooting phase).
  resetUsage();
  u = use(1, ep, 'U_GREY_HUNTERS_A', { window_id: w, phase: 'fight', unit_id: 'U_GREY_HUNTERS_A' });
  assert.ok(u.success, `USE EYE OF THE PACK (fight) succeeds: ${u.error ?? ''}`);
  const gh = unit('U_GREY_HUNTERS_A');
  assert.ok((SW.applyWoundBits(E(), 0, gh, {}, true, []) & 16) !== 0 && (SW.applyWoundBits(E(), 0, gh, {}, false, []) & 16) !== 0, 'wound bits: re-roll 1s and 2s, melee and ranged');
  const ikw = ['ADEPTUS ASTARTES', 'INFANTRY'];
  r = ab(meleeBoard({}, ikw, meleeWeapon('3', '3', '1', '6'), 3, 6), meleeBoard({ sw11e_eye_of_the_pack: true }, ikw, meleeWeapon('3', '3', '1', '6'), 3, 6), range(7300, 7330));
  assert.ok(r[0] === r[1] && r[3] > r[2], `A/B EYE OF THE PACK (melee, wound on 5+): same hits, more wounds (${r[2]} -> ${r[3]})`);
  phaseEnd(PHASE_FIGHT);
  assert.ok(!Object.hasOwn(flags('U_GREY_HUNTERS_A'), 'sw11e_eye_of_the_pack'), 'expiry: flag cleared');
  // Ranged: own Shooting phase only.
  resetUsage();
  assert.ok(offerIds(offers(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_WULFEN_A' })).includes(ep), 'EYE offered when the Wulfen (INFANTRY) are selected to shoot');
  S.meta.active_player = 2;
  assert.ok(!can(1, ep, 'U_WULFEN_A', { window_id: 'unit_selected_to_shoot', unit_id: 'U_WULFEN_A' }).can_use, "…but not in the opponent's Shooting phase");
  S.meta.active_player = 1;
  const board = cloneValue(S) as Obj;
  board.units.U_GRETCHIN_C.meta.stats.toughness = 8;
  const uw = getUnitWeapons('U_WULFEN_A', board, loadout()) as Obj;
  let wid = '';
  for (const mid of Object.keys(uw)) for (const x of uw[mid]) wid = String(x);
  const asg = { weapon_id: wid, target_unit_id: 'U_GRETCHIN_C', model_ids: Object.keys(uw) };
  const onBoard = cloneValue(board) as Obj;
  onBoard.units.U_WULFEN_A.flags = { ...(onBoard.units.U_WULFEN_A.flags ?? {}), sw11e_eye_of_the_pack: true };
  let off = 0;
  let on = 0;
  for (const sd of range(7400, 7430)) {
    const b0 = cloneValue(board) as Obj;
    const b1 = cloneValue(onBoard) as Obj;
    off += sumSuccesses(resolveShoot(createAttackEnv(ctx, b0, loadout()), { actor_unit_id: 'U_WULFEN_A', payload: { assignments: [asg] } }, b0, new GodotRng(BigInt(sd))).dice as Obj[], 'to_wound');
    on += sumSuccesses(resolveShoot(createAttackEnv(ctx, b1, loadout()), { actor_unit_id: 'U_WULFEN_A', payload: { assignments: [asg] } }, b1, new GodotRng(BigInt(sd))).dice as Obj[], 'to_wound');
  }
  assert.ok(on > off, `A/B EYE OF THE PACK (ranged auto path, ${wid} vs T8): more wounds (${off} -> ${on})`);
  const b2 = cloneValue(onBoard) as Obj;
  const iw = resolveShootUntilWounds(createAttackEnv(ctx, b2, loadout()), { actor_unit_id: 'U_WULFEN_A', payload: { assignments: [asg] } }, b2, new GodotRng(7n)) as Obj;
  const named = (iw.dice ?? []).some((b: Obj) => (b.modifier_ledger ?? []).some((e: Obj) => e.source === 'Eye of the Pack'));
  assert.ok(named, 'ranged interactive path names Eye of the Pack in its wound ledger');
});

// ---------------------------------------------------------------------------
// D. HEROIC RESOLVE
// ---------------------------------------------------------------------------

test('D. HEROIC RESOLVE: targeted CHARACTER, 2 CP, -1 D A/B (min 1), ends when that enemy unit has attacked', () => {
  stage(ACTIVE);
  const hr = sid(1, CSV_HEROIC);
  phase(PHASE_FIGHT);
  const w = 'enemy_targets_unit_fight';
  const wctx = { phase: 'fight', attacker_unit_id: 'U_WARBOSS_A', target_unit_ids: ['U_LOGAN_GRIMNAR_A'] };
  assert.deepEqual(offerTargets(offers(1, w, wctx), hr), ['U_LOGAN_GRIMNAR_A'], 'offered when the Warboss targets Logan (CHARACTER)');
  assert.ok(!offerIds(offers(1, w, { phase: 'fight', attacker_unit_id: 'U_BOYZ_B', target_unit_ids: ['U_BLOOD_CLAWS_A'] })).includes(hr), 'not for a non-CHARACTER target');
  assert.ok(!can(1, hr, 'U_WOLF_GUARD_BATTLE_LEADER_A', { ...wctx, window_id: w }).can_use, 'not for a unit that was not targeted');
  assert.equal(Number(getStratagem(ctx, S, hr).cp_cost), 2, '2 CP');
  const own = can(1, hr, 'U_WOLF_GUARD_BATTLE_LEADER_A', { window_id: 'enemy_targets_unit_shooting', attacker_unit_id: 'U_KOMMANDOS_A', target_unit_ids: ['U_WOLF_GUARD_BATTLE_LEADER_A'] });
  assert.ok(!own.can_use, `refused in its own turn's enemy_targets_unit_shooting: ${JSON.stringify(own)}`);
  const cp0 = cp(1);
  const u = use(1, hr, 'U_LOGAN_GRIMNAR_A', { ...wctx, window_id: w });
  assert.ok(u.success && cp(1) === cp0 - 2, `USE HEROIC RESOLVE succeeds, CP -2: ${u.error ?? ''}`);
  const f = flags('U_LOGAN_GRIMNAR_A').sw11e_heroic_resolve;
  assert.ok(f !== null && typeof f === 'object' && f.attacker_ids.includes('U_WARBOSS_A'), `flag records the attacker: ${JSON.stringify(f)}`);
  assert.equal(getEffectMinusDamage(unit('U_LOGAN_GRIMNAR_A') as never, E() as never), 1, '-1 D through EffectPrimitives.get_effect_minus_damage');
  const kw = ['ORKS', 'INFANTRY'];
  const r = ab(meleeBoard({}, kw, meleeWeapon('3', '5', '2', '6'), 2, 4), meleeBoard({}, kw, meleeWeapon('3', '5', '2', '6'), 2, 4, { sw11e_heroic_resolve: { attacker_ids: ['U_ATK'] } }), range(7500, 7520));
  assert.ok(r[2] === r[3] && r[5] < r[4] && r[5] > 0, `A/B -1 D: same wounds (${r[2]}), fewer wounds lost (${r[4]} -> ${r[5]})`);
  const d1 = ab(meleeBoard({}, kw, meleeWeapon('3', '5', '1', '6'), 2, 4), meleeBoard({}, kw, meleeWeapon('3', '5', '1', '6'), 2, 4, { sw11e_heroic_resolve: { attacker_ids: ['U_ATK'] } }), range(7500, 7510));
  assert.equal(d1[4], d1[5], `A/B D1 attacks stay 1 (minimum 1): ${d1}`);
  // Ends when that enemy unit has attacked — not when another unit has (ctx.codex on_unit_has_attacked, diffs).
  new Tx(S).apply('test', ctx.codex.each('on_unit_has_attacked', E(), 'U_BOYZ_B') as never);
  assert.ok(Object.hasOwn(flags('U_LOGAN_GRIMNAR_A'), 'sw11e_heroic_resolve'), 'another enemy unit attacking does not end it');
  new Tx(S).apply('test', ctx.codex.each('on_unit_has_attacked', E(), 'U_WARBOSS_A') as never);
  assert.ok(!Object.hasOwn(flags('U_LOGAN_GRIMNAR_A'), 'sw11e_heroic_resolve') && getEffectMinusDamage(unit('U_LOGAN_GRIMNAR_A') as never, E() as never) === 0, 'ends once the Warboss has attacked');
  phaseEnd(PHASE_FIGHT);
  // Opponent's Shooting phase (the defender's reactive dialog is ShootingPhase, 2.13): the window use.
  stage(REACTIVE);
  const hr2 = sid(2, CSV_HEROIC);
  phase(PHASE_SHOOTING);
  const sctx = { window_id: 'enemy_targets_unit_shooting', attacker_unit_id: 'U_KOMMANDOS_A', target_unit_ids: ['U_WOLF_GUARD_BATTLE_LEADER_A'] };
  assert.ok(can(2, hr2, 'U_WOLF_GUARD_BATTLE_LEADER_A', sctx).can_use, "opponent's Shooting phase: HEROIC RESOLVE usable on the targeted CHARACTER");
  const cp2 = cp(2);
  const ru = use(2, hr2, 'U_WOLF_GUARD_BATTLE_LEADER_A', sctx);
  assert.ok(ru.success && cp(2) === cp2 - 2, `HEROIC RESOLVE succeeds, CP -2: ${ru.error ?? ''}`);
  const f2 = flags('U_WOLF_GUARD_BATTLE_LEADER_A').sw11e_heroic_resolve;
  assert.ok(f2 !== undefined && f2.attacker_ids.includes('U_KOMMANDOS_A'), `flag records the Kommandos: ${JSON.stringify(f2)}`);
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!Object.hasOwn(flags('U_WOLF_GUARD_BATTLE_LEADER_A'), 'sw11e_heroic_resolve'), 'end-of-phase backstop clears it');
});

// ---------------------------------------------------------------------------
// E. IMPETUOSITY / BATTLE INSTINCTS
// ---------------------------------------------------------------------------

test('E. IMPETUOSITY / BATTLE INSTINCTS (enemy_has_shot): targeted units, unengaged, follow-ups', () => {
  stage(REACTIVE);
  const im = sid(2, CSV_IMPET);
  const bi = sid(2, CSV_INSTINCTS);
  assert.ok(im !== '' && bi !== '', 'both loaded for P2');
  const w = 'enemy_has_shot';
  phase(PHASE_SHOOTING);
  const base = { phase: 'shooting', attacker_unit_id: 'U_GRETCHIN_C' };
  assert.deepEqual(offerTargets(offers(2, w, { ...base, targeted_unit_ids: ['U_WULFEN_A'], hit_unit_ids: [] }), im), ['U_WULFEN_A'], 'IMPETUOSITY offered on a TARGETED (not hit) Wulfen unit');
  assert.ok(!offerIds(offers(2, w, { ...base, targeted_unit_ids: ['U_GREY_HUNTERS_B'], hit_unit_ids: [] })).includes(im), '…not when the Wulfen were not targeted');
  assert.ok(!can(2, im, 'U_GREY_HUNTERS_B', { window_id: w, targeted_unit_ids: ['U_GREY_HUNTERS_B'] }).can_use, '…not on Grey Hunters (not BLOOD CLAWS/TWC/WULFEN)');
  assert.ok(!can(2, im, 'U_BLOOD_CLAWS_A', { window_id: w, targeted_unit_ids: ['U_BLOOD_CLAWS_A'] }).can_use, '…not on an engaged Blood Claws unit');
  assert.ok(offerIds(offers(2, w, { ...base, targeted_unit_ids: ['U_GREY_HUNTERS_B'] })).includes(bi), 'BATTLE INSTINCTS offered on targeted Grey Hunters B (INFANTRY)');
  assert.ok(!can(2, bi, 'U_VENERABLE_DREADNOUGHT_A', { window_id: w, targeted_unit_ids: ['U_VENERABLE_DREADNOUGHT_A'] }).can_use, 'BATTLE INSTINCTS not on the Venerable Dreadnought');
  assert.ok(!can(2, im, 'U_WULFEN_A', { window_id: 'enemy_targets_unit_shooting', target_unit_ids: ['U_WULFEN_A'] }).can_use, 'not in another window');
  // (the real SHOOT + reactive move are ShootingPhase, 2.13: the use and its follow-up.)
  const cp0 = cp(2);
  const u = use(2, im, 'U_WULFEN_A', { ...base, window_id: w, targeted_unit_ids: ['U_WULFEN_A'], hit_unit_ids: ['U_WULFEN_A'] });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE IMPETUOSITY succeeds, CP -1: ${u.error ?? ''}`);
  assert.deepEqual(u.followup, { type: 'surge_move', unit_id: 'U_WULFEN_A', source: 'IMPETUOSITY' }, 'surge follow-up (the D6 is rolled by ShootingPhase)');
  assert.ok(logCount('IMPETUOSITY') >= 1, 'the log names IMPETUOSITY');
  // BATTLE INSTINCTS: D3+3" normal move follow-up, the D3 rolled here (one make_rng).
  stage(REACTIVE);
  phase(PHASE_SHOOTING);
  const c0 = ctx.seeds.counter;
  const u2 = use(2, bi, 'U_GREY_HUNTERS_B', { phase: 'shooting', attacker_unit_id: 'U_FLASH_GITZ_A', window_id: w, targeted_unit_ids: ['U_GREY_HUNTERS_B'] });
  assert.ok(u2.success, `USE BATTLE INSTINCTS succeeds: ${u2.error ?? ''}`);
  const fu = u2.followup as Obj;
  assert.ok(fu.type === 'reactive_normal_move' && fu.unit_id === 'U_GREY_HUNTERS_B' && fu.max_inches >= 4 && fu.max_inches <= 6 && fu.max_inches === fu.roll + 3, `normal-move follow-up: D3+3 = 4..6": ${JSON.stringify(fu)}`);
  assert.equal(ctx.seeds.counter, c0 + 1, 'one RNG (make_rng) for the D3');
  assert.ok(logCount('BATTLE INSTINCTS') >= 1, 'the log names the D3 roll');
  // Own turn: refused.
  stage(ACTIVE);
  const own = can(1, sid(1, CSV_IMPET), 'U_WULFEN_A', { window_id: w, targeted_unit_ids: ['U_WULFEN_A'] });
  assert.ok(!own.can_use, `refused in its own Shooting phase: ${JSON.stringify(own)}`);
});

// ---------------------------------------------------------------------------
// F. FENRISIAN FEROCITY
// ---------------------------------------------------------------------------

test('F. FENRISIAN FEROCITY: MOUNTED / WALKER, MOBILE grant (13.06), once per phase, own turn, expiry', () => {
  stage(ACTIVE);
  const ff = sid(1, CSV_FEROCITY);
  phase(PHASE_MOVEMENT);
  const w = 'unit_selected_to_move';
  assert.ok(offerIds(offers(1, w, { phase: 'movement', unit_id: 'U_THUNDERWOLF_CAVALRY_B', move_type: 'normal' })).includes(ff), 'offered on Thunderwolf Cavalry B (MOUNTED) selected to move');
  assert.ok(offerIds(offers(1, w, { phase: 'movement', unit_id: 'U_VENERABLE_DREADNOUGHT_A', move_type: 'advance' })).includes(ff), 'offered on the Venerable Dreadnought (WALKER)');
  assert.ok(!offerIds(offers(1, w, { phase: 'movement', unit_id: 'U_GREY_HUNTERS_B', move_type: 'normal' })).includes(ff), 'not on Grey Hunters B (INFANTRY)');
  assert.ok(offerIds(offers(1, 'unit_declares_charge', { phase: 'charge', unit_id: 'U_THUNDERWOLF_CAVALRY_B', target_unit_ids: ['U_GRETCHIN_C'] })).includes(ff), 'offered when the cavalry declares a charge');
  const cp0 = cp(1);
  const u = use(1, ff, 'U_THUNDERWOLF_CAVALRY_B', { window_id: w, phase: 'movement', unit_id: 'U_THUNDERWOLF_CAVALRY_B', move_type: 'normal' });
  assert.ok(u.success && cp(1) === cp0 - 1, `USE FENRISIAN FEROCITY succeeds, CP -1: ${u.error ?? ''}`);
  assert.equal(flags('U_THUNDERWOLF_CAVALRY_B').ork11e_mobile, true, "the engine's MOBILE grant is on");
  // 13.06: MOBILE passes dense terrain (TerrainManager._passes_dense_11e through can_move_through_11e).
  const dense = [{ id: 'wall', piece_class: 'feature', category: 'dense', height_inches: 5.0, polygon: [{ x: 10, y: 0 }, { x: 11, y: 0 }, { x: 11, y: 20 }, { x: 10, y: 20 }] }];
  assert.ok(canMoveThrough11e(['MOUNTED', 'MOBILE'], { x: 5, y: 10 }, { x: 15, y: 10 }, dense as never).allowed && !canMoveThrough11e(['MOUNTED'], { x: 5, y: 10 }, { x: 15, y: 10 }, dense as never).allowed, '13.06: MOBILE passes dense terrain');
  assert.ok(!can(1, ff, 'U_VENERABLE_DREADNOUGHT_A', { window_id: w, unit_id: 'U_VENERABLE_DREADNOUGHT_A', move_type: 'normal' }).can_use, 'once per phase');
  S.meta.active_player = 2;
  assert.ok(!can(1, ff, 'U_VENERABLE_DREADNOUGHT_A', { window_id: w, unit_id: 'U_VENERABLE_DREADNOUGHT_A', move_type: 'normal' }).can_use, "not in the opponent's turn");
  S.meta.active_player = 1;
  phaseEnd(PHASE_MOVEMENT);
  assert.ok(!Object.hasOwn(flags('U_THUNDERWOLF_CAVALRY_B'), 'ork11e_mobile') && !Object.hasOwn(flags('U_THUNDERWOLF_CAVALRY_B'), 'sw11e_fenrisian_ferocity'), 'expiry: MOBILE grant + marker cleared at the end of the phase');
});

// ---------------------------------------------------------------------------
// G. CO-ORDINATED STRIKE
// ---------------------------------------------------------------------------

test('G. CO-ORDINATED STRIKE (fight_phase_end): unengaged, within 9" of an edge, strategic reserves follow-up', () => {
  stage(REACTIVE);
  const cs = sid(2, CSV_STRIKE);
  phase(PHASE_FIGHT);
  const w = 'fight_phase_end';
  const t = offerTargets(offers(2, w, { phase: 'fight' }), cs);
  assert.ok(t.includes('U_THUNDERWOLF_CAVALRY_B'), `offered on Thunderwolf Cavalry B (unengaged, within 9" of an edge): ${t}`);
  assert.ok(t.includes('U_WULFEN_A'), `offered on the Wulfen (unengaged, within 9" of the left edge): ${t}`);
  assert.ok(!t.includes('U_BLOOD_CLAWS_A') && !t.includes('U_THUNDERWOLF_CAVALRY_A'), 'not on the engaged Blood Claws / Thunderwolf Cavalry A');
  assert.ok(!t.includes('U_GREY_HUNTERS_B'), 'not on Grey Hunters B (keyword)');
  translate('U_THUNDERWOLF_CAVALRY_B', 14.0, -14.0);
  assert.ok(!offerTargets(offers(2, w, { phase: 'fight' }), cs).includes('U_THUNDERWOLF_CAVALRY_B'), `not once the cavalry is more than 9" from every edge: ${groupEdgeDistanceInches(S, 'U_THUNDERWOLF_CAVALRY_B')}`);
  translate('U_THUNDERWOLF_CAVALRY_B', -14.0, 14.0);
  const cp0 = cp(2);
  const u = use(2, cs, 'U_THUNDERWOLF_CAVALRY_B', { window_id: w, phase: 'fight' });
  assert.ok(u.success && cp(2) === cp0 - 1, `USE CO-ORDINATED STRIKE succeeds, CP -1: ${u.error ?? ''}`);
  // (FightPhase executes the follow-up: the placement into strategic reserves is 2.15.)
  assert.deepEqual(u.followup, { type: 'strategic_reserves', unit_id: 'U_THUNDERWOLF_CAVALRY_B', source: 'CO-ORDINATED STRIKE' }, 'strategic reserves follow-up');
  assert.ok(logCount('CO-ORDINATED STRIKE') >= 1, 'the log names CO-ORDINATED STRIKE');
  stage(ACTIVE);
  const own = can(1, sid(1, CSV_STRIKE), 'U_THUNDERWOLF_CAVALRY_B', { window_id: w });
  assert.ok(!own.can_use, `refused at the end of its own Fight phase: ${JSON.stringify(own)}`);
});

// ---------------------------------------------------------------------------
// H. WOLF TOTEMS
// ---------------------------------------------------------------------------

test('H. WOLF TOTEMS (S panel): any phase, FNP 5+ vs mortal wounds only, A/B, once per phase, expiry, AI phase gate', () => {
  stage(REACTIVE);
  const wt = sid(2, CSV_TOTEMS);
  phase(PHASE_SHOOTING);
  const panel = can(2, wt);
  assert.ok(panel.can_use, `S panel: usable in the opponent's Shooting phase: ${JSON.stringify(panel)}`);
  assert.ok(can(2, wt, 'U_WULFEN_A').can_use, 'target: Wulfen (INFANTRY) yes');
  assert.ok(can(2, wt, 'U_THUNDERWOLF_CAVALRY_B').can_use, 'target: Thunderwolf Cavalry (MOUNTED) yes');
  assert.ok(!can(2, wt, 'U_VENERABLE_DREADNOUGHT_A').can_use, 'target: Venerable Dreadnought (VEHICLE) no');
  assert.ok(!can(2, wt, 'U_BOYZ_B').can_use, 'target: an Ork unit no');
  const cp0 = cp(2);
  const u = use(2, wt, 'U_WULFEN_A');
  assert.ok(u.success && cp(2) === cp0 - 1, `use succeeds, CP -1: ${u.error ?? ''}`);
  const wu = unit('U_WULFEN_A');
  assert.equal(getUnitFnpVs(wu, false, true, E()), 5, 'FNP 5+ against mortal wounds');
  assert.equal(getUnitFnpVs(wu, false, false, E()), 0, '…not against ordinary damage');
  let lostOff = 0;
  let lostOn = 0;
  const board = cloneValue(S) as Obj;
  const offBoard = cloneValue(board) as Obj;
  delete offBoard.units.U_WULFEN_A.flags.sw11e_wolf_totems;
  for (const sd of range(7600, 7620)) {
    const b0 = cloneValue(offBoard) as Obj;
    const b1 = cloneValue(board) as Obj;
    lostOff += applyMortalWounds({ ctx, state: b0 }, 'U_WULFEN_A', 4, b0, new GodotRng(BigInt(sd))).wounds_applied;
    lostOn += applyMortalWounds({ ctx, state: b1 }, 'U_WULFEN_A', 4, b1, new GodotRng(BigInt(sd))).wounds_applied;
  }
  assert.ok(lostOn < lostOff, `A/B 4 mortal wounds x 20 seeds: fewer wounds applied (${lostOff} -> ${lostOn})`);
  assert.ok(!can(2, wt, 'U_THUNDERWOLF_CAVALRY_B').can_use, 'once per phase');
  phaseEnd(PHASE_SHOOTING);
  assert.ok(!Object.hasOwn(flags('U_WULFEN_A'), 'sw11e_wolf_totems') && getUnitFnpVs(unit('U_WULFEN_A'), false, true, E()) === 0, 'expiry at the end of the phase');
  resetUsage();
  S.meta.phase = PHASE_FIGHT;
  assert.ok(can(2, wt, 'U_WULFEN_A').can_use, 'usable in the Fight phase too (any phase)');
  // AI (WP-S5): it lasts one phase, so the AI never spends it where no mortal wounds come.
  const strat = getStratagem(ctx, S, wt);
  let hz = '';
  for (const uid of Object.keys(S.units)) {
    const uu = S.units[uid];
    if (Number(uu.owner ?? 0) !== 2 || groupPoints(S, uid) < 80) continue;
    for (const w of uu.meta?.weapons ?? []) if (String(w.special_rules ?? '').toLowerCase().includes('hazardous') && String(w.type ?? '').toLowerCase() !== 'melee') hz = uid;
    if (hz !== '') break;
  }
  assert.ok(hz !== '', 'the fixture has a P2 unit (>= 80 pts) with a [HAZARDOUS] gun');
  S.meta.phase = PHASE_COMMAND;
  assert.equal(SW.SW_DISPATCHER.aiScore(E(), strat, 2, hz, '', {}), 0.0, `AI: WOLF TOTEMS scores 0 in the Command phase (${hz}, [HAZARDOUS] gun)`);
  S.meta.phase = PHASE_SHOOTING;
  assert.ok(SW.SW_DISPATCHER.aiScore(E(), strat, 2, hz, '', {}) > 0.0, 'AI: …and > 0 in the Shooting phase');
});

// ---------------------------------------------------------------------------
// I. AI scores (AIDecisionMaker / AIPlayer are Phase 4)
// ---------------------------------------------------------------------------

test('I. AI scores: Logan engaged takes a fight buff; HEROIC RESOLVE scored; WOLF TOTEMS 0 without a mortal-wound threat', () => {
  stage(ACTIVE);
  phase(PHASE_FIGHT);
  const fctx = { phase: 'fight', unit_id: 'U_LOGAN_GRIMNAR_A' };
  const o = offers(1, 'unit_selected_to_fight', fctx);
  const scored = o.flatMap((x) => (x.targets ?? []).map((t: Obj) => ({ id: x.stratagem_id, t: t.unit_id, s: SW.SW_DISPATCHER.aiScore(E(), getStratagem(ctx, S, x.stratagem_id), 1, t.unit_id, 'unit_selected_to_fight', fctx) })));
  const best = scored.sort((a, b) => b.s - a.s)[0];
  assert.ok(best !== undefined && best.s > 0 && best.t === 'U_LOGAN_GRIMNAR_A', `AI unit_selected_to_fight (Logan engaged): a buff scores > 0: ${JSON.stringify(scored)}`);
  const hctx = { phase: 'fight', attacker_unit_id: 'U_WARBOSS_A', target_unit_ids: ['U_LOGAN_GRIMNAR_A'] };
  const hs = SW.SW_DISPATCHER.aiScore(E(), getStratagem(ctx, S, sid(1, CSV_HEROIC)), 1, 'U_LOGAN_GRIMNAR_A', 'enemy_targets_unit_fight', hctx);
  assert.ok(Number.isFinite(hs) && hs >= 0, `AI HEROIC RESOLVE score vs Warboss is well-formed: ${hs}`);
  stage(REACTIVE);
  phase(PHASE_SHOOTING);
  const wt = getStratagem(ctx, S, sid(2, CSV_TOTEMS));
  assert.equal(SW.SW_DISPATCHER.aiScore(E(), wt, 2, 'U_WULFEN_A', '', {}), 0.0, 'AI WOLF TOTEMS score 0 on a unit with no mortal-wound threat (Wulfen)');
  assert.ok(SW.SW_DISPATCHER.aiScore(E(), wt, 2, 'U_GREY_HUNTERS_B', '', {}) >= 2.0, 'AI WOLF TOTEMS scores a unit with a [HAZARDOUS] weapon (Grey Hunters B)');
  // IMPETUOSITY on the Wulfen the Gretchin shot (the AI surge in Godot's section I): scored > 0.
  const im = getStratagem(ctx, S, sid(2, CSV_IMPET));
  const d = groupDistanceInches(S, 'U_WULFEN_A', 'U_GRETCHIN_C');
  assert.ok(SW.SW_DISPATCHER.aiScore(E(), im, 2, 'U_WULFEN_A', 'enemy_has_shot', { attacker_unit_id: 'U_GRETCHIN_C', targeted_unit_ids: ['U_WULFEN_A'] }) > 0, `AI IMPETUOSITY scores the Wulfen (${d.toFixed(2)}" from the Gretchin)`);
});

// ---------------------------------------------------------------------------
// J. Game Log: each SWCodexCombat / SWCodexMovement / SWCodexCommand site writes ONE player-facing
// line (GameEventLog.add_player_entry -> a game_log event) and its logger line stays byte-identical.
// ---------------------------------------------------------------------------

test('J. Game Log: one game_log event per SW stratagem site, logger lines byte-identical', () => {
  const site = (player: number, id: string, target: string, c: Obj, prefix: string, name: string): void => {
    const tx = new Tx(S);
    const before = logger.lines.length;
    const u = withGameLogSink(tx, () => useStratagem(ctx, S, tx, player, id, target, c) as Obj);
    assert.ok(u.success, `${name} succeeds: ${u.error ?? ''}`);
    const evs = tx.events.filter((e) => e.type === 'game_log' && String((e as Obj).text).startsWith(`${name}:`)) as Obj[];
    assert.equal(evs.length, 1, `${name}: exactly one game_log event: ${JSON.stringify(tx.events)}`);
    assert.equal(evs[0].player, player, `${name}: the game_log event names player ${player}`);
    const lines = logger.lines.slice(before).filter((l) => l.includes(`${prefix}: ${name}:`));
    assert.deepEqual(lines.map((l) => l.slice(l.indexOf(`${prefix}: `))), [`${prefix}: ${String(evs[0].text)}`], `${name}: one byte-identical "${prefix}: <text>" logger line`);
  };
  // SWCodexCommand: GRIMNAR'S COMMAND / BIRTH OF A SAGA (P1, Command phase).
  stage(ACTIVE);
  phase(PHASE_COMMAND);
  const cw = { window_id: 'command_phase_main', phase: 'command' };
  site(1, sid(1, CSV_GRIMNAR), 'U_GREY_HUNTERS_B', { ...cw, variant_id: 'assault' }, 'SWCodexCommand', "GRIMNAR'S COMMAND");
  stage(ACTIVE);
  phase(PHASE_COMMAND);
  site(1, sid(1, CSV_BIRTH), 'U_GREY_HUNTERS_B', cw, 'SWCodexCommand', 'BIRTH OF A SAGA');
  // SWCodexCombat: HEROIC RESOLVE (P1, Fight phase).
  stage(ACTIVE);
  phase(PHASE_FIGHT);
  site(1, sid(1, CSV_HEROIC), 'U_LOGAN_GRIMNAR_A', { phase: 'fight', window_id: 'enemy_targets_unit_fight', attacker_unit_id: 'U_WARBOSS_A', target_unit_ids: ['U_LOGAN_GRIMNAR_A'] }, 'SWCodexCombat', 'HEROIC RESOLVE');
  // SWCodexMovement: IMPETUOSITY / BATTLE INSTINCTS (P2, the opponent's Shooting phase), FENRISIAN FEROCITY (P1, Movement).
  stage(REACTIVE);
  phase(PHASE_SHOOTING);
  site(2, sid(2, CSV_IMPET), 'U_WULFEN_A', { phase: 'shooting', attacker_unit_id: 'U_GRETCHIN_C', window_id: 'enemy_has_shot', targeted_unit_ids: ['U_WULFEN_A'], hit_unit_ids: ['U_WULFEN_A'] }, 'SWCodexMovement', 'IMPETUOSITY');
  stage(REACTIVE);
  phase(PHASE_SHOOTING);
  site(2, sid(2, CSV_INSTINCTS), 'U_GREY_HUNTERS_B', { phase: 'shooting', attacker_unit_id: 'U_FLASH_GITZ_A', window_id: 'enemy_has_shot', targeted_unit_ids: ['U_GREY_HUNTERS_B'] }, 'SWCodexMovement', 'BATTLE INSTINCTS');
  stage(ACTIVE);
  phase(PHASE_MOVEMENT);
  site(1, sid(1, CSV_FEROCITY), 'U_THUNDERWOLF_CAVALRY_B', { window_id: 'unit_selected_to_move', phase: 'movement', unit_id: 'U_THUNDERWOLF_CAVALRY_B', move_type: 'normal' }, 'SWCodexMovement', 'FENRISIAN FEROCITY');
  // Outside a pipeline run: the logger line only, no event anywhere.
  stage(ACTIVE);
  phase(PHASE_MOVEMENT);
  const tx = new Tx(S);
  assert.ok((useStratagem(ctx, S, tx, 1, sid(1, CSV_FEROCITY), 'U_THUNDERWOLF_CAVALRY_B', { window_id: 'unit_selected_to_move', phase: 'movement', unit_id: 'U_THUNDERWOLF_CAVALRY_B', move_type: 'normal' }) as Obj).success);
  assert.equal(tx.events.filter((e) => e.type === 'game_log').length, 0, 'no sink, no game_log event');
});

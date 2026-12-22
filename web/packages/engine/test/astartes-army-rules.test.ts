// Ports of the Godot army-rule tests of the Astartes layer (checklist 3.5):
//   tests/test_sm11e_army_rules.gd  (fixture sm11e_m2a_marines_active: P1 generic
//                                    Space Marines, P2 Orks, P1's Command phase, round 2)
//   tests/test_sw11e_army_rules.gd  (fixture sw11e_s2_wolves_active: P1 Space Wolves)
// against the real save fixtures, every check through the registered codex
// hooks (ctx.codex) and the ported engine queries (effects, charge, shooting
// types, OC, transports).
//
// Emulated (the Command phase is checklist 2.11, not ported here): entering the
// Command phase runs the codex part of CommandPhase._on_phase_enter — at the
// start of a battle round (active player = first_turn_player) the
// on_battle_round_start hooks (CommandPhase.gd:109), then the
// on_command_phase_start hooks (:203) — and a SELECT / SKIP_COMBAT_DOCTRINE
// action runs CommandPhase._handle_sw11e_doctrine (:1665-1684: validate_action,
// select/skip_doctrine_diffs, the diffs applied). The Command phase's own +1CP
// for each player is not emulated: the Transhuman Strategist checks assert the
// hook's +1 on top of the fixture's CP.
//
// Through the real phases (test/support/sm11e.ts phaseCtx): CommandPhase
// .get_available_actions (3 doctrine actions + 1 skip) and the Command-phase CP
// totals with Transhuman Strategist; every charge gate is ChargePhase
// ._can_unit_charge (phases/charge/queries.ts canUnitCharge), checked to agree
// with RulesEngine.eligible_to_charge.
//
// NOT PORTED (and why):
//   - GS.set_edition(10) checks: the JS engine is 11e only (plan §10.1).
//   - FactionAbilityManager 10e Gladius path checks (get_available_doctrines,
//     select_combat_doctrine at 11e): 10e only.
//   - Game Log lines (GameEventLog, UI): asserted on the result's message text.
//   - "not counted against the 10e bonus-CP cap": 10e only.
//   - Command panel (build_command_ui, :363-428): Phase 5 UI.
//   - AIDecisionMaker._decide_command: Phase 4; ai_command_action (the module's
//     own AI helper) is ported and asserted.
//   - SWAbilities11e.psychic_levels_used (Njal): Space Wolves 3.7; the shared
//     flag names are asserted instead.
//   - ArmyListManager.validate_army_construction_11e: army builder, not engine.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { doctrines as AR } from '../src/codex/astartes/index.ts';
import * as C from '../src/codex/astartes/common.ts';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectFallBackAndCharge, hasEffectFallBackAndShoot } from '../src/effects/query.ts';
import { eligibleToCharge } from '../src/rules/charge.ts';
import { canUnitCharge } from '../src/phases/charge/queries.ts';
import { commandAvailableActions } from '../src/phases/command/index.ts';
import { availableShootingTypes, getShootingType } from '../src/rules/shootingtypes/index.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { modelOc } from '../src/missions/oc.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { unitCapacityCost } from '../src/rules/transports.ts';
import { UnitStatus } from '../src/state/schema.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { targetingDeps } from './support/targeting-deps.ts';
import { applyDiffs, cp, declineWindows, enterPhase, env, fac, flagsOf, loadFixture, phaseCtx, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';
import { HOOK_SPECS } from '../src/codex/hook-sites.generated.ts';

const PX = 40.0;
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_CHARGE = 9;

/** One test world: a fixture, a context, a logger, and the emulated phase / action entry points. */
class World {
  readonly state: Obj;
  readonly ctx: EngineContext;
  readonly log = recordingLogger();
  readonly base: Obj = {};

  constructor(fixture: string) {
    this.state = loadFixture(fixture);
    this.ctx = smCtx({ logger: this.log });
  }

  get e() {
    return env(this.ctx, this.state);
  }

  unit(uid: string): Obj {
    return unitOf(this.state, uid);
  }

  flags(uid: string): Obj {
    return flagsOf(this.state, uid);
  }

  /** CommandPhase._on_phase_enter's codex steps (see the header). */
  enter(phase: number): void {
    const s = this.state;
    s.meta.phase = phase;
    if (phase !== PHASE_COMMAND) return;
    const active = Number(s.meta.active_player);
    if (active === Number(s.meta.first_turn_player ?? 1)) applyDiffs(s, this.ctx.codex.concat('on_battle_round_start', this.e, Number(s.meta.battle_round)));
    applyDiffs(s, this.ctx.codex.concat('on_command_phase_start', this.e, active));
  }

  /** CommandPhase._handle_sw11e_doctrine for the active player. */
  act(action: Obj): Obj {
    const player = Number(this.state.meta.active_player);
    const errors = this.ctx.codex.concat('validate_action', this.e, player, action) as string[];
    if (errors.length > 0) return { success: false, errors };
    const res = (action.type === 'SELECT_COMBAT_DOCTRINE'
      ? this.ctx.codex.first('select_doctrine_diffs', this.e, player, String(action.doctrine_key ?? ''))
      : this.ctx.codex.first('skip_doctrine_diffs', this.e, player)) as Obj;
    if (!res.success) return res;
    applyDiffs(this.state, res.diffs);
    return res;
  }

  remember(): void {
    for (const uid of Object.keys(this.state.units)) this.base[uid] = this.state.units[uid].models.map((m: Obj) => (m.position ? { ...m.position } : m.position));
  }

  /** The Godot tests' _restore (shared part; per-test extras passed in). */
  restore(opts: { keepPrefix: string; detachments?: string[]; resetAttach?: boolean; deployEmbarkedOnly?: boolean }): void {
    const s = this.state;
    for (const uid of Object.keys(s.units)) {
      const u = s.units[uid];
      const arr: Obj[] = this.base[uid] ?? [];
      u.models.forEach((m: Obj, i: number) => {
        if (i < arr.length) m.position = arr[i] ? { ...arr[i] } : arr[i];
        m.alive = true;
        m.current_wounds = m.wounds ?? 1;
      });
      const keep: Obj = {};
      for (const k of Object.keys(u.flags ?? {})) if (k.startsWith(opts.keepPrefix) || k === AR.F_TRANSHUMAN_ROUND) keep[k] = u.flags[k];
      u.flags = keep;
      if (!opts.deployEmbarkedOnly || u.embarked_in === null || u.embarked_in === undefined) u.status = UnitStatus.DEPLOYED;
      if (opts.resetAttach) {
        delete u.attached_to;
        if (u.attachment_data !== undefined) u.attachment_data = { attached_characters: [] };
      }
    }
    s.meta.active_player = 1;
    s.meta.battle_round = 2;
    if (opts.detachments) {
      fac(s, 1).detachments = [...opts.detachments];
      fac(s, 1).detachment = opts.detachments[0];
    }
    for (const p of [1, 2]) for (const k of Object.keys(fac(s, p))) if (k.startsWith('sw11e_') || k.startsWith('sm11e_')) delete fac(s, p)[k];
  }

  /** _move_to: the unit's centroid to (x, y) inches. */
  moveTo(uid: string, x: number, y: number): void {
    const ms: Obj[] = this.state.units[uid].models;
    let cx = 0;
    let cy = 0;
    for (const m of ms) {
      cx += Number(m.position.x);
      cy += Number(m.position.y);
    }
    const dx = x * PX - cx / ms.length;
    const dy = y * PX - cy / ms.length;
    for (const m of ms) m.position = { x: Number(m.position.x) + dx, y: Number(m.position.y) + dy };
  }

  /** ChargePhase._can_unit_charge (the phase's own gate), checked against RulesEngine.eligible_to_charge. */
  canCharge(uid: string): boolean {
    const me = { ...this.e, eng: engagementDeps({ memo: createTargetingMemo() }) };
    const phaseGate = canUnitCharge(me, this.state.units[uid], Number(this.state.meta.active_player));
    assert.equal(eligibleToCharge(me, uid, this.state), phaseGate, `${uid}: RulesEngine.eligible_to_charge agrees with ChargePhase._can_unit_charge`);
    return phaseGate;
  }

  shootingTypes(uid: string): string[] {
    return availableShootingTypes(uid, this.state, targetingDeps({ env: this.e }));
  }

  available(p: number): string[] {
    return AR.availableDoctrines(this.e, p).map((d) => d.key);
  }
}

// ===========================================================================
// test_sm11e_army_rules.gd
// ===========================================================================

const SM = {
  CAPTAIN: 'U_CAPTAIN_A',
  INTER: 'U_INTERCESSOR_SQUAD_A',
  REDEMPTOR: 'U_REDEMPTOR_DREADNOUGHT_A',
  INFIL: 'U_INFILTRATOR_SQUAD_A',
  LIB: 'U_LIBRARIAN_A',
  TIG: 'U_CHIEF_LIBRARIAN_TIGURIUS_A',
  LIB_PHOBOS: 'U_LIBRARIAN_IN_PHOBOS_ARMOUR_A',
  JUDICIAR: 'U_JUDICIAR_A',
  BOYZ: 'U_BOYZ_B',
};
const ALL_DETS = ['Gladius Task Force', 'Ironstorm Spearhead', 'Stormlance Task Force', 'Gauntlet Task Force', 'Phobos Shadow Force', 'Tacticus Attack Force', 'Phobos Shock Force'];
const NO_GLADIUS = ['Ironstorm Spearhead', 'Stormlance Task Force'];

function smWorld(): World {
  const w = new World('sm11e_m2a_marines_active');
  w.enter(PHASE_COMMAND);
  w.remember();
  return w;
}
const smRestore = (w: World, dets: string[] = ALL_DETS): void => w.restore({ keepPrefix: 'sm11e_listbuild_', detachments: dets, deployEmbarkedOnly: true });

test('SM army rules A: gating', () => {
  const w = smWorld();
  const s = w.state;
  assert.ok(C.isSmArmy(s, 1), 'P1 (faction Space Marines) is a Space Marine army');
  assert.ok(!C.isSwArmy(s, 1), 'P1 is NOT a Space Wolves army (generic Codex: Space Marines)');
  assert.ok(!C.isSmArmy(s, 2), 'P2 (Orks) is not a Space Marine army');
  assert.ok(C.hasCombatDoctrines(s, w.unit(SM.INTER)), 'Intercessors have Combat Doctrines');
  assert.ok(!C.hasCombatDoctrines(s, w.unit(SM.BOYZ)), 'Ork Boyz have no Combat Doctrines');
  const acts = w.ctx.codex.concat('command_actions', w.e, 1) as Obj[];
  const sel = acts.filter((a) => a.type === 'SELECT_COMBAT_DOCTRINE');
  for (const a of sel) assert.equal(a.sw11e, true, `doctrine action ${a.doctrine_key} is the codex army rule (sw11e marker)`);
  assert.equal(sel.length, 3, 'exactly 3 doctrine actions');
  assert.equal(acts.filter((a) => a.type === 'SKIP_COMBAT_DOCTRINE').length, 1, '+ 1 skip');
  assert.ok((w.ctx.codex.concat('validate_action', w.e, 2, { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault' }) as string[]).length > 0, 'Orks: SELECT_COMBAT_DOCTRINE refused');
  // The real Command phase: CommandPhase.get_available_actions (no 10e Gladius duplicate).
  const r = new World('sm11e_m2a_marines_active').state;
  const pctx = phaseCtx();
  enterPhase(pctx, r, PHASE_COMMAND);
  declineWindows(pctx, r);
  const real = commandAvailableActions(pctx, r);
  const realSel = real.filter((a) => a.type === 'SELECT_COMBAT_DOCTRINE');
  for (const a of realSel) assert.equal(a.sw11e, true, `CommandPhase: doctrine action ${a.doctrine_key} is the codex army rule (sw11e marker)`);
  assert.ok(realSel.length === 3 && real.filter((a) => a.type === 'SKIP_COMBAT_DOCTRINE').length === 1, `CommandPhase.get_available_actions: exactly 3 doctrine actions + 1 skip ${JSON.stringify(real.map((a) => a.type))}`);
});

test('SM army rules B: Transhuman Strategist through the real Command phase (CP totals)', () => {
  const s = new World('sm11e_m2a_marines_active').state;
  assert.deepEqual([cp(s, 1), cp(s, 2)], [6, 6], 'fixture CP before the round-2 start');
  const pctx = phaseCtx();
  enterPhase(pctx, s, PHASE_COMMAND);
  // Godot: 6 + 1 (Command phase) + 1 (Transhuman Strategist) = 8; P2 6 + 1 = 7.
  assert.deepEqual([cp(s, 1), cp(s, 2)], [8, 7], 'P1 8 CP (core +1, Transhuman Strategist +1), P2 7');
});

test('SM army rules B: Transhuman Strategist', () => {
  const w = new World('sm11e_m2a_marines_active');
  const s = w.state;
  assert.deepEqual([cp(s, 1), cp(s, 2)], [6, 6], 'fixture CP before the round-2 start');
  w.enter(PHASE_COMMAND);
  // Godot: 6 + 1 (Command phase, 2.11) + 1 (Transhuman Strategist) = 8; P2 6 + 1 = 7.
  assert.equal(cp(s, 1), 7, 'P1 (WARLORD Captain): +1CP from Transhuman Strategist at the round-2 start');
  assert.equal(cp(s, 2), 6, 'P2 (Orks): no Transhuman Strategist');
  assert.equal(w.flags(SM.CAPTAIN)[AR.F_TRANSHUMAN_ROUND], 2, 'WARLORD carries the round marker');
  assert.ok(w.log.lines.some((l) => l.includes('Transhuman Strategist')), 'log line names Transhuman Strategist');
  applyDiffs(s, AR.onBattleRoundStart(w.e, 2));
  assert.equal(cp(s, 1), 7, 'once per battle round: re-resolving round 2 adds nothing');
  s.meta.battle_round = 3;
  s.players['1'].cp = 2;
  s.players['2'].cp = 2;
  w.enter(PHASE_COMMAND);
  assert.equal(cp(s, 1), 3, 'round 3: P1 +1 (Transhuman Strategist)');
  assert.equal(cp(s, 2), 2, 'round 3: P2 nothing');
  s.meta.battle_round = 4;
  w.unit(SM.CAPTAIN).meta.is_warlord = false;
  w.unit(SM.JUDICIAR).meta.is_warlord = true;
  let before = cp(s, 1);
  applyDiffs(s, AR.onBattleRoundStart(w.e, 4));
  assert.equal(cp(s, 1), before, 'Judiciar WARLORD (no Transhuman Strategist): no CP');
  w.unit(SM.CAPTAIN).meta.is_warlord = true;
  w.unit(SM.JUDICIAR).meta.is_warlord = false;
  s.meta.battle_round = 5;
  for (const m of w.unit(SM.CAPTAIN).models) m.alive = false;
  before = cp(s, 1);
  applyDiffs(s, AR.onBattleRoundStart(w.e, 5));
  assert.equal(cp(s, 1), before, 'destroyed WARLORD: no CP');
});

test('SM army rules C: Combat Doctrines selection', () => {
  const w = smWorld();
  const s = w.state;
  smRestore(w, NO_GLADIUS);
  w.enter(PHASE_COMMAND);
  assert.ok(AR.selectionOpen(w.e, 1), "selection open at the start of P1's Command phase");
  assert.ok(!AR.selectionOpen(w.e, 2), "not for P2 in P1's Command phase");
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'berserk', player: 1 }).success, 'unknown doctrine refused');
  const r = w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 });
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(AR.armyDoctrine(s, 1), 'assault', 'army doctrine = assault');
  assert.ok(C.doctrineActive(s, w.unit(SM.INTER), 'assault'), 'Intercessors: assault active (SWCommon API)');
  assert.ok(C.doctrineActive(s, w.unit(SM.REDEMPTOR), 'assault'), 'Redemptor Dreadnought: assault active');
  assert.deepEqual(C.activeDoctrines(s, w.unit(SM.BOYZ)), [], 'Ork Boyz: no doctrine');
  assert.ok(String(r.message).includes('Assault Doctrine active'), 'Game Log line for the doctrine (result message)');
  assert.ok(!AR.selectionOpen(w.e, 1), 'no second selection this Command phase');
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'devastator', player: 1 }).success, 'a second doctrine in the same Command phase is refused');
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), 'assault', "re-entering P1's Command phase keeps the choice");
  s.meta.battle_round = 3;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), '', 'round 3: last doctrine expired at the start of the Command phase');
  const keys = w.available(1);
  assert.ok(!keys.includes('assault') && keys.includes('devastator') && keys.includes('tactical'), `assault not offered again (once per battle, no Gladius): ${keys}`);
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 }).success, 'assault a second time refused');
  const sk = w.act({ type: 'SKIP_COMBAT_DOCTRINE', player: 1 });
  assert.ok(sk.success, JSON.stringify(sk));
  assert.ok(AR.armyDoctrine(s, 1) === '' && AR.decidedThisCommandPhase(s, 1), 'skip: no doctrine, decided this phase');
  assert.ok(AR.timesUsed(s, 1, 'devastator') === 0 && AR.timesUsed(s, 1, 'tactical') === 0, 'skip uses nothing');
  s.meta.battle_round = 4;
  w.enter(PHASE_MOVEMENT);
  assert.ok(!AR.selectionOpen(w.e, 1), 'no selection outside the Command phase');
});

test('SM army rules D: Codex Discipline (Gladius Task Force)', () => {
  const w = smWorld();
  const s = w.state;
  smRestore(w, NO_GLADIUS);
  fac(s, 1).sw11e_doctrines_used = { assault: 1 };
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'assault'), 'without Gladius: assault used up');
  fac(s, 1).detachments = [...ALL_DETS];
  fac(s, 1).detachment = ALL_DETS[0];
  assert.ok(AR.doctrineAvailable(w.e, 1, 'assault'), 'with Gladius (Codex Discipline): assault may be selected one more time');
  w.enter(PHASE_COMMAND);
  const r = w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 });
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(AR.timesUsed(s, 1, 'assault'), 2, 'assault used twice');
  assert.ok(String(r.message).includes('Codex Discipline'), 'Game Log names Codex Discipline (result message)');
  fac(s, 1).sw11e_doctrines_used = { assault: 2, tactical: 1 };
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'tactical'), 'the extra selection is spent: tactical only once');
  assert.ok(AR.doctrineAvailable(w.e, 1, 'devastator'), 'devastator still once');
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'assault'), 'assault never a third time');
});

test('SM army rules E: doctrine effects', () => {
  const w = smWorld();
  const s = w.state;
  const e = w.e;
  smRestore(w);
  w.flags(SM.INTER).advanced = true;
  w.flags(SM.INTER).cannot_charge = true;
  w.unit(SM.INTER).status = UnitStatus.MOVED;
  w.enter(PHASE_CHARGE);
  assert.ok(!w.canCharge(SM.INTER), 'no doctrine: the advanced Intercessors cannot charge');
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.ok(hasEffectAdvanceAndCharge(w.unit(SM.INTER), e), 'ASSAULT: advance_and_charge');
  assert.ok(w.canCharge(SM.INTER), 'ASSAULT: the advanced Intercessors may charge');
  assert.ok(!hasEffectAdvanceAndShoot(w.unit(SM.INTER), e), 'ASSAULT does not give advance-and-shoot');
  w.flags(SM.REDEMPTOR).advanced = true;
  w.flags(SM.REDEMPTOR).cannot_charge = true;
  fac(s, 1).sw11e_doctrine = '';
  const typesNone = w.shootingTypes(SM.REDEMPTOR);
  fac(s, 1).sw11e_doctrine = 'devastator';
  const typesDev = w.shootingTypes(SM.REDEMPTOR);
  assert.ok(!typesNone.includes('assault') && !typesNone.includes('normal'), `no doctrine: the advanced Redemptor has no Assault shooting type: ${typesNone}`);
  assert.ok(typesDev.includes('assault'), `DEVASTATOR: the Assault shooting type is selectable: ${typesDev}`);
  assert.ok(hasEffectAdvanceAndShoot(w.unit(SM.REDEMPTOR), e), 'DEVASTATOR: advance_and_shoot');
  smRestore(w);
  w.flags(SM.INFIL).fell_back = true;
  w.flags(SM.INFIL).cannot_shoot = true;
  w.flags(SM.INFIL).cannot_charge = true;
  w.unit(SM.INFIL).status = UnitStatus.MOVED;
  w.enter(PHASE_CHARGE);
  assert.ok(!w.canCharge(SM.INFIL), 'no doctrine: a unit that fell back cannot charge');
  assert.deepEqual(w.shootingTypes(SM.INFIL), [], 'no doctrine: a unit that fell back has no shooting type');
  fac(s, 1).sw11e_doctrine = 'tactical';
  assert.ok(hasEffectFallBackAndShoot(w.unit(SM.INFIL), e) && hasEffectFallBackAndCharge(w.unit(SM.INFIL), e), 'TACTICAL: fall_back_and_shoot + fall_back_and_charge');
  assert.ok(w.canCharge(SM.INFIL), 'TACTICAL: the Infiltrators may charge after falling back');
  assert.ok(w.shootingTypes(SM.INFIL).includes('normal'), `TACTICAL: Normal shooting selectable after falling back: ${w.shootingTypes(SM.INFIL)}`);
  smRestore(w);
  fac(s, 1).sw11e_doctrine = 'assault';
  w.flags(SM.BOYZ).advanced = true;
  assert.ok(!hasEffectAdvanceAndCharge(w.unit(SM.BOYZ), e), 'Ork Boyz: no advance-and-charge from the Space Marine doctrine');
});

test('SM army rules F: expiry', () => {
  const w = smWorld();
  const s = w.state;
  smRestore(w, NO_GLADIUS);
  w.enter(PHASE_COMMAND);
  assert.ok(w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'tactical', player: 1 }).success);
  w.flags(SM.INTER).sw11e_doctrine = 'assault';
  w.flags(SM.INTER).sw11e_doctrine_expires_player = 1;
  s.meta.active_player = 2;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), 'tactical', "P1's doctrine lasts through the opponent's Command phase");
  assert.equal(w.flags(SM.INTER).sw11e_doctrine, 'assault', "P1's per-unit doctrine kept in P2's Command phase");
  assert.ok(C.doctrineActive(s, w.unit(SM.INFIL), 'tactical'), "doctrine active in the opponent's turn");
  s.meta.active_player = 1;
  s.meta.battle_round = 3;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), '', "the start of P1's next Command phase ends the army doctrine");
  assert.ok(!Object.hasOwn(w.flags(SM.INTER), 'sw11e_doctrine'), "... and P1's per-unit doctrine");
  assert.equal(AR.timesUsed(s, 1, 'tactical'), 1, 'used count persists (once per battle)');
});

test('SM army rules G: Librarius', () => {
  const w = smWorld();
  const s = w.state;
  smRestore(w);
  const lib = w.unit(SM.LIB);
  const tig = w.unit(SM.TIG);
  assert.equal(C.librariusPsykerLevel(s, lib), 1, "Librarian (Librarius, 'Librarian'): psyker level 1");
  assert.equal(C.librariusPsykerLevel(s, tig), 3, "Chief Librarian Tigurius ('Chief Librarian'): psyker level 3");
  assert.equal(C.librariusPsykerLevel(s, w.unit(SM.LIB_PHOBOS)), 1, 'Librarian in Phobos Armour: psyker level 1');
  assert.ok(C.librariusPsykerLevel(s, w.unit(SM.INTER)) === 0 && !C.librariusPsyker(s, w.unit(SM.INTER)), 'Intercessors: not a psyker');
  const wardens = { owner: 1, meta: { keywords: ['ADEPTUS ASTARTES', 'PSYKER', 'INFANTRY'], abilities: ['Combat Doctrines', 'Raise the Banner'] } };
  assert.ok(!C.librariusPsyker(s, wardens), 'an ADEPTUS ASTARTES PSYKER without Librarius / a psyker level: no budget');
  assert.equal(C.librariusPsychicLevel('Prescience'), 2, 'Prescience is psychic level 2');
  assert.equal(C.librariusPsychicLevel('Telepathic Assault'), 1, 'Telepathic Assault is psychic level 1');
  assert.equal(C.librariusPsychicLevel('Some Power (psychic level 3)'), 3, "an explicit '(psychic level 3)' in the name wins");
  assert.ok(!C.librariusPsyker(s, w.unit(SM.BOYZ)), 'an Ork unit is never budgeted');
  w.enter(PHASE_SHOOTING);
  const ok1 = C.librariusCanUse(s, SM.TIG, 'Prescience');
  assert.ok(ok1.ok && ok1.cost === 2 && ok1.level === 3, JSON.stringify(ok1));
  applyDiffs(s, C.librariusUseDiffs(w.e, s, SM.TIG, 'Prescience'));
  assert.equal(C.librariusLevelsUsed(s, w.unit(SM.TIG)), 2, 'budget: 2 of 3 used');
  const once = C.librariusCanUse(s, SM.TIG, 'Prescience');
  assert.ok(!once.ok && once.reason.includes('already used'), JSON.stringify(once));
  const ta = C.librariusCanUse(s, SM.TIG, 'Telepathic Assault');
  assert.ok(ta.ok, JSON.stringify(ta));
  applyDiffs(s, C.librariusUseDiffs(w.e, s, SM.TIG, 'Telepathic Assault'));
  assert.equal(C.librariusLevelsUsed(s, w.unit(SM.TIG)), 3, 'budget: 3 of 3 used');
  w.enter(PHASE_CHARGE);
  const over = C.librariusCanUse(s, SM.TIG, 'Prescience');
  assert.ok(!over.ok && over.reason.includes('Librarius'), JSON.stringify(over));
  s.meta.battle_round = 3;
  assert.ok(C.librariusLevelsUsed(s, w.unit(SM.TIG)) === 0 && C.librariusCanUse(s, SM.TIG, 'Prescience').ok, 'next battle round: the budget resets');
  s.meta.battle_round = 2;
  const l1 = C.librariusCanUse(s, SM.LIB, 'Might of Heroes');
  assert.ok(l1.ok, JSON.stringify(l1));
  applyDiffs(s, C.librariusUseDiffs(w.e, s, SM.LIB, 'Might of Heroes'));
  const l2 = C.librariusCanUse(s, SM.LIB, 'Thunderous Force');
  assert.ok(!l2.ok, 'Librarian (psyker level 1): a second power this round refused');
  assert.ok(!C.librariusCanUse(s, SM.INTER, 'Might of Heroes').ok, 'non-psyker refused with a reason');
  // SWAbilities11e.psychic_levels_used (Njal, 3.7) reads the same flags:
  assert.equal(w.flags(SM.LIB)[C.LIBRARIUS_F_USED], 1, 'the shared budget flag sw11e_psy_used');
  assert.equal(w.flags(SM.LIB)[C.LIBRARIUS_F_ROUND], 2, 'the shared budget flag sw11e_psy_round');
});

test('SM army rules H/I: Command panel gate and the module AI', () => {
  const w = smWorld();
  const s = w.state;
  smRestore(w);
  w.enter(PHASE_COMMAND);
  assert.ok(AR.showCommandUi(s, 1), 'the COMBAT DOCTRINES block is shown for the generic Space Marines army');
  assert.ok(!AR.showCommandUi(s, 2), 'not for the Orks');
  // Godot: AIDecisionMaker._decide_command returns ai_command_action's pick first.
  const d = AR.aiCommandAction(w.e, 1);
  assert.ok(['SELECT_COMBAT_DOCTRINE', 'SKIP_COMBAT_DOCTRINE'].includes(d.type), JSON.stringify(d));
  assert.equal(d.doctrine_key, 'tactical', `AI: engaged doctrine units (Ancient vs Boyz) -> Tactical Doctrine: ${JSON.stringify(d)}`);
  assert.ok(w.act(d).success, "AI's action executes");
  assert.deepEqual(AR.aiCommandAction(w.e, 1), {}, 'after deciding, no doctrine action again');
  smRestore(w);
  s.meta.battle_round = 1;
  for (const uid of Object.keys(s.units)) if (Number(w.unit(uid).owner) === 2) w.moveTo(uid, 40.0, 2.5);
  w.enter(PHASE_COMMAND);
  const hold = AR.aiCommandAction(w.e, 1);
  assert.equal(hold.type, 'SKIP_COMBAT_DOCTRINE', `round 1, enemy far away: the AI keeps its doctrines: ${JSON.stringify(hold)}`);
  assert.ok(w.act(hold).success, 'the SKIP executes');
  assert.deepEqual(AR.aiCommandAction(w.e, 1), {}, 'AI has nothing left to decide for doctrines (never stalls)');
});

// ===========================================================================
// test_sw11e_army_rules.gd
// ===========================================================================

const SW = {
  LOGAN: 'U_LOGAN_GRIMNAR_A',
  GH: 'U_GREY_HUNTERS_A',
  BC: 'U_BLOOD_CLAWS_A',
  WULFEN: 'U_WULFEN_A',
  WGBL: 'U_WOLF_GUARD_BATTLE_LEADER_A',
  PRIEST: 'U_WOLF_PRIEST_A',
  VEN: 'U_VENERABLE_DREADNOUGHT_A',
  RAGNAR: 'U_RAGNAR_BLACKMANE_A',
  BOYZ: 'U_BOYZ_B',
};

function swWorld(): World {
  const w = new World('sw11e_s2_wolves_active');
  w.enter(PHASE_COMMAND);
  w.remember();
  return w;
}
const swRestore = (w: World): void => w.restore({ keepPrefix: 'sw11e_listbuild_', resetAttach: true });

test('SW army rules A: gating', () => {
  const w = swWorld();
  const s = w.state;
  assert.ok(C.isSwArmy(s, 1), 'P1 is a Space Wolves army');
  assert.ok(!C.isSwArmy(s, 2), 'P2 (Orks) is not');
  assert.ok(C.hasCombatDoctrines(s, w.unit(SW.GH)), 'Grey Hunters have Combat Doctrines (SW army)');
  assert.ok(!C.hasCombatDoctrines(s, w.unit(SW.BOYZ)), 'Ork Boyz have no Combat Doctrines');
  fac(s, 1).detachments = ['Saga of the Great Wolf', 'Champions of Fenris', 'Gladius Task Force'];
  const acts = w.ctx.codex.concat('command_actions', w.e, 1) as Obj[];
  const sel = acts.filter((a) => a.type === 'SELECT_COMBAT_DOCTRINE');
  for (const a of sel) assert.equal(a.sw11e, true, `doctrine action ${a.doctrine_key} is the codex army rule (sw11e)`);
  assert.ok(sel.length === 3 && acts.filter((a) => a.type === 'SKIP_COMBAT_DOCTRINE').length === 1, 'exactly 3 doctrine actions + 1 skip');
});

test('SW army rules F: Transhuman Strategist', () => {
  const w = new World('sw11e_s2_wolves_active');
  const s = w.state;
  const [p1, p2] = [cp(s, 1), cp(s, 2)];
  w.enter(PHASE_COMMAND);
  // Godot: 8 / 7 after the Command phase's own +1 each (2.11).
  assert.equal(cp(s, 1), p1 + 1, 'P1 (WARLORD Logan Grimnar): +1CP at the round-2 start');
  assert.equal(cp(s, 2), p2, 'P2 (Orks): nothing');
  assert.equal(w.flags(SW.LOGAN)[AR.F_TRANSHUMAN_ROUND], 2, 'WARLORD carries the round marker');
  applyDiffs(s, AR.onBattleRoundStart(w.e, 2));
  assert.equal(cp(s, 1), p1 + 1, 'once per battle round');
  s.meta.battle_round = 3;
  s.players['1'].cp = 2;
  s.players['2'].cp = 2;
  w.enter(PHASE_COMMAND);
  assert.ok(cp(s, 1) === 3 && cp(s, 2) === 2, 'round 3: P1 +1 (Transhuman Strategist), P2 nothing');
  s.meta.battle_round = 4;
  w.unit(SW.LOGAN).meta.is_warlord = false;
  w.unit(SW.GH).meta.is_warlord = true;
  let before = cp(s, 1);
  applyDiffs(s, AR.onBattleRoundStart(w.e, 4));
  assert.equal(cp(s, 1), before, 'Grey Hunters WARLORD (no Transhuman Strategist): no CP');
  w.unit(SW.LOGAN).meta.is_warlord = true;
  w.unit(SW.GH).meta.is_warlord = false;
  w.unit(SW.RAGNAR).meta.is_warlord = false;
  s.meta.battle_round = 5;
  for (const m of w.unit(SW.LOGAN).models) m.alive = false;
  before = cp(s, 1);
  applyDiffs(s, AR.onBattleRoundStart(w.e, 5));
  assert.equal(cp(s, 1), before, 'destroyed WARLORD: no CP');
});

test('SW army rules B: Combat Doctrines selection', () => {
  const w = swWorld();
  const s = w.state;
  swRestore(w);
  w.enter(PHASE_COMMAND);
  assert.ok(AR.selectionOpen(w.e, 1) && !AR.selectionOpen(w.e, 2), "selection open for P1 only in P1's Command phase");
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'berserk', player: 1 }).success, 'unknown doctrine refused');
  const r = w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 });
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(AR.armyDoctrine(s, 1), 'assault');
  assert.equal(AR.timesUsed(s, 1, 'assault'), 1, 'used once');
  assert.ok(C.doctrineActive(s, w.unit(SW.GH), 'assault'), 'Grey Hunters: assault active');
  assert.ok(C.doctrineActive(s, w.unit(SW.LOGAN), 'assault'), 'Logan Grimnar (has the ability): assault active');
  assert.deepEqual(C.activeDoctrines(s, w.unit(SW.BOYZ)), [], 'Ork Boyz: no doctrine');
  assert.ok(String(r.message).includes('Assault Doctrine active'));
  assert.ok(!AR.selectionOpen(w.e, 1), 'no second selection this Command phase');
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'devastator', player: 1 }).success);
  // test_sw11e_army_rules.gd:294 asks SWArmyRules11e.command_actions only (SWDetachments11e adds Howling Onslaught).
  assert.deepEqual(w.ctx.codex.concatOf('command_actions', ['SWArmyRules11e'], w.e, 1), [], 'no doctrine actions left this phase');
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), 'assault', "re-entering P1's Command phase keeps the choice");
  s.meta.battle_round = 3;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), '', 'round 3: expired');
  const keys = w.available(1);
  assert.ok(!keys.includes('assault') && keys.includes('devastator') && keys.includes('tactical'), `${keys}`);
  assert.ok(!w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 }).success, 'assault a second time refused');
  assert.ok(w.act({ type: 'SKIP_COMBAT_DOCTRINE', player: 1 }).success, 'SKIP succeeds');
  assert.ok(AR.armyDoctrine(s, 1) === '' && AR.decidedThisCommandPhase(s, 1));
  assert.ok(AR.timesUsed(s, 1, 'devastator') === 0 && AR.timesUsed(s, 1, 'tactical') === 0, 'skip uses nothing');
  s.meta.battle_round = 4;
  w.enter(PHASE_MOVEMENT);
  assert.ok(!AR.selectionOpen(w.e, 1), 'no selection outside the Command phase');
});

test('SW army rules C: Codex Discipline', () => {
  const w = swWorld();
  const s = w.state;
  swRestore(w);
  fac(s, 1).sw11e_doctrines_used = { assault: 1 };
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'assault'), 'without Gladius: assault used up');
  fac(s, 1).detachments = ['Saga of the Great Wolf', 'Gladius Task Force'];
  assert.ok(AR.doctrineAvailable(w.e, 1, 'assault'), 'with Gladius: assault one more time');
  w.enter(PHASE_COMMAND);
  assert.ok(w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'assault', player: 1 }).success, 'second assault succeeds');
  assert.equal(AR.timesUsed(s, 1, 'assault'), 2);
  fac(s, 1).sw11e_doctrines_used = { assault: 2, tactical: 1 };
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'tactical'), 'the extra selection is spent: tactical only once');
  assert.ok(AR.doctrineAvailable(w.e, 1, 'devastator'), 'devastator still once');
  assert.ok(!AR.doctrineAvailable(w.e, 1, 'assault'), 'assault never a third time');
});

test('SW army rules D: doctrine effects, per-unit and Attached doctrines', () => {
  const w = swWorld();
  const s = w.state;
  const e = w.e;
  swRestore(w);
  w.flags(SW.GH).advanced = true;
  w.flags(SW.GH).cannot_charge = true;
  w.unit(SW.GH).status = UnitStatus.MOVED;
  w.enter(PHASE_CHARGE);
  assert.ok(!w.canCharge(SW.GH), 'no doctrine: an advanced unit cannot charge');
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.ok(hasEffectAdvanceAndCharge(w.unit(SW.GH), e), 'ASSAULT: advance_and_charge');
  assert.ok(w.canCharge(SW.GH), 'ASSAULT: the advanced Grey Hunters may charge');
  assert.ok(!hasEffectAdvanceAndShoot(w.unit(SW.GH), e), 'ASSAULT does not give advance-and-shoot');
  w.flags(SW.VEN).advanced = true;
  w.flags(SW.VEN).cannot_charge = true;
  fac(s, 1).sw11e_doctrine = '';
  const typesNone = w.shootingTypes(SW.VEN);
  fac(s, 1).sw11e_doctrine = 'devastator';
  const typesDev = w.shootingTypes(SW.VEN);
  assert.ok(!typesNone.includes('assault') && !typesNone.includes('normal'), `no doctrine: ${typesNone}`);
  assert.ok(typesDev.includes('assault'), `DEVASTATOR: ${typesDev}`);
  const sb = (w.unit(SW.VEN).meta.weapons ?? []).find((x: Obj) => String(x.name ?? '').toLowerCase() === 'storm bolter') ?? {};
  const st = getShootingType('assault')!;
  const deps = targetingDeps({ env: e });
  assert.ok(Object.keys(sb).length > 0 && st.weaponAllowed(sb, w.unit(SW.VEN), s, deps).allowed, 'DEVASTATOR: the Storm Bolter is allowed under Assault shooting');
  fac(s, 1).sw11e_doctrine = '';
  assert.ok(!st.weaponAllowed(sb, w.unit(SW.VEN), s, deps).allowed, 'no doctrine: the Storm Bolter is NOT allowed under Assault shooting');
  fac(s, 1).sw11e_doctrine = 'devastator';
  assert.ok(hasEffectAdvanceAndShoot(w.unit(SW.VEN), e), 'DEVASTATOR: advance_and_shoot');
  assert.ok(!hasEffectAdvanceAndCharge(w.unit(SW.VEN), e), 'DEVASTATOR does not give advance-and-charge');
  swRestore(w);
  w.flags(SW.BC).fell_back = true;
  w.flags(SW.BC).cannot_shoot = true;
  w.flags(SW.BC).cannot_charge = true;
  w.unit(SW.BC).status = UnitStatus.MOVED;
  w.moveTo(SW.BC, 9.0, 40.0);
  w.enter(PHASE_CHARGE);
  assert.ok(!w.canCharge(SW.BC), 'no doctrine: a unit that fell back cannot charge');
  assert.deepEqual(w.shootingTypes(SW.BC), [], 'no doctrine: a unit that fell back has no shooting type');
  fac(s, 1).sw11e_doctrine = 'tactical';
  assert.ok(hasEffectFallBackAndShoot(w.unit(SW.BC), e) && hasEffectFallBackAndCharge(w.unit(SW.BC), e), 'TACTICAL: fall back and shoot + charge');
  assert.ok(w.canCharge(SW.BC), 'TACTICAL: the Blood Claws may charge after falling back');
  assert.ok(w.shootingTypes(SW.BC).includes('normal'), `TACTICAL: Normal shooting: ${w.shootingTypes(SW.BC)}`);
  swRestore(w);
  fac(s, 1).sw11e_doctrine = 'assault';
  w.flags(SW.GH).sw11e_doctrine = 'tactical';
  w.flags(SW.GH).sw11e_doctrine_expires_player = 1;
  assert.deepEqual(C.activeDoctrines(s, w.unit(SW.GH)), ['tactical'], 'a per-unit doctrine replaces the army doctrine for that unit');
  assert.ok(hasEffectFallBackAndCharge(w.unit(SW.GH), e) && !hasEffectAdvanceAndCharge(w.unit(SW.GH), e), 'per-unit tactical: fall back and charge, no advance-and-charge');
  w.flags(SW.LOGAN).sw11e_doctrine_extra = ['assault', 'devastator', 'tactical'];
  assert.equal(AR.groupDoctrines(s, w.unit(SW.LOGAN)).length, 3, 'extra doctrines (Guile of the Wolf) add to the army doctrine');
  w.unit(SW.LOGAN).attached_to = SW.GH;
  w.unit(SW.GH).attachment_data = { attached_characters: [SW.LOGAN] };
  assert.ok(AR.groupDoctrineActive(s, w.unit(SW.GH), 'devastator') && AR.groupDoctrineActive(s, w.unit(SW.GH), 'assault'), "Attached unit: Logan's Guile doctrines cover the unit he leads");
  swRestore(w);
  fac(s, 1).sw11e_doctrine = 'assault';
  w.flags(SW.BOYZ).advanced = true;
  assert.ok(!hasEffectAdvanceAndCharge(w.unit(SW.BOYZ), e), 'Ork Boyz: no advance-and-charge from the Space Wolves doctrine');
});

test('SW army rules E: expiry', () => {
  const w = swWorld();
  const s = w.state;
  swRestore(w);
  w.enter(PHASE_COMMAND);
  assert.ok(w.act({ type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: 'tactical', player: 1 }).success);
  w.flags(SW.GH).sw11e_doctrine = 'assault';
  w.flags(SW.GH).sw11e_doctrine_expires_player = 1;
  w.flags(SW.BOYZ).sw11e_doctrine = 'assault';
  w.flags(SW.BOYZ).sw11e_doctrine_expires_player = 2;
  s.meta.active_player = 2;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), 'tactical', "P1's doctrine lasts through the opponent's Command phase");
  assert.equal(w.flags(SW.GH).sw11e_doctrine, 'assault', "P1's per-unit doctrine kept in P2's Command phase");
  assert.ok(C.doctrineActive(s, w.unit(SW.BC), 'tactical'), "doctrine active in the opponent's turn");
  s.meta.active_player = 1;
  s.meta.battle_round = 3;
  w.enter(PHASE_COMMAND);
  assert.equal(AR.armyDoctrine(s, 1), '', "the start of P1's next Command phase ends the army doctrine");
  assert.ok(!Object.hasOwn(w.flags(SW.GH), 'sw11e_doctrine') && !Object.hasOwn(w.flags(SW.GH), 'sw11e_doctrine_expires_player'), "... and P1's per-unit doctrine");
  assert.equal(w.flags(SW.BOYZ).sw11e_doctrine, 'assault', "another player's per-unit key untouched");
  assert.equal(AR.timesUsed(s, 1, 'tactical'), 1, 'used count persists');
});

test('SW army rules G: Curse of the Wulfen and Bestial Forms', () => {
  const w = swWorld();
  const s = w.state;
  const e = w.e;
  swRestore(w);
  const wf = w.unit(SW.WULFEN);
  assert.equal(Number(wf.meta.stats.objective_control), 0, 'Wulfen print OC 0');
  assert.equal(AR.ocBonus(s, wf), 1, 'WGBL (SPACE WOLVES CHARACTER) within 6": +1 OC (INFANTRY)');
  assert.equal(modelOc(wf, wf.models[0], w.ctx, s), 1, 'model OC 0 -> 1 through MissionManager.model_oc (oc_bonus_ungated hook)');
  let ctrl = checkAllObjectives(s, w.ctx);
  assert.equal(ctrl.control.obj_nml_1 ?? 0, 1, `the cursed Wulfen control obj_nml_1: ${JSON.stringify(ctrl.control)}`);
  applyDiffs(s, ctrl.changes);
  w.moveTo(SW.WGBL, 22.0, 18.0);
  assert.equal(AR.ocBonus(s, wf), 0, `character 10"+ away, no Wolf Priest within 12": ${AR.curseSource(s, wf)}`);
  ctrl = checkAllObjectives(s, w.ctx);
  assert.equal(ctrl.control.obj_nml_1 ?? 0, 0, `... obj_nml_1 no longer controlled: ${JSON.stringify(ctrl.control)}`);
  applyDiffs(s, ctrl.changes);
  w.moveTo(SW.PRIEST, 20.0, 22.5);
  assert.equal(AR.ocBonus(s, wf), 1, `WOLF PRIEST within 12": ${AR.curseSource(s, wf)}`);
  w.moveTo(SW.PRIEST, 28.0, 22.5);
  assert.equal(AR.ocBonus(s, wf), 0, `WOLF PRIEST 13"+ away: ${AR.curseSource(s, wf)}`);
  swRestore(w);
  w.unit(SW.WGBL).meta.keywords.push('WULFEN');
  assert.equal(AR.ocBonus(s, w.unit(SW.WULFEN)), 0, 'a WULFEN CHARACTER does not switch the curse on');
  w.unit(SW.WGBL).meta.keywords = w.unit(SW.WGBL).meta.keywords.filter((k: string) => k !== 'WULFEN');
  w.flags(SW.WULFEN).battle_shocked = true;
  assert.equal(AR.ocBonus(s, w.unit(SW.WULFEN)), 0, 'battle-shocked: no bonus');
  delete w.flags(SW.WULFEN).battle_shocked;
  const v = w.unit(SW.VEN);
  v.meta.abilities.push({ name: 'Curse of the Wulfen' });
  v.meta.keywords.push('WULFEN');
  w.moveTo(SW.VEN, 18.0, 21.0);
  assert.equal(AR.ocBonus(s, v), 3, 'VEHICLE with the curse near a character: +3 OC');
  v.meta.abilities.pop();
  v.meta.keywords = v.meta.keywords.filter((k: string) => k !== 'WULFEN');
  assert.equal(AR.ocBonus(s, w.unit(SW.GH)), 0, 'a unit without the ability gets nothing');
  swRestore(w);
  const transport = { transport_data: { capacity: 12, capacity_multipliers: {} } };
  assert.equal(unitCapacityCost(e, w.unit(SW.WULFEN), transport), 10, '5 Wulfen take the space of 10 models');
  assert.equal(unitCapacityCost(e, w.unit(SW.GH), transport), 10, '10 Grey Hunters take 10');
});

test('SW army rules H: Sons of Russ', () => {
  const w = swWorld();
  const s = w.state;
  const u = (name: string, kws: string[]): Obj => ({ meta: { name, keywords: kws, points: 100, stats: {}, abilities: [] }, models: [{ id: 'm1' }] });
  const swArmy = (units: Obj, dets = ['Saga of the Great Wolf']): Obj => ({ faction: { name: 'Space Wolves', points: 2000, detachment: dets[0], detachments: dets }, units });
  const ok = swArmy({ A: u('Grey Hunters', ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'INFANTRY']), B: u('Intercessor Squad', ['ADEPTUS ASTARTES', 'INFANTRY', 'BATTLELINE']) });
  assert.deepEqual(AR.validateArmy(ok).errors, [], 'a Space Wolves army without APOTHECARY units: no Sons of Russ error');
  const bad = swArmy({ A: u('Grey Hunters', ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'INFANTRY']), APO: u('Apothecary', ['ADEPTUS ASTARTES', 'CHARACTER', 'INFANTRY', 'APOTHECARY']) });
  const v = AR.validateArmy(bad);
  assert.ok(v.errors.length === 1 && v.errors[0].includes('Sons of Russ'), JSON.stringify(v));
  const smArmy = { faction: { name: 'Space Marines', points: 2000, detachment: 'Gladius Task Force' }, units: { APO: u('Apothecary', ['ADEPTUS ASTARTES', 'CHARACTER', 'INFANTRY', 'APOTHECARY']) } };
  assert.deepEqual(AR.validateArmy(smArmy).errors, [], 'a non-Space Wolves Space Marine army may include an Apothecary');
  w.unit(SW.GH).meta.keywords.push('APOTHECARY');
  const live = w.ctx.codex.concat('live_army_problems', w.e, 1) as string[];
  assert.ok(live.length === 1 && live[0].includes('Sons of Russ'), JSON.stringify(live));
  w.unit(SW.GH).meta.keywords.pop();
  assert.deepEqual(AR.liveArmyProblems(s, 1), [], 'live: none on the fixture army');
});

test('SW army rules I: the module AI', () => {
  const w = swWorld();
  const s = w.state;
  swRestore(w);
  w.enter(PHASE_COMMAND);
  const d = AR.aiCommandAction(w.e, 1);
  assert.equal(d.doctrine_key, 'tactical', `AI: engaged units (Blood Claws vs Boyz) -> Tactical Doctrine: ${JSON.stringify(d)}`);
  assert.ok(w.act(d).success, "AI's action executes");
  assert.deepEqual(AR.aiCommandAction(w.e, 1), {}, 'after deciding, the AI moves on');
  swRestore(w);
  s.meta.battle_round = 1;
  for (const uid of Object.keys(s.units)) if (Number(w.unit(uid).owner) === 2) w.moveTo(uid, 40.0, 2.5);
  w.enter(PHASE_COMMAND);
  const hold = AR.aiCommandAction(w.e, 1);
  assert.equal(hold.type, 'SKIP_COMBAT_DOCTRINE', JSON.stringify(hold));
  assert.ok(w.act(hold).success, 'the SKIP executes');
  assert.deepEqual(AR.aiCommandAction(w.e, 1), {}, 'never stalls');
});

test('doctrineExtraSource: with no Mastery implementation the hooks answer neutrally', () => {
  const w = swWorld();
  assert.equal(w.ctx.codex.sum('doctrine_extra_selections', w.e, 1, 'assault'), 0);
  assert.equal(AR.doctrineExtraSource(w.e, 1, 'assault'), '');
});

// ---------------------------------------------------------------------------
// Default registration: the engine's default context (engineContextFor, the
// replay / sim context) carries the Space Marines + Astartes modules —
// SWCommon's is_sm_army, the doctrine hooks, Assault Brethren's
// doctrine_extra_selections (Iron Hands / SW doctrine limits read them).
// ---------------------------------------------------------------------------

test('default codex registration: CODEX_MODULES and engineContextFor include Space Marines + Astartes', async () => {
  const { CODEX_MODULES, registerCodexModules } = await import('../src/codex/register.ts');
  const { registerSpaceMarines } = await import('../src/codex/space_marines/index.ts');
  const { registerAstartes } = await import('../src/codex/astartes/index.ts');
  const { engineContextFor } = await import('../src/replay/engine-context.ts');
  assert.ok(CODEX_MODULES.includes(registerSpaceMarines), 'CODEX_MODULES registers Space Marines');
  assert.ok(CODEX_MODULES.includes(registerAstartes), 'CODEX_MODULES registers the Astartes base (SWCommon / SWArmyRules11e)');
  const S = loadFixture('sm11e_m3b_active');
  const source = { label: 'z5', format: 'test', version: 1, initialState: S, initialHash: 0, steps: [], hasRecordedDiffs: false } as unknown as Parameters<typeof engineContextFor>[0];
  for (const codex of [registerCodexModules(), engineContextFor(source).codex]) {
    assert.ok(codex.sources('is_sm_army').some((s) => s.startsWith('SWCommon.')), `is_sm_army from SWCommon (Astartes base): ${codex.sources('is_sm_army')}`);
    assert.ok(codex.sources('doctrine_extra_selections').some((s) => s.startsWith('SMDetachmentsB.')), `doctrine_extra_selections from SMDetachmentsB: ${codex.sources('doctrine_extra_selections')}`);
    for (const script of ['SMCodex11e', 'SMAbilitiesA', 'SMAbilitiesB', 'SMAbilitiesC', 'SMDetachmentsA', 'SMDetachmentsB', 'SWArmyRules11e']) {
      assert.ok(Object.keys(HOOK_SPECS).some((h) => codex.sources(h as never).some((s) => s.startsWith(`${script}.`))), `${script} registers at least one hook`);
    }
    assert.equal(codex.any('is_sm_army', { ctx: smCtx(), state: S }, 1), true, 'the SM fixture army is an SM army through the default registry');
  }
});

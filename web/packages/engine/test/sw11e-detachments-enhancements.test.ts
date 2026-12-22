// Ports of the Godot Space Wolves detachment / enhancement tests (checklist
// 3.7, session Z3b) against the real fixture
// 40k/tests/saves/sw11e_s2_wolves_active.w40ksave (P1 Space Wolves: Saga of
// the Great Wolf + Champions of Fenris; P2 Orks), every check through the
// registered codex hooks (ctx.codex) and the ported engine call sites:
//   tests/test_sw11e_detachments.gd   A-E
//   tests/test_sw11e_enhancements.gd  A-I
//
// NOT PORTED (and why):
//   - "edition 10" checks: the JS engine is 11e only (plan §10.1).
//   - "Game Log names X": GameEventLog is UI (Phase 5); the module's logger line is checked.
//   - test_sw11e_detachments D "AIDecisionMaker routes to Howling Onslaught"
//     and test_sw11e_enhancements F "AIDecisionMaker.decide_window_stratagem":
//     Phase 4; the module's own AI helpers (aiCommandAction, aiDecide) are checked.
//   - test_sw11e_detachments E "ArmyListManager.validate_army_construction_11e":
//     the army builder; ArmyListManager._sw11e_army_problems (data layer) is checked.
//   - test_sw11e_enhancements A (EnhancementRules11e.validate_army bearer
//     restrictions): data layer (src/data/army/enhancement-rules.ts), checked
//     here through enhancementRulesValidate.
//   - test_sw11e_enhancements B "list build: Ragnar's model +2 W" against the
//     army JSON: the fixture already carries the list-build result; the
//     list-build function itself is checked on synthetic units.
//   - test_sw11e_enhancements F Howlmaw: the forced battle-shock roll reads
//     CommandPhase._get_effective_leadership (2.11, Y2, not injected on this
//     branch): a TEST STUB (datasheet Ld) is injected, see World.ctx.
//   - test_sw11e_enhancements H redeploy table (FactionAbilityManager
//     get_razgit_eligible_units / GameState.get_redeploy_units_for_player):
//     checked through phases/services.ts getRazgitEligibleUnits where ported.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ork11eAbMods } from '../src/attack/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import * as D from '../src/codex/space_wolves/detachments.ts';
import { Tx } from '../src/core/tx.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { hasBattleShockImmunity } from '../src/phases/command/queries.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { applyListBuild as swEnhApplyListBuild } from '../src/data/army/listbuild/sw-enhancements.ts';
import { sw11eArmyProblems } from '../src/data/army/listbuild/sw-validation.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENERATED_DIR } from '../src/data/build.ts';
import { validateArmyEnhancements } from '../src/data/army/enhancement-rules.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { commandAvailableActions, processCommand, validateCommand } from '../src/phases/command/index.ts';
import { mctx } from '../src/phases/movement/context.ts';
import { resolveAdvanceRoll } from '../src/phases/movement/advance.ts';
import { mlGet } from '../src/phases/movement/local.ts';
import { unitMovement } from '../src/phases/movement/moves.ts';
import { getRazgitEligibleUnits, getRedeployEnhancement } from '../src/phases/services.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { GodotRng } from '../src/rng/index.ts';
import { canAttach, enhancementCanLeadExtras } from '../src/rules/attachments.ts';
import { heroicInterventionEligibleUnits11e, isHeroicInterventionAvailable } from '../src/stratagems/core/charge-fight.ts';
import { getWindowOffers } from '../src/stratagems/offers.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { canUseStratagem, previewCpCost } from '../src/stratagems/validate.ts';
import { UnitStatus } from '../src/state/schema.ts';
import { applyDiffs, cp, env, fac, flagsOf, loadFixture, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'sw11e_s2_wolves_active';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_CHARGE = 9;
const PHASE_FIGHT = 10;
const PX = 40.0;

const LOGAN = 'U_LOGAN_GRIMNAR_A';
const GH = 'U_GREY_HUNTERS_A';
const BC = 'U_BLOOD_CLAWS_A';
const TWC = 'U_THUNDERWOLF_CAVALRY_A';
const WULFEN = 'U_WULFEN_A';
const WGBL = 'U_WOLF_GUARD_BATTLE_LEADER_A';
const ARJAC = 'U_ARJAC_ROCKFIST_A';
const PRIEST = 'U_WOLF_PRIEST_A';
const RAGNAR = 'U_RAGNAR_BLACKMANE_A';
const VEN = 'U_VENERABLE_DREADNOUGHT_A';
const BOYZ = 'U_BOYZ_B';
const MEGA = 'U_MEGANOBZ_A';
const DREAD = 'U_DEFF_DREAD_A';
const GRETS = 'U_GRETCHIN_C';

const LOADOUT = nodeLoadoutContext();
const TABLES = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const enhancementRulesValidate = (army: Obj): { errors: string[]; warnings: string[] } => validateArmyEnhancements(TABLES, army);

/** One test world: the fixture, a context with every ported codex module, the Godot tests' helpers. */
class World {
  readonly state: Obj;
  readonly log = recordingLogger();
  readonly ctx = smCtx({
    logger: this.log,
    // The ported codex modules (CODEX_MODULES: Orks, Custodes, Astartes, Space Wolves). The Space
    // Marines modules are left out: their roll_bonus advance-roll site is unported (Z5) and this
    // fixture has no SM-only units.
    codex: registerCodexModules(),
    // RulesEngine engagement queries of the HEROIC INTERVENTION offer, wired to their ports (2.2).
    stratagemRules: {
      is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board),
      check_units_in_engagement_range: (a: Obj, b: Obj, board: Obj) => checkUnitsInEngagementRange(a, b, board),
    },
    // CommandPhase queries (2.11, session Y2, not on this branch): _has_battle_shock_immunity is the
    // ported phases/command/queries.ts; _get_effective_leadership is a TEST STUB (the datasheet Ld,
    // no modifiers) until Y2 injects ctx.services.CommandPhase.
    services: { CommandPhase: { _has_battle_shock_immunity: hasBattleShockImmunity, _get_effective_leadership: (st: Obj, id: string) => Number(st.units[id]?.meta?.stats?.leadership ?? 7) } } as never,
  });
  readonly base: Obj = {};

  constructor() {
    this.state = loadFixture(FIXTURE);
    this.enter(PHASE_COMMAND);
    for (const uid of Object.keys(this.state.units)) this.base[uid] = this.state.units[uid].models.map((m: Obj) => (m.position ? { ...m.position } : m.position));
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

  /** The codex part of entering a phase: CommandPhase._on_phase_enter runs on_command_phase_start (CommandPhase.gd:203). */
  enter(phase: number): void {
    this.state.meta.phase = phase;
    if (phase === PHASE_COMMAND) this.ctx.codex.concatApplied('on_command_phase_start', this.e, (d) => applyDiffs(this.state, d), Number(this.state.meta.active_player));
  }

  setDets(p: number, dets: string[]): void {
    fac(this.state, p).detachment = dets[0];
    fac(this.state, p).detachments = [...dets];
  }

  setEnh(uid: string, enh: string[]): void {
    this.unit(uid).meta.enhancements = [...enh];
  }

  /** _restore (test_sw11e_detachments.gd:108-131). */
  restore(): void {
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
      for (const k of Object.keys(u.flags ?? {})) if (k.startsWith('sw11e_listbuild_') || k === 'sw11e_transhuman_round') keep[k] = u.flags[k];
      u.flags = keep;
      u.status = UnitStatus.DEPLOYED;
      delete u.attached_to;
      if (u.attachment_data !== undefined) u.attachment_data = { attached_characters: [] };
    }
    s.meta.active_player = 1;
    s.meta.battle_round = 2;
    for (const p of [1, 2]) for (const k of Object.keys(fac(s, p))) if (k.startsWith('sw11e_')) delete fac(s, p)[k];
    this.setDets(1, ['Saga of the Great Wolf', 'Champions of Fenris']);
    s.phase_state ??= {};
    delete s.phase_state.stratagem_usage;
    this.resetUsage();
  }

  /** SM._usage_history = {"1": [], "2": []} (the TS ledger lives in state). */
  resetUsage(): void {
    const sm = (this.state.stratagem_manager ??= {});
    sm.usage_history = { '1': [], '2': [] };
    for (const p of ['1', '2']) if (this.state.players?.[p]) this.state.players[p].stratagems_used_this_phase = [];
  }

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

  mods(atk: string, tgt: string, melee: boolean): Obj {
    return ork11eAbMods(this.e, this.unit(atk), this.unit(tgt), { name: 'test' }, melee, this.state);
  }

  preview(sid: string, target: string): number {
    return previewCpCost(this.ctx, this.state, 1, sid, target);
  }

  use(sid: string, target: string, context: Obj = {}): Obj {
    const tx = new Tx(this.state);
    return useStratagem(this.ctx, this.state, tx, 1, sid, target, context) as Obj;
  }

  logged(needle: string): boolean {
    return this.log.lines.some((l) => l.includes(needle));
  }
}

const srcNames = (m: Obj): string[] => ((m.sources ?? []) as Obj[]).map((s) => String(s.name ?? ''));
const attach = (w: World, ch: string, bg: string): void => {
  w.unit(ch).attached_to = bg;
  w.unit(bg).attachment_data = { attached_characters: [ch] };
};

// ===========================================================================
// test_sw11e_detachments.gd
// ===========================================================================

test('SW detachments A: The Great Wolf Watches (Countercharge)', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  s.meta.active_player = 2;
  w.enter(PHASE_CHARGE);
  s.players['1'].cp = 3;
  assert.equal(w.preview('heroic_intervention', ARJAC), 0, 'HI on Arjac Rockfist (ADEPTUS ASTARTES CHARACTER) costs 0CP');
  assert.equal(w.preview('heroic_intervention', GH), 1, 'HI on the Grey Hunters (not a CHARACTER unit) costs 1CP');
  assert.deepEqual(D.stratagemCpDiscount(s, 1, 'fire_overwatch_11e', ARJAC), {}, 'another stratagem on Arjac: no discount');
  const r = w.use('heroic_intervention', ARJAC);
  assert.ok(r.success, `HI on Arjac used: ${JSON.stringify(r).slice(0, 300)}`);
  applyDiffs(s, r.diffs);
  assert.equal(cp(s, 1), 3, '... for 0CP (3 -> 3)');
  assert.equal(Number(w.flags(ARJAC)[D.F_COUNTERCHARGE_ROUND] ?? -1), 2, 'Countercharge marked for this battle round');
  assert.ok(w.logged('Countercharge'), 'the log names Countercharge');
  assert.equal(w.preview('heroic_intervention', ARJAC), 1, "once per battle round per unit: Arjac's next HI this round costs 1CP");
  assert.equal(w.preview('heroic_intervention', LOGAN), 0, 'another CHARACTER unit (Logan) still gets it this round');
  s.meta.battle_round = 3;
  assert.equal(w.preview('heroic_intervention', ARJAC), 0, "next battle round: Arjac's Countercharge is back");
  s.meta.battle_round = 2;
  attach(w, WGBL, GH);
  assert.equal(w.preview('heroic_intervention', GH), 0, 'Grey Hunters led by the Battle Leader: HI costs 0CP');
  delete w.unit(WGBL).attached_to;
  w.unit(GH).attachment_data = { attached_characters: [] };
  w.setDets(1, ['Saga of the Great Wolf']);
  assert.equal(w.preview('heroic_intervention', LOGAN), 1, 'without Champions of Fenris: HI on Logan costs 1CP');
  w.setDets(1, ['Saga of the Great Wolf', 'Champions of Fenris']);
  // 0 CP: still offered (a CHARACTER unit can afford it).
  w.restore();
  s.meta.active_player = 2;
  w.enter(PHASE_CHARGE);
  s.players['1'].cp = 0;
  w.moveTo(GRETS, 38.0, 44.5);
  const avail = isHeroicInterventionAvailable(w.ctx, s, 1) as Obj;
  const rows = heroicInterventionEligibleUnits11e(w.ctx, s, 1).map((x) => String(x.unit_id));
  assert.ok(rows.includes(ARJAC) && avail.available, `0CP and Arjac (CHARACTER) has an HI target: the window is available ${JSON.stringify(rows)} ${JSON.stringify(avail)}`);
  assert.ok(canUseStratagem(w.ctx, s, 1, 'heroic_intervention', ARJAC).can_use, '0CP: HI on Arjac can be used');
  assert.ok(!canUseStratagem(w.ctx, s, 1, 'heroic_intervention', GH).can_use, '0CP: HI on the Grey Hunters cannot');
});

function meleeLethal(w: World, atk: string, tgt: string, seed: number): Obj {
  const board = structuredClone(w.state);
  const res = resolveMeleeAttacks(createAttackEnv(w.ctx, board, LOADOUT), { type: 'FIGHT', actor_unit_id: atk, payload: { assignments: [{ attacker: atk, target: tgt, weapon: 'Wolf Guard Weapon' }] } }, board, new GodotRng(BigInt(seed)));
  const out = { lethal: false, dice: (res.dice ?? []).length, auto: 0 };
  for (const b of (res.dice ?? []) as Obj[]) {
    if (b.lethal_hits_weapon) out.lethal = true;
    out.auto += Number(b.lethal_hits_auto_wounds ?? b.lethal_auto_wounds ?? 0);
  }
  return out;
}

test('SW detachments B: Legendary Slayers', () => {
  const w = new World();
  w.restore();
  assert.ok(!w.mods(TWC, DREAD, true).lethal, 'without Saga of the Beastslayer: no lethal hits');
  w.setDets(1, ['Saga of the Beastslayer', 'Champions of Fenris']);
  const m = w.mods(TWC, DREAD, true);
  assert.ok(m.lethal, `Thunderwolf Cavalry vs Deff Dread (VEHICLE): [LETHAL HITS] ${JSON.stringify(m)}`);
  assert.ok(srcNames(m).includes('Legendary Slayers (Saga of the Beastslayer)'), '... source named for the ledger');
  assert.ok(w.mods(BC, DREAD, false).lethal, 'ranged attacks too (Blood Claws vs the Deff Dread)');
  w.unit(BOYZ).meta.keywords.push('CHARACTER');
  assert.ok(w.mods(WULFEN, BOYZ, true).lethal, 'Wulfen vs a CHARACTER unit: lethal');
  w.unit(BOYZ).meta.keywords = w.unit(BOYZ).meta.keywords.filter((k: string) => k !== 'CHARACTER');
  assert.ok(!w.mods(BC, BOYZ, true).lethal, 'Blood Claws vs Boyz (INFANTRY): no lethal');
  assert.ok(!w.mods(GH, DREAD, true).lethal, 'Grey Hunters (not a slayer unit) vs the Deff Dread: no lethal');
  const withDet = meleeLethal(w, TWC, DREAD, 11);
  w.setDets(1, ['Saga of the Great Wolf', 'Champions of Fenris']);
  const without = meleeLethal(w, TWC, DREAD, 11);
  assert.ok(withDet.lethal, `real melee: the attack block carries [LETHAL HITS] with the detachment ${JSON.stringify(withDet)}`);
  assert.ok(!without.lethal, `real melee: not without it (same seed) ${JSON.stringify(without)}`);
});

test('SW detachments C: Master of Wolves', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  assert.ok(D.advanceRollBonus(s, w.unit(GH)) === 0 && D.chargeRollBonus(s, w.unit(GH)) === 0, 'no doctrine: no Encircling Jaws');
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.equal(D.advanceRollBonus(s, w.unit(GH)), 1, 'ASSAULT: Encircling Jaws +1 advance');
  assert.equal(D.chargeRollBonus(s, w.unit(GH)), 1, 'ASSAULT: Encircling Jaws +1 charge');
  assert.equal(w.ctx.codex.sum('charge_roll_bonus', w.e, w.unit(GH)), 1, 'the charge_roll_bonus hook gives it');
  assert.equal(D.advanceRollBonus(s, w.unit(VEN)), 0, 'VEHICLE excluded (Venerable Dreadnought)');
  assert.equal(D.advanceRollBonus(s, w.unit(BOYZ)), 0, 'Orks never');
  w.setDets(1, ['Champions of Fenris']);
  assert.equal(D.advanceRollBonus(s, w.unit(GH)), 0, 'without Saga of the Great Wolf: none');
  w.setDets(1, ['Saga of the Great Wolf', 'Champions of Fenris']);
  // The advance roll in the Movement phase gets +1 (MovementPhase._resolve_advance_roll).
  w.enter(PHASE_MOVEMENT);
  const tx = new Tx(s);
  const r = resolveAdvanceRoll(mctx(w.ctx, s, tx), GH, 3);
  assert.ok(r.success, JSON.stringify(r).slice(0, 300));
  const dl = mlGet(s, 'dice_log') as unknown as Obj[];
  const ej = dl.find((x) => x && x.type === 'Encircling Jaws');
  assert.ok(ej, `the dice log shows Encircling Jaws ${JSON.stringify(dl).slice(0, 400)}`);
  assert.equal(ej.result, 'Advance roll 3 +1 = 4');
  assert.ok(w.logged('Encircling Jaws: U_GREY_HUNTERS_A advance roll 3 +1 = 4'), 'MovementPhase log line');
  w.restore();
  // Hunter's Eye: devastator — ranged hit rolls of 1.
  fac(s, 1).sw11e_doctrine = 'devastator';
  let m = w.mods(GH, GRETS, false);
  assert.ok(m.hit_reroll === 'ones' && srcNames(m).includes("Hunter's Eye (Master of Wolves)"), JSON.stringify(m));
  assert.equal(String(w.mods(GH, GRETS, true).hit_reroll ?? ''), '', "Hunter's Eye: not on melee attacks");
  assert.equal(String(w.mods(VEN, GRETS, false).hit_reroll ?? ''), '', "Hunter's Eye: not for a VEHICLE");
  // Ferocious Strike: tactical — vs a target within 9".
  fac(s, 1).sw11e_doctrine = 'tactical';
  m = w.mods(BC, BOYZ, true);
  assert.ok(Number(m.sustained ?? 0) === 1 && srcNames(m).includes('Ferocious Strike (Master of Wolves)'), JSON.stringify(m));
  const d = D.groupDistance(s, w.unit(GH), w.unit(GRETS));
  assert.equal(Number(w.mods(GH, GRETS, false).sustained ?? 0), d <= 9.0 ? 1 : 0, 'Ferocious Strike: ranged too, within 9"');
  w.moveTo(GRETS, 30.0, 30.0);
  assert.equal(Number(w.mods(GH, GRETS, false).sustained ?? 0), 0, `Ferocious Strike: not vs a target farther than 9" (${D.groupDistance(s, w.unit(GH), w.unit(GRETS)).toFixed(1)}")`);
  w.restore();
  assert.deepEqual(srcNames(w.mods(BC, BOYZ, true)).filter((n) => n.includes('Master of Wolves') || n.includes('Legendary')), [], 'no doctrine: no Master of Wolves modifiers');
  w.flags(GH).sw11e_doctrine = 'assault';
  assert.equal(D.advanceRollBonus(s, w.unit(GH)), 1, 'a per-unit assault doctrine gives Encircling Jaws');
});

test('SW detachments D: Howling Onslaught', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.enter(PHASE_COMMAND);
  assert.ok(D.howlingOnslaughtAvailable(s, 1), "available in P1's Command phase (Logan on the battlefield)");
  const acts = commandAvailableActions(w.ctx, s).filter((a) => a.type === 'USE_HOWLING_ONSLAUGHT');
  assert.equal(acts.length, 1, 'the Command phase offers USE_HOWLING_ONSLAUGHT');
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.equal(D.advanceRollBonus(s, w.unit(VEN)), 0, 'before: the VEHICLE has no Encircling Jaws');
  const act = { type: 'USE_HOWLING_ONSLAUGHT', player: 1 };
  assert.ok(validateCommand(w.ctx, s, act).valid, 'USE_HOWLING_ONSLAUGHT validates');
  const tx = new Tx(s);
  const r = processCommand(w.ctx, s, act, tx) as Obj;
  assert.ok(r.success, JSON.stringify(r));
  applyDiffs(s, r.changes);
  assert.equal(D.advanceRollBonus(s, w.unit(VEN)), 1, 'after: the Venerable Dreadnought (VEHICLE) benefits (Encircling Jaws)');
  assert.ok(w.logged('Howling Onslaught'), 'the log names Howling Onslaught');
  assert.ok(!D.howlingOnslaughtAvailable(s, 1), 'once per battle: not offered again');
  assert.ok(!validateCommand(w.ctx, s, act).valid, 'a second use is refused');
  s.meta.active_player = 2;
  w.enter(PHASE_COMMAND);
  assert.ok(D.howlingOnslaughtActive(s, 1), "still active in the opponent's Command phase");
  s.meta.active_player = 1;
  s.meta.battle_round = 3;
  w.enter(PHASE_COMMAND);
  assert.ok(!D.howlingOnslaughtActive(s, 1), "ended at the start of P1's next Command phase");
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.equal(D.advanceRollBonus(s, w.unit(VEN)), 0, '... the VEHICLE is excluded again');
  assert.ok(!D.howlingOnslaughtAvailable(s, 1), 'and never offered again this battle');
  w.restore();
  w.enter(PHASE_COMMAND);
  for (const m of w.unit(LOGAN).models) m.alive = false;
  assert.ok(!D.howlingOnslaughtAvailable(s, 1), 'Logan destroyed: not available');
  w.restore();
  w.setDets(1, ['Champions of Fenris']);
  assert.ok(!D.howlingOnslaughtAvailable(s, 1), 'without Saga of the Great Wolf: not available');
  w.restore();
  s.meta.active_player = 2;
  assert.ok(!D.howlingOnslaughtAvailable(s, 1), "not in the opponent's Command phase");
  w.restore();
  w.enter(PHASE_COMMAND);
  assert.deepEqual(D.aiCommandAction(s, 1), {}, 'AI: no doctrine running -> holds Howling Onslaught');
  fac(s, 1).sw11e_doctrine = 'assault';
  const pick = D.aiCommandAction(s, 1);
  assert.equal(pick.type, 'USE_HOWLING_ONSLAUGHT', `AI: doctrine running + a VEHICLE on the battlefield -> uses it ${JSON.stringify(pick)}`);
});

test('SW detachments E: Saga of the Great Wolf restriction', () => {
  const army: Obj = {
    faction: { name: 'Space Wolves', points: 2000, detachment: 'Saga of the Great Wolf', detachments: ['Saga of the Great Wolf'] },
    units: {
      A: { meta: { name: 'Grey Hunters', keywords: ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'INFANTRY'], points: 100 } },
      B: { meta: { name: 'Intercessor Squad', keywords: ['ADEPTUS ASTARTES', 'INFANTRY', 'BATTLELINE'], points: 80 } },
    },
  };
  assert.deepEqual(D.validateArmy(army).errors, [], 'Space Wolves + generic Codex: Space Marines datasheets: allowed');
  army.units.C = { meta: { name: 'Death Company Marines', keywords: ['ADEPTUS ASTARTES', 'BLOOD ANGELS', 'INFANTRY'], points: 90 } };
  const v = D.validateArmy(army);
  assert.ok(v.errors.length === 1 && v.errors[0].includes('BLOOD ANGELS'), JSON.stringify(v));
  assert.ok(sw11eArmyProblems(army).some((e) => e.includes('Master of Wolves')), 'ArmyListManager._sw11e_army_problems reports it');
  const w = new World();
  const hooked = w.ctx.codex.firstOf('validate_army', ['SWDetachments11e'], w.e, army);
  assert.deepEqual(hooked, v, 'the validate_army hook (SWDetachments11e) gives the same answer');
  army.faction.detachments = ['Champions of Fenris'];
  army.faction.detachment = 'Champions of Fenris';
  assert.deepEqual(D.validateArmy(army).errors, [], 'without Saga of the Great Wolf: no restriction');
});

test('SW detachments E2: live_army_problems', () => {
  const w = new World();
  w.restore();
  assert.deepEqual(D.liveArmyProblems(w.state, 1), [], 'the fixture army has no other Chapter');
  w.unit(GH).meta.keywords.push('BLOOD ANGELS');
  const p = D.liveArmyProblems(w.state, 1);
  assert.ok(p.length === 1 && p[0].includes('BLOOD ANGELS'), JSON.stringify(p));
  w.setDets(1, ['Champions of Fenris']);
  assert.deepEqual(D.liveArmyProblems(w.state, 1), [], 'without Saga of the Great Wolf: none');
});

// ===========================================================================
// test_sw11e_enhancements.gd
// ===========================================================================

const armyOf = (dets: string[], units: Obj): Obj => ({ faction: { name: 'Space Wolves', points: 2000, detachment: dets[0], detachments: dets }, units });
const au = (name: string, kws: string[], enh: string[]): Obj => ({ meta: { name, keywords: kws, points: 100, enhancements: enh, stats: { wounds: 4 } }, models: [{ id: 'm1', wounds: 4, current_wounds: 4 }] });

test('SW enhancements A: army validation (EnhancementRules11e)', () => {
  const wpKw = ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'CHARACTER', 'INFANTRY', 'WOLF PRIEST'];
  const wgblKw = ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'CHARACTER', 'INFANTRY', 'WOLF GUARD BATTLE LEADER'];
  const v = (dets: string[], u: Obj): string[] => enhancementRulesValidate(armyOf(dets, { A: u })).warnings;
  assert.deepEqual(v(['Saga of the Great Wolf'], au('Wolf Priest', wpKw, ['Howlmaw'])), [], 'Howlmaw on a Wolf Priest: clean');
  assert.notDeepEqual(v(['Saga of the Great Wolf'], au('Iron Priest', ['ADEPTUS ASTARTES', 'SPACE WOLVES', 'CHARACTER', 'INFANTRY', 'IRON PRIEST'], ['Howlmaw'])), [], 'Howlmaw on an Iron Priest: bearer warning');
  assert.notDeepEqual(v(['Saga of the Great Wolf'], au('Wolf Guard Battle Leader', wgblKw, ["Grimnar's Mark"])), [], "Grimnar's Mark on a Battle Leader: warning");
  assert.deepEqual(v(['Saga of the Great Wolf'], au('Captain in Terminator Armour', ['ADEPTUS ASTARTES', 'CHARACTER', 'INFANTRY', 'CAPTAIN', 'TERMINATOR'], ["Grimnar's Mark"])), [], "Grimnar's Mark on a Terminator Captain: clean");
  assert.notDeepEqual(v(['Champions of Fenris'], au('Wolf Priest', wpKw, ['Howlmaw'])), [], 'Howlmaw without Saga of the Great Wolf: warning');
  assert.deepEqual(v(['Champions of Fenris'], au('Wolf Guard Battle Leader', wgblKw, ['A Giant Amongst Giants'])), [], 'A Giant Amongst Giants on an ADEPTUS ASTARTES INFANTRY character: clean');
  assert.notDeepEqual(v(['Champions of Fenris'], au('Ragnar Blackmane', [...wgblKw, 'EPIC HERO'], ['Preyslayer'])), [], 'an EPIC HERO cannot take an enhancement');
  assert.deepEqual(v(['Saga of the Beastslayer'], au('Wolf Guard Battle Leader', wgblKw, ['Wolf-Touched'])), [], 'Wolf-Touched (Beastslayer): clean');
  assert.deepEqual(v(['Saga of the Great Wolf'], au('Wolf Guard Battle Leader', wgblKw, ["Skjald's Foretelling"])), [], "Skjald's Foretelling on a Wolf Guard Battle Leader: clean");
});

test('SW enhancements B: A Giant Amongst Giants', () => {
  const w = new World();
  w.restore();
  const u: Obj = { meta: { name: 'x', enhancements: ['A Giant Amongst Giants'], stats: { wounds: 4 } }, models: [{ id: 'm', wounds: 4, current_wounds: 4 }], flags: {} };
  const reg = w.ctx.codex;
  reg.each('apply_list_build', w.e, 'X', u, ['Champions of Fenris']);
  reg.each('apply_list_build', w.e, 'X', u, ['Champions of Fenris']);
  assert.equal(u.models[0].wounds, 6, 'list build is idempotent (+2 once), through the apply_list_build hook');
  const u2: Obj = { meta: { name: 'x', enhancements: ['A Giant Amongst Giants'], stats: { wounds: 4 } }, models: [{ id: 'm', wounds: 4, current_wounds: 4 }], flags: {} };
  swEnhApplyListBuild('Y', u2, ['Saga of the Great Wolf']);
  assert.equal(u2.models[0].wounds, 4, 'list build: not applied without Champions of Fenris');
  const m = w.mods(RAGNAR, BOYZ, true);
  assert.ok(srcNames(m).includes('A Giant Amongst Giants'), `Ragnar's melee attacks +1 S ${JSON.stringify(m)}`);
  assert.ok(!srcNames(w.mods(RAGNAR, BOYZ, false)).includes('A Giant Amongst Giants'), 'not his ranged attacks');
  assert.ok(!srcNames(w.mods(GH, BOYZ, true)).includes('A Giant Amongst Giants'), "not another unit's melee attacks");
  attach(w, RAGNAR, BC);
  assert.ok(!srcNames(w.mods(BC, BOYZ, true)).includes('A Giant Amongst Giants'), "attached: the Blood Claws' own melee attacks get no enhancement +1 S");
  assert.ok(srcNames(w.mods(RAGNAR, BOYZ, true)).includes('A Giant Amongst Giants'), "attached: Ragnar's still do");
  // Strength deltas (the GUT's War Howl-inclusive totals): enhancement = Ragnar's minus the Blood Claws'.
  assert.equal(Number(w.mods(RAGNAR, BOYZ, true).strength ?? 0) - Number(w.mods(BC, BOYZ, true).strength ?? 0), 1, 'the enhancement adds exactly +1 S to Ragnar');
});

test('SW enhancements C: Preyslayer', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  assert.equal(D.chargeRerollSource(s, w.unit(ARJAC)), 'Preyslayer', 'Arjac (bearer) can re-roll charge rolls');
  assert.equal(w.ctx.codex.first('charge_reroll_source', w.e, w.unit(ARJAC)), 'Preyslayer', 'the charge_reroll_source hook names Preyslayer');
  assert.equal(D.chargeRerollSource(s, w.unit(GH)), '', 'Grey Hunters: no');
  attach(w, ARJAC, GH);
  assert.equal(D.chargeRerollSource(s, w.unit(GH)), 'Preyslayer', 'Arjac leading the Grey Hunters: the unit re-rolls charges');
});

test('SW enhancements D: Wolf-Touched', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.setDets(1, ['Saga of the Beastslayer', 'Champions of Fenris']);
  w.setEnh(WGBL, ['Wolf-Touched']);
  const u = w.unit(WGBL);
  w.ctx.codex.each('apply_list_build', w.e, WGBL, u, ['Saga of the Beastslayer']);
  assert.ok(u.meta.keywords.includes('WULFEN'), 'list build: the bearer has the WULFEN keyword');
  const baseM = Number(u.meta.stats.move ?? u.meta.stats.movement ?? 6);
  assert.equal(D.moveBonusInches(s, u), 2.0, '+2" M for the bearer');
  const got = unitMovement(mctx(w.ctx, s, new Tx(s)), u);
  assert.ok(got >= baseM + 2.0 - 0.01, `MovementPhase movement includes +2" (${baseM} -> ${got})`);
  const r = canAttach(w.e, WGBL, WULFEN);
  assert.ok(r.valid, `the bearer can lead the Wulfen (INFANTRY) ${JSON.stringify(r)}`);
  assert.ok(enhancementCanLeadExtras(w.e, u).includes('WULFEN'), 'leader extras: WULFEN');
  w.unit(VEN).meta.keywords.push('WULFEN');
  const rv = canAttach(w.e, WGBL, VEN);
  assert.ok(!rv.valid, `... but not a WULFEN VEHICLE ${JSON.stringify(rv)}`);
  w.unit(VEN).meta.keywords = w.unit(VEN).meta.keywords.filter((k: string) => k !== 'WULFEN');
  attach(w, WGBL, WULFEN);
  assert.equal(D.moveBonusInches(s, w.unit(WULFEN)), 2.0, 'attached: the Wulfen unit has +2" M');
  w.restore();
  w.setEnh(WGBL, []);
  w.unit(WGBL).meta.keywords = w.unit(WGBL).meta.keywords.filter((k: string) => k !== 'WULFEN');
  assert.ok(!canAttach(w.e, WGBL, WULFEN).valid, 'without the enhancement: cannot lead the Wulfen');
  w.setEnh(WGBL, ['Wolf-Touched']);
  assert.equal(D.moveBonusInches(s, w.unit(WGBL)), 0.0, 'without Saga of the Beastslayer: no +2" M');
});

function lanceWounds(w: World, seed: number): Obj {
  const board = structuredClone(w.state);
  board.units[WGBL].flags.charged_this_turn = true;
  let wid = '';
  for (const wpn of w.unit(WGBL).meta.weapons as Obj[]) {
    if (String(wpn.type ?? '').toLowerCase() === 'melee') {
      wid = String(wpn.name);
      break;
    }
  }
  const res = resolveMeleeAttacks(createAttackEnv(w.ctx, board, LOADOUT), { type: 'FIGHT', actor_unit_id: WGBL, payload: { assignments: [{ attacker: WGBL, target: MEGA, weapon: wid }] } }, board, new GodotRng(BigInt(seed)));
  let lance = false;
  for (const b of (res.dice ?? []) as Obj[]) for (const e of (b.modifier_ledger ?? []) as Obj[]) if (String(e.source ?? '').includes('LANCE')) lance = true;
  return { lance, weapon: wid };
}

test("SW enhancements E: Skjald's Foretelling", () => {
  const w = new World();
  w.restore();
  const s = w.state;
  assert.equal(D.meleeLanceSource(s, w.unit(WGBL)), "Skjald's Foretelling", "the bearer's melee attacks have [LANCE]");
  attach(w, WGBL, GH);
  assert.equal(D.meleeLanceSource(s, w.unit(GH)), "Skjald's Foretelling", "leading the Grey Hunters: the whole unit's melee attacks");
  w.restore();
  w.moveTo(WGBL, 34.0, 31.0);
  const withEnh = lanceWounds(w, 9);
  w.setEnh(WGBL, []);
  const without = lanceWounds(w, 9);
  assert.ok(withEnh.lance, `real melee after charging: [LANCE] in the ledger ${JSON.stringify(withEnh)}`);
  assert.ok(!without.lance, `without the enhancement (same seed): no [LANCE] ${JSON.stringify(without)}`);
});

const howlmawIn = (offers: Obj[]): Obj[] => offers.filter((o) => o.stratagem_id === D.RULE_HOWLMAW);

test('SW enhancements F: Howlmaw', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.enter(PHASE_FIGHT);
  const offers = getWindowOffers(w.ctx, s, 1, 'fight_phase_start', {}) as Obj[];
  const hm = howlmawIn(offers)[0] ?? {};
  assert.ok(Object.keys(hm).length > 0 && Number(hm.cp_cost ?? 1) === 0, `P1's fight_phase_start offers HOWLMAW (free) ${JSON.stringify(offers.map((o) => o.name))}`);
  const opts = ((hm.targets ?? [{}])[0].secondary?.options ?? []).map((o: Obj) => String(o.id));
  assert.ok(opts.includes(MEGA), `enemy within 6" of the Wolf Priest: Meganobz ${JSON.stringify(opts)}`);
  assert.ok(!opts.includes(GRETS), 'far enemies not offered (Gretchin)');
  assert.deepEqual(howlmawIn(getWindowOffers(w.ctx, s, 1, 'unit_selected_to_fight', {}) as Obj[]), [], 'not offered in another window');
  const cpBefore = cp(s, 1);
  w.ctx.seeds.testModeSeed = 3n; // RE.set_test_seed(3)
  const r = w.use(D.RULE_HOWLMAW, PRIEST, { secondary_id: MEGA, window_id: 'fight_phase_start' });
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(cp(s, 1), cpBefore, 'free (no CP)');
  assert.ok(String(r.message ?? '').includes('-1'), `the message reports the battle-shock roll at -1: ${r.message}`);
  assert.ok(w.logged('HOWLMAW'), 'the log names Howlmaw');
  assert.equal(Boolean(w.flags(MEGA).battle_shocked ?? false), !(r.passed ?? true), `battle-shocked state matches the roll ${JSON.stringify(r)}`);
  assert.deepEqual(howlmawIn(getWindowOffers(w.ctx, s, 1, 'fight_phase_start', {}) as Obj[]), [], 'once per turn: not offered again this turn');
  delete w.flags(MEGA).battle_shocked;
  s.meta.active_player = 2;
  w.enter(PHASE_FIGHT);
  const again = getWindowOffers(w.ctx, s, 1, 'fight_phase_start', {}) as Obj[];
  assert.notDeepEqual(howlmawIn(again), [], "the opponent's Fight phase (a new turn): offered again");
  const d = D.aiDecide(s, again);
  assert.ok(d.use && d.stratagem_id === D.RULE_HOWLMAW && d.context?.secondary_id === MEGA, `AI uses Howlmaw on the Meganobz ${JSON.stringify(d)}`);
  w.restore();
  w.moveTo(MEGA, 34.0, 15.0);
  w.enter(PHASE_FIGHT);
  assert.deepEqual(howlmawIn(getWindowOffers(w.ctx, s, 1, 'fight_phase_start', {}) as Obj[]), [], 'no enemy within 6": not offered');
});

test("SW enhancements G: Grimnar's Mark", () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.setDets(1, ['Saga of the Great Wolf']);
  w.setEnh(ARJAC, ["Grimnar's Mark"]);
  s.meta.active_player = 2;
  w.enter(PHASE_CHARGE);
  s.players['1'].cp = 4;
  assert.equal(w.preview('heroic_intervention', ARJAC), 0, 'HI on the bearer: -1CP (1 -> 0)');
  const r1 = w.use('heroic_intervention', GH);
  applyDiffs(s, r1.diffs);
  assert.ok(r1.success && cp(s, 1) === 3, `HI on the Grey Hunters first (1CP) ${JSON.stringify(r1).slice(0, 300)} cp=${cp(s, 1)}`);
  assert.ok(!canUseStratagem(w.ctx, s, 1, 'heroic_intervention', LOGAN).can_use, 'a second HI this phase on another unit is blocked (15.01)');
  const cu = canUseStratagem(w.ctx, s, 1, 'heroic_intervention', ARJAC);
  assert.ok(cu.can_use, `... but on the bearer it is allowed regardless ${JSON.stringify(cu)}`);
  const r2 = w.use('heroic_intervention', ARJAC);
  applyDiffs(s, r2.diffs);
  assert.ok(r2.success && cp(s, 1) === 3, `HI on the bearer: success for 0CP ${JSON.stringify(r2).slice(0, 300)} cp=${cp(s, 1)}`);
  assert.ok(w.logged("Grimnar's Mark"), "the log names Grimnar's Mark");
  assert.equal(w.preview('heroic_intervention', ARJAC), 1, 'once per battle round, per army: no second discount');
  s.meta.battle_round = 3;
  assert.equal(w.preview('heroic_intervention', ARJAC), 0, 'next battle round: back');
  assert.equal(w.preview('rapid_ingress', ARJAC), Math.max(0, w.preview('rapid_ingress', GH) - 1), 'Rapid Ingress on the bearer: -1CP too');
});

test("SW enhancements H: Hunter's Guile / Chariots of the Storm", () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.setDets(1, ['Saga of the Beastslayer', 'Champions of Fenris']);
  w.setEnh(WGBL, ["Hunter's Guile"]);
  let entry = getRedeployEnhancement(w.ctx, s, 1);
  assert.equal(entry.name, "Hunter's Guile", JSON.stringify(entry));
  let ids = getRazgitEligibleUnits(w.ctx, s, 1).map((x) => x.unit_id);
  assert.ok(ids.includes(BC) && ids.includes(TWC) && ids.includes(WULFEN), `eligible: Blood Claws, Thunderwolf Cavalry, Wulfen ${JSON.stringify(ids)}`);
  assert.ok(!ids.includes(GH) && !ids.includes(LOGAN), 'not the Grey Hunters / Logan');
  w.restore();
  w.setEnh(WGBL, ['Chariots of the Storm']);
  entry = getRedeployEnhancement(w.ctx, s, 1);
  assert.equal(entry.name, 'Chariots of the Storm', JSON.stringify(entry));
  ids = getRazgitEligibleUnits(w.ctx, s, 1).map((x) => x.unit_id);
  assert.ok(ids.includes(GH) && ids.includes(LOGAN) && ids.includes(VEN), `eligible: every ADEPTUS ASTARTES unit ${JSON.stringify(ids)}`);
  assert.ok(!ids.includes(BOYZ), 'not the Orks');
  w.setDets(1, ['Champions of Fenris']);
  assert.deepEqual(D.redeployEnhancement(s, 1), {}, 'without Saga of the Great Wolf: no redeploy enhancement');
});

test('SW enhancements I: detachment gating', () => {
  const w = new World();
  w.restore();
  const s = w.state;
  w.setDets(1, ['Saga of the Great Wolf']);
  assert.equal(D.chargeRerollSource(s, w.unit(ARJAC)), '', 'Preyslayer without Champions of Fenris: no re-roll');
  assert.ok(!srcNames(w.mods(RAGNAR, BOYZ, true)).includes('A Giant Amongst Giants'), 'A Giant Amongst Giants without Champions: no +1 S');
  w.setDets(1, ['Champions of Fenris']);
  assert.equal(D.meleeLanceSource(s, w.unit(WGBL)), '', "Skjald's Foretelling without Saga of the Great Wolf: no [LANCE]");
  w.enter(PHASE_FIGHT);
  assert.deepEqual(howlmawIn(getWindowOffers(w.ctx, s, 1, 'fight_phase_start', {}) as Obj[]), [], 'Howlmaw without Saga of the Great Wolf: not offered');
});

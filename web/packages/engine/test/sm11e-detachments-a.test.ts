// Port of 40k/tests/test_sm11e_detachments_a.gd (Codex: Space Marines 11e,
// generic detachments group A: SMDetachmentsA.gd -> src/codex/space_marines/
// detachments-a.ts) against the same fixture, tests/saves/
// sm11e_m2a_marines_active.w40ksave (P1 generic Space Marines with all seven
// group-A detachments, P2 Orks).
//
// Every check that exercises SMDetachmentsA's logic is ported, through the
// engine query Godot's check went through (attack-mod aggregator, window
// offers / use_stratagem, detection range, snap-shooting targets, scouts,
// FNP, real melee / shooting A/B). The context registers the codex modules
// without the SM stratagem dispatcher (its groups are other work packages;
// the window walks would reach them): the custom:sm11e rows answer
// neutrally, which leaves this module's free rule cards.
//
// NOT PORTED (and why):
//   A. "edition 10: no detachment rule" — the JS engine is 11e only (§10.1).
//   B. EnhancementRules11e bearer restrictions — data layer
//      (src/data/army/enhancement-rules.ts), not this module.
//   G. FactionAbilityManager.unit_has_detachment_charge_reroll (unported 2.8
//      manager): the charge_reroll_source hook it reads is checked;
//      AIDecisionMaker.decide_window_stratagem (Phase 4).
//   K. AIDecisionMaker (Phase 4): this module's ai_decide is checked.
// Driven through the real phases (test/support/sm11e.ts phaseCtx: Command /
// Movement handlers, every codex module): E END_COMMAND (Redoubtable heal),
// F get_unit_movement + BEGIN_ADVANCE / USE_COMMAND_REROLL (Supercharged
// Engines), I BEGIN_ADVANCE / DECLINE_COMMAND_REROLL (Wrath of the Chapter),
// J END_MOVEMENT (Vanguard Ambushers). Martial Paragon reads the resolver's
// reroll_one_used ledger, as Godot's check does.
//   "Game Log line" checks read the module's debug-log line (GameEventLog is UI).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ork11eAbMods, ork11eAbWoundBits } from '../src/attack/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { snapShootingTargets11e } from '../src/attack/overwatch.ts';
import { WoundModifier } from '../src/rules/modifiers.ts';
import { unitMove } from '../src/rules/movement.ts';
import { doctrineActive, isEngaged } from '../src/codex/astartes/common.ts';
import { onCommandPhaseStart } from '../src/codex/astartes/doctrines.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { CODEX_MODULES, registerCodexModules } from '../src/codex/register.ts';
import * as D from '../src/codex/space_marines/detachments-a.ts';
import { registerSmDetachmentsB } from '../src/codex/space_marines/detachments-b.ts';
import { Tx } from '../src/core/tx.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { getUnitFnp } from '../src/damage/fnp.ts';
import { scoutDistance, unitHasScout } from '../src/phases/setup/queries.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { GodotRng } from '../src/rng/index.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../src/rules/engagement.ts';
import { createTargetingMemo, detectionRangeInchesFor } from '../src/rules/visibility.ts';
import { getAllWindowOffers, getWindowOffers } from '../src/stratagems/offers.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { getWeaponProfile } from '../src/weapons/catalog.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { act, applyDiffs, declineWindows, enterPhase, env, fac, flagsOf, loadFixture, phaseCtx, recordingLogger, smCtx, unitOf } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'sm11e_m2a_marines_active';
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_FIGHT = 10;
const PX = 40.0;

const ANCIENT = 'U_ANCIENT_A';
const LT = 'U_LIEUTENANT_A';
const CAPTAIN = 'U_CAPTAIN_A';
const CHAPLAIN = 'U_CHAPLAIN_A';
const REPULSOR = 'U_REPULSOR_A';
const LANCER = 'U_GLADIATOR_LANCER_A';
const OUTRIDERS = 'U_OUTRIDER_SQUAD_A';
const SPEEDER = 'U_LAND_SPEEDER_A';
const TECH = 'U_TECHMARINE_A';
const CAP_PHOBOS = 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A';
const LT_PHOBOS = 'U_LIEUTENANT_IN_PHOBOS_ARMOUR_A';
const LT_COMBI = 'U_LIEUTENANT_WITH_COMBI_WEAPON_A';
const JUDICIAR = 'U_JUDICIAR_A';
const APOTH = 'U_APOTHECARY_A';
const LIB_PHOBOS = 'U_LIBRARIAN_IN_PHOBOS_ARMOUR_A';
const INTER = 'U_INTERCESSOR_SQUAD_A';
const IMPULSOR = 'U_IMPULSOR_A';
const REDEMPTOR = 'U_REDEMPTOR_DREADNOUGHT_A';
const INFIL = 'U_INFILTRATOR_SQUAD_A';
const SCOUTS = 'U_SCOUT_SQUAD_A';
const BOYZ = 'U_BOYZ_B';
const GRETS = 'U_GRETCHIN_C';
const DREAD = 'U_DEFF_DREAD_A';
const MEGA = 'U_MEGANOBZ_A';

const ALL_DETS = ['Gladius Task Force', 'Ironstorm Spearhead', 'Stormlance Task Force', 'Gauntlet Task Force', 'Phobos Shadow Force', 'Tacticus Attack Force', 'Phobos Shock Force'];

const LOADOUT = nodeLoadoutContext();
const logger = recordingLogger();
let diceSeed = 11;
const ctx: EngineContext = smCtx({
  logger,
  // Every ported codex module (CODEX_MODULES includes Space Marines); the SM single-die re-roll
  // picks its die with attack/faction.ts's port of CustodesDetachments.magna_pick_index.
  codex: registerCodexModules(new CodexHooks()),
  stratagemRules: {
    make_rng: () => {
      const r = new GodotRng(BigInt(diceSeed));
      return { roll_d6: (n: number) => r.rollD6(n) };
    },
    is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board),
    check_units_in_engagement_range: (a: Obj, b: Obj, board: Obj) => checkUnitsInEngagementRange(a, b, board),
    snap_shooting_targets_11e: (id: string, board: Obj) => snapShootingTargets11e(createAttackEnv(ctx, board, LOADOUT), id, board) as never,
    unit_has_ranged_weapon_11e: (id: string, board: Obj) => {
      const w = getUnitWeapons(id, board, LOADOUT);
      return Object.keys(w).some((mid) => w[mid].some((wid) => String((getWeaponProfile(wid, board, { legacy: LOADOUT.legacy }) as Obj).type ?? '').toLowerCase() !== 'melee'));
    },
  },
});

/** The Godot test's _restore(): the fixture as loaded, then its normalisation. */
function fresh(): Obj {
  const s = loadFixture(FIXTURE);
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    for (const m of u.models) {
      m.alive = true;
      m.current_wounds = m.wounds ?? 1;
    }
    const keep: Obj = {};
    for (const k of Object.keys(u.flags ?? {})) if (k.startsWith('sm11e_listbuild_') || k === 'sw11e_transhuman_round') keep[k] = u.flags[k];
    u.flags = keep;
    delete u.attached_to;
    if (Object.hasOwn(u, 'attachment_data')) u.attachment_data = { attached_characters: [] };
    delete u.disembarked_this_phase;
    if (u.embarked_in === null || u.embarked_in === undefined) {
      delete u.embarked_in;
      u.status = 2;
    }
  }
  s.meta.active_player = 1;
  s.meta.battle_round = 2;
  setDets(s, ALL_DETS);
  for (const p of ['1', '2']) for (const k of Object.keys(s.factions[p])) if (k.startsWith('sw11e_') || k.startsWith('sm11e_')) delete s.factions[p][k];
  s.board.terrain_features = [];
  return s;
}

function setDets(s: Obj, dets: string[]): void {
  fac(s, 1).detachments = [...dets];
  fac(s, 1).detachment = dets.length > 0 ? dets[0] : '';
}
/** PhaseManager.transition_to_phase: meta.phase + the on_phase_transition hooks (Adept of the Codex sync). */
function enter(s: Obj, phase: number): void {
  const old = Number(s.meta.phase);
  s.meta.phase = phase;
  ctx.codex.eachApplied('on_phase_transition', E(s), (d) => applyDiffs(s, d), old, phase);
}
function moveTo(s: Obj, uid: string, x: number, y: number): void {
  const ms = s.units[uid].models;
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
/** A dense ruin (TerrainManager feature) covering a rectangle in inches. */
function ruinAround(s: Obj, x0: number, y0: number, x1: number, y1: number): void {
  s.board.terrain_features = s.board.terrain_features ?? [];
  const poly = [{ x: x0 * PX, y: y0 * PX }, { x: x1 * PX, y: y0 * PX }, { x: x1 * PX, y: y1 * PX }, { x: x0 * PX, y: y1 * PX }];
  s.board.terrain_features.push({ id: `sm11e_ruin_${s.board.terrain_features.length}`, type: 'ruins', polygon: poly, height_category: 'tall' });
}
const E = (s: Obj) => env(ctx, s);
const mods = (s: Obj, atk: string, tgt: string, melee: boolean, wp: Obj = { name: 'test' }): Obj => ork11eAbMods(E(s), unitOf(s, atk), unitOf(s, tgt), wp, melee, s);
const srcNames = (m: Obj): string[] => (m.sources ?? []).map((x: Obj) => String(x.name ?? ''));
const logged = (needle: string): boolean => logger.lines.some((l) => l.includes(needle));
const offers = (s: Obj, p: number, w: string, c: Obj): Obj[] => getWindowOffers(ctx, s, p, w, c) as Obj[];
function offer(s: Obj, p: number, w: string, c: Obj, sid: string): Obj {
  return offers(s, p, w, c).find((o) => o.stratagem_id === sid) ?? {};
}
const isEmpty = (o: Obj): boolean => Object.keys(o).length === 0;
function use(s: Obj, p: number, sid: string, target: string, c: Obj = {}): Obj {
  const r = useStratagem(ctx, s, new Tx(s), p, sid, target, c) as Obj;
  if (r.success) applyDiffs(s, r.diffs);
  return r;
}
function weaponId(s: Obj, uid: string, namePart: string): string {
  const w = getUnitWeapons(uid, s, LOADOUT);
  for (const mid of Object.keys(w)) {
    for (const wid of w[mid]) if (String((getWeaponProfile(wid, s, { legacy: LOADOUT.legacy }) as Obj).name ?? '').toLowerCase().includes(namePart.toLowerCase())) return String(wid);
  }
  return '';
}
function shoot(s: Obj, uid: string, wid: string, tid: string, seed: number): Obj {
  const board = structuredClone(s);
  const w = getUnitWeapons(uid, board, LOADOUT);
  const modelIds = Object.keys(w).filter((mid) => w[mid].includes(wid));
  return resolveShoot(createAttackEnv(ctx, board, LOADOUT), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [{ weapon_id: wid, target_unit_id: tid, model_ids: modelIds }] } }, board, new GodotRng(BigInt(seed))) as Obj;
}
function melee(s: Obj, atk: string, tgt: string, weaponName: string, seed: number): Obj {
  const board = structuredClone(s);
  return resolveMeleeAttacks(createAttackEnv(ctx, board, LOADOUT), { type: 'FIGHT', actor_unit_id: atk, payload: { assignments: [{ attacker: atk, target: tgt, weapon: weaponName }] } }, board, new GodotRng(BigInt(seed)));
}
const block = (res: Obj, context: string): Obj => (res.dice ?? []).find((b: Obj) => String(b.context ?? '') === context) ?? {};
const diceText = (res: Obj): string => JSON.stringify(res.dice ?? []);

test('A. gating (detachment taken, Space Marine army)', () => {
  let s = fresh();
  for (const det of D.DETACHMENTS) assert.ok(D.hasDet(s, 1, det), `P1 took ${det}`);
  assert.ok(!D.hasDet(s, 2, D.GLADIUS), 'P2 (Orks) took none of them');
  setDets(s, ['Ironstorm Spearhead']);
  assert.ok(!D.hasDet(s, 1, D.TACTICUS) && D.hasDet(s, 1, D.IRONSTORM), 'narrowed to Ironstorm: no Tacticus Attack Force');
  assert.ok(!D.hasEnh(s, unitOf(s, LT), D.LAURELS), 'an enhancement of a detachment not taken is inactive (Laurels / Gladius)');
  assert.ok(D.hasEnh(s, unitOf(s, LANCER), D.GUNNERY), 'Gunnery Honours active with Ironstorm');
  s = fresh();
  assert.ok(D.hasEnh(s, unitOf(s, LT_PHOBOS), D.VENATOR), 'Venator Omni-auspex counts for Phobos Shadow Force OR Phobos Shock Force');
  setDets(s, ['Phobos Shock Force']);
  assert.ok(D.hasEnh(s, unitOf(s, LT_PHOBOS), D.VENATOR), '... Shock Force alone');
  setDets(s, ['Phobos Shadow Force']);
  assert.ok(D.hasEnh(s, unitOf(s, LT_PHOBOS), D.VENATOR), '... Shadow Force alone');
  setDets(s, ['Gladius Task Force']);
  assert.ok(!D.hasEnh(s, unitOf(s, LT_PHOBOS), D.VENATOR), '... neither: inactive');
});

test('C. list build (Standard, Artificer Armour, Redoubtable Machine Spirit)', () => {
  const army = JSON.parse(readFileSync(new URL('../../../../40k/armies/sm11e_codex_test.json', import.meta.url).pathname, 'utf8'));
  const anc = army.units[ANCIENT];
  const oc0 = Number(anc.meta.stats.objective_control ?? 0);
  const ld0 = Number(anc.meta.stats.leadership ?? 7);
  anc.meta.enhancements = ['Standard of the Emperor Ascendant'];
  D.applyListBuild(null, ANCIENT, anc, ['Gladius Task Force']);
  assert.equal(Number(anc.meta.stats.objective_control), oc0 + 1, 'Standard: +1 OC');
  assert.equal(Number(anc.meta.stats.leadership), ld0 - 1, 'Standard: Ld improved by 1');
  const s = fresh();
  assert.equal(getUnitFnp(anc, E(s)), 5, 'Standard: Feel No Pain 5+ (RulesEngine.get_unit_fnp)');
  D.applyListBuild(null, ANCIENT, anc, ['Gladius Task Force']);
  assert.ok(Number(anc.meta.stats.objective_control) === oc0 + 1 && Number(anc.meta.stats.leadership) === ld0 - 1, 'idempotent: a second pass changes nothing');
  const anc2 = army.units.U_ANCIENT_IN_TERMINATOR_ARMOUR_A;
  const ocB = Number(anc2.meta.stats.objective_control ?? 0);
  anc2.meta.enhancements = ['Standard of the Emperor Ascendant'];
  const lines = D.applyListBuild(null, 'U_ANCIENT_IN_TERMINATOR_ARMOUR_A', anc2, ['Ironstorm Spearhead']);
  assert.ok(Number(anc2.meta.stats.objective_control) === ocB && lines.join(' ').includes('not applied'), `without Gladius Task Force: not applied ${JSON.stringify(lines)}`);
  const ch = army.units[CHAPLAIN];
  ch.meta.enhancements = ['Artificer Armour'];
  D.applyListBuild(null, CHAPLAIN, ch, ['Gladius Task Force']);
  assert.equal(Number(ch.meta.stats.save), 2, 'Artificer Armour: Sv 2+');
  assert.equal(getUnitFnp(ch, E(s)), 5, 'Artificer Armour: Feel No Pain 5+');
  const rep = army.units[REPULSOR];
  rep.meta.enhancements = ['Redoubtable Machine Spirit'];
  D.applyListBuild(null, REPULSOR, rep, ['Ironstorm Spearhead']);
  assert.ok(Number(rep.meta.stats.invuln) === 5 && Number(rep.models[0].invuln ?? 0) === 5, 'Redoubtable Machine Spirit: 5+ invulnerable save (stats + every model)');
  assert.equal(getUnitFnp(unitOf(s, ANCIENT), E(s)), 5, 'fixture: the Ancient has FNP 5+ in the game');
  assert.equal(Number(unitOf(s, CHAPLAIN).meta.stats.save), 2, 'fixture: the Chaplain has Sv 2+');
  assert.equal(Number(unitOf(s, REPULSOR).models[0].invuln ?? 0), 5, 'fixture: the Repulsor has a 5+ invulnerable save');
});

test('D. Gladius — Laurels of Triumph, Ancient Exhortation, Adept of the Codex', () => {
  let s = fresh();
  const m = mods(s, LT, BOYZ, true);
  assert.ok(Number(m.strength) === 1 && Number(m.ap) === 1, `Laurels: the Lieutenant's melee attacks +1 S and +1 AP ${JSON.stringify(m)}`);
  assert.ok(srcNames(m).includes('Laurels of Triumph'), 'Laurels: named for the ledger');
  assert.equal(Number(mods(s, LT, BOYZ, false).strength ?? 0), 0, 'Laurels: not ranged');
  assert.equal(Number(mods(s, ANCIENT, BOYZ, true).strength ?? 0), 0, 'Laurels: not the Ancient (not the bearer)');
  fac(s, 1).sw11e_doctrine = 'assault';
  const m2 = mods(s, LT, BOYZ, true);
  assert.ok(Number(m2.strength) === 2 && Number(m2.ap) === 2, `Laurels + assault doctrine: +2 S and +2 AP ${JSON.stringify(m2)}`);
  fac(s, 1).sw11e_doctrine = '';
  const withL = melee(s, LT, BOYZ, 'Master-crafted Power Weapon', 21);
  setDets(s, ['Ironstorm Spearhead']);
  const withoutL = melee(s, LT, BOYZ, 'Master-crafted Power Weapon', 21);
  setDets(s, ALL_DETS);
  const ws = Number(block(withL, 'wound_roll_melee').strength ?? -1);
  const wos = Number(block(withoutL, 'wound_roll_melee').strength ?? -1);
  assert.ok(ws === wos + 1 && wos > 0, `real melee (same seed): Laurels gives the Lieutenant +1 S (with S${ws} / without S${wos})`);
  // Ancient Exhortation — unit_selected_to_fight card, once per battle per army.
  enter(s, PHASE_FIGHT);
  const fctx = { phase: 'fight', unit_id: ANCIENT, window_id: 'unit_selected_to_fight' };
  assert.ok(isEmpty(offer(s, 1, 'unit_selected_to_fight', { phase: 'fight', unit_id: LT }, D.RULE_EXHORTATION)), 'not offered for another unit (the Lieutenant)');
  assert.ok(isEmpty(offer(s, 2, 'unit_selected_to_fight', fctx, D.RULE_EXHORTATION)), 'not offered to the opponent');
  const off = offer(s, 1, 'unit_selected_to_fight', fctx, D.RULE_EXHORTATION);
  assert.ok(!isEmpty(off) && Number(off.cp_cost ?? 1) === 0, `ANCIENT EXHORTATION offered when the Ancient is selected to fight (free) ${JSON.stringify(off)}`);
  const aBefore = melee(s, ANCIENT, BOYZ, 'Power Weapon', 31);
  const cpBefore = Number(s.players['1'].cp);
  const r = use(s, 1, D.RULE_EXHORTATION, ANCIENT);
  assert.ok(r.success, `used ${JSON.stringify(r)}`);
  assert.equal(Number(s.players['1'].cp), cpBefore, 'no CP spent');
  assert.equal(Number(mods(s, ANCIENT, BOYZ, true).attacks ?? 0), 1, "+1 A on the Ancient's melee attacks this phase");
  assert.equal(Number(mods(s, ANCIENT, BOYZ, false).attacks ?? 0), 0, 'not on ranged attacks');
  assert.ok(logged('ANCIENT EXHORTATION'), 'the (Game Log) line');
  const aAfter = melee(s, ANCIENT, BOYZ, 'Power Weapon', 31);
  const hb = (block(aBefore, 'hit_roll_melee').rolls_raw ?? []).length;
  const ha = (block(aAfter, 'hit_roll_melee').rolls_raw ?? []).length;
  assert.equal(ha, hb + 1, `real melee (same seed): one more attack (before ${hb} / after ${ha})`);
  assert.ok(isEmpty(offer(s, 1, 'unit_selected_to_fight', fctx, D.RULE_EXHORTATION)), 'once per battle: not offered again');
  s.meta.phase = PHASE_SHOOTING;
  assert.equal(Number(mods(s, ANCIENT, BOYZ, true).attacks ?? 0), 0, 'expires with the phase (stamp)');
  // Adept of the Codex — tactical doctrine in addition.
  s = fresh();
  enter(s, PHASE_COMMAND);
  fac(s, 1).sw11e_doctrine = 'assault';
  assert.ok(doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), 'Adept of the Codex: tactical active for the Captain');
  assert.ok(doctrineActive(s, unitOf(s, CAPTAIN), 'assault'), '... in addition to the army doctrine (assault)');
  assert.ok(!doctrineActive(s, unitOf(s, INTER), 'tactical'), 'not for the Intercessors (not his unit)');
  unitOf(s, CAPTAIN).attached_to = INTER;
  unitOf(s, INTER).attachment_data = { attached_characters: [CAPTAIN] };
  applyDiffs(s, D.refreshAdeptOfTheCodexDiffs(E(s)));
  assert.ok(doctrineActive(s, unitOf(s, INTER), 'tactical'), 'Captain leads the Intercessors: tactical active for the whole Attached unit');
  delete unitOf(s, CAPTAIN).attached_to;
  unitOf(s, INTER).attachment_data = { attached_characters: [] };
  applyDiffs(s, D.refreshAdeptOfTheCodexDiffs(E(s)));
  assert.ok(!doctrineActive(s, unitOf(s, INTER), 'tactical') && !Object.hasOwn(flagsOf(s, INTER), 'sw11e_doctrine_extra'), 'he leaves: the Intercessors lose it');
  setDets(s, ['Ironstorm Spearhead']);
  applyDiffs(s, D.refreshAdeptOfTheCodexDiffs(E(s)));
  assert.ok(!doctrineActive(s, unitOf(s, CAPTAIN), 'tactical'), 'without Gladius: no extra doctrine');
});

test('E. Ironstorm — Auto-targeters, Gunnery Honours, Redoubtable heal', () => {
  let s = fresh();
  enter(s, PHASE_SHOOTING);
  const src = (uid: string, kind: string, m: boolean): string => D.rerollOneSource(E(s), unitOf(s, uid), kind, m);
  assert.equal(src(IMPULSOR, 'hit', false), 'Ironstorm Auto-targeters', 'Auto-targeters: the Impulsor (VEHICLE) re-rolls one hit roll');
  assert.equal(ctx.codex.first('reroll_one_source', E(s), unitOf(s, IMPULSOR), 'hit', false), 'Ironstorm Auto-targeters', '... through the hook');
  assert.equal(src(IMPULSOR, 'wound', false), 'Ironstorm Auto-targeters', '... and one wound roll');
  assert.equal(src(REDEMPTOR, 'hit', false), '', 'not the Redemptor (WALKER)');
  assert.equal(src(IMPULSOR, 'hit', true), '', 'not melee');
  assert.equal(src(INTER, 'hit', false), '', 'not INFANTRY');
  applyDiffs(s, ctx.codex.each('reroll_one_consume', E(s), unitOf(s, IMPULSOR), 'hit', 'Ironstorm Auto-targeters'));
  assert.equal(src(IMPULSOR, 'hit', false), '', 'once per phase: the hit re-roll is spent (phase_state.codex.reroll_one_used)');
  assert.notEqual(src(IMPULSOR, 'wound', false), '', '... the wound re-roll is not');
  s.meta.phase = PHASE_FIGHT;
  assert.notEqual(src(IMPULSOR, 'hit', false), '', 'another phase: available again');
  s.meta.phase = PHASE_SHOOTING;
  setDets(s, ['Gladius Task Force']);
  assert.equal(src(IMPULSOR, 'wound', false), '', 'without Ironstorm: none');
  // A/B real ranged resolution, same seed: a failed die is re-rolled and named.
  s = fresh();
  enter(s, PHASE_SHOOTING);
  const wid = weaponId(s, IMPULSOR, 'storm bolter');
  assert.notEqual(wid, '', 'the Impulsor has a storm bolter');
  let seedUsed = -1;
  for (let k = 1; k < 40; k++) {
    if (diceText(shoot(s, IMPULSOR, wid, GRETS, 100 + k)).includes('Ironstorm Auto-targeters')) {
      seedUsed = 100 + k;
      break;
    }
  }
  assert.ok(seedUsed > 0, `real shooting: Ironstorm Auto-targeters re-rolls a failed die (ledger names it), weapon ${wid}`);
  setDets(s, ['Gladius Task Force']);
  assert.ok(!diceText(shoot(s, IMPULSOR, wid, GRETS, seedUsed)).includes('Ironstorm Auto-targeters'), 'same seed without Ironstorm: no re-roll');
  // Gunnery Honours — [HEAVY] for the Gladiator Lancer.
  s = fresh();
  const lwid = weaponId(s, LANCER, 'defensive');
  const lprof = getWeaponProfile(lwid, s, { legacy: LOADOUT.legacy }) as Obj;
  flagsOf(s, LANCER).remained_stationary = true;
  const gm = mods(s, LANCER, DREAD, false, lprof);
  assert.ok(gm.hit_plus && srcNames(gm).includes('Gunnery Honours'), `Gunnery Honours: stationary Lancer's ranged attacks +1 to hit ([HEAVY]) ${JSON.stringify(gm)}`);
  delete flagsOf(s, LANCER).remained_stationary;
  flagsOf(s, LANCER).moved_max_inches = 8.0;
  assert.ok(!mods(s, LANCER, DREAD, false, lprof).hit_plus, 'moved more than 3": no [HEAVY] bonus');
  flagsOf(s, LANCER).moved_max_inches = 2.0;
  assert.ok(mods(s, LANCER, DREAD, false, lprof).hit_plus, 'moved 3" or less: bonus');
  assert.ok(!mods(s, LANCER, DREAD, true, lprof).hit_plus, 'not melee');
  assert.ok(!mods(s, LANCER, DREAD, false, { name: 'x', keywords: ['HEAVY'] }).hit_plus, 'a weapon that already has [HEAVY] is not doubled');
  // Redoubtable Machine Spirit — heals 1 at the end of your Command phase (real END_COMMAND).
  s = fresh();
  const rm = unitOf(s, REPULSOR).models[0];
  const full = Number(rm.wounds);
  rm.current_wounds = full - 3;
  {
    const pctx = phaseCtx({ logger });
    s.meta.active_player = 1;
    enterPhase(pctx, s, PHASE_COMMAND);
    declineWindows(pctx, s);
    assert.equal(Number(unitOf(s, REPULSOR).models[0].current_wounds), full - 3, 'not healed on entering the Command phase');
    act(pctx, s, { type: 'SKIP_COMBAT_DOCTRINE', player: 1 });
    const er = act(pctx, s, { type: 'END_COMMAND', player: 1 });
    declineWindows(pctx, s, 4);
    assert.ok(er.success && Number(s.meta.phase) === PHASE_MOVEMENT, `END_COMMAND accepted, the game is in the Movement phase: ${er.error ?? ''} phase ${s.meta.phase}`);
    assert.equal(Number(unitOf(s, REPULSOR).models[0].current_wounds), full - 2, `END_COMMAND: Redoubtable Machine Spirit healed 1 wound (end result ${er.success} ${er.error ?? ''})`);
  }
  assert.ok(logged('Redoubtable Machine Spirit'), 'the (Game Log) line');
  s.meta.phase = PHASE_COMMAND;
  applyDiffs(s, D.onCommandPhaseEnd(E(s), 1));
  assert.equal(Number(unitOf(s, REPULSOR).models[0].current_wounds), full - 2, 'once per Command phase');
  s = fresh();
  s.meta.phase = PHASE_COMMAND;
  applyDiffs(s, D.onCommandPhaseEnd(E(s), 1));
  assert.equal(Number(unitOf(s, REPULSOR).models[0].current_wounds), full, 'an undamaged vehicle: nothing');
});

test('F. Stormlance — Lightning-fast Strike, Supercharged Engines, Auspex Triangulation Shrines', () => {
  let s = fresh();
  assert.equal(D.moveBonusInches(s, unitOf(s, OUTRIDERS)), 2.0, 'Lightning-fast Strike: Outriders (MOUNTED) +2" M');
  assert.equal(ctx.codex.sum('move_bonus_inches', E(s), unitOf(s, OUTRIDERS)), 2.0, '... through the hook (MovementPhase.get_unit_movement)');
  assert.equal(D.moveBonusInches(s, unitOf(s, SPEEDER)), 2.0, 'Land Speeder (SPEEDER) +2" M');
  assert.equal(D.moveBonusInches(s, unitOf(s, INTER)), 0.0, 'Intercessors: no bonus');
  {
    const pctx = phaseCtx({ logger });
    s.meta.active_player = 1;
    enterPhase(pctx, s, PHASE_MOVEMENT);
    const baseM = Number(unitOf(s, OUTRIDERS).meta.stats.move ?? 0);
    const mvOf = (): number => unitMove({ ctx: pctx, state: s }, unitOf(s, OUTRIDERS));
    assert.ok(Math.abs(mvOf() - (baseM + 2.0)) < 0.01, `MovementPhase.get_unit_movement: Outriders M + 2 (${mvOf()}, base ${baseM})`);
    setDets(s, ['Gladius Task Force']);
    assert.ok(Math.abs(mvOf() - baseM) < 0.01, `without Stormlance: M unchanged (${mvOf()})`);
  }
  s = fresh();
  assert.equal(D.freeAdvanceRerollSource(s, unitOf(s, OUTRIDERS)), 'Supercharged Engines', 'Supercharged Engines: Outriders can re-roll advance rolls');
  assert.equal(D.freeAdvanceRerollSource(s, unitOf(s, SPEEDER)), '', 'Land Speeder (no enhancement, not TACTICUS): no re-roll');
  // The real BEGIN_ADVANCE: a roll below 6 pauses on the free Supercharged Engines re-roll (no CP).
  {
    let gotFree = false;
    for (let seed = 1; seed < 30 && !gotFree; seed++) {
      s = fresh();
      s.meta.active_player = 1;
      const pctx = phaseCtx({ logger });
      enterPhase(pctx, s, PHASE_MOVEMENT);
      declineWindows(pctx, s, 6);
      act(pctx, s, { type: 'BEGIN_ADVANCE', actor_unit_id: OUTRIDERS, player: 1, payload: { rng_seed: 300 + seed } });
      // Stormlance's SUDDEN ONSLAUGHT (WP-M3a) opens unit_selected_to_move first: decline it.
      declineWindows(pctx, s, 4);
      const mvl = s.phase_state?.movement ?? {};
      if (mvl._awaiting_reroll_decision === true && String(mvl._reroll_pending_data?.free_ability ?? '') === 'Supercharged Engines') {
        gotFree = true;
        const cpBefore = Number(s.players['1'].cp);
        const rr = act(pctx, s, { type: 'USE_COMMAND_REROLL', player: 1 });
        assert.ok(rr.success && Number(s.players['1'].cp) === cpBefore, `the free re-roll resolves (no CP): ${rr.error ?? ''} cp ${cpBefore} -> ${s.players['1'].cp}`);
      }
    }
    assert.ok(gotFree, 'real advance roll below 6: the free Supercharged Engines re-roll is offered');
  }
  s = fresh();
  // Auspex Triangulation Shrines — phase_start card of your Shooting phase.
  enter(s, PHASE_SHOOTING);
  const pctx = { phase: 'shooting', window_id: 'phase_start' };
  const off = offer(s, 1, 'phase_start', pctx, D.RULE_AUSPEX);
  assert.ok(!isEmpty(off), `AUSPEX offered at the start of P1's Shooting phase ${JSON.stringify(offers(s, 1, 'phase_start', pctx).map((o) => o.name))}`);
  const opts = isEmpty(off) ? [] : (off.targets[0].secondary.options as Obj[]).map((o) => String(o.id));
  assert.ok(opts.includes(MEGA), `Meganobz (within 12", visible) is a choice ${JSON.stringify(opts)}`);
  assert.ok(!opts.includes(BOYZ), 'Boyz (far away) are not');
  assert.ok(D.phaseStartEntries(E(s), PHASE_SHOOTING, []).length > 0, 'an entry for the phase_start window is queued');
  const vis = { memo: createTargetingMemo(), env: E(s) };
  const megModel = unitOf(s, MEGA).models[0];
  const obs = unitOf(s, INTER).models[0];
  const det0 = detectionRangeInchesFor(megModel, unitOf(s, MEGA), obs, s, vis);
  const r2 = use(s, 1, D.RULE_AUSPEX, SPEEDER, { secondary_id: MEGA });
  assert.ok(r2.success, `used ${JSON.stringify(r2)}`);
  const det1 = detectionRangeInchesFor(megModel, unitOf(s, MEGA), obs, s, { memo: createTargetingMemo(), env: E(s) });
  assert.ok(Math.abs(det1 - det0 - 3.0) < 0.01, `spotted: +3" detection range (${det0} -> ${det1})`);
  assert.ok(isEmpty(offer(s, 1, 'phase_start', pctx, D.RULE_AUSPEX)), 'once per phase: not offered again');
  s.meta.active_player = 2;
  assert.equal(D.detectionRangeBonus(s, unitOf(s, MEGA)), 0.0, 'expires at the end of the turn');
  s.meta.active_player = 1;
  enter(s, PHASE_MOVEMENT);
  assert.ok(isEmpty(offer(s, 1, 'phase_start', { phase: 'movement' }, D.RULE_AUSPEX)), 'not offered in the Movement phase');
});

test('G. Gauntlet — Combined Deployment, Linebreaker Onslaught, Damocles-class Uplink', () => {
  let s = fresh();
  enter(s, PHASE_SHOOTING);
  const sctx = { phase: 'shooting', unit_id: IMPULSOR, hit_unit_ids: [DREAD, GRETS], window_id: 'unit_has_shot' };
  assert.ok(!isEmpty(offer(s, 1, 'unit_has_shot', sctx, D.RULE_COMBINED)), 'COMBINED DEPLOYMENT offered when the Impulsor (TRANSPORT) has shot');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INTER, hit_unit_ids: [GRETS] }, D.RULE_COMBINED)), 'not when the Intercessors have shot');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: IMPULSOR, hit_unit_ids: [] }, D.RULE_COMBINED)), 'not when nothing was hit');
  const r = use(s, 1, D.RULE_COMBINED, IMPULSOR, { secondary_id: DREAD, hit_unit_ids: [DREAD, GRETS] });
  assert.ok(r.success && flagsOf(s, DREAD)[D.F_ASSAILED] === D.turnStamp(s), `used: the Deff Dread is assailed ${JSON.stringify(r)}`);
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', sctx, D.RULE_COMBINED)), 'once per shot: COMBINED DEPLOYMENT not re-offered after use');
  assert.notEqual(String(D.aiDecide(E(s), 1, 'unit_has_shot', getAllWindowOffers(ctx, s, 1, 'unit_has_shot', sctx) as Obj[], sctx).stratagem_id ?? ''), D.RULE_COMBINED, '... and the AI then declines (no endless re-use)');
  assert.ok(!use(s, 1, D.RULE_COMBINED, IMPULSOR, { secondary_id: BOYZ, hit_unit_ids: [DREAD] }).success, 'a unit not hit cannot be picked');
  assert.equal(Number(mods(s, INTER, DREAD, false).sustained ?? 0), 0, 'Intercessors that did NOT disembark: no [SUSTAINED HITS 1]');
  flagsOf(s, INTER).disembarked_this_turn = true;
  const m = mods(s, INTER, DREAD, false);
  assert.ok(Number(m.sustained) === 1 && srcNames(m).includes('Combined Deployment (Gauntlet Task Force)'), `Intercessors that disembarked this turn: [SUSTAINED HITS 1] vs the assailed Deff Dread ${JSON.stringify(m)}`);
  assert.equal(Number(mods(s, INTER, DREAD, true).sustained ?? 0), 1, '... melee too');
  assert.equal(Number(mods(s, INTER, GRETS, false).sustained ?? 0), 0, '... not vs a unit that is not assailed');
  s.meta.active_player = 2;
  assert.equal(Number(mods(s, INTER, DREAD, false).sustained ?? 0), 0, 'assailed ends with the turn');
  s.meta.active_player = 1;
  s = fresh();
  enter(s, PHASE_SHOOTING);
  setDets(s, ['Gladius Task Force']);
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', sctx, D.RULE_COMBINED)), 'without Gauntlet: no card');
  // Linebreaker Onslaught.
  s = fresh();
  assert.equal(D.chargeRerollSource(s, unitOf(s, TECH)), '', 'Linebreaker: no charge re-roll before disembarking');
  assert.equal(D.snapBlockReason(s, unitOf(s, TECH)), '', '... no snap block');
  flagsOf(s, TECH).disembarked_this_turn = true;
  assert.equal(D.chargeRerollSource(s, unitOf(s, TECH)), 'Linebreaker Onslaught', 'disembarked this turn: re-roll charge rolls');
  assert.equal(ctx.codex.first('charge_reroll_source', E(s), unitOf(s, TECH)), 'Linebreaker Onslaught', 'the charge re-roll hook (FactionAbilityManager gate) sees it');
  assert.notEqual(D.snapBlockReason(s, unitOf(s, TECH)), '', 'disembarked: enemy units cannot snap-shoot it');
  // Damocles-class Uplink — phase_start card of your Movement phase.
  s = fresh();
  enter(s, PHASE_MOVEMENT);
  const mctx = { phase: 'movement', window_id: 'phase_start' };
  const doff = offer(s, 1, 'phase_start', mctx, D.RULE_DAMOCLES);
  assert.ok(!isEmpty(doff), 'DAMOCLES-CLASS UPLINK offered (Captain in Phobos Armour embarked in the Rhino)');
  const tids = isEmpty(doff) ? [] : (doff.targets as Obj[]).map((t) => String(t.unit_id));
  assert.ok(tids.includes(INTER), `the Intercessors (INFANTRY within 6" of the Rhino) are a choice ${JSON.stringify(tids)}`);
  assert.ok(!tids.includes(SPEEDER), 'the Land Speeder (not INFANTRY) is not');
  assert.ok(!isEmpty(doff) && doff.targets[0].variants.length === 3, 'each choice carries the three doctrines');
  fac(s, 1).sw11e_doctrine = 'devastator';
  const r2 = use(s, 1, D.RULE_DAMOCLES, INTER, { variant_id: 'assault' });
  assert.ok(r2.success && doctrineActive(s, unitOf(s, INTER), 'assault'), `used: assault doctrine for the Intercessors ${JSON.stringify(r2)}`);
  assert.ok(!doctrineActive(s, unitOf(s, INTER), 'devastator'), '... it replaces the army doctrine for them (only one doctrine)');
  assert.ok(doctrineActive(s, unitOf(s, REDEMPTOR), 'devastator'), '... other units keep the army doctrine');
  assert.ok(isEmpty(offer(s, 1, 'phase_start', mctx, D.RULE_DAMOCLES)), 'once per phase');
  s.meta.battle_round = 3;
  enter(s, PHASE_COMMAND);
  applyDiffs(s, onCommandPhaseStart(E(s), 1)); // SWArmyRules11e.on_command_phase_start (CommandPhase._on_phase_enter)
  assert.ok(!doctrineActive(s, unitOf(s, INTER), 'assault') && !Object.hasOwn(flagsOf(s, INTER), 'sw11e_doctrine'), "expires at the start of P1's next Command phase");
  s = fresh();
  delete unitOf(s, CAP_PHOBOS).embarked_in;
  enter(s, PHASE_MOVEMENT);
  assert.ok(isEmpty(offer(s, 1, 'phase_start', { phase: 'movement' }, D.RULE_DAMOCLES)), 'not embarked: no card');
});

test('H. Phobos Shadow Force — Shadow Masters, Execute and Redeploy, Venator Omni-auspex', () => {
  let s = fresh();
  enter(s, PHASE_SHOOTING);
  const off = offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INFIL, hit_unit_ids: [GRETS] }, D.RULE_SHADOW);
  assert.ok(!isEmpty(off), 'SHADOW MASTERS offered when the Infiltrators (PHOBOS) have shot');
  assert.ok(!isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: SCOUTS }, D.RULE_SHADOW)), '... for the Scout Squad (SCOUT SQUAD)');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INTER }, D.RULE_SHADOW)), 'not for the Intercessors');
  assert.ok(!isEmpty(off) && off.targets[0].variants.length === 2, 'two choices for an unengaged unit');
  ruinAround(s, 7.0, 38.0, 19.0, 44.0);
  flagsOf(s, INFIL).last_shot_idx = Number(s.meta.battle_round) * 2;
  assert.ok(!D.unitIsHidden(E(s), unitOf(s, INFIL)), 'after shooting, the Infiltrators in the ruin are NOT hidden');
  const r = use(s, 1, D.RULE_SHADOW, INFIL, { variant_id: 'hidden' });
  assert.ok(r.success, `stay-hidden used ${JSON.stringify(r)}`);
  assert.ok(D.unitIsHidden(E(s), unitOf(s, INFIL)), '... the Infiltrators are hidden again');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INFIL }, D.RULE_SHADOW)), 'once per shot: SHADOW MASTERS not re-offered after use');
  assert.ok(logged('SHADOW MASTERS'), 'the (Game Log) line');
  s = fresh();
  enter(s, PHASE_SHOOTING);
  diceSeed = 11;
  const r2 = use(s, 1, D.RULE_SHADOW, INFIL, { variant_id: 'move' });
  const fu = (r2.followup ?? {}) as Obj;
  assert.ok(r2.success && fu.type === 'reactive_normal_move' && Number(fu.max_inches) >= 1 && Number(fu.max_inches) <= 6, `move used: reactive normal move follow-up of up to D6" ${JSON.stringify(r2)}`);
  assert.ok(flagsOf(s, INFIL).cannot_charge, '... not eligible to declare a charge this turn');
  s = fresh();
  enter(s, PHASE_SHOOTING);
  moveTo(s, INFIL, 9.0, 32.0);
  const eoff = offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INFIL }, D.RULE_SHADOW);
  assert.ok(!isEmpty(eoff) && eoff.targets[0].variants.length === 1, `an engaged unit: only the stay-hidden choice ${JSON.stringify(eoff.targets ?? [])}`);
  assert.ok(!use(s, 1, D.RULE_SHADOW, INFIL, { variant_id: 'move' }).success, '... the move is refused');
  // Execute and Redeploy.
  s = fresh();
  enter(s, PHASE_SHOOTING);
  const ectx = { phase: 'shooting', unit_id: LT_COMBI };
  assert.ok(!isEmpty(offer(s, 1, 'unit_has_shot', ectx, D.RULE_EXECUTE)), 'EXECUTE AND REDEPLOY offered after the bearer has shot');
  const r3 = use(s, 1, D.RULE_EXECUTE, LT_COMBI);
  assert.ok(r3.success && Number((r3.followup ?? {}).max_inches ?? 0) === 6.0 && flagsOf(s, LT_COMBI).cannot_charge, `used: a 6" normal move follow-up, no charge ${JSON.stringify(r3)}`);
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', ectx, D.RULE_EXECUTE)), 'once per phase');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', { phase: 'shooting', unit_id: INFIL }, D.RULE_EXECUTE)), 'not for a unit without it');
  s = fresh();
  enter(s, PHASE_SHOOTING);
  moveTo(s, LT_COMBI, 12.2, 30.9);
  assert.ok(isEngaged(s, LT_COMBI), 'the Lieutenant with Combi-weapon is engaged with the Boyz');
  assert.ok(isEmpty(offer(s, 1, 'unit_has_shot', ectx, D.RULE_EXECUTE)), 'engaged: not offered');
  // Venator Omni-auspex — vs a hidden unit.
  s = fresh();
  ruinAround(s, 16.0, 33.0, 28.0, 38.0);
  assert.ok(D.unitIsHidden(E(s), unitOf(s, GRETS)), 'the Gretchin are hidden in the ruin');
  const vm = mods(s, LT_PHOBOS, GRETS, false);
  assert.ok(vm.wound_reroll === 'ones' && srcNames(vm).includes('Venator Omni-auspex'), `Venator: re-roll wound rolls of 1 vs a hidden unit ${JSON.stringify(vm)}`);
  fac(s, 1).sw11e_doctrine = 'assault';
  const vm2 = mods(s, LT_PHOBOS, GRETS, true);
  assert.equal(vm2.wound_reroll, 'ones_twos', `Venator + assault doctrine: re-roll wound rolls of 1-2 ${JSON.stringify(vm2)}`);
  assert.ok((ork11eAbWoundBits(0, [], vm2) & WoundModifier.REROLL_ONES_TWOS) !== 0, '... folded into the REROLL_ONES_TWOS wound modifier');
  fac(s, 1).sw11e_doctrine = '';
  assert.equal(String(mods(s, LT_PHOBOS, BOYZ, false).wound_reroll ?? ''), '', 'vs a unit that is not hidden (Boyz): nothing');
});

test('I. Tacticus — Wrath of the Chapter, Martial Paragon, Spearpoint War Leader', () => {
  let s = fresh();
  assert.equal(D.freeAdvanceRerollSource(s, unitOf(s, INTER)), 'Wrath of the Chapter', 'Wrath of the Chapter: Intercessors (TACTICUS) re-roll advance rolls');
  assert.equal(D.freeAdvanceRerollSource(s, unitOf(s, INFIL)), '', 'not the Infiltrators (PHOBOS)');
  // The real BEGIN_ADVANCE (a roll of 6 offers only the Command Re-roll — try the next seed).
  {
    let got = false;
    for (let seed = 1; seed < 30 && !got; seed++) {
      s = fresh();
      s.meta.active_player = 1;
      const pctx = phaseCtx({ logger });
      enterPhase(pctx, s, PHASE_MOVEMENT);
      declineWindows(pctx, s, 6);
      act(pctx, s, { type: 'BEGIN_ADVANCE', actor_unit_id: INTER, player: 1, payload: { rng_seed: 500 + seed } });
      const mvl = s.phase_state?.movement ?? {};
      if (mvl._awaiting_reroll_decision === true) {
        got = String(mvl._reroll_pending_data?.free_ability ?? '') === 'Wrath of the Chapter';
        const d = act(pctx, s, { type: 'DECLINE_COMMAND_REROLL', player: 1 });
        assert.ok(d.success, `DECLINE_COMMAND_REROLL: ${d.error ?? ''}`);
      }
    }
    assert.ok(got, 'real advance: the free Wrath of the Chapter re-roll is offered');
  }
  s = fresh();
  setDets(s, ['Gladius Task Force']);
  assert.equal(D.freeAdvanceRerollSource(s, unitOf(s, INTER)), '', 'without Tacticus: none');
  // Martial Paragon.
  s = fresh();
  enter(s, PHASE_FIGHT);
  assert.equal(D.rerollOneSource(E(s), unitOf(s, JUDICIAR), 'hit', true), 'Martial Paragon', 'Martial Paragon: the Judiciar re-rolls one hit roll (melee)');
  assert.equal(D.rerollOneSource(E(s), unitOf(s, JUDICIAR), 'wound', false), 'Martial Paragon', '... one wound roll (ranged)');
  assert.equal(D.rerollOneSource(E(s), unitOf(s, LT), 'hit', true), '', 'not another unit (the Lieutenant)');
  moveTo(s, JUDICIAR, 12.2, 30.9);
  let found = false;
  for (let k = 1; k < 40; k++) {
    // D.reset_reroll_ledger(): a fresh copy per seed; the resolver spends the re-roll into its board's ledger.
    const board = structuredClone(s);
    const res = resolveMeleeAttacks(createAttackEnv(ctx, board, LOADOUT), { type: 'FIGHT', actor_unit_id: JUDICIAR, payload: { assignments: [{ attacker: JUDICIAR, target: BOYZ, weapon: 'Executioner Relic Blade' }] } }, board, new GodotRng(BigInt(700 + k)));
    const spent = Object.keys(board.phase_state?.codex?.reroll_one_used ?? {});
    if (spent.length > 0) {
      assert.ok(diceText(res).includes('Martial Paragon'), `the resolver's dice ledger names Martial Paragon: ${diceText(res)}`);
      found = true;
      break;
    }
  }
  assert.ok(found, 'real melee: Martial Paragon re-rolls a failed die (spent in the resolver: reroll_one_used ledger)');
  // Spearpoint War Leader.
  s = fresh();
  assert.ok(unitHasScout(ctx, s, APOTH), 'Spearpoint War Leader: the Apothecary has Scouts');
  assert.ok(Math.abs(scoutDistance(ctx, s, APOTH) - 6.0) < 0.01, `... 6" (${scoutDistance(ctx, s, APOTH)})`);
  unitOf(s, APOTH).attached_to = INTER;
  unitOf(s, INTER).attachment_data = { attached_characters: [APOTH] };
  assert.ok(unitHasScout(ctx, s, INTER) && Math.abs(scoutDistance(ctx, s, INTER) - 6.0) < 0.01, 'leading the Intercessors: the Attached unit has Scouts 6"');
  s = fresh();
  setDets(s, ['Gladius Task Force']);
  assert.ok(!unitHasScout(ctx, s, APOTH), 'without Tacticus: no Scouts');
});

test('J. Phobos Shock Force — Vanguard Ambushers, Seal of Shrouding', () => {
  let s = fresh();
  ruinAround(s, 7.0, 38.0, 19.0, 44.0);
  assert.ok(D.unitIsHidden(E(s), unitOf(s, INFIL)), 'the Infiltrators (not shot) are hidden in the ruin');
  {
    const pctx = phaseCtx({ logger });
    s.meta.active_player = 1;
    enterPhase(pctx, s, PHASE_MOVEMENT);
    declineWindows(pctx, s, 6);
    const r = act(pctx, s, { type: 'END_MOVEMENT', player: 1 });
    assert.ok(r.success, `END_MOVEMENT accepted: ${r.error ?? ''}`);
  }
  assert.equal(flagsOf(s, INFIL)[D.F_AMBUSH], D.turnStamp(s), `Vanguard Ambushers: hidden PHOBOS Infiltrators marked at the end of the Movement phase ${JSON.stringify(flagsOf(s, INFIL))}`);
  assert.ok(!Object.hasOwn(flagsOf(s, INTER), D.F_AMBUSH), 'not the Intercessors (not PHOBOS / not hidden)');
  assert.ok(!Object.hasOwn(flagsOf(s, LIB_PHOBOS), D.F_AMBUSH), 'not the Librarian in Phobos (not hidden)');
  const m = mods(s, INFIL, GRETS, false);
  assert.ok(m.wound_reroll === 'ones' && srcNames(m).includes('Vanguard Ambushers (Phobos Shock Force)'), `their attacks re-roll wound rolls of 1 ${JSON.stringify(m)}`);
  assert.ok(logged('Vanguard Ambushers'), 'the (Game Log) line');
  s.meta.active_player = 2;
  assert.equal(String(mods(s, INFIL, GRETS, false).wound_reroll ?? ''), '', 'until the end of the turn');
  s = fresh();
  ruinAround(s, 7.0, 38.0, 19.0, 44.0);
  setDets(s, ['Gladius Task Force']);
  applyDiffs(s, D.onMovementPhaseEnd(E(s), 1));
  assert.ok(!Object.hasOwn(flagsOf(s, INFIL), D.F_AMBUSH), 'without Shock Force: nothing');
  // Seal of Shrouding — snap shooting (RulesEngine.snap_shooting_targets_11e).
  s = fresh();
  assert.equal(D.snapBlockReason(s, unitOf(s, LIB_PHOBOS)), 'Seal of Shrouding', "Seal of Shrouding: snap block on the bearer's unit");
  moveTo(s, LIB_PHOBOS, 30.0, 36.0);
  let tg = snapShootingTargets11e(createAttackEnv(ctx, structuredClone(s), LOADOUT), MEGA, structuredClone(s)).map((t: Obj) => String(t.unit_id));
  assert.ok(!tg.includes(LIB_PHOBOS), `Meganobz snap-shooting targets exclude the Librarian in Phobos Armour ${JSON.stringify(tg)}`);
  assert.ok(tg.length > 0, `... but include other units in range ${JSON.stringify(tg)}`);
  setDets(s, ['Gladius Task Force']);
  tg = snapShootingTargets11e(createAttackEnv(ctx, structuredClone(s), LOADOUT), MEGA, structuredClone(s)).map((t: Obj) => String(t.unit_id));
  assert.ok(tg.includes(LIB_PHOBOS), `without Shock Force: the Librarian can be snap-shot ${JSON.stringify(tg)}`);
});

test("K. AI (this module's ai_decide)", () => {
  let s = fresh();
  enter(s, PHASE_FIGHT);
  const fctx = { phase: 'fight', unit_id: ANCIENT };
  const pick = D.aiDecide(E(s), 1, 'unit_selected_to_fight', offers(s, 1, 'unit_selected_to_fight', fctx), fctx);
  assert.equal(pick.stratagem_id, D.RULE_EXHORTATION, `AI: Ancient Exhortation when the engaged Ancient fights ${JSON.stringify(pick)}`);
  s = fresh();
  enter(s, PHASE_SHOOTING);
  const sctx = { phase: 'shooting', unit_id: IMPULSOR, hit_unit_ids: [DREAD, GRETS] };
  const p2 = D.aiDecide(E(s), 1, 'unit_has_shot', offers(s, 1, 'unit_has_shot', sctx), sctx);
  assert.ok(p2.stratagem_id === D.RULE_COMBINED && p2.context?.secondary_id === DREAD, `AI: Combined Deployment on the most expensive unit hit (the Deff Dread) ${JSON.stringify(p2)}`);
  const used = use(s, 1, String(p2.stratagem_id), String(p2.target_unit_id), p2.context);
  assert.ok(used.success, `AI's choice executes ${JSON.stringify(used)}`);
  const octx = { phase: 'shooting', window_id: 'phase_start' };
  const p3 = D.aiDecide(E(s), 1, 'phase_start', offers(s, 1, 'phase_start', octx), octx);
  assert.ok(p3.stratagem_id === D.RULE_AUSPEX && String(p3.context?.secondary_id ?? '') !== '', `AI: Auspex Triangulation Shrines picks a target ${JSON.stringify(p3)}`);
  const ictx = { phase: 'shooting', unit_id: INFIL };
  const p4 = D.aiDecide(E(s), 1, 'unit_has_shot', offers(s, 1, 'unit_has_shot', ictx), ictx);
  assert.notEqual(p4.stratagem_id, D.RULE_SHADOW, `AI: Shadow Masters declined in the open (cannot be hidden) ${JSON.stringify(p4)}`);
  ruinAround(s, 7.0, 38.0, 19.0, 44.0);
  const p5 = D.aiDecide(E(s), 1, 'unit_has_shot', offers(s, 1, 'unit_has_shot', ictx), ictx);
  assert.ok(p5.stratagem_id === D.RULE_SHADOW && p5.context?.variant_id === 'hidden', `AI: Shadow Masters 'stay hidden' inside dense terrain ${JSON.stringify(p5)}`);
  s = fresh();
  enter(s, PHASE_MOVEMENT);
  const mctx = { phase: 'movement', window_id: 'phase_start' };
  const p6 = D.aiDecide(E(s), 1, 'phase_start', offers(s, 1, 'phase_start', mctx), mctx);
  assert.ok(p6.stratagem_id === D.RULE_DAMOCLES && ['assault', 'devastator', 'tactical'].includes(String(p6.context?.variant_id)), `AI: Damocles-class Uplink picks a unit and a doctrine ${JSON.stringify(p6)}`);
});

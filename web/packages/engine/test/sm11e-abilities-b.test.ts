// Port of 40k/tests/test_sm11e_abilities_b.gd (WP-M4b): Codex: Space Marines
// (11e) datasheet + wargear abilities of the M4b generic datasheets and the
// Librarius budget they spend (src/codex/space_marines/abilities-b*.ts).
//
// Board as in Godot: the tests/saves/cus11e_c5_active shell (44x60",
// objectives) with its units replaced by P1 = armies/sm11e_codex_test.json and
// P2 = armies/ork11e_codex_test.json (both through the load_army_list port);
// every unit starts off the table and a check group places what it needs.
//
// Not ported (and why):
//   0.  UnitAbilityManager.is_ability_implemented rows and the other core-
//       ability queries (Infiltrators / Scouts / Stealth / Leader / Deadly
//       Demise / Firing Deck / capacity) — engine data paths, not this module
//       (the Deep Strike checks are ported).
//   2.  per-model weapons (default kit, wargear options) — the loadout
//       resolver's oracle (src/data/loadout), not this module.
//   16. ActionsManager.can_start_action / start_action — not ported (item
//       2.10, session Y1); the SMAbilitiesB hooks they call are checked.
//   17. TransportManager.can_disembark (its own gate) — the DisembarkMove
//       selection / eligibility it shares is checked.
//   20. Orbital Comms Array -> GameState.get_scout_distance — the scout
//       query is the setup phase's; the granted ability is checked.
//   21. the 10e branch of has_sticky_objectives_ability (11e only, plan §10.1).
//   22. AIDecisionMaker.decide_window_stratagem and the AI-driven Command
//       phase (Phase 4); the ai_score checks and the offer list are ported.
//   "TerrainManager reads it" (4) asserts `... or true` in Godot: no check.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyStateChanges } from '../src/core/index.ts';
import { cloneValue } from '../src/core/diff.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { ork11eAbMods, ork11eAbWoundPenalty, ork11eAbWoundPenaltyName } from '../src/attack/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { getUnitFnpVs } from '../src/damage/fnp.ts';
import { resolveHazardousCheck } from '../src/damage/hazardous.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { modelOc as missionModelOc } from '../src/missions/oc.ts';
import { hasStickyObjectivesAbility } from '../src/missions/secured.ts';
import { getModelEffectiveInvuln } from '../src/rules/model-stats.ts';
import { disembarkAfterMovingEffects, disembarkEligible, disembarkSelectMode, disembarkSetupDistanceInches } from '../src/rules/disembark-move.ts';
import { unitHasDeepStrike } from '../src/phases/setup/queries.ts';
import { isOncePerBattleUsed } from '../src/abilities/unit.ts';
import { getAllWindowOffers, loadAllFactionStratagemsDiffs } from '../src/stratagems/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { GodotRng } from '../src/rng/index.ts';
import * as B from '../src/codex/space_marines/abilities-b.ts';
import * as SWC from '../src/codex/astartes/common.ts';
import { nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import type { EngineContext } from '../src/engine/context.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import { loadFixture, smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const FIXTURE = 'cus11e_c5_active';
const PX = 40.0;
const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;

const M4B = ['Intercessor Squad', 'Incursor Squad', 'Scout Squad', 'Bladeguard Ancient', 'Captain in Gravis Armour',
  'Chaplain', 'Heavy Intercessor Squad', 'Terminator Squad', 'Lieutenant', 'Assault Intercessor Squad',
  'Storm Speeder Thunderstrike', 'Chief Librarian Tigurius', 'Gladiator Reaper', 'Eliminator Squad',
  'Gladiator Valiant', 'Hellblaster Squad', 'Aggressor Squad', 'Adrax Agatone', 'Darnath Lysander',
  'Land Raider Redeemer', 'Sternguard Veteran Squad', 'Librarian', 'Desolation Squad', 'Tor Garadon',
  'Lieutenant in Phobos Armour', 'Impulsor', 'Ancient in Terminator Armour', 'Astraeus', 'Captain in Phobos Armour'];

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const armyText = (name: string): string => readFileSync(join(REPO_ROOT, '40k/armies', `${name}.json`), 'utf8');
const SM_ARMY = loadArmyList(armyText('sm11e_codex_test'), 1, { tables }, 'sm11e_codex_test');
const ORK_ARMY = loadArmyList(armyText('ork11e_codex_test'), 2, { tables }, 'ork11e_codex_test');
const LOADOUT = nodeLoadoutContext();

/** The Godot test's world: one state, one context (re-seeded when a check needs known dice). */
class World {
  s: Obj = {};
  ctx: EngineContext = smCtx({ seeds: new SeedSource({ testModeSeed: 12345 }) });
  get env(): HookEnv {
    return { ctx: this.ctx, state: this.s };
  }
  /** RE.set_test_seed(seed): a fresh SeedSource (counter 0). */
  seed(seed: number): void {
    this.ctx = smCtx({ seeds: new SeedSource({ testModeSeed: seed }) });
  }
  apply(diffs: unknown): void {
    if (Array.isArray(diffs) && diffs.length > 0) applyStateChanges(this.s, diffs);
  }
  /** _fresh: both armies off the table (UNDEPLOYED), CP 6, no usage. */
  fresh(phase = P_SHOOT, active = 1, battleRound = 2): void {
    this.s = loadFixture(FIXTURE);
    this.seed(12345);
    this.s.units = {};
    for (const [army, owner] of [[SM_ARMY, 1], [ORK_ARMY, 2]] as [Obj, number][]) {
      for (const k of Object.keys(army.units ?? {})) {
        const u = cloneValue(army.units[k]);
        u.id = k;
        u.owner = owner;
        u.flags = {};
        u.status = 0;
        delete u.attached_to;
        delete u.embarked_in;
        u.attachment_data = { attached_characters: [] };
        if (Object.hasOwn(u, 'transport_data')) u.transport_data.embarked_units = [];
        for (const m of u.models ?? []) {
          m.alive = true;
          m.position = null;
          m.current_wounds = Number(m.wounds ?? 1);
        }
        this.s.units[k] = u;
      }
    }
    this.s.factions['1'] = cloneValue(SM_ARMY.faction ?? {});
    this.s.factions['2'] = cloneValue(ORK_ARMY.faction ?? {});
    this.s.meta.phase = phase;
    this.s.meta.active_player = active;
    this.s.meta.battle_round = battleRound;
    for (const p of ['1', '2']) {
      this.s.players[p].cp = 6;
      delete this.s.players[p][B.ARMY_USES];
      delete this.s.players[p][SWC.SM11E_LAST_ACUMEN];
    }
    // StratagemManager: usage reset + load_faction_stratagems_for_player(1 / 2)
    delete this.s.stratagem_manager;
    this.apply(loadAllFactionStratagemsDiffs(this.ctx, this.s));
    // UnitAbilityManager.reset_for_new_game
    delete this.s.unit_ability_manager;
    delete this.s.unit_ability_ledgers;
    // MissionManager.clear_sticky_objectives_for_player(1 / 2)
    if (this.s.mission_manager) this.s.mission_manager.sticky_objectives = {};
  }
  u(uid: string): Obj {
    return this.s.units[uid] ?? {};
  }
  flags(uid: string): Obj {
    const u = this.u(uid);
    if (!u.flags) u.flags = {};
    return u.flags;
  }
  /** Every model of `uid` in a row starting at (x, y) inches. */
  place(uid: string, x: number, y: number): void {
    const u = this.s.units[uid];
    u.status = 2;
    delete u.embarked_in;
    let cx = x;
    for (const m of u.models ?? []) {
      let rIn = Number(m.base_mm ?? 32) / 25.4;
      const dims = m.base_dimensions;
      if (dims && typeof dims === 'object' && Object.keys(dims).length > 0) rIn = Math.max(Number(dims.length ?? 32), Number(dims.width ?? 32)) / 25.4;
      m.position = { x: (cx + rIn / 2.0) * PX, y: y * PX };
      cx += rIn + 0.2;
    }
  }
  attach(charId: string, bodyguardId: string): void {
    this.s.units[bodyguardId].attachment_data = { attached_characters: [charId] };
    this.s.units[charId].attached_to = bodyguardId;
  }
  phase(p: number, active = 1): void {
    this.s.meta.phase = p;
    this.s.meta.active_player = active;
  }
  offer(player: number, windowId: string, ctx: Obj, slug: string): Obj {
    const c = { ...cloneValue(ctx), window_id: windowId };
    for (const o of B.windowOffers(this.env, player, windowId, c)) if (o.stratagem_id === B.sidOf(slug)) return o;
    return {};
  }
  /** SM.use_stratagem(player, sid, uid, ctx): routed to the codex use() hook; its diffs applied (Godot applied them in use()). */
  use(player: number, slug: string, uid: string, windowId: string, ctx: Obj = {}, secondary = '', variant = ''): Obj {
    const c: Obj = { ...cloneValue(ctx), window_id: windowId };
    if (secondary !== '') c.secondary_id = secondary;
    if (variant !== '') c.variant_id = variant;
    const sid = B.sidOf(slug);
    assert.ok(this.ctx.codex.any('handles_id', this.env, sid));
    const r = this.ctx.codex.first('use', this.env, player, sid, uid, c) as Obj;
    if (r?.success) this.apply(r.diffs);
    return r;
  }
  mods(actor: string, target: string, melee: boolean, wname = ''): Obj {
    const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
    return ork11eAbMods(this.env, this.u(actor), this.u(target), prof, melee, this.s);
  }
  wounds(uid: string): number {
    let n = 0;
    for (const m of this.u(uid).models ?? []) if (m.alive ?? true) n += Number(m.current_wounds ?? m.wounds ?? 1);
    return n;
  }
  objPos(i: number): { x: number; y: number } {
    const p = this.s.board.objectives[i].position;
    return { x: Number(p.x) / PX, y: Number(p.y) / PX };
  }
  objId(i: number): string {
    return String(this.s.board.objectives[i].id);
  }
  placeOnObj(uid: string, i: number, dy = 0.0): void {
    const p = this.objPos(i);
    this.place(uid, p.x - 1.0, p.y + dy);
  }
  /** MissionManager.check_all_objectives(). */
  checkObjectives(): void {
    this.apply(checkAllObjectives(this.s, this.ctx, { phaseEnd: true }).changes);
  }
  phaseTransition(oldP: number, newP: number): void {
    this.apply(B.onPhaseTransition(this.env, oldP, newP));
  }
  weapon(uid: string, namePart: string): string {
    const ws = getUnitWeapons(uid, this.s, LOADOUT);
    const want = namePart.toLowerCase().replaceAll(' ', '_').replaceAll('-', '_');
    for (const mid of Object.keys(ws)) for (const wid of ws[mid]) if (String(wid).toLowerCase().includes(want)) return String(wid);
    return '';
  }
  shoot(uid: string, wid: string, tid: string, seedVal: number): Obj {
    const w = getUnitWeapons(uid, this.s, LOADOUT);
    const modelIds = Object.keys(w).filter((mid) => w[mid].includes(wid));
    const board = cloneValue(this.s);
    const aenv = createAttackEnv(this.ctx, board, LOADOUT);
    return resolveShoot(aenv, { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [{ weapon_id: wid, target_unit_id: tid, model_ids: modelIds }] } }, board, new GodotRng(seedVal)) as unknown as Obj;
  }
}

const names = (m: Obj): string[] => (m.sources ?? []).map((x: Obj) => String(x.name ?? ''));
const offerUnits = (o: Obj): string[] => (o.targets ?? []).map((t: Obj) => String(t.unit_id ?? ''));
const secondaryIds = (o: Obj, uid: string): string[] => {
  for (const t of o.targets ?? []) if (String(t.unit_id ?? '') === uid) return (t.secondary?.options ?? []).map((x: Obj) => String(x.id ?? ''));
  return [];
};
const isEmpty = (o: Obj): boolean => Object.keys(o).length === 0;
/** The first seed s whose first make_rng() d6 satisfies pred (RE.set_test_seed(s); RE.make_rng().roll_d6(1)). */
function seedWhere(pred: (d6: number) => boolean, max = 400): number {
  for (let s = 1; s < max; s++) if (pred(new SeedSource({ testModeSeed: s }).make().rollD6(1)[0])) return s;
  return -1;
}

const W = new World();

// 0. names + core abilities
test('0. every M4b datasheet/wargear ability folds to a module slug; Librarius levels', () => {
  W.fresh();
  const skip = ['combat doctrines', 'transhuman strategist', 'librarius', 'leader', 'deep strike', 'infiltrators', 'stealth', 'support', 'transport', 'firing deck 7'];
  const known = new Set(Object.values(B.NAMES));
  const unknown: string[] = [];
  const seen = new Set<string>();
  for (const uid of Object.keys(SM_ARMY.units)) {
    const u = SM_ARMY.units[uid];
    if (!M4B.includes(String(u.meta.name))) continue;
    seen.add(String(u.meta.name));
    for (const ab of u.meta?.abilities ?? []) {
      const n = B.fold(typeof ab === 'object' && ab !== null ? String(ab.name ?? '') : String(ab));
      if (skip.includes(n) || n.startsWith('deadly demise') || n.startsWith('scouts') || n.startsWith('damaged')) continue;
      if (!known.has(n) && !unknown.includes(n)) unknown.push(n);
    }
  }
  assert.equal(seen.size, 29, 'all 29 M4b datasheets are in the test army');
  assert.deepEqual(unknown, [], 'every M4b datasheet/wargear ability has a module slug');
  assert.ok(unitHasDeepStrike(W.ctx, W.s, 'U_TERMINATOR_SQUAD_A'), 'core: Terminator Squad has Deep Strike');
  assert.ok(unitHasDeepStrike(W.ctx, W.s, 'U_DARNATH_LYSANDER_A'), 'core: Darnath Lysander has Deep Strike');
  assert.equal(B.psykerLevel(W.env, W.u('U_CHIEF_LIBRARIAN_TIGURIUS_A')), 3, 'Librarius: Chief Librarian Tigurius is psyker level 3');
  assert.equal(B.psykerLevel(W.env, W.u('U_LIBRARIAN_A')), 1, 'Librarius: Librarian is psyker level 1');
});

// 1. scope gate
test('1. scope gate: M4b datasheets of a Space Marine army', () => {
  W.fresh();
  assert.ok(B.hasId(W.env, 'U_INTERCESSOR_SQUAD_A', 'bolter_discipline'), 'Bolter Discipline: Intercessor Squad has it');
  assert.ok(!B.hasId(W.env, 'U_CAPTAIN_A', 'strategic_acumen') && B.hasId(W.env, 'U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 'strategic_acumen'), "datasheet gate: the M4a Captain's Strategic Acumen is not this module's");
  assert.ok(!B.hasId(W.env, 'U_CHAPLAIN_ON_BIKE_A', 'litany_of_hate') && B.hasId(W.env, 'U_CHAPLAIN_A', 'litany_of_hate'), "datasheet gate: the M4a Chaplain on Bike's Litany of Hate is not this module's");
  // (10e: no ability — the engine is 11th edition only, plan §10.1)
  const fac = W.s.factions['1'];
  const keep = String(fac.name ?? '');
  fac.name = 'Orks';
  assert.ok(!B.hasId(W.env, 'U_INTERCESSOR_SQUAD_A', 'bolter_discipline'), 'not a Space Marine army: no ability');
  assert.deepEqual(B.windowOffers(W.env, 1, 'phase_start', { window_id: 'phase_start', phase: 'shooting' }), [], 'not a Space Marine army: no offers');
  fac.name = 'Ultramarines';
  assert.ok(B.hasId(W.env, 'U_INTERCESSOR_SQUAD_A', 'bolter_discipline'), 'a chapter army (Ultramarines) is a Space Marine army');
  fac.name = keep;
});

// 3. passive attack modifiers (aggregator)
test('3. passive attack modifiers', () => {
  W.fresh(P_SHOOT);
  // Bolter Discipline (Intercessors).
  W.place('U_INTERCESSOR_SQUAD_A', 2, 46);
  W.place('U_BOYZ_B', 26, 16);
  const m0 = W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(!names(m0).includes('Bolter Discipline'), 'Bolter Discipline: nobody on an objective -> no +1 hit');
  W.placeOnObj('U_INTERCESSOR_SQUAD_A', 0);
  const m1 = W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(m1.hit_plus && names(m1).includes('Bolter Discipline'), 'Bolter Discipline: this unit within range of an objective -> +1 to hit');
  assert.ok(!names(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true)).includes('Bolter Discipline'), 'Bolter Discipline: not on melee attacks');
  W.phase(P_SHOOT, 2);
  assert.ok(!names(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false)).includes('Bolter Discipline'), "Bolter Discipline: not in the opponent's Shooting phase");
  W.phase(P_SHOOT, 1);
  W.place('U_INTERCESSOR_SQUAD_A', 4, 55);
  W.placeOnObj('U_BOYZ_B', 1);
  assert.ok(names(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false)).includes('Bolter Discipline'), 'Bolter Discipline: the TARGET within range of an objective -> +1 to hit');
  // Deeds of Legend (Bladeguard Ancient).
  W.place('U_BLADEGUARD_ANCIENT_A', 30, 55);
  assert.equal(Number(W.mods('U_BLADEGUARD_ANCIENT_A', 'U_BOYZ_B', true).attacks), 0, 'Deeds of Legend: off an objective -> no +1 A');
  W.placeOnObj('U_BLADEGUARD_ANCIENT_A', 0, 2.0);
  const dl = W.mods('U_BLADEGUARD_ANCIENT_A', 'U_BOYZ_B', true);
  assert.ok(Number(dl.attacks) === 1 && names(dl).includes('Deeds of Legend'), 'Deeds of Legend: within range of an objective -> melee +1 A');
  assert.equal(Number(W.mods('U_BLADEGUARD_ANCIENT_A', 'U_BOYZ_B', false).attacks), 0, 'Deeds of Legend: not ranged');
  // Litany of Hate (Chaplain leading Intercessors) — [LANCE].
  W.place('U_INTERCESSOR_SQUAD_A', 4, 50);
  W.place('U_CHAPLAIN_A', 4, 52);
  W.attach('U_CHAPLAIN_A', 'U_INTERCESSOR_SQUAD_A');
  assert.ok(!W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).wound_plus, 'Litany of Hate: no charge -> no +1 wound');
  W.flags('U_INTERCESSOR_SQUAD_A').charged_this_turn = true;
  assert.ok(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).wound_plus && W.mods('U_CHAPLAIN_A', 'U_BOYZ_B', true).wound_plus, "Litany of Hate: charged -> the whole unit's melee +1 to wound");
  assert.ok(!names(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false)).includes('Litany of Hate'), 'Litany of Hate: not ranged');
  delete W.flags('U_INTERCESSOR_SQUAD_A').charged_this_turn;
  // Fury of the First (Terminators): +1 AP within 9".
  W.place('U_TERMINATOR_SQUAD_A', 10, 40);
  W.place('U_BOYZ_B', 10, 35);
  const ff = W.mods('U_TERMINATOR_SQUAD_A', 'U_BOYZ_B', false);
  assert.ok(Number(ff.ap) === 1 && names(ff).includes('Fury of the First'), 'Fury of the First: target within 9" -> +1 AP');
  W.place('U_BOYZ_B', 10, 20);
  assert.equal(Number(W.mods('U_TERMINATOR_SQUAD_A', 'U_BOYZ_B', false).ap), 0, 'Fury of the First: target 20" away -> no AP');
  // Tactical Precision.
  W.place('U_LIEUTENANT_A', 20, 40);
  W.place('U_DEFF_DREAD_A', 30, 30);
  assert.ok(Boolean(W.mods('U_LIEUTENANT_A', 'U_BOYZ_B', false).lethal), 'Tactical Precision: vs Boyz -> [LETHAL HITS]');
  assert.ok(!W.mods('U_LIEUTENANT_A', 'U_DEFF_DREAD_A', false).lethal, 'Tactical Precision: vs a VEHICLE -> no [LETHAL HITS]');
  assert.ok(Boolean(W.mods('U_LIEUTENANT_IN_PHOBOS_ARMOUR_A', 'U_BOYZ_B', true).lethal), 'Tactical Precision (Lieutenant in Phobos Armour) too');
  // Targeted Intercession.
  W.place('U_ASSAULT_INTERCESSOR_SQUAD_A', 4, 44);
  assert.equal(Number(W.mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).strength), 0, 'Targeted Intercession: no charge -> nothing');
  W.flags('U_ASSAULT_INTERCESSOR_SQUAD_A').charged_this_turn = true;
  const ti = W.mods('U_ASSAULT_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true);
  assert.ok(Number(ti.strength) === 1 && Number(ti.ap) === 1, 'Targeted Intercession: charged -> melee +1 S and +1 AP');
  // Thunderstrike / Reaping Tally / Priority Target Acquisition.
  W.place('U_STORM_SPEEDER_THUNDERSTRIKE_A', 30, 45);
  assert.ok(W.mods('U_STORM_SPEEDER_THUNDERSTRIKE_A', 'U_DEFF_DREAD_A', false).wound_plus, 'Thunderstrike: ranged vs a VEHICLE -> +1 to wound');
  assert.ok(!W.mods('U_STORM_SPEEDER_THUNDERSTRIKE_A', 'U_BOYZ_B', false).wound_plus, 'Thunderstrike: vs INFANTRY -> no');
  W.place('U_GLADIATOR_REAPER_A', 36, 45);
  assert.equal(Number(W.mods('U_GLADIATOR_REAPER_A', 'U_BOYZ_B', false).ap), 1, 'Reaping Tally: ranged vs INFANTRY -> +1 AP');
  assert.equal(Number(W.mods('U_GLADIATOR_REAPER_A', 'U_DEFF_DREAD_A', false).ap), 0, 'Reaping Tally: vs a VEHICLE -> no');
  W.place('U_GLADIATOR_VALIANT_A', 30, 38);
  assert.equal(Number(W.mods('U_GLADIATOR_VALIANT_A', 'U_DEFF_DREAD_A', false).strength), 1, 'Priority Target Acquisition: target within 12" -> +1 S');
  W.place('U_DEFF_DREAD_A', 30, 10);
  assert.equal(Number(W.mods('U_GLADIATOR_VALIANT_A', 'U_DEFF_DREAD_A', false).strength), 0, 'Priority Target Acquisition: target 25" away -> no');
  // Close-quarters Firestorm.
  W.place('U_AGGRESSOR_SQUAD_A', 10, 28);
  W.place('U_BOYZ_B', 10, 22);
  assert.ok(Number(W.mods('U_AGGRESSOR_SQUAD_A', 'U_BOYZ_B', false).strength) === 1 && Number(W.mods('U_AGGRESSOR_SQUAD_A', 'U_BOYZ_B', true).strength) === 1, 'Close-quarters Firestorm: within 9" -> +1 S (ranged and melee)');
  W.place('U_BOYZ_B', 10, 10);
  assert.equal(Number(W.mods('U_AGGRESSOR_SQUAD_A', 'U_BOYZ_B', false).strength), 0, 'Close-quarters Firestorm: 15" away -> no');
  // Unto the Anvil (Adrax).
  W.place('U_ADRAX_AGATONE_A', 20, 30);
  assert.equal(W.mods('U_ADRAX_AGATONE_A', 'U_BOYZ_B', true).wound_reroll, 'ones', 'Unto the Anvil: melee re-roll wound rolls of 1');
  W.flags('U_ADRAX_AGATONE_A').sw11e_doctrine = 'assault';
  assert.equal(W.mods('U_ADRAX_AGATONE_A', 'U_BOYZ_B', true).wound_reroll, 'failed', 'Unto the Anvil: assault doctrine active -> re-roll wound rolls');
  delete W.flags('U_ADRAX_AGATONE_A').sw11e_doctrine;
  // Wrath of the Machine Spirit (Redeemer).
  W.place('U_LAND_RAIDER_REDEEMER_A', 10, 18);
  W.place('U_BOYZ_B', 10, 12);
  assert.ok(Boolean(W.mods('U_LAND_RAIDER_REDEEMER_A', 'U_BOYZ_B', false).devastating), 'Wrath of the Machine Spirit: INFANTRY within 12" -> [DEVASTATING WOUNDS]');
  W.place('U_DEFF_DREAD_A', 22, 12);
  assert.ok(!W.mods('U_LAND_RAIDER_REDEEMER_A', 'U_DEFF_DREAD_A', false).devastating, 'Wrath of the Machine Spirit: a VEHICLE -> no');
  // Veteran Marksmen / Targeter Optics.
  W.place('U_STERNGUARD_VETERAN_SQUAD_A', 4, 40);
  assert.equal(W.mods('U_STERNGUARD_VETERAN_SQUAD_A', 'U_BOYZ_B', false).hit_reroll, 'ones', 'Veteran Marksmen: ranged re-roll hit rolls of 1');
  assert.equal(W.mods('U_STERNGUARD_VETERAN_SQUAD_A', 'U_BOYZ_B', true).hit_reroll, '', 'Veteran Marksmen: not melee');
  W.place('U_DESOLATION_SQUAD_A', 30, 40);
  assert.ok(Boolean(W.mods('U_DESOLATION_SQUAD_A', 'U_BOYZ_B', false).ignores_cover), 'Targeter Optics: ranged vs a visible enemy -> [IGNORES COVER]');
  // Siege Captain (Tor Garadon).
  W.place('U_TOR_GARADON_A', 22, 30);
  const sc = W.mods('U_TOR_GARADON_A', 'U_DEFF_DREAD_A', false);
  assert.ok(Number(sc.strength) === 2 && Number(sc.ap) === 2 && Number(sc.damage) === 2, 'Siege Captain: vs a VEHICLE -> +2 S, +2 AP, +2 D');
  assert.equal(Number(W.mods('U_TOR_GARADON_A', 'U_BOYZ_B', false).strength), 0, 'Siege Captain: vs INFANTRY -> nothing');
  // Icon of Obstinacy (Lysander).
  W.place('U_DARNATH_LYSANDER_A', 40, 40);
  assert.ok(W.mods('U_BOYZ_B', 'U_DARNATH_LYSANDER_A', false).hit_minus, 'Icon of Obstinacy: an Ork attack that targets Lysander -> -1 to hit');
  W.place('U_TERMINATOR_SQUAD_A', 36, 44);
  W.attach('U_DARNATH_LYSANDER_A', 'U_TERMINATOR_SQUAD_A');
  assert.ok(W.mods('U_BOYZ_B', 'U_TERMINATOR_SQUAD_A', true).hit_minus, 'Icon of Obstinacy: attacks that target his Attached unit -> -1 to hit');
});

// 3b. A/B resolutions (same seed)
test('3b. Veteran Marksmen A/B through the shooting pipeline', () => {
  W.fresh(P_SHOOT);
  W.place('U_STERNGUARD_VETERAN_SQUAD_A', 10, 40);
  W.place('U_BOYZ_B', 10, 30);
  const wid = W.weapon('U_STERNGUARD_VETERAN_SQUAD_A', 'bolt_pistol');
  assert.notEqual(wid, '');
  const block = (res: Obj, c: string): Obj => (res.dice ?? []).find((d: Obj) => String(d.context ?? '') === c) ?? {};
  const withVm = W.shoot('U_STERNGUARD_VETERAN_SQUAD_A', wid, 'U_BOYZ_B', 5);
  const hb = block(withVm, 'to_hit');
  const raw: number[] = hb.rolls_raw ?? [];
  W.u('U_STERNGUARD_VETERAN_SQUAD_A').meta.name = 'Sternguard Veteran Squad X';
  const without = W.shoot('U_STERNGUARD_VETERAN_SQUAD_A', wid, 'U_BOYZ_B', 5);
  W.u('U_STERNGUARD_VETERAN_SQUAD_A').meta.name = 'Sternguard Veteran Squad';
  const hb2 = block(without, 'to_hit');
  assert.ok(!raw.includes(1) || ((hb.rerolls ?? []).length > 0 && (hb2.rerolls ?? []).length === 0), `Veteran Marksmen A/B (seed 5): raw ${JSON.stringify(raw)} rerolls ${JSON.stringify(hb.rerolls)} vs ${JSON.stringify(hb2.rerolls)}`);
  assert.equal(JSON.stringify(hb.rolls_raw ?? []), JSON.stringify(hb2.rolls_raw ?? []), 'Veteran Marksmen A/B: the same first roll');
});

// 4. defensive / OC / detection hooks
test('4. defensive hooks', () => {
  W.fresh(P_SHOOT, 2);
  W.place('U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 20, 40);
  const cap = W.u('U_CAPTAIN_IN_GRAVIS_ARMOUR_A');
  const ry = B.allocatedDamage(W.env, 3, cap, cap.models[0], 0);
  assert.ok(ry.damage === 2 && ry.note !== '', 'Refuse to Yield: D3 attack allocated to the Captain -> 2');
  assert.equal(B.allocatedDamage(W.env, 1, cap, cap.models[0], 0).damage, 1, 'Refuse to Yield: D1 stays 1');
  W.place('U_HEAVY_INTERCESSOR_SQUAD_A', 10, 40);
  const hi = W.u('U_HEAVY_INTERCESSOR_SQUAD_A');
  assert.equal(B.allocatedDamage(W.env, 3, hi, hi.models[0], 0).damage, 3, 'Refuse to Yield: not on another model');
  const allocCopy = { ...cloneValue(cap.models[0]), cus11e_src_unit_id: 'U_CAPTAIN_IN_GRAVIS_ARMOUR_A' };
  assert.equal(B.allocatedDamage(W.env, 2, hi, allocCopy, 0).damage, 1, "Refuse to Yield: the attached-unit allocation copy of the Captain's model");
  // through the pipe hook (RulesEngine.gd:3740-3747)
  assert.equal(W.ctx.codex.pipe('allocated_damage', W.env, 3, cap, cap.models[0], 0).value, 2, 'Refuse to Yield: the allocated_damage pipe hook');
  // Unyielding in the Face of the Foe.
  assert.equal(B.saveRollBonus(W.env, hi), 0, 'Unyielding: off an objective -> +0');
  W.placeOnObj('U_HEAVY_INTERCESSOR_SQUAD_A', 0);
  W.checkObjectives();
  assert.equal(B.saveRollBonus(W.env, W.u('U_HEAVY_INTERCESSOR_SQUAD_A')), 1, `Unyielding: controlling an objective -> +1 to save rolls (controller ${SWC.objectiveController(W.s, W.objId(0))})`);
  // Never Shall the Standard Fall.
  W.place('U_ANCIENT_IN_TERMINATOR_ARMOUR_A', 34, 50);
  const anc = W.u('U_ANCIENT_IN_TERMINATOR_ARMOUR_A');
  assert.ok(!ork11eAbWoundPenalty(W.env, anc, 8, 5), 'Never Shall the Standard Fall: off an objective -> no penalty');
  W.placeOnObj('U_ANCIENT_IN_TERMINATOR_ARMOUR_A', 1);
  assert.ok(ork11eAbWoundPenalty(W.env, anc, 8, 5) && ork11eAbWoundPenaltyName(W.env, anc, 8, 5) === 'Never Shall the Standard Fall', 'Never Shall the Standard Fall: within range, S > T -> -1 to wound');
  assert.ok(!ork11eAbWoundPenalty(W.env, anc, 5, 5), 'Never Shall the Standard Fall: S <= T -> no penalty');
  // Hood of Hellfire / Psychic Hood.
  const tig = W.u('U_CHIEF_LIBRARIAN_TIGURIUS_A');
  const lib = W.u('U_LIBRARIAN_A');
  assert.equal(getUnitFnpVs(tig, false, true, W.env), 4, 'Hood of Hellfire: FNP 4+ vs mortal wounds');
  assert.equal(getUnitFnpVs(tig, true, false, W.env), 4, 'Hood of Hellfire: FNP 4+ vs psychic attacks');
  assert.equal(getUnitFnpVs(tig, false, false, W.env), 0, 'Hood of Hellfire: no FNP vs ordinary attacks');
  assert.equal(getUnitFnpVs(lib, true, false, W.env), 4, 'Psychic Hood: FNP 4+ vs psychic attacks');
  assert.equal(getUnitFnpVs(lib, false, true, W.env), 0, 'Psychic Hood: no FNP vs (non-psychic) mortal wounds');
  W.place('U_INTERCESSOR_SQUAD_A', 2, 30);
  W.place('U_LIBRARIAN_A', 2, 32);
  W.attach('U_LIBRARIAN_A', 'U_INTERCESSOR_SQUAD_A');
  assert.equal(getUnitFnpVs(W.u('U_INTERCESSOR_SQUAD_A'), true, false, W.env), 4, "Psychic Hood: 'this unit' — the Librarian's bodyguard too");
  // Lord of the Pyroclasts.
  W.place('U_ADRAX_AGATONE_A', 20, 20.0);
  W.place('U_BOYZ_B', 20, 21.2);
  const boy = W.u('U_BOYZ_B');
  assert.ok(SWC.groupEngagedWith(W.s, 'U_ADRAX_AGATONE_A', 'U_BOYZ_B'), 'Lord of the Pyroclasts: precondition — Boyz engaged with Adrax');
  const ocOn = missionModelOc(boy, boy.models[0], W.ctx, W.s);
  W.place('U_ADRAX_AGATONE_A', 40, 50.0);
  const ocOff = missionModelOc(boy, boy.models[0], W.ctx, W.s);
  assert.equal(ocOn, ocOff - 1, `Lord of the Pyroclasts: an engaged enemy unit has -1 OC (engaged ${ocOn} vs ${ocOff})`);
  // Chameleoline Cloaks.
  assert.equal(B.detectionRangeBonus(W.env, W.u('U_ELIMINATOR_SQUAD_A')), -3.0, 'Chameleoline Cloaks: -3" detection range');
  assert.equal(B.detectionRangeBonus(W.env, W.u('U_INTERCESSOR_SQUAD_A')), 0.0, 'Chameleoline Cloaks: other units unchanged');
});

test('4b. Unyielding A/B through the save step (same seed)', () => {
  W.fresh(P_SHOOT, 2);
  W.placeOnObj('U_HEAVY_INTERCESSOR_SQUAD_A', 0);
  W.place('U_FLASH_GITZ_A', W.objPos(0).x - 2.0, W.objPos(0).y - 12.0);
  W.checkObjectives();
  const wid = W.weapon('U_FLASH_GITZ_A', 'snazzgun');
  assert.notEqual(wid, '');
  let modOn = -9;
  let modOff = -9;
  for (let s = 1; s < 30; s++) {
    const rOn = W.shoot('U_FLASH_GITZ_A', wid, 'U_HEAVY_INTERCESSOR_SQUAD_A', s);
    W.u('U_HEAVY_INTERCESSOR_SQUAD_A').meta.name = 'Heavy Intercessor Squad X';
    const rOff = W.shoot('U_FLASH_GITZ_A', wid, 'U_HEAVY_INTERCESSOR_SQUAD_A', s);
    W.u('U_HEAVY_INTERCESSOR_SQUAD_A').meta.name = 'Heavy Intercessor Squad';
    for (const d of rOn.dice ?? []) if (Object.hasOwn(d, 'save_modifier')) modOn = Number(d.save_modifier);
    for (const d of rOff.dice ?? []) if (Object.hasOwn(d, 'save_modifier')) modOff = Number(d.save_modifier);
    if (modOn !== -9 && modOff !== -9) break;
  }
  assert.ok(modOn === 1 && modOff === 0, `Unyielding A/B (same seed): on ${modOn} off ${modOff} (weapon ${wid})`);
});

// 5. Librarius budget
test('5. Librarius', () => {
  W.fresh(P_MOV);
  W.place('U_CHIEF_LIBRARIAN_TIGURIUS_A', 20, 50);
  W.place('U_BOYZ_B', 20, 35);
  assert.ok(!isEmpty(W.offer(1, 'phase_start', { phase: 'movement' }, 'prescience')), 'Prescience offered at the start of your Movement phase');
  const fd = W.offer(1, 'phase_start', { phase: 'movement' }, 'force_dome');
  assert.ok(isEmpty(fd) || !offerUnits(fd).includes('U_CHIEF_LIBRARIAN_TIGURIUS_A'), "Force Dome not on Tigurius (Librarian's power)");
  const r = W.use(1, 'prescience', 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'phase_start', { phase: 'movement' });
  assert.ok(r.success && Number(W.s.players['1'].cp) === 6, 'Prescience used (0 CP)');
  assert.equal(B.psychicLevelsUsed(W.env, W.u('U_CHIEF_LIBRARIAN_TIGURIUS_A')), 2, 'Librarius: 2 of 3 spent this battle round');
  W.phase(P_SHOOT);
  assert.ok(B.librariusCanUse(W.env, 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'telepathic_assault').ok, 'Telepathic Assault (level 1) still fits the budget (2 + 1 <= 3)');
  W.flags('U_CHIEF_LIBRARIAN_TIGURIUS_A').sw11e_psy_used = 3;
  const no = B.librariusCanUse(W.env, 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'telepathic_assault');
  assert.ok(!no.ok && no.reason.includes('psyker level 3'), 'Librarius: budget spent -> refused with a reason');
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'telepathic_assault')), 'Librarius: budget spent -> not offered');
  W.s.meta.battle_round = 3;
  assert.ok(B.librariusCanUse(W.env, 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'telepathic_assault').ok, 'Librarius: the budget resets in the next battle round');
  W.flags('U_CHIEF_LIBRARIAN_TIGURIUS_A').battle_shocked = true;
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'telepathic_assault')), 'Librarius: a battle-shocked psyker is not offered a power');
  delete W.flags('U_CHIEF_LIBRARIAN_TIGURIUS_A').battle_shocked;
  // Psychic roll of 1 -> battle-shocked (seeded).
  W.s.meta.battle_round = 4;
  W.phase(P_MOV);
  const found = seedWhere((d) => d === 1);
  W.seed(found);
  const r2 = W.use(1, 'prescience', 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'phase_start', { phase: 'movement' });
  assert.ok(r2.success && Boolean(W.flags('U_CHIEF_LIBRARIAN_TIGURIUS_A').battle_shocked), `Prescience with a psychic roll of 1 (seed ${found}): resolves and the unit is battle-shocked`);
});

// 6. Strategic Acumen + Demi-company Commander
test('6. Strategic Acumen / Demi-company Commander', () => {
  W.fresh(P_CMD);
  W.place('U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 10, 50);
  W.place('U_HEAVY_INTERCESSOR_SQUAD_A', 10, 47);
  W.attach('U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 'U_HEAVY_INTERCESSOR_SQUAD_A');
  W.place('U_LIEUTENANT_A', 30, 50);
  W.place('U_BOYZ_B', 20, 20);
  const o = W.offer(1, 'phase_start', { phase: 'command' }, 'strategic_acumen');
  assert.ok(offerUnits(o).includes('U_HEAVY_INTERCESSOR_SQUAD_A'), 'Strategic Acumen offered at the start of your Command phase');
  assert.ok(Boolean((o.targets ?? [{}])[0].require_variant), 'Strategic Acumen: a doctrine variant is required');
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'command' }, 'demi_company_commander')), 'Demi-company Commander: not offered before a Captain used Strategic Acumen');
  W.phase(P_MOV);
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'movement' }, 'strategic_acumen')), 'Strategic Acumen: not outside your Command phase');
  W.phase(P_CMD);
  const r = W.use(1, 'strategic_acumen', 'U_HEAVY_INTERCESSOR_SQUAD_A', 'phase_start', { phase: 'command' }, '', 'tactical');
  assert.ok(r.success, 'Strategic Acumen used');
  assert.ok(SWC.doctrineActive(W.s, W.u('U_HEAVY_INTERCESSOR_SQUAD_A'), 'tactical') && SWC.doctrineActive(W.s, W.u('U_CAPTAIN_IN_GRAVIS_ARMOUR_A'), 'tactical'), 'Strategic Acumen: tactical doctrine active for the whole Attached unit');
  assert.ok(!SWC.doctrineActive(W.s, W.u('U_LIEUTENANT_A'), 'tactical'), 'Strategic Acumen: not the army doctrine (other units unchanged)');
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'command' }, 'strategic_acumen')), 'Strategic Acumen: once per phase (not offered again)');
  assert.equal(String(r.followup?.type ?? ''), 'ork11e_reoffer', 'Strategic Acumen: re-offer follow-up (Demi-company Commander waits)');
  const d = W.offer(1, 'phase_start', { phase: 'command' }, 'demi_company_commander');
  assert.ok(offerUnits(d).includes('U_LIEUTENANT_A'), "Demi-company Commander offered after the Captain's Strategic Acumen");
  const r2 = W.use(1, 'demi_company_commander', 'U_LIEUTENANT_A', 'phase_start', { phase: 'command' });
  assert.ok(r2.success && SWC.doctrineActive(W.s, W.u('U_LIEUTENANT_A'), 'tactical'), "Demi-company Commander: the Captain's doctrine is active for the Lieutenant");
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'command' }, 'demi_company_commander')), 'Demi-company Commander: once per turn');
  W.phase(P_CMD, 2);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.ok(SWC.doctrineActive(W.s, W.u('U_LIEUTENANT_A'), 'tactical'), "expiry: still active in the opponent's turn");
  W.s.meta.battle_round = 3;
  W.phase(P_CMD, 1);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.ok(!SWC.doctrineActive(W.s, W.u('U_LIEUTENANT_A'), 'tactical') && !SWC.doctrineActive(W.s, W.u('U_HEAVY_INTERCESSOR_SQUAD_A'), 'tactical'), 'expiry: gone at the start of your next Command phase');
});

// 7. Spiritual Leader
test('7. Spiritual Leader', () => {
  W.fresh(P_MOV, 2);
  W.place('U_CHAPLAIN_A', 10, 50);
  W.place('U_INTERCESSOR_SQUAD_A', 10, 46);
  W.place('U_SCOUT_SQUAD_A', 30, 30);
  W.place('U_BOYZ_B', 20, 15);
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'movement' }, 'spiritual_leader')), 'Spiritual Leader: no battle-shocked unit -> not offered');
  W.flags('U_INTERCESSOR_SQUAD_A').battle_shocked = true;
  W.flags('U_SCOUT_SQUAD_A').battle_shocked = true;
  const o = W.offer(1, 'phase_start', { phase: 'movement' }, 'spiritual_leader');
  assert.ok(!isEmpty(o), "Spiritual Leader: offered at the start of any phase (the opponent's Movement phase)");
  const sec = secondaryIds(o, 'U_CHAPLAIN_A');
  assert.ok(sec.includes('U_INTERCESSOR_SQUAD_A') && !sec.includes('U_SCOUT_SQUAD_A'), `Spiritual Leader: only battle-shocked units within 6" ${JSON.stringify(sec)}`);
  const r = W.use(1, 'spiritual_leader', 'U_CHAPLAIN_A', 'phase_start', { phase: 'movement' }, 'U_INTERCESSOR_SQUAD_A');
  assert.ok(r.success && !W.flags('U_INTERCESSOR_SQUAD_A').battle_shocked, 'Spiritual Leader: the unit is no longer battle-shocked');
  W.flags('U_INTERCESSOR_SQUAD_A').battle_shocked = true;
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'movement' }, 'spiritual_leader')), 'Spiritual Leader: once per battle round');
  W.s.meta.battle_round = 3;
  assert.ok(!isEmpty(W.offer(1, 'phase_start', { phase: 'movement' }, 'spiritual_leader')), 'Spiritual Leader: offered again next battle round');
});

// 8. Rampart, Force Dome, Prescience
test('8. Rampart / Force Dome / Prescience', () => {
  W.fresh(P_SHOOT, 2);
  W.place('U_DARNATH_LYSANDER_A', 10, 50);
  W.place('U_TERMINATOR_SQUAD_A', 10, 47);
  W.attach('U_DARNATH_LYSANDER_A', 'U_TERMINATOR_SQUAD_A');
  W.place('U_BOYZ_B', 20, 15);
  const o = W.offer(1, 'phase_start', { phase: 'shooting' }, 'rampart');
  assert.ok(offerUnits(o).includes('U_TERMINATOR_SQUAD_A'), "Rampart: offered at the start of any phase (opponent's Shooting phase)");
  const r = W.use(1, 'rampart', 'U_TERMINATOR_SQUAD_A', 'phase_start', { phase: 'shooting' });
  assert.ok(r.success && Number(W.u('U_DARNATH_LYSANDER_A').models[0].invuln ?? 0) === 2, "Rampart: Lysander's model has a 2+ invulnerable save");
  const tm = W.u('U_TERMINATOR_SQUAD_A');
  assert.notEqual(Number(tm.models[0].invuln ?? tm.meta.stats.invuln ?? 0), 2, "Rampart: 'this model' — the Terminators keep their 4+");
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'rampart')), 'Rampart: once per battle, per army');
  W.phaseTransition(P_SHOOT, P_CHG);
  assert.ok(Number(W.u('U_DARNATH_LYSANDER_A').models[0].invuln ?? 0) !== 2 && !Object.hasOwn(W.flags('U_DARNATH_LYSANDER_A'), B.F_INSV), 'Rampart: expires at the end of the phase (model invuln restored)');
  // Force Dome (Librarian leading Intercessors).
  W.fresh(P_MOV);
  W.place('U_INTERCESSOR_SQUAD_A', 10, 46);
  W.place('U_LIBRARIAN_A', 10, 50);
  W.attach('U_LIBRARIAN_A', 'U_INTERCESSOR_SQUAD_A');
  W.place('U_BOYZ_B', 20, 25);
  assert.ok(offerUnits(W.offer(1, 'phase_start', { phase: 'movement' }, 'force_dome')).includes('U_INTERCESSOR_SQUAD_A'), 'Force Dome offered at the start of your Movement phase');
  const fr = W.use(1, 'force_dome', 'U_INTERCESSOR_SQUAD_A', 'phase_start', { phase: 'movement' });
  let all4 = true;
  for (const gid of ['U_INTERCESSOR_SQUAD_A', 'U_LIBRARIAN_A']) for (const m of W.u(gid).models) if (Number(m.invuln ?? 0) !== 4) all4 = false;
  assert.ok(fr.success && all4, 'Force Dome: every model of the Attached unit has a 4+ invulnerable save');
  const im = W.u('U_INTERCESSOR_SQUAD_A').models[0];
  assert.equal(getModelEffectiveInvuln(im, W.u('U_INTERCESSOR_SQUAD_A'), Number(im.invuln ?? 0)), 4, 'Force Dome: the save step reads it');
  assert.ok(!B.librariusCanUse(W.env, 'U_LIBRARIAN_A', 'veil_of_time').ok, "Force Dome: psychic level 1 of the Librarian's 1 spent");
  W.phase(P_CMD, 2);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.equal(Number(W.u('U_INTERCESSOR_SQUAD_A').models[0].invuln ?? 0), 4, "Force Dome: still up in the opponent's turn");
  W.s.meta.battle_round = 3;
  W.phase(P_CMD, 1);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.equal(Number(W.u('U_INTERCESSOR_SQUAD_A').models[0].invuln ?? 0), 0, 'Force Dome: expires at the start of your next turn');
  // Prescience (+1 Sv).
  W.fresh(P_MOV);
  W.place('U_INTERCESSOR_SQUAD_A', 10, 46);
  W.place('U_CHIEF_LIBRARIAN_TIGURIUS_A', 10, 50);
  W.attach('U_CHIEF_LIBRARIAN_TIGURIUS_A', 'U_INTERCESSOR_SQUAD_A');
  W.place('U_BOYZ_B', 20, 25);
  const sv0 = Number(W.u('U_INTERCESSOR_SQUAD_A').meta.stats.save);
  W.use(1, 'prescience', 'U_INTERCESSOR_SQUAD_A', 'phase_start', { phase: 'movement' });
  assert.ok(Number(W.u('U_INTERCESSOR_SQUAD_A').meta.stats.save) === sv0 - 1 && Number(W.u('U_CHIEF_LIBRARIAN_TIGURIUS_A').meta.stats.save) === Number(SM_ARMY.units.U_CHIEF_LIBRARIAN_TIGURIUS_A.meta.stats.save) - 1, `Prescience: +1 Sv for the whole Attached unit (${sv0}+ -> ${sv0 - 1}+)`);
  W.s.meta.battle_round = 3;
  W.phase(P_CMD, 1);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.equal(Number(W.u('U_INTERCESSOR_SQUAD_A').meta.stats.save), sv0, 'Prescience: expires at the start of your next turn (Sv restored)');
});

// 9. Telepathic Assault, Haywire Mine
test('9. Telepathic Assault / Haywire Mine', () => {
  W.fresh(P_SHOOT);
  W.place('U_CHIEF_LIBRARIAN_TIGURIUS_A', 10, 50);
  W.place('U_BOYZ_B', 10, 32);
  W.place('U_GRETCHIN_C', 36, 5);
  const o = W.offer(1, 'phase_start', { phase: 'shooting' }, 'telepathic_assault');
  const sec = secondaryIds(o, 'U_CHIEF_LIBRARIAN_TIGURIUS_A');
  assert.ok(sec.includes('U_BOYZ_B') && !sec.includes('U_GRETCHIN_C'), `Telepathic Assault: enemies within 24" only ${JSON.stringify(sec)}`);
  const w0 = W.wounds('U_BOYZ_B');
  const r = W.use(1, 'telepathic_assault', 'U_CHIEF_LIBRARIAN_TIGURIUS_A', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  const lostT = w0 - W.wounds('U_BOYZ_B');
  assert.ok(r.success && lostT >= 2 && lostT <= 6, `Telepathic Assault: 2D3 mortal wounds (2-6) on the Boyz: ${w0} -> ${W.wounds('U_BOYZ_B')}`);
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'telepathic_assault')), 'Telepathic Assault: once per phase');
  // Haywire Mine (Incursors).
  W.place('U_INCURSOR_SQUAD_A', 30, 40);
  W.place('U_DEFF_DREAD_A', 30, 35);
  const h = W.offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_INCURSOR_SQUAD_A' }, 'haywire_mine');
  assert.ok(offerUnits(h).includes('U_INCURSOR_SQUAD_A'), 'Haywire Mine: offered when the Incursors are selected to shoot');
  assert.ok(isEmpty(W.offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_BOYZ_B' }, 'haywire_mine')), 'Haywire Mine: not when another unit is selected');
  const hs = secondaryIds(h, 'U_INCURSOR_SQUAD_A');
  assert.ok(hs.length >= 1 && hs[0] === 'U_DEFF_DREAD_A' && !hs.includes('U_BOYZ_B'), `Haywire Mine: only enemies within 6" (the VEHICLE listed first) ${JSON.stringify(hs)}`);
  const dw0 = W.wounds('U_DEFF_DREAD_A');
  W.seed(seedWhere((d) => d >= 2));
  W.use(1, 'haywire_mine', 'U_INCURSOR_SQUAD_A', 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_INCURSOR_SQUAD_A' }, 'U_DEFF_DREAD_A');
  const lost = dw0 - W.wounds('U_DEFF_DREAD_A');
  assert.ok(lost >= 2 && lost <= 6, `Haywire Mine: 2+ vs a VEHICLE -> 2D3 mortal wounds (2-6): ${lost}`);
  assert.ok(isOncePerBattleUsed(W.s, 'U_INCURSOR_SQUAD_A', 'Haywire Mine') && isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'haywire_mine')), 'Haywire Mine: once per battle (ledger)');
});

// 10. Divinator-class Auspexes
test('10. Divinator-class Auspexes', () => {
  W.fresh(P_SHOOT);
  W.place('U_INCURSOR_SQUAD_A', 10, 45);
  W.place('U_INTERCESSOR_SQUAD_A', 30, 45);
  W.place('U_BOYZ_B', 10, 32);
  W.place('U_GRETCHIN_C', 40, 5);
  const ctx = { phase: 'shooting', unit_id: 'U_INTERCESSOR_SQUAD_A' };
  const o = W.offer(1, 'unit_selected_to_shoot', ctx, 'divinator_class_auspexes');
  assert.ok(offerUnits(o).includes('U_INTERCESSOR_SQUAD_A'), 'Divinator: offered when ANY friendly ADEPTUS ASTARTES unit is selected to shoot');
  const sec = secondaryIds(o, 'U_INTERCESSOR_SQUAD_A');
  assert.ok(sec.includes('U_BOYZ_B') && !sec.includes('U_GRETCHIN_C'), `Divinator: visible enemies within 18" of the Incursors ${JSON.stringify(sec)}`);
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'divinator_class_auspexes')), 'Divinator: not at phase start');
  assert.equal(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).hit_reroll, '', 'Divinator: before — no re-roll vs the Boyz');
  const r = W.use(1, 'divinator_class_auspexes', 'U_INTERCESSOR_SQUAD_A', 'unit_selected_to_shoot', ctx, 'U_BOYZ_B');
  assert.ok(r.success && Object.hasOwn(W.flags('U_BOYZ_B'), B.F_SCANNED), 'Divinator: the Boyz are scanned');
  assert.equal(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).hit_reroll, 'ones', 'Divinator: ranged attacks vs the scanned unit re-roll hit rolls of 1');
  assert.equal(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', true).hit_reroll, '', 'Divinator: not melee');
  assert.ok(isEmpty(W.offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_INCURSOR_SQUAD_A' }, 'divinator_class_auspexes')), 'Divinator: once per phase');
  W.phaseTransition(P_SHOOT, P_CHG);
  assert.ok(!Object.hasOwn(W.flags('U_BOYZ_B'), B.F_SCANNED), 'Divinator: scanned ends with the phase');
});

// 11. Special-issue Optics and Ammunition, Signum Array
test('11. Special-issue Optics / Signum Array', () => {
  W.fresh(P_SHOOT);
  W.place('U_ELIMINATOR_SQUAD_A', 10, 45);
  W.place('U_BOYZ_B', 10, 30);
  const ctx = { phase: 'shooting', unit_id: 'U_ELIMINATOR_SQUAD_A' };
  const o = W.offer(1, 'unit_selected_to_shoot', ctx, 'special_issue_optics');
  const vids: string[] = [];
  for (const t of o.targets ?? []) for (const v of t.variants ?? []) vids.push(String(v.id ?? ''));
  assert.deepEqual(vids, ['cover', 'detection'], 'Optics: offered when the Eliminators are selected to shoot, two options');
  assert.equal((o.targets ?? []).filter((t: Obj) => Object.hasOwn(t, 'secondary')).length, 1, 'Optics: only the detection option asks for an enemy unit');
  assert.ok(!W.mods('U_ELIMINATOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, 'Optics: before — no [IGNORES COVER] on the bolt pistols');
  const r = W.use(1, 'special_issue_optics', 'U_ELIMINATOR_SQUAD_A', 'unit_selected_to_shoot', ctx, '', 'cover');
  assert.ok(r.success && Boolean(W.mods('U_ELIMINATOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover), 'Optics [IGNORES COVER]: ranged attacks ignore cover');
  W.apply(B.onUnitHasShot(W.env, 'U_ELIMINATOR_SQUAD_A'));
  assert.ok(!W.mods('U_ELIMINATOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, 'Optics: ends when this unit has shot');
  W.fresh(P_SHOOT);
  W.place('U_ELIMINATOR_SQUAD_A', 10, 45);
  W.place('U_BOYZ_B', 10, 30);
  const r2 = W.use(1, 'special_issue_optics', 'U_ELIMINATOR_SQUAD_A', 'unit_selected_to_shoot', ctx, 'U_BOYZ_B', 'detection');
  assert.ok(r2.success && B.detectionRangeBonus(W.env, W.u('U_BOYZ_B')) === 6.0, 'Optics detection: the Boyz have +6" detection range');
  W.apply(B.onUnitHasShot(W.env, 'U_INTERCESSOR_SQUAD_A'));
  assert.equal(B.detectionRangeBonus(W.env, W.u('U_BOYZ_B')), 6.0, 'Optics detection: another unit shooting does not end it');
  W.apply(B.onUnitHasShot(W.env, 'U_ELIMINATOR_SQUAD_A'));
  assert.equal(B.detectionRangeBonus(W.env, W.u('U_BOYZ_B')), 0.0, 'Optics detection: ends when the Eliminators have shot');
  // Signum Array.
  W.fresh(P_SHOOT);
  W.place('U_TOR_GARADON_A', 10, 45);
  W.place('U_INTERCESSOR_SQUAD_A', 30, 45);
  W.place('U_BOYZ_B', 10, 30);
  assert.ok(offerUnits(W.offer(1, 'phase_start', { phase: 'shooting' }, 'signum_array')).includes('U_TOR_GARADON_A'), 'Signum Array offered at the start of your Shooting phase');
  W.use(1, 'signum_array', 'U_TOR_GARADON_A', 'phase_start', { phase: 'shooting' }, 'U_BOYZ_B');
  assert.ok(Boolean(W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover), 'Signum Array: any friendly ranged attack vs the Boyz ignores their cover');
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'shooting' }, 'signum_array')), 'Signum Array: once per phase');
  W.phaseTransition(P_SHOOT, P_CHG);
  assert.ok(!W.mods('U_INTERCESSOR_SQUAD_A', 'U_BOYZ_B', false).ignores_cover, 'Signum Array: ends with the phase');
});

// 12. Shattered Defences, Suppression Fire
test('12. Shattered Defences / Suppression Fire', () => {
  W.fresh(P_SHOOT);
  W.place('U_STORM_SPEEDER_THUNDERSTRIKE_A', 10, 45);
  W.place('U_INTERCESSOR_SQUAD_A', 30, 45);
  W.place('U_DEFF_DREAD_A', 10, 30);
  W.place('U_BOYZ_B', 30, 30);
  const ctx = { phase: 'shooting', unit_id: 'U_STORM_SPEEDER_THUNDERSTRIKE_A', hit_unit_ids: ['U_DEFF_DREAD_A', 'U_BOYZ_B'] };
  const o = W.offer(1, 'unit_has_shot', ctx, 'shattered_defences');
  assert.deepEqual(secondaryIds(o, 'U_STORM_SPEEDER_THUNDERSTRIKE_A'), ['U_DEFF_DREAD_A'], 'Shattered Defences: only MONSTER/VEHICLE units hit');
  assert.ok(isEmpty(W.offer(1, 'unit_has_shot', { phase: 'shooting', unit_id: 'U_STORM_SPEEDER_THUNDERSTRIKE_A', hit_unit_ids: ['U_BOYZ_B'] }, 'shattered_defences')), 'Shattered Defences: no M/V hit -> not offered');
  W.use(1, 'shattered_defences', 'U_STORM_SPEEDER_THUNDERSTRIKE_A', 'unit_has_shot', ctx, 'U_DEFF_DREAD_A');
  assert.ok(Number(W.mods('U_INTERCESSOR_SQUAD_A', 'U_DEFF_DREAD_A', false).ap) >= 1, 'Shattered Defences: friendly ADEPTUS ASTARTES ranged attacks vs the Dread +1 AP');
  assert.equal(Number(W.mods('U_INTERCESSOR_SQUAD_A', 'U_DEFF_DREAD_A', true).ap), 0, 'Shattered Defences: not melee');
  W.phaseTransition(P_SHOOT, P_CHG);
  assert.equal(Number(W.mods('U_INTERCESSOR_SQUAD_A', 'U_DEFF_DREAD_A', false).ap), 0, 'Shattered Defences: ends with the phase');
  // Suppression Fire (Astraeus).
  W.fresh(P_SHOOT);
  W.place('U_ASTRAEUS_A', 10, 45);
  W.place('U_BOYZ_B', 10, 25);
  W.place('U_NOBZ_A', 30, 25);
  const sctx = { phase: 'shooting', unit_id: 'U_ASTRAEUS_A', hit_unit_ids: ['U_BOYZ_B', 'U_NOBZ_A'], hit_by_weapon: { twin_macro_accelerator_cannon_ranged: ['U_NOBZ_A'], storm_bolter_ranged: ['U_BOYZ_B'] } };
  const so = W.offer(1, 'unit_has_shot', sctx, 'suppression_fire');
  assert.deepEqual(secondaryIds(so, 'U_ASTRAEUS_A'), ['U_NOBZ_A'], 'Suppression Fire: only units hit by the Twin Macro-accelerator Cannon');
  W.use(1, 'suppression_fire', 'U_ASTRAEUS_A', 'unit_has_shot', sctx, 'U_NOBZ_A');
  assert.ok(W.mods('U_NOBZ_A', 'U_ASTRAEUS_A', true).hit_minus, "Suppression Fire: the Nobz' attacks have -1 to hit");
  W.phase(P_CMD, 2);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.ok(W.mods('U_NOBZ_A', 'U_ASTRAEUS_A', true).hit_minus, "Suppression Fire: still suppressed in the opponent's turn");
  W.s.meta.battle_round = 3;
  W.phase(P_CMD, 1);
  W.phaseTransition(P_FIGHT, P_CMD);
  assert.ok(!W.mods('U_NOBZ_A', 'U_ASTRAEUS_A', true).hit_minus, 'Suppression Fire: ends at the start of your next turn');
});

// 13. Tactical Fluidity
test('13. Tactical Fluidity', () => {
  W.fresh(P_SHOOT);
  W.place('U_CAPTAIN_IN_PHOBOS_ARMOUR_A', 10, 45);
  W.place('U_BOYZ_B', 10, 30);
  const ctx = { phase: 'shooting', unit_id: 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A', hit_unit_ids: ['U_BOYZ_B'] };
  assert.ok(offerUnits(W.offer(1, 'unit_has_shot', ctx, 'tactical_fluidity')).includes('U_CAPTAIN_IN_PHOBOS_ARMOUR_A'), 'Tactical Fluidity: offered when the unengaged Captain has shot');
  const r = W.use(1, 'tactical_fluidity', 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A', 'unit_has_shot', ctx);
  const fu = r.followup ?? {};
  assert.ok(fu.type === 'reactive_normal_move' && Number(fu.max_inches) >= 1 && Number(fu.max_inches) <= 6, `Tactical Fluidity: a reactive normal move of up to D6" ${JSON.stringify(fu)}`);
  assert.ok(isEmpty(W.offer(1, 'unit_has_shot', ctx, 'tactical_fluidity')), 'Tactical Fluidity: once per battle round');
  W.fresh(P_FIGHT, 2);
  W.place('U_CAPTAIN_IN_PHOBOS_ARMOUR_A', 20, 30.0);
  W.place('U_BOYZ_B', 18, 28.8);
  assert.ok(SWC.isEngaged(W.s, 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A'), 'precondition: the Captain is engaged');
  assert.ok(offerUnits(W.offer(1, 'fight_phase_end', { phase: 'fight' }, 'tactical_fluidity')).includes('U_CAPTAIN_IN_PHOBOS_ARMOUR_A'), "Tactical Fluidity: offered at the end of the opponent's Fight phase while engaged");
  W.phase(P_FIGHT, 1);
  assert.ok(isEmpty(W.offer(1, 'fight_phase_end', { phase: 'fight' }, 'tactical_fluidity')), 'Tactical Fluidity: not at the end of your own Fight phase');
  W.phase(P_FIGHT, 2);
  const y0 = Number(W.u('U_CAPTAIN_IN_PHOBOS_ARMOUR_A').models[0].position.y);
  const fr = W.use(1, 'tactical_fluidity', 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A', 'fight_phase_end', { phase: 'fight' });
  const moved = Math.abs(Number(W.u('U_CAPTAIN_IN_PHOBOS_ARMOUR_A').models[0].position.y) - y0) / PX;
  assert.ok(fr.success && !SWC.isEngaged(W.s, 'U_CAPTAIN_IN_PHOBOS_ARMOUR_A') && moved > 0.0 && moved <= 6.01, `Tactical Fluidity: fall-back move (<= 6") ends unengaged: moved ${moved.toFixed(2)}"`);
});

// 14. Veil of Time
test('14. Veil of Time', () => {
  W.fresh(P_MOV);
  W.place('U_INTERCESSOR_SQUAD_A', 10, 46);
  W.place('U_LIBRARIAN_A', 10, 50);
  W.attach('U_LIBRARIAN_A', 'U_INTERCESSOR_SQUAD_A');
  W.place('U_BOYZ_B', 20, 15);
  const ctx = { phase: 'movement', unit_id: 'U_INTERCESSOR_SQUAD_A', move_type: 'advance' };
  assert.ok(isEmpty(W.offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_INTERCESSOR_SQUAD_A', move_type: 'normal' }, 'veil_of_time')), 'Veil of Time: not for a normal move');
  assert.ok(offerUnits(W.offer(1, 'unit_selected_to_move', ctx, 'veil_of_time')).includes('U_INTERCESSOR_SQUAD_A'), "Veil of Time: offered when the Librarian's unit is selected to advance");
  W.use(1, 'veil_of_time', 'U_INTERCESSOR_SQUAD_A', 'unit_selected_to_move', ctx);
  assert.ok(B.veilOfTimeActive(W.env, 'U_INTERCESSOR_SQUAD_A'), 'Veil of Time: the advance roll this phase is a 6');
  W.phaseTransition(P_MOV, P_SHOOT);
  assert.ok(!B.veilOfTimeActive(W.env, 'U_INTERCESSOR_SQUAD_A'), 'Veil of Time: gone after the phase');
});

// 15. Raise the Banner
test('15. Raise the Banner', () => {
  W.fresh(P_MOV);
  W.placeOnObj('U_BLADEGUARD_ANCIENT_A', 0);
  W.place('U_BOYZ_B', 20, 10);
  W.checkObjectives();
  assert.equal(SWC.objectiveController(W.s, W.objId(0)), 1, `precondition: P1 controls objective ${W.objId(0)}`);
  assert.equal(SWC.objectiveSecuredBy(W.s, W.objId(0)), 0, 'not secured before the end of the Movement phase');
  W.apply(B.onMovementPhaseEnd(W.env, 1));
  assert.equal(SWC.objectiveSecuredBy(W.s, W.objId(0)), 1, 'Raise the Banner: secured at the end of your Movement phase');
  W.fresh(P_MOV);
  W.placeOnObj('U_BLADEGUARD_ANCIENT_A', 0);
  W.flags('U_BLADEGUARD_ANCIENT_A').battle_shocked = true;
  W.checkObjectives();
  W.apply(B.onMovementPhaseEnd(W.env, 1));
  assert.equal(SWC.objectiveSecuredBy(W.s, W.objId(0)), 0, 'Raise the Banner: a battle-shocked unit does not secure');
});

// 16. Tactical Mainstay / Flexible Asset — the hooks ActionsManager calls
test('16. Tactical Mainstay / Flexible Asset (hooks)', () => {
  W.fresh(P_SHOOT);
  W.place('U_INTERCESSOR_SQUAD_A', 10, 30.0);
  W.place('U_HEAVY_INTERCESSOR_SQUAD_A', 30, 30.0);
  assert.ok(W.ctx.codex.any('action_ignores_engaged_and_shocked', W.env, W.u('U_INTERCESSOR_SQUAD_A')), 'Tactical Mainstay: engaged / battle-shocked does not prevent starting an action');
  assert.ok(!W.ctx.codex.any('action_ignores_engaged_and_shocked', W.env, W.u('U_HEAVY_INTERCESSOR_SQUAD_A')), 'control: Heavy Intercessors have no Tactical Mainstay');
  assert.ok(W.ctx.codex.any('action_keeps_shooting', W.env, W.u('U_INTERCESSOR_SQUAD_A')), 'Tactical Mainstay: starting an action keeps the unit eligible to shoot');
  W.fresh(P_MOV);
  assert.ok(B.moveKeepsActionEligibility(W.env, W.u('U_SCOUT_SQUAD_A')) && !B.moveKeepsActionEligibility(W.env, W.u('U_TERMINATOR_SQUAD_A')), 'Flexible Asset: MovementPhase keeps the action eligibility (hook)');
});

// 17. Assault Ramp / Rapid Disembarkation
test('17. Assault Ramp / Rapid Disembarkation', () => {
  const embark = (unitId: string, transportId: string): void => {
    const u = W.u(unitId);
    u.embarked_in = transportId;
    u.status = 2;
    for (const m of u.models) m.position = null;
    const t = W.u(transportId);
    if (!t.transport_data) t.transport_data = {};
    t.transport_data.embarked_units = [unitId];
  };
  W.fresh(P_MOV);
  W.place('U_LAND_RAIDER_REDEEMER_A', 20, 40);
  embark('U_TERMINATOR_SQUAD_A', 'U_LAND_RAIDER_REDEEMER_A');
  W.place('U_BOYZ_B', 20, 15);
  assert.equal(disembarkSelectMode(W.env, 'U_TERMINATOR_SQUAD_A', {}).mode, 'tactical', 'before the Redeemer moved: tactical disembark');
  W.flags('U_LAND_RAIDER_REDEEMER_A').moved_this_phase = true;
  const sel = disembarkSelectMode(W.env, 'U_TERMINATOR_SQUAD_A', {});
  assert.equal(sel.mode, 'assault', "Assault Ramp: after the Redeemer's normal move -> assault disembark (not rapid)");
  const fx = disembarkAfterMovingEffects('U_TERMINATOR_SQUAD_A', { mode: 'assault' });
  assert.ok(!fx.some((c) => String((c as Obj).path ?? '').endsWith('.cannot_charge')), 'Assault Ramp: the assault disembark does not bar a charge');
  W.flags('U_LAND_RAIDER_REDEEMER_A').advanced = true;
  assert.ok(!disembarkEligible(W.env, 'U_TERMINATOR_SQUAD_A').eligible, 'Assault Ramp: an advance still bars disembarking');
  W.fresh(P_MOV);
  W.place('U_IMPULSOR_A', 20, 40);
  embark('U_INTERCESSOR_SQUAD_A', 'U_IMPULSOR_A');
  W.place('U_BOYZ_B', 20, 15);
  W.flags('U_IMPULSOR_A').moved_this_phase = true;
  W.flags('U_IMPULSOR_A').advanced = true;
  assert.ok(disembarkEligible(W.env, 'U_INTERCESSOR_SQUAD_A').eligible, "Rapid Disembarkation: after the Impulsor's advance the unit can disembark");
  const sm = disembarkSelectMode(W.env, 'U_INTERCESSOR_SQUAD_A', {});
  assert.ok(sm.mode === 'rapid' && disembarkSetupDistanceInches({ mode: 'rapid' }) === 3.0, 'Rapid Disembarkation: shock disembark = 3" set-up, cannot charge (rapid mode)');
  W.phase(P_MOV, 2);
  assert.ok(!disembarkEligible(W.env, 'U_INTERCESSOR_SQUAD_A').eligible, 'Rapid Disembarkation: only in your Movement phase');
});

// 18. Teleport Homer
test('18. Teleport Homer', () => {
  W.fresh(P_CMD, 1, 1);
  const u = W.u('U_TERMINATOR_SQUAD_A');
  u.status = 7;
  u.reserve_type = 'deep_strike';
  W.place('U_BOYZ_B', 20, 5);
  const o = W.offer(1, 'phase_start', { phase: 'command' }, 'teleport_homer');
  assert.ok(offerUnits(o).includes('U_TERMINATOR_SQUAD_A'), 'Teleport Homer: offered at the start of the battle (round 1), Terminators in reserves');
  const spots = secondaryIds(o, 'U_TERMINATOR_SQUAD_A');
  assert.ok(spots.length === W.s.board.objectives.length && spots.length > 0, 'Teleport Homer: the token spots are the objective markers');
  const r = W.use(1, 'teleport_homer', 'U_TERMINATOR_SQUAD_A', 'phase_start', { phase: 'command' }, `obj:${W.objId(0)}`);
  const tok = B.homerToken(W.env, 'U_TERMINATOR_SQUAD_A');
  assert.ok(r.success && !isEmpty(tok) && Math.abs(Number(tok.x) / PX - W.objPos(0).x) < 0.01, `Teleport Homer: the token is set up on objective ${W.objId(0)}`);
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'command' }, 'teleport_homer')), 'Teleport Homer: set up once');
  W.s.meta.battle_round = 2;
  assert.ok(isEmpty(W.offer(1, 'phase_start', { phase: 'command' }, 'teleport_homer')), 'Teleport Homer: not offered after the first battle round');
  // Set-up within 3" of the token uses it (Godot builds Vector2 positions: float32).
  const tp = { x: Math.fround(Number(tok.x)), y: Math.fround(Number(tok.y)) };
  const ring = [[0, 0], [1.7, 0], [-1.7, 0], [0, 1.7], [0, -1.7]];
  const near: Obj[] = [];
  const far: Obj[] = [];
  for (let i = 0; i < u.models.length; i++) {
    const [rx, ry] = ring[i % 5];
    near.push({ x: Math.fround(tp.x + Math.fround(Math.fround(rx) * PX)), y: Math.fround(tp.y + Math.fround(Math.fround(ry) * PX)) });
    far.push({ x: Math.fround(tp.x + Math.fround(Math.fround(rx) * PX)), y: Math.fround(tp.y + Math.fround(Math.fround(ry + 6.0) * PX)) });
  }
  assert.ok(B.homerSetupOk(W.env, 'U_TERMINATOR_SQUAD_A', near), 'Teleport Homer: a set-up wholly within 3" of the token uses it');
  assert.ok(!B.homerSetupOk(W.env, 'U_TERMINATOR_SQUAD_A', far), 'Teleport Homer: a set-up 6" away does not');
  W.s.players['1'].cp = 5;
  const diffs = B.onRapidIngressSetup(W.env, 'U_TERMINATOR_SQUAD_A', near);
  W.apply(diffs);
  assert.ok(Number(W.s.players['1'].cp) === 6 && isEmpty(B.homerToken(W.env, 'U_TERMINATOR_SQUAD_A')) && isOncePerBattleUsed(W.s, 'U_TERMINATOR_SQUAD_A', 'Teleport Homer'), 'Teleport Homer: RAPID INGRESS -1 CP (1 CP refunded) and the token is removed');
  // Enemy within 1" removes it.
  W.fresh(P_MOV, 2, 2);
  W.flags('U_TERMINATOR_SQUAD_A')[B.F_HOMER] = { x: W.objPos(1).x * PX, y: W.objPos(1).y * PX, label: 'x' };
  W.place('U_BOYZ_B', 2, 5);
  W.phaseTransition(P_MOV, P_SHOOT);
  assert.ok(!isEmpty(B.homerToken(W.env, 'U_TERMINATOR_SQUAD_A')), 'Teleport Homer: an enemy far away leaves the token');
  W.place('U_BOYZ_B', W.objPos(1).x - 0.6, W.objPos(1).y);
  W.phaseTransition(P_SHOOT, P_CHG);
  assert.ok(isEmpty(B.homerToken(W.env, 'U_TERMINATOR_SQUAD_A')), 'Teleport Homer: an enemy unit within 1" removes the token');
});

// 19. Rites of Thermal Appeasement
test('19. Rites of Thermal Appeasement', () => {
  W.fresh(P_SHOOT);
  W.place('U_HELLBLASTER_SQUAD_A', 10, 40);
  const hb = W.u('U_HELLBLASTER_SQUAD_A');
  assert.equal(B.hazardRollModifier(W.env, hb, 'Plasma Incinerator – Supercharge'), 1, 'Rites: +1 to hazard rolls for Plasma Incinerator');
  assert.equal(B.hazardRollModifier(W.env, hb, 'Bolt Pistol'), 0, 'Rites: not for other weapons');
  const wid = W.weapon('U_HELLBLASTER_SQUAD_A', 'plasma_incinerator___supercharge');
  assert.notEqual(wid, '');
  let seedF = -1;
  for (let s = 1; s < 600; s++) {
    const rr = new GodotRng(s).rollD6(5);
    if (rr.includes(2) && !rr.includes(1)) {
      seedF = s;
      break;
    }
  }
  const on = resolveHazardousCheck(W.env, 'U_HELLBLASTER_SQUAD_A', wid, 5, W.s, new GodotRng(seedF), { legacy: LOADOUT.legacy }) as unknown as Obj;
  hb.meta.name = 'Hellblaster Squad X';
  const off = resolveHazardousCheck(W.env, 'U_HELLBLASTER_SQUAD_A', wid, 5, W.s, new GodotRng(seedF), { legacy: LOADOUT.legacy }) as unknown as Obj;
  hb.meta.name = 'Hellblaster Squad';
  assert.ok(Number(on.ones_rolled ?? -1) === 0 && Number(off.ones_rolled ?? 0) >= 1, `Rites A/B (seed ${seedF}, a 2 and no 1): on ${on.ones_rolled} off ${off.ones_rolled} (${JSON.stringify(on.rolls)})`);
});

// 20. wargear at army load
test('20. list build', () => {
  const lt = cloneValue(SM_ARMY.units.U_LIEUTENANT_A);
  lt.meta.wargear = ['1x Neo-volkite Pistol', '1x Master-crafted Power Weapon', '1x Storm Shield'];
  B.applyListBuild(null, 'U_LIEUTENANT_A', lt);
  assert.equal(Number(lt.models[0].invuln ?? 0), 4, 'Storm Shield: the Lieutenant has a 4+ invulnerable save');
  const lt0 = cloneValue(SM_ARMY.units.U_LIEUTENANT_A);
  B.applyListBuild(null, 'U_LIEUTENANT_A', lt0);
  assert.equal(Number(lt0.models[0].invuln ?? 0), 0, 'Storm Shield: none without the wargear');
  const imp = cloneValue(SM_ARMY.units.U_IMPULSOR_A);
  imp.meta.wargear = ['1x Shield Dome'];
  B.applyListBuild(null, 'U_IMPULSOR_A', imp);
  assert.equal(Number(imp.models[0].invuln ?? 0), 5, 'Shield Dome: the Impulsor has a 5+ invulnerable save');
  B.applyListBuild(null, 'U_IMPULSOR_A', imp);
  assert.equal(Number(imp.models[0].invuln ?? 0), 5, 'list build is idempotent');
  const imp2 = cloneValue(SM_ARMY.units.U_IMPULSOR_A);
  imp2.meta.wargear = ['1x Orbital Comms Array'];
  // through the hook (ArmyListManager.load_army_list -> SMAbilitiesB.apply_list_build)
  W.ctx.codex.each('apply_list_build', W.env, 'U_IMPULSOR_A', imp2);
  assert.ok((imp2.meta.abilities as Obj[]).some((a) => typeof a === 'object' && a.name === 'Scouts 6"' && a.sm11e_granted_by === 'Orbital Comms Array'), 'Orbital Comms Array: the Impulsor has Scouts 6"');
});

// 21. retired 10e names (11e half)
test('21. retired: Objective Secured on an 11e Space Marine army', () => {
  W.fresh();
  (W.u('U_INTERCESSOR_SQUAD_A').meta.abilities as Obj[]).push({ name: 'Objective Secured' });
  assert.ok(!hasStickyObjectivesAbility(W.s, W.ctx, 'U_INTERCESSOR_SQUAD_A'), 'Objective Secured: no sticky objectives for an 11e Space Marine army');
});

// 22. AI (the scores and the offer list)
test('22. AI scores and get_all_window_offers', () => {
  W.fresh(P_CMD);
  W.place('U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 10, 50);
  W.place('U_BOYZ_B', 10, 35);
  const ctx = { phase: 'command', window_id: 'phase_start' };
  const offers = getAllWindowOffers(W.ctx, W.s, 1, 'phase_start', ctx) as Obj[];
  const sa = offers.find((o) => o.stratagem_id === B.sidOf('strategic_acumen'));
  assert.ok(sa !== undefined, `get_all_window_offers carries the M4b cards: ${JSON.stringify(offers.map((o) => o.name))}`);
  assert.ok(['assault', 'devastator', 'tactical'].includes(String(sa!.targets[0].ai_variant)), 'Strategic Acumen carries an AI doctrine variant');
  for (const slug of ['teleport_homer', 'tactical_fluidity']) assert.equal(B.aiScore(W.env, 1, B.sidOf(slug), 'x', '', {}), 0.0, `AI never spends ${slug} (plan-level)`);
  for (const slug of ['spiritual_leader', 'haywire_mine', 'telepathic_assault', 'shattered_defences', 'suppression_fire', 'divinator_class_auspexes', 'special_issue_optics', 'signum_array']) {
    assert.ok(B.aiScore(W.env, 1, B.sidOf(slug), 'x', '', {}) >= 1.0, `AI uses ${slug} (score >= 1)`);
  }
});

// Hook plumbing: neutral answers for other modules' ids / non-SM armies.
test('hooks: neutral for other ids and armies', () => {
  W.fresh(P_CMD);
  // Scoped to the SM modules: since 3.2 the Ork module (OrkAbilities11e.use) answers ork11e_ab_* ids itself.
  assert.equal(W.ctx.codex.firstOf('use', ['SMAbilitiesA', 'SMAbilitiesB', 'SMAbilitiesC'], W.env, 1, 'ork11e_ab_something', 'U_X', {}), undefined, 'use(): not this module');
  assert.ok(!W.ctx.codex.any('handles_id', W.env, 'cus11e_x'), 'handles_id: not this module');
  assert.deepEqual(B.phaseStartEntries(W.env, P_CMD, [{ player: 1, window_id: 'phase_start' }, { player: 2, window_id: 'phase_start' }]), [], 'phase_start_entries: a player already queued is not queued again');
  W.place('U_CAPTAIN_IN_GRAVIS_ARMOUR_A', 10, 50);
  assert.deepEqual(B.phaseStartEntries(W.env, P_CMD).map((e) => e.player), [1], 'phase_start_entries: P1 (Strategic Acumen)');
  assert.deepEqual(B.windowOffers(W.env, 2, 'phase_start', { phase: 'command', window_id: 'phase_start' }), [], 'window_offers: the Ork player gets none');
});

// Port of 40k/tests/test_ork_enhancements_11e.gd (WP-O5, Codex: Orks 11e
// enhancements) against src/codex/orks/enhancements.ts.
//
// Board: 40k/tests/saves/ork11e_orks_active (P2 Custodian Guard A–C kept as
// targets); P1 = the three codex rosters tests/fixtures/ork11e_ab_roster_{a,b,c}.json
// (loaded with the TS ArmyListManager port, loadArmyList), the detachment set
// per group — the Godot test's _fresh / _place / _attach / _embark helpers.
//
// Substitutions (each assert keeps its Godot condition):
//   * OA.attack_mods(...)        -> E.mergeAttackMods on OrkAbilities11e._empty_mods
//     (the enhancement half; the datasheet-ability half is OrkAbilities11e's).
//   * OA.move_modifier / OA.detection_range_bonus / OA.leadership_penalty /
//     EP.get_effect_invuln (Blitzboss) -> the enhancement terms E.moveModifier /
//     detectionRangeBonus / leadershipPenalty / mergeDefenceMods.
//   * EP.has_effect_fall_back_and_{shoot,charge} -> E.fallBackAllowsShoot / Charge
//     (the only codex grants these units carry).
//   * OA.window_offers / SM.use_stratagem for enhancement ids -> E.windowOffers / E.use
//     (OrkAbilities11e.use routes "ork11e_ab_enh_*" there), diffs applied as Godot's _apply.
//   * OA.on_phase_transition -> orkAbilities.onPhaseTransitionInPlace (which calls
//     E.enhancementsOnPhaseTransition); the Surly revival passes the engine context
//     to E.enhancementsOnPhaseTransition directly (it rolls make_rng()).
//   * GS.unit_has_deep_strike / unit_has_infiltrators / unit_has_scout,
//     RE.has_stealth_ability / has_lone_operative, RE.ork11e_det_range_bonus,
//     DET.charge_reroll_source, FAM.get_redeploy_enhancement -> the E.* grant read.
// Skipped (not this module, or need unported phases / UI / AI):
//   1. ArmyListManager.validate_army_construction_11e / _points integration and
//      EnhancementRules11e.bearer_problem (src/data/army, session G's port).
//   4/8/12/14. A/B attack resolution through RE.resolve_melee_attacks / resolve_shoot
//      (attack pipeline; the mods they read are asserted here).
//   9. FallBackMove.select_mode / before_moving A/B (rules/movetypes, needs a MoveEnv);
//      forces_desperate_escape / desperate_escape_hazard_modifier asserted directly.
//   10/12. CharacterAttachmentManager.can_attach, GS.get_eligible_bodyguards_for_character,
//      FAM.get_razgit_* (managers); leader_extras / redeploy_enhancement asserted directly.
//   11. Boss Boomer's O6 window offer (OrkAbilities11e.window_offers), FAM.targetin_gizmos_sustained.
//   13. TerrainManager.detection_range_inches.
//   15. CommandPhase._get_effective_leadership.
//   16. FAM.has_method (Godot reflection).
//   18. OrkArmyRules11e.psyker_level (army rules), Warpath via SM.use_stratagem.
//   19. SM.get_all_window_offers + AIDecisionMaker.decide_window_stratagem (Phase 4 AI);
//      E.aiScore asserted directly.
//   20. pre-codex removal checks (Godot reflection over UnitAbilityManager / FAM / sources).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import type { EngineContext } from '../src/engine/context.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { ork11eAbMods } from '../src/attack/faction.ts';
import { modelDistancePxState } from '../src/rules/state-geometry.ts';
import * as E from '../src/codex/orks/enhancements.ts';
import { GODOT_FAITHFUL, godotDefectsWithout } from '../src/engine/defects.ts';
import type { GodotDefectId } from '../src/engine/defects.ts';
import { F_RILED, group, has as abHas, onPhaseTransitionInPlace } from '../src/codex/orks/abilities.ts';

type Dict = { [k: string]: any };

const PX = 40.0;
const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;
const KEEP_P2 = ['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B', 'U_CUSTODIAN_GUARD_C'];

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
/** Godot's codex_records reads the raw data/40kdc files (the generated army tables drop cost / page-only fields). */
const rawTables = {
  enhancements: JSON.parse(readFileSync(join(REPO_ROOT, '40k/data/40kdc/enhancements.json'), 'utf8')),
  detachments: JSON.parse(readFileSync(join(REPO_ROOT, '40k/data/40kdc/detachments.json'), 'utf8')),
} as ArmyDataTables;
const fixtureJson = (name: string): string => readFileSync(join(REPO_ROOT, `40k/tests/fixtures/${name}.json`), 'utf8');
const ROSTERS = ['ork11e_ab_roster_a', 'ork11e_ab_roster_b', 'ork11e_ab_roster_c'].map((r) => loadArmyList(fixtureJson(r), 1, { tables }, r));
const SAVE = (() => {
  const r = loadSave(readFileSync(join(REPO_ROOT, '40k/tests/saves/ork11e_orks_active.w40ksave')), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture load failed');
  return JSON.parse(JSON.stringify(r.state)) as Dict;
})();

let S: Dict = {};
let ctx: EngineContext = createContext({ registry: new PhaseRegistry([]) });
const env = () => ({ ctx, state: S });

function fresh(det: string, phase = P_SHOOT, active = 1, battleRound = 2): void {
  S = cloneValue(SAVE);
  ctx = createContext({ registry: new PhaseRegistry([]), data: { armyTables: tables }, seeds: new SeedSource({ freshSeed: () => 4242 }) });
  setTestSeed(-1);
  for (const uid of Object.keys(S.units)) {
    const u = S.units[uid];
    if (Number(u.owner ?? 0) === 1 || !KEEP_P2.includes(uid)) delete S.units[uid];
  }
  let fac: Dict = {};
  for (const data of ROSTERS) {
    fac = data.faction ?? {};
    for (const k of Object.keys(data.units ?? {})) {
      const u: Dict = cloneValue(data.units[k]);
      u.id = k;
      u.owner = 1;
      u.status = 0;
      u.flags = {};
      delete u.attached_to;
      u.attachment_data = { attached_characters: [] };
      for (const m of u.models ?? []) {
        m.alive = true;
        m.position = null;
        m.current_wounds = Number(m.wounds ?? 1);
      }
      S.units[k] = u;
    }
  }
  S.factions['1'] = cloneValue(fac);
  S.factions['1'].detachment = det;
  KEEP_P2.forEach((id, i) => {
    place(id, 6.0 + i * 12.0, 52.0);
    S.units[id].flags = {};
  });
  S.meta.phase = phase;
  S.meta.active_player = active;
  S.meta.battle_round = battleRound;
  S.players['1'].cp = 6;
  S.players['2'].cp = 6;
  delete S.players['1'].ork11e_ab_uses;
  delete S.players['2'].ork11e_ab_uses;
  delete S.players['1'][E.P_MORGOG];
}

const u = (uid: string): Dict => S.units[uid] ?? {};
const flags = (uid: string): Dict => u(uid).flags ?? {};
const give = (uid: string, enh: string): void => {
  u(uid).meta.enhancements = [enh];
};
function place(uid: string, x: number, y: number): void {
  const un = S.units[uid];
  un.status = 2;
  delete un.embarked_in;
  let cx = x;
  for (const m of un.models ?? []) {
    const rIn = Number(m.base_mm ?? 32) / 25.4;
    m.position = { x: (cx + rIn / 2.0) * PX, y: y * PX };
    cx += rIn + 0.2;
  }
}
function attach(charId: string, bodyguardId: string): void {
  S.units[bodyguardId].attachment_data = { attached_characters: [charId] };
  S.units[charId].attached_to = bodyguardId;
}
function embark(uid: string, transportId: string): void {
  const un = S.units[uid];
  un.status = 2;
  un.embarked_in = transportId;
  for (const m of un.models ?? []) m.position = null;
  const t = S.units[transportId];
  if (!t.transport_data) t.transport_data = {};
  const emb: string[] = t.transport_data.embarked_units ?? [];
  if (!emb.includes(uid)) emb.push(uid);
  t.transport_data.embarked_units = emb;
}
function phase(p: number, active = 1): void {
  S.meta.phase = p;
  S.meta.active_player = active;
}
function setTestSeed(s: number): void {
  ctx.seeds.testModeSeed = s < 0 ? null : BigInt(s);
  ctx.seeds.counter = 0;
}
/** _seed_where: the first test seed whose first make_rng() draws `n` d6 satisfying pred; left set. */
function seedWhere(n: number, pred: (r: number[]) => boolean): number {
  for (let s = 1; s < 800; s++) {
    setTestSeed(s);
    if (pred(ctx.seeds.make().rollD6(n))) {
      setTestSeed(s);
      return s;
    }
  }
  setTestSeed(-1);
  return -1;
}
const emptyMods = (): Dict => ({ hit_plus: false, hit_minus: false, hit_reroll: '', ignore_hit_penalties: false, wound_plus: false, wound_reroll: '', ap: 0, damage: 0, strength: 0, attacks: 0, ws: 0, lethal: false, sustained: 0, ignores_cover: false, target_cover: false, hazardous: false, psychic: false, sources: [] });
function mods(actor: string, target: string, melee: boolean, wname = '', bearers: string[] = []): Dict {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
  return E.mergeAttackMods(S, emptyMods(), u(actor), u(target), prof, melee, S, bearers);
}
/** The attack path's view (src/attack/faction.ts ork11eAbMods over every registered codex module), not E.mergeAttackMods alone. */
function realPathMods(actor: string, target: string, melee: boolean, wname = ''): Dict {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
  const rctx = createContext({ registry: new PhaseRegistry([]), data: { armyTables: tables }, codex: registerCodexModules(new CodexHooks()), seeds: new SeedSource({ freshSeed: () => 4242 }) });
  return ork11eAbMods({ ctx: rctx, state: S } as never, u(actor), u(target), prof, melee, S);
}
function offer(player: number, windowId: string, c: Dict, slug: string): Dict {
  const cc = { ...cloneValue(c), window_id: windowId };
  for (const o of E.windowOffers(env(), player, windowId, cc)) if (o.stratagem_id === E.sidOf(slug)) return o;
  return {};
}
const offerUnits = (o: Dict): string[] => (o.targets ?? []).map((t: Dict) => String(t.unit_id ?? ''));
function secondaryIds(o: Dict, uid: string): string[] {
  for (const t of o.targets ?? []) if (t.unit_id === uid) return (t.secondary?.options ?? []).map((x: Dict) => String(x.id));
  return [];
}
function use(player: number, slug: string, uid: string, windowId: string, c: Dict = {}, secondary = '', variant = ''): Dict {
  const cc: Dict = { ...cloneValue(c), window_id: windowId };
  if (secondary !== '') cc.secondary_id = secondary;
  if (variant !== '') cc.variant_id = variant;
  // OrkAbilities11e.window_offers for the re-offer test: the enhancement half (no datasheet ability offers on these boards).
  const r = E.use(env(), player, E.sidOf(slug), uid, cc, (e, p, w, x) => E.windowOffers(e, p, w, x));
  if (r.success) applyChanges(S, r.diffs);
  return r;
}
const alive = (uid: string): number => (u(uid).models ?? []).filter((m: Dict) => m.alive ?? true).length;
const groupRiled = (uid: string): boolean => group(S, uid).some((g) => Boolean(flags(g).waaagh_active) || Boolean(flags(g).ork11e_riled_up));
const afterShot = (uid: string, hit: string[]): void => {
  applyChanges(S, E.afterUnitShot(env(), uid, hit));
};

// ---------------------------------------------------------------- 0. data

test('0. codex enhancement records (data/40kdc)', () => {
  const recs = E.codexRecords(rawTables);
  let n = 0;
  for (const v of recs.values()) n += v.length;
  assert.ok(recs.size === 15 && n === 38, `15 codex detachments, 38 enhancement records: ${recs.size} / ${n}`);
  const allMissing: string[] = [];
  for (const slug of ['headwoppas_killchoppa', 'da_boss_is_watchin', 'kunnin_but_brutal', 'follow_me_ladz', 'glory_hog', 'it_came_from_da_drops', 'smoky_gubbinz', 'competitive_streak', 'cybork_boosta', 'dreadherder', 'ferocious_show_off', 'ardboyz', 'wimp_kickaz', 'tellyporta_boss', 'kill_kommanda', 'throat_slittas', 'targetin_gizmos', 'boss_boomer', 'kaptins_hat', 'supa_snazz_dakka', 'extra_sneaky', 'minefield_detail', 'supa_glowy_fing', 'targetin_squigs', 'mekwaaagh_mastermind', 'temperamental_shokka', 'enhanced_runt_maw', 'surly_as_a_squiggoth', 'brutal_but_kunnin', 'blitzboss', 'proper_killy', 'morgogs_finkin_cap', 'da_gobshot_thunderbuss', 'flyboss', 'impulsive_recon', 'da_krunch', 'eadbanger', 'warphead']) {
    const rec = E.record(rawTables, DETACHMENT_OF[slug], E.display(slug));
    if (Object.keys(rec).length === 0) allMissing.push(slug);
  }
  assert.deepEqual(allMissing, [], 'every module slug has its record in its detachment');
  const costs: Dict = { "Morgog's Finkin' Cap": [50, 'brute bosses'], "Targetin' Gizmos": [25, 'blitz brigade'], 'Supa-snazz Dakka': [25, 'wreckas'], Dreadherder: [30, 'dread mob'], 'Kill Kommanda': [20, 'taktikal brigade'], 'Mekwaaagh! Mastermind': [30, 'madcap meks'] };
  for (const nm of Object.keys(costs)) assert.equal(Number(E.record(rawTables, costs[nm][1], nm).cost ?? -1), costs[nm][0], `${nm} costs ${costs[nm][0]} pts`);
  assert.ok(Boolean(E.record(rawTables, 'taktikal brigade', 'Throat-slittas').upgrade_tag ?? false) && !Boolean(E.record(rawTables, 'taktikal brigade', 'Kill Kommanda').upgrade_tag ?? true), 'Throat-slittas is an Upgrade, Kill Kommanda is not');
  assert.deepEqual(E.record(rawTables, 'taktikal brigade', 'Kill Kommanda').attachment_bodyguard_ids ?? [], ['kommandos'], 'Kill Kommanda carries the page-only LEADER: KOMMANDOS line');
  assert.deepEqual(E.record(rawTables, 'wurrband', 'Da Krunch').granted_weapon?.keywords ?? [], ['Blast 3', 'Hazardous', 'Lethal Hits', 'Psychic'], 'Da Krunch carries its weapon profile');
  assert.equal(Object.keys(E.record(rawTables, 'taktikal brigade', "Mork's Kunnin'")).length, 0, "pre-codex Mork's Kunnin' is not a Taktikal Brigade enhancement");
  assert.equal(E.slugOfName('Kunnin\u2019 But Brutal'), 'kunnin_but_brutal', 'name folding: curly apostrophe');
  assert.equal(E.slugOfName('Smoky Gubbinz (Upgrade)'), 'smoky_gubbinz', "name folding: '(Upgrade)' suffix dropped");
});

const DETACHMENT_OF: { [slug: string]: string } = {
  headwoppas_killchoppa: 'war horde', da_boss_is_watchin: 'war horde', kunnin_but_brutal: 'war horde', follow_me_ladz: 'war horde',
  glory_hog: 'da big hunt', it_came_from_da_drops: 'da big hunt', smoky_gubbinz: 'kult of speed', competitive_streak: 'kult of speed',
  cybork_boosta: 'dread mob', dreadherder: 'dread mob', ferocious_show_off: 'green tide', ardboyz: 'green tide',
  wimp_kickaz: 'bully boyz', tellyporta_boss: 'bully boyz', kill_kommanda: 'taktikal brigade', throat_slittas: 'taktikal brigade',
  targetin_gizmos: 'blitz brigade', boss_boomer: 'blitz brigade', kaptins_hat: 'wreckas', supa_snazz_dakka: 'wreckas',
  extra_sneaky: 'runt swarm', minefield_detail: 'runt swarm', supa_glowy_fing: 'shoota boyz', targetin_squigs: 'shoota boyz',
  mekwaaagh_mastermind: 'madcap meks', temperamental_shokka: 'madcap meks', enhanced_runt_maw: 'madcap meks',
  surly_as_a_squiggoth: 'brute bosses', brutal_but_kunnin: 'brute bosses', blitzboss: 'brute bosses', proper_killy: 'brute bosses',
  morgogs_finkin_cap: 'brute bosses', da_gobshot_thunderbuss: 'brute bosses', flyboss: 'flyboyz', impulsive_recon: 'flyboyz',
  da_krunch: 'wurrband', eadbanger: 'wurrband', warphead: 'wurrband',
};

// ---------------------------------------------------------------- 1. validation (module part)

function army(det: string, pts: number, us: Dict): Dict {
  const out: Dict = { faction: { name: 'Orks', detachment: det, points: pts }, units: {} };
  for (const k of Object.keys(us)) out.units[k] = { meta: { name: us[k][0], keywords: us[k][1], enhancements: us[k][2] } };
  return out;
}
const warns = (a: Dict): string[] => E.validateArmy(tables, a).warnings;
const anyHas = (ws: string[], s: string): boolean => ws.some((x) => x.includes(s));

test('1. army-construction validation (module)', () => {
  const w = ['Warboss', ['CHARACTER', 'INFANTRY', 'ORKS', 'WARBOSS']];
  const k = ['Kommandos', ['INFANTRY', 'ORKS', 'KOMMANDOS']];
  const s = ['Stormboyz', ['INFANTRY', 'ORKS', 'STORMBOYZ', 'FLY']];
  const b = ['Boyz', ['INFANTRY', 'ORKS', 'BOYZ', 'BATTLELINE']];
  const ok = army('Taktikal Brigade', 2000, { W: [w[0], w[1], ['Kill Kommanda']], K: [k[0], k[1], ['Throat-slittas']], S: [s[0], s[1], ['Throat-slittas']] });
  assert.deepEqual(warns(ok), [], 'legal list — no warnings');
  assert.ok(E.ownsArmyValidation(tables, ok), 'a codex Ork army is owned by this module');
  const bad1 = army('Taktikal Brigade', 2000, { B: [b[0], b[1], ['Kill Kommanda']] });
  assert.ok(anyHas(warns(bad1), 'only CHARACTER') && anyHas(warns(bad1), 'WARBOSS INFANTRY only'), String(warns(bad1)));
  const bad2 = army('Taktikal Brigade', 2000, { B: [b[0], b[1], ['Throat-slittas']] });
  assert.ok(anyHas(warns(bad2), 'KOMMANDOS/STORMBOYZ only'), String(warns(bad2)));
  const four = army('Taktikal Brigade', 2000, { K1: [k[0], k[1], ['Throat-slittas']], K2: [k[0], k[1], ['Throat-slittas']], S1: [s[0], s[1], ['Throat-slittas']], S2: [s[0], s[1], ['Throat-slittas']] });
  assert.ok(anyHas(warns(four), 'up to three'), String(warns(four)));
  const three = army('Taktikal Brigade', 1000, { K1: [k[0], k[1], ['Throat-slittas']], K2: [k[0], k[1], ['Throat-slittas']], S1: [s[0], s[1], ['Throat-slittas']], W: [w[0], w[1], ['Kill Kommanda']] });
  assert.deepEqual(warns(three), [], 'three Upgrade copies count once');
  assert.equal(E.validateArmy(tables, three).choices, 2, 'choices counted = 2');
  const twice = army('Taktikal Brigade', 2000, { W1: [w[0], w[1], ['Kill Kommanda']], W2: [w[0], w[1], ['Kill Kommanda']] });
  assert.ok(anyHas(warns(twice), 'one of each'), String(warns(twice)));
  const cap = army('Brute Bosses', 1000, { W1: [w[0], w[1], ['Proper Killy']], W2: [w[0], w[1], ['Blitzboss']], W3: [w[0], w[1], ["Brutal But Kunnin'"]] });
  assert.ok(anyHas(warns(cap), 'exceed the cap'), String(warns(cap)));
  const epic = army('War Horde', 2000, { G: ['Ghazghkull Thraka', ['CHARACTER', 'EPIC HERO', 'ORKS', 'WARBOSS'], ['Follow Me Ladz']] });
  assert.ok(anyHas(warns(epic), 'EPIC HERO'), String(warns(epic)));
  const stale = army('Taktikal Brigade', 2000, { W: [w[0], w[1], ["Mork's Kunnin'"]] });
  assert.ok(anyHas(warns(stale), 'not one of'), String(warns(stale)));
  const weird = army('Shoota Boyz', 2000, { Wb: ['Weirdboy', ['CHARACTER', 'INFANTRY', 'ORKS', 'PSYKER', 'WEIRDBOY'], ['Supa-glowy Fing']] });
  assert.ok(anyHas(warns(weird), 'excluding WEIRDBOY'), String(warns(weird)));
  const two = army('Brute Bosses', 2000, { W: [w[0], w[1], ['Proper Killy', 'Blitzboss']] });
  assert.ok(anyHas(warns(two), 'different unit'), String(warns(two)));
  const sag = army('Madcap Meks', 2000, { SAG: ['Big Mek with Shokk Attack Gun', ['BIG MEK', 'CHARACTER', 'INFANTRY', 'ORKS'], ['Temperamental Shokka']] });
  assert.deepEqual(warns(sag), [], 'an Upgrade restricted to a CHARACTER datasheet is legal on it');
  const sagKw = ['BIG MEK', 'CHARACTER', 'INFANTRY', 'ORKS'];
  for (const enh of ['Temperamental Shokka', 'Enhanced Runt-maw']) {
    assert.deepEqual(warns(army('Madcap Meks', 2000, { SAG: ['Big Mek with Shokk Attack Gun', sagKw, [enh]] })), [], `${enh} on a Big Mek with SAG: accepted (module)`);
    for (const other of [['Big Mek', sagKw], ['Warboss', ['CHARACTER', 'INFANTRY', 'ORKS', 'WARBOSS']], ['Boyz', ['INFANTRY', 'ORKS', 'BOYZ', 'BATTLELINE']]]) {
      const ws = warns(army('Madcap Meks', 2000, { X: [other[0], other[1], [enh]] }));
      assert.ok(ws.some((x) => x.toUpperCase().includes('BIG MEK WITH SHOKK ATTACK GUN ONLY')), `${enh} on a ${other[0]}: rejected (module): ${ws}`);
    }
  }
  assert.ok(!E.ownsArmyValidation(tables, army('Freebooter Krew', 2000, {})), 'non-codex detachment is not owned');
  assert.ok(!E.ownsArmyValidation(tables, { faction: { name: 'Adeptus Custodes', detachment: 'Shield Host', points: 2000 }, units: {} }), 'a Custodes army is not owned');
});

// ---------------------------------------------------------------- 2. list build

test('2. list-build effects', () => {
  fresh('Green Tide');
  const boyz: Dict = cloneValue(u('U_BOYZ_C'));
  boyz.meta.enhancements = ["'Ardboyz"];
  const sv0 = Number(boyz.meta.stats.save);
  E.applyListBuild(tables, 'U_BOYZ_C', boyz, 'Green Tide');
  assert.equal(Number(boyz.meta.stats.save), 4, `'Ardboyz: Sv ${sv0}+ -> 4+`);
  E.applyListBuild(tables, 'U_BOYZ_C', boyz, 'Green Tide');
  assert.ok(Number(boyz.meta.stats.save) === 4 && JSON.stringify(boyz.meta[E.F_LIST_BUILD]) === '["ardboyz"]', 'idempotent');
  const boyz2: Dict = cloneValue(u('U_BOYZ_D'));
  boyz2.meta.enhancements = ["'Ardboyz"];
  E.applyListBuild(tables, 'U_BOYZ_D', boyz2, 'War Horde');
  assert.equal(Number(boyz2.meta.stats.save), sv0, "'Ardboyz in a War Horde roster: no effect");
  const bos: Dict = cloneValue(u('U_BEASTBOSS_ON_SQUIGOSAUR_A'));
  bos.meta.enhancements = ['It Came from da Drops'];
  const t0 = Number(bos.meta.stats.toughness);
  E.applyListBuild(tables, 'U_BEASTBOSS_ON_SQUIGOSAUR_A', bos, 'Da Big Hunt');
  assert.equal(Number(bos.meta.stats.toughness), t0 + 1, 'It Came from da Drops: +1 T');
  const dj: Dict = cloneValue(u('U_DAKKAJET_A'));
  dj.meta.enhancements = ['Flyboss'];
  E.applyListBuild(tables, 'U_DAKKAJET_A', dj, 'Flyboyz');
  assert.ok(dj.meta.keywords.includes('CHARACTER'), 'Flyboss: CHARACTER');
  const wb: Dict = cloneValue(u('U_WEIRDBOY_A'));
  wb.meta.enhancements = ['Warphead'];
  E.applyListBuild(tables, 'U_WEIRDBOY_A', wb, 'Wurrband');
  const dd = wb.meta.abilities.filter((a: unknown) => (typeof a === 'string' ? a : String((a as Dict).name ?? '')).toLowerCase().startsWith('deadly demise'));
  assert.ok(dd.length === 1 && dd[0].name === 'Deadly Demise D6', JSON.stringify(dd));
  const wk: Dict = cloneValue(u('U_WEIRDBOY_A'));
  wk.meta.enhancements = ['Da Krunch'];
  E.applyListBuild(tables, 'U_WEIRDBOY_A', wk, 'Wurrband');
  const krunch = wk.meta.weapons.filter((x: Dict) => x.name === 'Da Krunch');
  assert.ok(krunch.length === 1 && String(krunch[0].range) === '24' && String(krunch[0].attacks) === '3' && String(krunch[0].ballistic_skill) === '4' && String(krunch[0].strength) === '5' && String(krunch[0].ap) === '-1' && String(krunch[0].damage) === '1', JSON.stringify(krunch));
  const ab = krunch[0].abilities as Dict[];
  assert.ok(ab.some((a) => a.id === 'blast' && Number(a.x ?? 0) === 3) && ab.some((a) => a.id === 'psychic') && ab.some((a) => a.id === 'lethal_hits') && ab.some((a) => a.id === 'hazardous'), JSON.stringify(ab));
  assert.ok(wk.meta.wargear.includes('1x Da Krunch'), 'Da Krunch: wargear line added');
  const we: Dict = cloneValue(u('U_WEIRDBOY_A'));
  we.meta.enhancements = ["'Eadbanger"];
  E.applyListBuild(tables, 'U_WEIRDBOY_A', we, 'Wurrband');
  const eb = we.meta.weapons.filter((x: Dict) => x.name === "'Eadbanger");
  assert.ok(eb.length === 1 && String(eb[0].ap) === '-3' && String(eb[0].damage) === '3' && eb[0].abilities.some((a: Dict) => a.id === 'precision'), JSON.stringify(eb));
  const wgb: Dict = cloneValue(u('U_WARBOSS_A'));
  wgb.meta.enhancements = ['Da Gobshot Thunderbuss'];
  E.applyListBuild(tables, 'U_WARBOSS_A', wgb, 'Brute Bosses');
  const gb = wgb.meta.weapons.filter((x: Dict) => x.name === 'Da Gobshot Thunderbuss');
  assert.ok(gb.length === 1 && String(gb[0].attacks) === '6' && gb[0].abilities.some((a: Dict) => a.id === 'rapid_fire' && Number(a.x ?? 0) === 6) && !gb[0].abilities.some((a: Dict) => String(a.id).startsWith('lethal')), JSON.stringify(gb));
  const armyData = JSON.parse(fixtureJson('ork11e_ab_roster_c'));
  armyData.faction.detachment = 'Brute Bosses';
  armyData.units.U_WARBOSS_A.meta.enhancements = ['Da Gobshot Thunderbuss'];
  const proc = loadArmyList(JSON.stringify(armyData), 1, { tables }, 'c');
  assert.ok(proc.units.U_WARBOSS_A.meta.weapons.some((x: Dict) => x.name === 'Da Gobshot Thunderbuss'), 'the ArmyListManager load path adds the enhancement weapon');
});

// ---------------------------------------------------------------- 3. gating

test('3. detachment / edition gating', () => {
  fresh('War Horde', P_FIGHT);
  place('U_WARBOSS_A', 10, 30);
  give('U_WARBOSS_A', "Brutal But Kunnin'");
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).damage, 0, "Brutal But Kunnin' in War Horde: no codex effect");
  S.factions['1'].detachment = 'Brute Bosses';
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).damage, 1, 'in Brute Bosses: +1 D');
  // (edition 10 gate: the engine is 11e only.)
  assert.ok(E.ownsName(S, u('U_WARBOSS_A'), "Brutal But Kunnin'"), 'UnitAbilityManager skips a name this module owns');
  S.factions['1'].detachment = 'More Dakka!';
  give('U_WARBOSS_A', 'Da Gobshot Thunderbuss');
  assert.ok(!E.ownsName(S, u('U_WARBOSS_A'), 'Da Gobshot Thunderbuss'), 'More Dakka! keeps its own 10e row');
});

// ---------------------------------------------------------------- 4. War Horde

test('4. War Horde', () => {
  fresh('War Horde', P_FIGHT);
  place('U_BOYZ_C', 10, 30);
  place('U_WARBOSS_A', 10, 31.6);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  give('U_WARBOSS_A', "Headwoppa's Killchoppa");
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).ap, 0, "Headwoppa's: no charge — no AP");
  flags('U_BOYZ_C').charged_this_turn = true;
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).ap, 1, "Headwoppa's: charged — +1 AP");
  assert.equal(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).ap, 0, 'bodyguard melee unaffected');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false).ap, 0, 'ranged unaffected');
  give('U_WARBOSS_A', 'Follow Me Ladz');
  assert.equal(E.moveModifier(S, u('U_BOYZ_C')), 2.0, 'Follow Me Ladz: the Boyz +2" M');
  assert.equal(E.moveModifier(S, u('U_WARBOSS_A')), 2.0, 'Follow Me Ladz: the Warboss +2" M');
  u('U_BOYZ_C').attachment_data = { attached_characters: [] };
  delete u('U_WARBOSS_A').attached_to;
  assert.equal(E.moveModifier(S, u('U_BOYZ_C')), 0.0, 'not attached — the Boyz move normally');
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  give('U_WARBOSS_A', "Kunnin' But Brutal");
  assert.ok(E.fallBackAllowsShoot(S, u('U_BOYZ_C')), "Kunnin' But Brutal: fall back and shoot");
  assert.ok(E.fallBackAllowsCharge(S, u('U_BOYZ_C')), "Kunnin' But Brutal: fall back and charge");
  give('U_WARBOSS_A', '');
  assert.ok(!E.fallBackAllowsShoot(S, u('U_BOYZ_C')) && !E.fallBackAllowsCharge(S, u('U_BOYZ_C')), 'without it: neither');
  // Da Boss is Watchin'
  fresh('War Horde', P_MOV);
  place('U_BOYZ_C', 10, 30);
  place('U_WARBOSS_A', 10, 31.6);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  give('U_WARBOSS_A', "Da Boss is Watchin'");
  const o = offer(1, 'movement_phase_start', { phase: 'movement' }, 'da_boss_is_watchin');
  assert.deepEqual(offerUnits(o), ['U_BOYZ_C'], 'offered at the start of your Movement phase (Attached unit)');
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_BOYZ_C', move_type: 'normal' }, 'da_boss_is_watchin')), ['U_BOYZ_C']);
  assert.deepEqual(offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_NOBZ_A', move_type: 'normal' }, 'da_boss_is_watchin'), {});
  assert.ok(Object.keys(offer(1, 'movement_phase_start', { phase: 'movement' }, 'da_boss_is_watchin')).length > 0 && Object.keys(offer(2, 'movement_phase_start', { phase: 'movement' }, 'da_boss_is_watchin')).length === 0, 'not in the opponent\'s Movement phase');
  const r = use(1, 'da_boss_is_watchin', 'U_BOYZ_C', 'movement_phase_start', { phase: 'movement' });
  assert.ok(r.success && Number(S.players['1'].cp) === 6 && r.cp_cost === 0, JSON.stringify(r));
  assert.equal(r.followup?.type, 'ork11e_reoffer', 'movement_phase_start re-offers');
  assert.ok(groupRiled('U_BOYZ_C') && Boolean(flags('U_WARBOSS_A').ork11e_riled_up), 'the Boyz and the Warboss are riled up');
  assert.equal(flags('U_BOYZ_C').effect_invuln, 5, 'riled up: 5+ InSv');
  assert.deepEqual(offer(1, 'movement_phase_start', { phase: 'movement' }, 'da_boss_is_watchin'), {}, 'once per battle, per army');
  phase(P_CMD, 2);
  onPhaseTransitionInPlace(S, P_MOV, P_CMD);
  assert.ok(groupRiled('U_BOYZ_C'), "still riled up in the opponent's turn");
  S.meta.battle_round = 3;
  phase(P_CMD, 1);
  onPhaseTransitionInPlace(S, 11, P_CMD);
  assert.ok(!groupRiled('U_BOYZ_C'), `expires at the start of your next turn: ${JSON.stringify(flags('U_BOYZ_C')[F_RILED])}`);
});

// ---------------------------------------------------------------- 5. Da Big Hunt

test('5. Da Big Hunt', () => {
  fresh('Da Big Hunt', P_MOV);
  place('U_BEAST_SNAGGA_BOYZ_B', 10, 30);
  place('U_BEASTBOSS_A', 10, 31.6);
  attach('U_BEASTBOSS_A', 'U_BEAST_SNAGGA_BOYZ_B');
  assert.ok(!E.fallBackAllowsCharge(S, u('U_BEAST_SNAGGA_BOYZ_B')), 'Glory Hog: without it, no fall-back-and-charge');
  give('U_BEASTBOSS_A', 'Glory Hog');
  assert.ok(E.fallBackAllowsCharge(S, u('U_BEAST_SNAGGA_BOYZ_B')), 'Glory Hog: fall back and charge');
  assert.ok(!E.fallBackAllowsShoot(S, u('U_BEAST_SNAGGA_BOYZ_B')), 'Glory Hog: not fall back and shoot');
  assert.equal(E.scoutsDistance(S, u('U_BEAST_SNAGGA_BOYZ_B')), 0.0, 'Glory Hog: no Scouts');
  fresh('Da Big Hunt', P_SHOOT);
  u('U_BEASTBOSS_ON_SQUIGOSAUR_A').meta.enhancements = ['It Came from da Drops'];
  const t0 = Number(u('U_BEASTBOSS_ON_SQUIGOSAUR_A').meta.stats.toughness);
  E.applyListBuild(tables, 'U_BEASTBOSS_ON_SQUIGOSAUR_A', u('U_BEASTBOSS_ON_SQUIGOSAUR_A'), 'Da Big Hunt');
  assert.equal(Number(u('U_BEASTBOSS_ON_SQUIGOSAUR_A').meta.stats.toughness), t0 + 1);
});

// ---------------------------------------------------------------- 6. Kult of Speed

test('6. Kult of Speed', () => {
  fresh('Kult of Speed', P_SHOOT, 2);
  place('U_BOYZ_C', 10, 20);
  place('U_WARBIKERS_A', 12, 35);
  place('U_CUSTODIAN_GUARD_A', 12, 50);
  const attacker = u('U_CUSTODIAN_GUARD_A').models[0];
  const before = E.smokyGubbinzCover(null, S, u('U_BOYZ_C'), attacker);
  u('U_WARBIKERS_A').meta.enhancements = ['Smoky Gubbinz'];
  const after = E.smokyGubbinzCover(null, S, u('U_BOYZ_C'), attacker);
  assert.ok(!before && after, `Smoky Gubbinz: cover past the Warbikers (before ${before} after ${after})`);
  place('U_WARBIKERS_A', 40, 35);
  assert.ok(!E.smokyGubbinzCover(null, S, u('U_BOYZ_C'), attacker), 'out of the line — no cover');
  place('U_WARBIKERS_A', 12, 35);
  assert.ok(!E.smokyGubbinzCover(null, S, u('U_WARBIKERS_A'), attacker), 'the Warbikers get no cover from their own models');
  S.factions['1'].detachment = 'War Horde';
  assert.ok(!E.smokyGubbinzCover(null, S, u('U_BOYZ_C'), attacker), 'not in a War Horde army');
  fresh('Kult of Speed', P_CHG);
  place('U_DEFFKILLA_WARTRIKE_A', 10, 30);
  assert.equal(E.chargeRerollSource(S, u('U_DEFFKILLA_WARTRIKE_A')), '', 'Competitive Streak: none without it');
  give('U_DEFFKILLA_WARTRIKE_A', 'Competitive Streak');
  assert.equal(E.chargeRerollSource(S, u('U_DEFFKILLA_WARTRIKE_A')), 'Competitive Streak');
});

// ---------------------------------------------------------------- 7. Dread Mob

test('7. Dread Mob', () => {
  fresh('Dread Mob', P_MOV);
  place('U_MEK_A', 10, 30);
  place('U_BOYZ_C', 20, 30);
  attach('U_MEK_A', 'U_BOYZ_C');
  give('U_MEK_A', 'Cybork Boosta');
  assert.equal(E.moveModifier(S, u('U_MEK_A')), 2.0, 'Cybork Boosta: this model +2" M');
  assert.equal(E.moveModifier(S, u('U_BOYZ_C')), 0.0, 'the bodyguard unaffected');
  fresh('Dread Mob', P_SHOOT);
  place('U_BIG_MEK_A', 10, 30);
  place('U_DEFF_DREAD_A', 10, 31.7);
  give('U_BIG_MEK_A', 'Dreadherder');
  assert.ok(E.conditionalLoneOperative(S, u('U_BIG_MEK_A')), 'Dreadherder: Lone Operative within 3" of an ORKS WALKER');
  place('U_DEFF_DREAD_A', 30, 30);
  assert.ok(!E.conditionalLoneOperative(S, u('U_BIG_MEK_A')), 'away from the walker');
  place('U_DEFF_DREAD_A', 10, 31.7);
  const c = { phase: 'shooting', unit_id: 'U_DEFF_DREAD_A' };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_shoot', c, 'dreadherder')), ['U_DEFF_DREAD_A'], 'offered when the walker is selected');
  const ob = offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_BIG_MEK_A' }, 'dreadherder');
  assert.deepEqual(secondaryIds(ob, 'U_BIG_MEK_A'), ['U_DEFF_DREAD_A'], 'offered on the Big Mek with the walker to pick');
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_BOYZ_C' }, 'dreadherder'), {}, 'not for a non-walker');
  assert.equal(mods('U_DEFF_DREAD_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, '', 'before: no re-roll');
  const r = use(1, 'dreadherder', 'U_DEFF_DREAD_A', 'unit_selected_to_shoot', c);
  assert.ok(r.success, JSON.stringify(r));
  assert.equal(mods('U_DEFF_DREAD_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, 'ones', 'the walker re-rolls hit 1s');
  assert.equal(realPathMods('U_DEFF_DREAD_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, 'ones', 'and on the real attack path (attack/faction.ts ork11eAbMods: OrkAbilities11e.attack_mods ends with the enhancement merge)');
  phase(P_FIGHT);
  assert.equal(mods('U_DEFF_DREAD_A', 'U_CUSTODIAN_GUARD_A', true).hit_reroll, 'ones', 'and in the Fight phase');
  phase(P_SHOOT);
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', { phase: 'shooting', unit_id: 'U_KILLA_KANS_A' }, 'dreadherder'), {}, 'once per Shooting phase per Big Mek');
  phase(P_CMD, 2);
  onPhaseTransitionInPlace(S, 11, P_CMD);
  assert.equal(mods('U_DEFF_DREAD_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, '', 'expires at the end of the turn');
});

// ---------------------------------------------------------------- 8. Green Tide

test('8. Green Tide', () => {
  fresh('Green Tide', P_FIGHT);
  place('U_WARBOSS_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 31.6);
  give('U_WARBOSS_A', 'Ferocious Show-off');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).attacks, 1, 'alone — +1 A');
  place('U_BOYZ_C', 10, 28);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  assert.ok(alive('U_BOYZ_C') + 1 >= 11 && mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).attacks === 2, 'attached to 10 Boyz — +2 A');
  assert.equal(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).attacks, 0, "the Boyz' own attacks unchanged");
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false).attacks, 0, 'ranged unchanged');
  fresh('Green Tide', P_SHOOT);
  u('U_BOYZ_C').meta.enhancements = ["'Ardboyz"];
  E.applyListBuild(tables, 'U_BOYZ_C', u('U_BOYZ_C'), 'Green Tide');
  assert.equal(Number(u('U_BOYZ_C').meta.stats.save), 4);
});

// ---------------------------------------------------------------- 9. Bully Boyz

test('9. Bully Boyz', () => {
  fresh('Bully Boyz', P_MOV, 2);
  place('U_NOBZ_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 31.6);
  assert.ok(!E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', S), 'without Wimp-kickaz: no forced desperate escape');
  u('U_NOBZ_A').meta.enhancements = ['Wimp-kickaz'];
  assert.ok(E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', S), 'Wimp-kickaz: an engaged enemy must select desperate escape');
  assert.equal(E.desperateEscapeHazardModifier(S, 'U_CUSTODIAN_GUARD_A'), 0, 'not riled up — no modifier');
  flags('U_NOBZ_A').ork11e_riled_up = true;
  assert.equal(E.desperateEscapeHazardModifier(S, 'U_CUSTODIAN_GUARD_A'), -1, 'riled up — -1');
  delete flags('U_NOBZ_A').ork11e_riled_up;
  place('U_NOBZ_A', 30, 20);
  assert.ok(!E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', S), 'not engaged — ordered retreat again');
  fresh('Bully Boyz', P_MOV);
  place('U_MEGANOBZ_B', 10, 30);
  place('U_WARBOSS_IN_MEGA_ARMOUR_A', 10, 31.6);
  attach('U_WARBOSS_IN_MEGA_ARMOUR_A', 'U_MEGANOBZ_B');
  assert.ok(!E.grantsDeepStrike(S, u('U_MEGANOBZ_B')), 'Tellyporta Boss: without it, no Deep Strike');
  give('U_WARBOSS_IN_MEGA_ARMOUR_A', 'Tellyporta Boss');
  assert.ok(E.grantsDeepStrike(S, u('U_MEGANOBZ_B')) && E.grantsDeepStrike(S, u('U_WARBOSS_IN_MEGA_ARMOUR_A')), 'the Attached unit has Deep Strike');
  give('U_WARBOSS_IN_MEGA_ARMOUR_A', 'Tellyporta');
  assert.ok(!E.grantsDeepStrike(S, u('U_MEGANOBZ_B')), "the 10e 'Tellyporta' name grants nothing");
  give('U_WARBOSS_IN_MEGA_ARMOUR_A', 'Tellyporta Boss');
  S.factions['1'].detachment = 'War Horde';
  assert.ok(!E.grantsDeepStrike(S, u('U_MEGANOBZ_B')), 'in a War Horde army: no Deep Strike');
});

// ---------------------------------------------------------------- 10. Taktikal Brigade

test('10. Taktikal Brigade', () => {
  fresh('Taktikal Brigade', P_MOV);
  place('U_KOMMANDOS_A', 10, 30);
  place('U_WARBOSS_A', 10, 31.6);
  assert.deepEqual(E.leaderExtras(S, u('U_WARBOSS_A')), [], 'Kill Kommanda: without it no extra LEADER line');
  give('U_WARBOSS_A', 'Kill Kommanda');
  assert.deepEqual(E.leaderExtras(S, u('U_WARBOSS_A')), ['KOMMANDOS'], 'LEADER: KOMMANDOS');
  assert.ok(!E.grantsInfiltrators(S, u('U_WARBOSS_A')) && !E.grantsStealth(S, u('U_WARBOSS_A')), 'not attached — no Infiltrators / Stealth');
  attach('U_WARBOSS_A', 'U_KOMMANDOS_A');
  assert.ok(E.grantsInfiltrators(S, u('U_WARBOSS_A')) && E.grantsStealth(S, u('U_WARBOSS_A')), 'attached — Infiltrators and Stealth');
  fresh('Taktikal Brigade', P_FIGHT);
  place('U_KOMMANDOS_A', 10, 30);
  place('U_BATTLEWAGON_A', 30, 30);
  assert.ok(!mods('U_KOMMANDOS_A', 'U_CUSTODIAN_GUARD_A', true).lethal, 'Throat-slittas: without it, no [LETHAL HITS]');
  u('U_KOMMANDOS_A').meta.enhancements = ['Throat-slittas'];
  assert.ok(mods('U_KOMMANDOS_A', 'U_CUSTODIAN_GUARD_A', true).lethal, 'melee vs INFANTRY — [LETHAL HITS]');
  S.units.U_FAKE_VEHICLE = cloneValue(u('U_BATTLEWAGON_A'));
  S.units.U_FAKE_VEHICLE.id = 'U_FAKE_VEHICLE';
  S.units.U_FAKE_VEHICLE.owner = 2;
  assert.ok(!mods('U_KOMMANDOS_A', 'U_FAKE_VEHICLE', true).lethal, 'vs a VEHICLE — no [LETHAL HITS]');
  assert.ok(!mods('U_KOMMANDOS_A', 'U_CUSTODIAN_GUARD_A', false).lethal, 'ranged unaffected');
});

// ---------------------------------------------------------------- 11. Blitz Brigade

test('11. Blitz Brigade', () => {
  fresh('Blitz Brigade', P_SHOOT);
  place('U_BATTLEWAGON_A', 10, 30);
  u('U_BATTLEWAGON_A').meta.enhancements = ["Targetin' Gizmos"];
  assert.ok(!mods('U_BATTLEWAGON_A', 'U_CUSTODIAN_GUARD_A', false).ignores_cover, 'no Big Mek embarked — no [IGNORES COVER]');
  embark('U_BIG_MEK_A', 'U_BATTLEWAGON_A');
  const m = mods('U_BATTLEWAGON_A', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(m.ignores_cover && m.sustained === 0, JSON.stringify(m));
  flags('U_BATTLEWAGON_A').ork11e_riled_up = true;
  assert.equal(mods('U_BATTLEWAGON_A', 'U_CUSTODIAN_GUARD_A', false).sustained, 1, 'riled up — [SUSTAINED HITS 1]');
  fresh('Blitz Brigade', P_MOV);
  place('U_BATTLEWAGON_A', 10, 30);
  u('U_BATTLEWAGON_A').meta.enhancements = ['Boss Boomer'];
  assert.ok(!E.bossBoomerGrants(S, u('U_BATTLEWAGON_A'), 'intimidating_motivation') && !abHas(S, u('U_BATTLEWAGON_A'), 'intimidating_motivation'), 'no Warboss embarked');
  embark('U_WARBOSS_A', 'U_BATTLEWAGON_A');
  assert.ok(abHas(S, u('U_BATTLEWAGON_A'), 'intimidating_motivation'), 'Warboss embarked — the wagon has Intimidating Motivation');
  assert.ok(!abHas(S, u('U_BATTLEWAGON_A'), 'keep_huntin'), "not Keep Huntin'");
});

// ---------------------------------------------------------------- 12. Wreckas

test('12. Wreckas', () => {
  fresh('Wreckas', P_SHOOT);
  place('U_FLASH_GITZ_A', 10, 30);
  place('U_WARBOSS_A', 10, 31.6);
  assert.ok(!E.leaderExtras(S, u('U_WARBOSS_A')).includes('FLASH GITZ'));
  give('U_WARBOSS_A', "Kaptin's Hat");
  assert.deepEqual(E.leaderExtras(S, u('U_WARBOSS_A')), ['FLASH GITZ'], "Kaptin's Hat: LEADER: FLASH GITZ");
  assert.equal(E.redeployEnhancement(S, 1).name, "Kaptin's Hat", 'the redeploy enhancement');
  S.factions['1'].detachment = 'War Horde';
  assert.deepEqual(E.redeployEnhancement(S, 1), {}, 'in War Horde: no redeploy');
  fresh('Wreckas', P_SHOOT);
  place('U_FLASH_GITZ_A', 10, 30);
  const snazz = (u('U_FLASH_GITZ_A').meta.weapons as Dict[]).find((w) => String(w.name).toLowerCase().includes('snazzgun')) ?? {};
  assert.ok(String(snazz.name ?? '') !== '', 'the Flash Gitz carry a Snazzgun');
  assert.equal(E.rapidFireGrant(S, u('U_FLASH_GITZ_A'), snazz), 0, 'off — no grant');
  u('U_FLASH_GITZ_A').meta.enhancements = ['Supa-snazz Dakka'];
  assert.equal(E.rapidFireGrant(S, u('U_FLASH_GITZ_A'), snazz), 1, 'Snazzgun [RAPID FIRE 1]');
  assert.equal(E.rapidFireGrant(S, u('U_FLASH_GITZ_A'), { name: 'Slugga' }), 0, 'not other guns');
});

// ---------------------------------------------------------------- 13. Runt Swarm

test('13. Runt Swarm', () => {
  fresh('Runt Swarm', P_SHOOT);
  place('U_GRETCHIN_A', 10, 30);
  u('U_GRETCHIN_A').meta.enhancements = ['Extra Sneaky'];
  assert.equal(E.detectionRangeBonus(S, u('U_GRETCHIN_A')), -3.0, 'Extra Sneaky: -3"');
  u('U_GRETCHIN_A').meta.enhancements = [];
  assert.equal(E.scoutsDistance(S, u('U_GRETCHIN_A')), 0.0, 'Minefield Detail: without it, no Scouts');
  u('U_GRETCHIN_A').meta.enhancements = ['Minefield Detail'];
  assert.equal(E.scoutsDistance(S, u('U_GRETCHIN_A')), 6.0, 'Scouts 6"');
  embark('U_GRETCHIN_A', 'U_TRUKK_A');
  assert.equal(E.scoutsDistance(S, u('U_GRETCHIN_A')), 0.0, 'embarked — no Scouts');
});

// ---------------------------------------------------------------- 14. Shoota Boyz

test('14. Shoota Boyz', () => {
  fresh('Shoota Boyz', P_SHOOT);
  place('U_WARBOSS_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 42);
  const m0 = mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(!(m0.devastating ?? false) && (m0.anti ?? []).length === 0, 'Supa-glowy Fing: off');
  give('U_WARBOSS_A', 'Supa-glowy Fing');
  const m1 = mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(m1.devastating && E.antiThreshold(S, m1, u('U_CUSTODIAN_GUARD_A')) === 4, JSON.stringify(m1));
  assert.ok(!(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).devastating ?? false), 'melee unaffected');
  // [SUPA-HAZARDOUS]
  applyChanges(S, E.onTargetsConfirmed(env(), 'U_WARBOSS_A', [{ weapon_id: 'kustom_shoota', target_unit_id: 'U_CUSTODIAN_GUARD_A', model_ids: ['m1'] }]));
  assert.equal(Number(flags('U_WARBOSS_A')[E.F_SUPA_SEL] ?? 0), 1, '1 weapon selected recorded');
  const w0 = Number(u('U_WARBOSS_A').models[0].current_wounds);
  const hz = seedWhere(2, (r) => r[0] <= 2 && r[1] <= 2);
  afterShot('U_WARBOSS_A', ['U_CUSTODIAN_GUARD_A']);
  assert.equal(Number(u('U_WARBOSS_A').models[0].current_wounds), w0 - 2, `two failed hazard rolls cost 2 wounds (seed ${hz})`);
  assert.ok(!(E.F_SUPA_SEL in flags('U_WARBOSS_A')), 'bookkeeping cleared');
  setTestSeed(-1);
  // Targetin' Squigs
  fresh('Shoota Boyz', P_SHOOT);
  place('U_BOYZ_C', 10, 30);
  place('U_WARBOSS_A', 10, 31.6);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  const shoota = { name: 'Shoota', type: 'Ranged', range: 18, special_rules: '' };
  const skorcha = { name: 'Skorcha', type: 'Ranged', range: 12, special_rules: 'blast, torrent' };
  assert.equal(E.rangeBonus(S, u('U_BOYZ_C'), shoota), 0.0, 'off — +0');
  give('U_WARBOSS_A', "Targetin' Squigs");
  assert.equal(E.rangeBonus(S, u('U_BOYZ_C'), shoota), 3.0, 'the Boyz Shoota +3" R');
  assert.equal(E.rangeBonus(S, u('U_BOYZ_C'), skorcha), 0.0, '[TORRENT] excluded');
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'no 10e Targetin\' Squigs +1 to hit');
});

// ---------------------------------------------------------------- 15. Madcap Meks

test('15. Madcap Meks', () => {
  fresh('Madcap Meks', P_MOV);
  place('U_BIG_MEK_A', 10, 30);
  place('U_BOYZ_C', 10, 28);
  attach('U_BIG_MEK_A', 'U_BOYZ_C');
  give('U_BIG_MEK_A', 'Mekwaaagh! Mastermind');
  assert.ok(!groupRiled('U_BOYZ_C'), 'before a phase start — not yet');
  onPhaseTransitionInPlace(S, P_CMD, P_MOV);
  assert.ok(groupRiled('U_BOYZ_C') && (Boolean(flags('U_BIG_MEK_A').waaagh_active) || Boolean(flags('U_BIG_MEK_A').ork11e_riled_up)), 'the Attached unit is riled up');
  S.meta.battle_round = 3;
  phase(P_CMD, 1);
  onPhaseTransitionInPlace(S, 11, P_CMD);
  assert.ok(groupRiled('U_BOYZ_C'), 'permanent');
  // Temperamental Shokka
  fresh('Madcap Meks', P_SHOOT);
  const SAG = 'U_BIG_MEK_WITH_SHOKK_ATTACK_GUN_A';
  place(SAG, 10, 30);
  u(SAG).meta.enhancements = ['Temperamental Shokka'];
  const c = { phase: 'shooting', unit_id: SAG };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_shoot', c, 'temperamental_shokka')), [SAG], 'offered when selected to shoot');
  phase(P_FIGHT);
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', c, 'temperamental_shokka'), {}, 'only in your Shooting phase');
  phase(P_SHOOT);
  const s4 = seedWhere(1, (r) => r[0] === 4);
  const r = use(1, 'temperamental_shokka', SAG, 'unit_selected_to_shoot', c);
  assert.ok(r.success && Number(flags(SAG)[E.F_TSHOKKA]?.result ?? 0) === 4, `recorded 4 (seed ${s4}): ${JSON.stringify(flags(SAG)[E.F_TSHOKKA])}`);
  assert.equal(mods(SAG, 'U_CUSTODIAN_GUARD_A', false, 'Shokk Attack Gun').attacks, 1, '2-5: +1 A');
  assert.equal(mods(SAG, 'U_CUSTODIAN_GUARD_A', false, 'Kustom mega-slugga').attacks, 0, 'other weapons unaffected');
  assert.deepEqual(offer(1, 'unit_selected_to_shoot', c, 'temperamental_shokka'), {}, 'once per phase');
  afterShot(SAG, ['U_CUSTODIAN_GUARD_A']);
  assert.ok(!(E.F_TSHOKKA in flags(SAG)) && alive(SAG) === 1, 'effect ends when the unit has shot');
  flags(SAG)[E.F_TSHOKKA] = { result: 6 };
  assert.equal(mods(SAG, 'U_CUSTODIAN_GUARD_A', false, 'Shokk Attack Gun').sustained, 2, '6: [SUSTAINED HITS 2]');
  flags(SAG)[E.F_TSHOKKA] = { result: 1 };
  assert.ok(mods(SAG, 'U_CUSTODIAN_GUARD_A', false, 'Shokk Attack Gun').torrent ?? false, '1: [TORRENT]');
  afterShot(SAG, ['U_CUSTODIAN_GUARD_A']);
  assert.equal(alive(SAG), 0, '1: the Big Mek is destroyed when the unit has shot');
  flags(SAG)[E.F_TSHOKKA] = { result: 5 };
  onPhaseTransitionInPlace(S, P_SHOOT, P_CHG);
  assert.ok(!(E.F_TSHOKKA in flags(SAG)), 'cleared at the end of the Shooting phase');
  setTestSeed(-1);
  // Enhanced Runt-maw
  fresh('Madcap Meks', P_SHOOT);
  place(SAG, 10, 30);
  u(SAG).meta.enhancements = ['Enhanced Runt-maw'];
  const ld0 = E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A');
  afterShot(SAG, ['U_CUSTODIAN_GUARD_A']);
  assert.equal(E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A'), ld0 + 1, 'one unit hit — infested automatically');
  phase(P_CMD, 2);
  onPhaseTransitionInPlace(S, 11, P_CMD);
  assert.equal(E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A'), 1, "lasts through the opponent's turn");
  S.meta.battle_round = 3;
  phase(P_CMD, 1);
  onPhaseTransitionInPlace(S, 11, P_CMD);
  assert.equal(E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A'), 0, 'until the start of your next turn');
  fresh('Madcap Meks', P_SHOOT);
  place(SAG, 10, 30);
  u(SAG).meta.enhancements = ['Enhanced Runt-maw'];
  const hctx = { phase: 'shooting', unit_id: SAG, hit_unit_ids: ['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B'] };
  afterShot(SAG, hctx.hit_unit_ids);
  assert.ok(E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A') === 0 && E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_B') === 0, 'two units hit: not automatic');
  const ro = offer(1, 'unit_has_shot', hctx, 'enhanced_runt_maw');
  assert.equal(secondaryIds(ro, SAG).length, 2, 'offered with both');
  const rr = use(1, 'enhanced_runt_maw', SAG, 'unit_has_shot', hctx, 'U_CUSTODIAN_GUARD_B');
  assert.ok(rr.success && E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_B') === 1 && E.leadershipPenalty(S, 'U_CUSTODIAN_GUARD_A') === 0, 'the picked unit is infested');
  assert.deepEqual(offer(1, 'unit_has_shot', hctx, 'enhanced_runt_maw'), {}, 'once per shooting');
});

// ---------------------------------------------------------------- 16. Brute Bosses

test('16. Brute Bosses', () => {
  fresh('Brute Bosses', P_FIGHT);
  place('U_WARBOSS_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 31.6);
  give('U_WARBOSS_A', "Brutal But Kunnin'");
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).damage, 1, 'melee +1 D');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false).damage, 0, 'ranged unaffected');
  give('U_WARBOSS_A', 'Proper Killy');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true).hit_reroll, 'ones', 'Proper Killy: melee');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, 'ones', 'Proper Killy: ranged too');
  place('U_BOYZ_C', 10, 28);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  assert.equal(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).hit_reroll, '', 'the bodyguard unaffected');
  assert.equal(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, 'Slugga', ['m1', 'm2']).hit_reroll, '', "the Boyz' ranged batch unaffected");
  assert.equal(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, 'Kustom shoota', ['U_WARBOSS_A:m1']).hit_reroll, 'ones', "the Warboss' ranged batch (composite bearer id)");
  // Blitzboss
  fresh('Brute Bosses', P_MOV);
  place('U_TRUKK_A', 10, 30);
  give('U_WARBOSS_A', 'Blitzboss');
  assert.ok(E.moveModifier(S, u('U_TRUKK_A')) === 0.0 && E.mergeDefenceMods(S, { invuln: 0, sources: [] }, u('U_TRUKK_A'), false).invuln === 0, 'not embarked — unchanged');
  embark('U_WARBOSS_A', 'U_TRUKK_A');
  assert.equal(E.moveModifier(S, u('U_TRUKK_A')), 2.0, 'the Trukk +2" M');
  assert.equal(E.mergeDefenceMods(S, { invuln: 0, sources: [] }, u('U_TRUKK_A'), false).invuln, 5, '5+ InSv');
  // Da Gobshot Thunderbuss
  fresh('Brute Bosses', P_SHOOT);
  place('U_WARBOSS_A', 10, 30);
  give('U_WARBOSS_A', 'Da Gobshot Thunderbuss');
  assert.ok(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false, 'Da Gobshot Thunderbuss').lethal, '[LETHAL HITS] vs INFANTRY');
  assert.ok(!mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false, 'Kustom shoota').lethal, "not the Warboss' other guns");
  // Surly as a Squiggoth
  fresh('Brute Bosses', P_FIGHT, 2);
  place('U_WARBOSS_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 31.6);
  give('U_WARBOSS_A', 'Surly as a Squiggoth');
  E.enhancementsOnPhaseTransition(S, P_CHG, P_FIGHT, env());
  assert.ok(flags('U_WARBOSS_A')[E.F_SURLY]?.alive, 'alive at the phase start is recorded');
  u('U_WARBOSS_A').models[0].alive = false;
  u('U_WARBOSS_A').models[0].current_wounds = 0;
  const s2 = seedWhere(1, (r) => r[0] >= 2);
  E.enhancementsOnPhaseTransition(S, P_FIGHT, P_CMD, env());
  const m0 = u('U_WARBOSS_A').models[0];
  assert.ok(m0.alive && Number(m0.current_wounds) === 3, `set back up with 3 wounds (seed ${s2}): ${JSON.stringify(m0)}`);
  let minD = Infinity;
  for (const em of u('U_CUSTODIAN_GUARD_A').models) if (em.alive ?? true) minD = Math.min(minD, modelDistancePxState(m0, em) / PX);
  assert.ok(minD > 2.0, `unengaged (> 2" from the enemy): ${minD}`);
  assert.ok(Math.hypot(Number(m0.position.x) - 10.5 * PX, Number(m0.position.y) - 30 * PX) < 6.0 * PX * 1.2, 'close to where it fell');
  u('U_WARBOSS_A').models[0].alive = false;
  E.enhancementsOnPhaseTransition(S, P_CMD, P_MOV, env());
  E.enhancementsOnPhaseTransition(S, P_MOV, P_SHOOT, env());
  assert.ok(!u('U_WARBOSS_A').models[0].alive, 'once per battle');
  setTestSeed(-1);
  fresh('Brute Bosses', P_FIGHT, 2);
  place('U_WARBOSS_A', 10, 30);
  give('U_WARBOSS_A', 'Surly as a Squiggoth');
  E.enhancementsOnPhaseTransition(S, P_CHG, P_FIGHT, env());
  u('U_WARBOSS_A').models[0].alive = false;
  seedWhere(1, (r) => r[0] === 1);
  E.enhancementsOnPhaseTransition(S, P_FIGHT, P_CMD, env());
  assert.ok(!u('U_WARBOSS_A').models[0].alive, 'Surly (1): stays destroyed');
  setTestSeed(-1);
  // Morgog's Finkin' Cap
  fresh('Brute Bosses', P_MOV, 2);
  place('U_WARBOSS_A', 10, 20);
  give('U_WARBOSS_A', "Morgog's Finkin' Cap");
  phase(P_MOV, 1);
  assert.deepEqual(offer(1, 'movement_phase_end', { phase: 'movement' }, 'morgogs_finkin_cap'), {}, 'not in your own Movement phase');
  phase(P_MOV, 2);
  assert.deepEqual(offerUnits(offer(1, 'movement_phase_end', { phase: 'movement' }, 'morgogs_finkin_cap')), ['U_WARBOSS_A'], "offered at the end of the opponent's Movement phase");
  place('U_CUSTODIAN_GUARD_A', 10, 21.6);
  assert.deepEqual(offer(1, 'movement_phase_end', { phase: 'movement' }, 'morgogs_finkin_cap'), {}, 'not while engaged');
  place('U_CUSTODIAN_GUARD_A', 10, 52);
  const s3 = seedWhere(1, (r) => r[0] === 3);
  const mr = use(1, 'morgogs_finkin_cap', 'U_WARBOSS_A', 'movement_phase_end', { phase: 'movement' });
  assert.ok(mr.success && mr.followup?.type === 'reactive_normal_move' && Number(mr.followup.max_inches) === 3.0, `${JSON.stringify(mr)} seed ${s3}`);
  assert.deepEqual(offer(1, 'movement_phase_end', { phase: 'movement' }, 'morgogs_finkin_cap'), {}, 'once per battle, per army');
  setTestSeed(-1);
  fresh('Brute Bosses', P_MOV, 2);
  place('U_WARBOSS_A', 10, 20);
  give('U_WARBOSS_A', "Morgog's Finkin' Cap");
  flags('U_WARBOSS_A').ork11e_riled_up = true;
  seedWhere(1, (r) => r[0] === 2);
  const mr1 = use(1, 'morgogs_finkin_cap', 'U_WARBOSS_A', 'movement_phase_end', { phase: 'movement' });
  assert.ok(mr1.success && mr1.followup?.type === 'ork11e_reoffer', JSON.stringify(mr1));
  const po = offer(1, 'movement_phase_end', { phase: 'movement' }, 'morgogs_finkin_cap');
  assert.ok(JSON.stringify((po.targets?.[0]?.variants ?? []).map((v: Dict) => v.id)) === '["keep","reroll"]' && po.targets[0].ai_variant === 'reroll', JSON.stringify(po));
  seedWhere(1, (r) => r[0] === 5);
  const mr2 = use(1, 'morgogs_finkin_cap', 'U_WARBOSS_A', 'movement_phase_end', { phase: 'movement' }, '', 'reroll');
  assert.ok(mr2.followup?.type === 'reactive_normal_move' && Number(mr2.followup.max_inches) === 5.0, JSON.stringify(mr2));
  assert.equal(S.players['1'][E.P_MORGOG], null, 'pending roll cleared');
  setTestSeed(-1);
});


// ---------------------------------------------------------------- 17. Flyboyz

test('17. Flyboyz', () => {
  fresh('Flyboyz', P_MOV, 1, 2);
  place('U_DAKKAJET_A', 10, 20);
  place('U_DEFFKOPTAS_A', 14, 20);
  place('U_BURNA_BOMMER_A', 40, 50);
  u('U_WAZBOM_BLASTAJET_A').status = 7;
  u('U_WAZBOM_BLASTAJET_A').meta.enhancements = ['Flyboss'];
  const arrival = [{ x: 12 * PX, y: 26 * PX }];
  const d = E.onIngressMoveEnded(env(), 'U_WAZBOM_BLASTAJET_A', arrival);
  const riled = new Set(d.filter((x) => String(x.path).endsWith('.flags.ork11e_riled_up')).map((x) => String(x.path).split('.')[1]));
  assert.ok(riled.has('U_DAKKAJET_A') && riled.has('U_DEFFKOPTAS_A'), [...riled].join(','));
  assert.ok(!riled.has('U_BURNA_BOMMER_A'), 'the Burna-bommer far away is not');
  assert.ok(!riled.has('U_BOYZ_C'), 'other units never');
  u('U_WAZBOM_BLASTAJET_A').meta.enhancements = [];
  assert.deepEqual(E.onIngressMoveEnded(env(), 'U_WAZBOM_BLASTAJET_A', arrival), [], 'without Flyboss: nothing');
  fresh('Flyboyz', P_MOV, 1, 1);
  u('U_DAKKAJET_A').status = 7;
  u('U_BURNA_BOMMER_A').status = 7;
  u('U_DAKKAJET_A').meta.enhancements = ['Impulsive Recon'];
  assert.ok(E.allowsFirstRoundIngress(S, u('U_DAKKAJET_A')), 'round 1, own turn — may arrive');
  assert.ok(!E.allowsFirstRoundIngress(S, u('U_BURNA_BOMMER_A')), 'others may not');
  assert.deepEqual(E.firstRoundIngressUnits(S, ['U_DAKKAJET_A', 'U_BURNA_BOMMER_A']), ['U_DAKKAJET_A']);
  phase(P_MOV, 2);
  assert.ok(!E.allowsFirstRoundIngress(S, u('U_DAKKAJET_A')), "not in the opponent's first Movement phase");
  phase(P_MOV, 1);
  S.meta.battle_round = 2;
  assert.ok(!E.allowsFirstRoundIngress(S, u('U_DAKKAJET_A')), 'battle round 2: not this enhancement');
});

// ---------------------------------------------------------------- 18. Wurrband

test('18. Wurrband (Warphead)', () => {
  fresh('Wurrband', P_FIGHT);
  place('U_WEIRDBOY_A', 10, 30);
  give('U_WEIRDBOY_A', 'Warphead');
  assert.equal(E.psykerLevel(S, u('U_WEIRDBOY_A')), 2, 'Warphead: psyker level 2 (enhancement term)');
  seedWhere(1, (r) => r[0] === 4);
  assert.equal(E.psychicReroll(env(), 'U_WEIRDBOY_A', 1, ctx.seeds.make()), 4, 'a psychic roll of 1 is re-rolled');
  assert.equal(E.psychicReroll(env(), 'U_WEIRDBOY_A', 3, ctx.seeds.make()), 3, 'other rolls are kept');
  give('U_WEIRDBOY_A', '');
  assert.equal(E.psychicReroll(env(), 'U_WEIRDBOY_A', 1, ctx.seeds.make()), 1, 'without Warphead: a 1 stays a 1');
  setTestSeed(-1);
});

// ---------------------------------------------------------------- 19. AI scores

test('19. AI scores (E.ai_score)', () => {
  fresh('Dread Mob', P_SHOOT);
  place('U_BIG_MEK_A', 10, 30);
  place('U_DEFF_DREAD_A', 10, 31.7);
  give('U_BIG_MEK_A', 'Dreadherder');
  const c = { phase: 'shooting', unit_id: 'U_DEFF_DREAD_A', window_id: 'unit_selected_to_shoot' };
  for (const w of Object.keys(E.WINDOW_ENHANCEMENTS)) for (const s of E.WINDOW_ENHANCEMENTS[w]) assert.equal(typeof E.aiScore(S, 1, E.sidOf(s), 'U_BIG_MEK_A', w, c), 'number');
  assert.equal(E.aiScore(S, 1, E.sidOf('dreadherder'), 'U_DEFF_DREAD_A', 'unit_selected_to_shoot', c), 2.0, 'Dreadherder scores 2.0');
  assert.equal(E.aiScore(S, 1, E.sidOf('temperamental_shokka'), 'U_BIG_MEK_A', 'unit_selected_to_shoot', c), 0.0, 'AI declines Temperamental Shokka');
  assert.equal(E.aiScore(S, 1, E.sidOf('morgogs_finkin_cap'), 'U_WARBOSS_A', 'movement_phase_end', c), 0.0, "AI declines Morgog's move");
});

// ---------------------------------------------------------------- registration

test('registerOrkEnhancements: every OrkEnhancements11e hook impl', () => {
  const codex = E.registerOrkEnhancements(new CodexHooks());
  for (const h of ['allows_first_round_ingress', 'anti_threshold', 'apply_list_build', 'desperate_escape_hazard_modifier', 'fall_back_allows_shoot', 'first_round_ingress_units', 'forces_desperate_escape', 'grants_deep_strike', 'grants_infiltrators', 'grants_stealth', 'leader_extras', 'on_ingress_move_ended', 'owns_army_validation', 'owns_name', 'range_bonus', 'rapid_fire_grant', 'redeploy_enhancement', 'scouts_distance', 'smoky_gubbinz_cover', 'validate_army'] as const) {
    assert.deepEqual(codex.sources(h), [`OrkEnhancements11e.${h}`], h);
  }
  fresh('Shoota Boyz', P_SHOOT);
  ctx = createContext({ registry: new PhaseRegistry([]), codex, data: { armyTables: tables } });
  // anti_threshold through the hook (kind first, neutral 6: gen-codex-hooks OVERRIDE).
  assert.equal(codex.first('anti_threshold', env(), { anti: [] }, u('U_CUSTODIAN_GUARD_A')), 6);
  assert.equal(codex.first('anti_threshold', env(), { anti: [{ keyword: 'INFANTRY', threshold: 4 }] }, u('U_CUSTODIAN_GUARD_A')), 4);
});

// ---------------------------------------------------------------- fixed: Z1-E1
// Orks Enhancements.csv, Wimp-kickaz: "When an enemy unit engaged with this unit is selected to make a fall-back
// move, that unit must select desperate escape" — engaged on the board the move is evaluated on. Godot reads the
// engagement on the live GameState although the unit list comes from the hypothetical board (GODOT DEFECT Z1-E1,
// copied by default: test 9 above). Fixed, the engagement is read on the board passed.
describe('fixed: Z1-E1', () => {
  function setup(): { board: Dict } {
    fresh('Bully Boyz', P_MOV, 2);
    place('U_NOBZ_A', 10, 30);
    place('U_CUSTODIAN_GUARD_A', 10, 31.6);
    give('U_NOBZ_A', 'Wimp-kickaz');
    flags('U_NOBZ_A').ork11e_riled_up = true;
    // the board the fall-back is evaluated on: the Custodian Guard 20" away (not engaged there)
    const board: Dict = cloneValue(S);
    for (const m of board.units.U_CUSTODIAN_GUARD_A.models) m.position = { x: m.position.x, y: m.position.y + 20 * PX };
    return { board };
  }
  const hooksCtx = (godotDefects: ReadonlySet<GodotDefectId>): EngineContext => {
    const c = createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(), data: { armyTables: tables }, settings: { godotDefects } } as never);
    return c;
  };

  test('direct: the engagement on the board passed (not the live state)', () => {
    const { board } = setup();
    assert.ok(E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', board), 'Godot-faithful: engaged on the live state — forced');
    assert.ok(!E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', board, false), 'fixed: not engaged on the board — not forced');
    assert.equal(E.desperateEscapeHazardModifier(S, 'U_CUSTODIAN_GUARD_A', board, false), 0, 'fixed: no -1 off the board');
    // the other way round: engaged on the board only
    const near: Dict = cloneValue(S);
    place('U_CUSTODIAN_GUARD_A', 40, 10);
    assert.ok(!E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', near), 'Godot-faithful: not engaged on the live state');
    assert.ok(E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', near, false), 'fixed: engaged on the board — forced');
    assert.equal(E.desperateEscapeHazardModifier(S, 'U_CUSTODIAN_GUARD_A', near, false), -1, 'fixed: riled up — -1 on the board');
    // a board without units (the hooks' default {}): the live state, both modes
    assert.equal(E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', {}, false), E.forcesDesperateEscape(S, 'U_CUSTODIAN_GUARD_A', {}));
  });

  test('through the codex hooks: ctx.settings.godotDefects without Z1-E1', () => {
    const { board } = setup();
    const faithful = hooksCtx(GODOT_FAITHFUL);
    const fixed = hooksCtx(godotDefectsWithout('Z1-E1'));
    assert.equal(faithful.codex.any('forces_desperate_escape', { ctx: faithful, state: S }, 'U_CUSTODIAN_GUARD_A', board), true, 'faithful hook: forced');
    assert.equal(fixed.codex.any('forces_desperate_escape', { ctx: fixed, state: S }, 'U_CUSTODIAN_GUARD_A', board), false, 'fixed hook: not forced');
    assert.equal(faithful.codex.sum('desperate_escape_hazard_modifier', { ctx: faithful, state: S }, 'U_CUSTODIAN_GUARD_A', board), -1, 'faithful hook: -1');
    assert.equal(fixed.codex.sum('desperate_escape_hazard_modifier', { ctx: fixed, state: S }, 'U_CUSTODIAN_GUARD_A', board), 0, 'fixed hook: 0');
  });
});

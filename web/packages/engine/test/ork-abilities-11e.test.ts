// Port of 40k/tests/test_ork_abilities_11e.gd (WP-O6, Codex: Orks 11e
// datasheet abilities, scripts/codex/orks/OrkAbilities11e.gd), on the same
// board: tests/saves/ork11e_orks_active (P2 Custodian Guard A–C kept as
// targets), P1 = the three codex rosters tests/fixtures/ork11e_ab_roster_{a,b,c}.json
// loaded through the army loader (ArmyListManager._process_army_data).
//
// SM.use_stratagem on an "ork11e_ab_*" id routes straight to OrkAbilities11e.use
// (StratagemManager.gd:1316), which applies its diffs; here `useAb` calls the
// port's use() and applies the returned diffs. RE.set_test_seed is a fresh
// SeedSource in test mode (counter 0); set_test_seed(-1) (no test mode) is a
// SeedSource with a fixed fresh seed (those rolls are never asserted).
//
// Not ported (reason):
//   * 28 AI: AIDecisionMaker.decide_window_stratagem is Phase 4; and the
//     "get_window_offers (stratagems only) does not carry the ability offer"
//     check: the TS stratagem framework routes both StratagemManager sites
//     through the one shared `window_offers` hook (src/stratagems/offers.ts
//     getAllWindowOffers == getWindowOffers; see its README) — stratagem
//     framework, not the Ork module. The ai_score part is ported.
//   * 13 SM.get_fire_overwatch_offer_targets_11e (the end-of-Movement window
//     rows): not exported by src/stratagems; the target check behind it
//     (fire_overwatch_shooter_reason_11e) is ported.
//   * 23 One Last Kill OrkCodexFight.fod_roll_modifier: Ork stratagem code
//     (session Z2); the Fight On Death marker itself is asserted.
//   * 24 ActionsManager.can_start_action: missions/actions (session Y1); the
//     Ork hook it reads (engaged_can_start_action) is asserted.
//   * 25 GameState.split_unit_at_deployment: not ported (setup / Formations);
//     the split flag `has()` reads is asserted on a hand-set flag instead
//     (marked as such in the test name).
//   * 29 the MovementPhase / ShootingPhase source-code pins (Godot source text).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { REPO_ROOT, GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import { ABILITY_NAME_CANON } from '../src/data/army/load.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { AbilityTables } from '../src/data/abilities/tables.ts';
import { SeedSource, GodotRng } from '../src/rng/index.ts';
import { registerCodexModules } from '../src/codex/index.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as OA from '../src/codex/orks/abilities.ts';
import * as C from '../src/codex/orks/abilities-combat.ts';
import * as A from '../src/codex/orks/abilities-activated.ts';
import * as H from '../src/codex/orks/abilities-helpers.ts';
import * as ENH from '../src/codex/orks/enhancements.ts';
import { createAttackEnv, worsenAp } from '../src/attack/env.ts';
import { resolveShoot } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { prepareMeleeSaveResolution } from '../src/attack/save-data.ts';
import { ork11eAbHitBits, ork11eAbWoundPenalty } from '../src/attack/faction.ts';
import { HitModifier } from '../src/rules/modifiers.ts';
import { getEffectInvuln, getEffectMinusDamage, getEffectWorsenAp } from '../src/effects/query.ts';
import { hasLoneOperative } from '../src/rules/targeting.ts';
import { unitHas } from '../src/rules/unit-abilities.ts';
import { createTargetingMemo, detectionRangeBaseInches, detectionRangeInchesFor, isModelHidden } from '../src/rules/visibility.ts';
import { isUnitEngaged } from '../src/rules/engagement.ts';
import { unitCapacityCost } from '../src/rules/transports.ts';
import { unitHasDeepStrike } from '../src/phases/setup/queries.ts';
import { fireOverwatchShooterReason11e } from '../src/stratagems/validate.ts';
import type { StratagemRules } from '../src/stratagems/deps.ts';
import { checkAllObjectives } from '../src/missions/control.ts';
import { getStickyObjectives } from '../src/missions/secured.ts';
import * as W from '../src/weapons/index.ts';
import { loadoutCtx, legacy } from './support/targeting-deps.ts';

type Dict = { [k: string]: any };

const P_CMD = 6;
const P_MOV = 7;
const P_SHOOT = 8;
const P_CHG = 9;
const P_FIGHT = 10;
const PX = 40.0;
const KEEP_P2 = ['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B', 'U_CUSTODIAN_GUARD_C'];

// ---------------------------------------------------------------------------- board

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const ROSTERS = ['a', 'b', 'c'].map((n) => loadArmyList(readFileSync(join(REPO_ROOT, `40k/tests/fixtures/ork11e_ab_roster_${n}.json`), 'utf8'), 1, { tables }, `ork11e_ab_roster_${n}`));
const FIXTURE = readFileSync(join(REPO_ROOT, '40k/tests/saves/ork11e_orks_active.w40ksave'));
const LOADOUT = loadoutCtx();
const WT: W.WeaponTables = { legacy };

const codex = registerCodexModules();
const ctx = createContext({ registry: new PhaseRegistry([]), codex, data: { loadout: LOADOUT } });

let S: Dict = {};
const E = (): HookEnv => ({ ctx, state: S });

function setTestSeed(seed: number): void {
  ctx.seeds = seed < 0 ? new SeedSource({ freshSeed: () => 4242 }) : new SeedSource({ testModeSeed: seed });
}

/** _fresh(phase, active, battle_round). */
function fresh(phase = P_SHOOT, active = 1, battleRound = 2): void {
  const r = loadSave(FIXTURE, { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  S = r.state as unknown as Dict;
  setTestSeed(-1);
  for (const uid of Object.keys(S.units)) if (Number(S.units[uid].owner ?? 0) === 1 || !KEEP_P2.includes(uid)) delete S.units[uid];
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
        m.current_wounds = Math.trunc(Number(m.wounds ?? 1));
      }
      S.units[k] = u;
    }
  }
  S.factions['1'] = cloneValue(fac);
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
}

const U = (uid: string): Dict => S.units[uid] ?? {};
const F = (uid: string): Dict => U(uid).flags ?? {};

function place(uid: string, x: number, y: number): void {
  const u = S.units[uid];
  u.status = 2;
  delete u.embarked_in;
  let cx = x;
  for (const m of u.models ?? []) {
    const r = Number(m.base_mm ?? 32) / 25.4;
    m.position = { x: (cx + r / 2.0) * PX, y: y * PX };
    cx += r + 0.2;
  }
}

function attach(charId: string, bodyguardId: string): void {
  S.units[bodyguardId].attachment_data = { attached_characters: [charId] };
  S.units[charId].attached_to = bodyguardId;
}

function embark(uid: string, transportId: string): void {
  const u = S.units[uid];
  u.status = 2;
  u.embarked_in = transportId;
  for (const m of u.models ?? []) m.position = null;
  const t = S.units[transportId];
  if (!t.transport_data) t.transport_data = {};
  const emb: string[] = t.transport_data.embarked_units ?? [];
  if (!emb.includes(uid)) emb.push(uid);
  t.transport_data.embarked_units = emb;
}

function wound(uid: string, lost: number): void {
  const m = S.units[uid].models[0];
  m.current_wounds = Math.max(1, Number(m.wounds ?? 1) - lost);
}

function phase(p: number, active = 1): void {
  S.meta.phase = p;
  S.meta.active_player = active;
}

/** OA.on_phase_transition(old, new): in place on the test's GameState. */
function transition(oldP: number, newP: number): void {
  OA.onPhaseTransitionInPlace(S, oldP, newP, E());
}

function offer(player: number, windowId: string, c: Dict, slug: string): Dict {
  const cc: Dict = cloneValue(c);
  cc.window_id = windowId;
  for (const o of A.windowOffers(E(), player, windowId, cc)) if (o.stratagem_id === A.sidOf(slug)) return o;
  return {};
}
const offerUnits = (o: Dict): string[] => (o.targets ?? []).map((t: Dict) => String(t.unit_id ?? ''));
function secondaryIds(o: Dict, uid: string): string[] {
  for (const t of o.targets ?? []) if (String(t.unit_id ?? '') === uid) return (t.secondary?.options ?? []).map((x: Dict) => String(x.id ?? ''));
  return [];
}
const isEmpty = (o: Dict): boolean => Object.keys(o).length === 0;

/** _use: SM.use_stratagem(player, sid, uid, ctx) -> OrkAbilities11e.use, its diffs applied. */
function useAb(player: number, slug: string, uid: string, windowId: string, c: Dict = {}, secondary = '', variant = ''): Dict {
  const cc: Dict = cloneValue(c);
  cc.window_id = windowId;
  if (secondary !== '') cc.secondary_id = secondary;
  if (variant !== '') cc.variant_id = variant;
  const r = A.use(E(), player, A.sidOf(slug), uid, cc);
  if (r.success) applyChanges(S, r.diffs as Change[]);
  return r;
}

function applyD(d: Change[]): Change[] {
  applyChanges(S, d);
  return d;
}

/** OA.attack_mods as Godot runs it: the abilities, then (ORKS attacker) OrkEnhancements11e.merge_attack_mods. */
function attackModsGodot(actor: Dict, target: Dict, prof: Dict, melee: boolean, bearers: unknown[] = []): Dict {
  const m = C.attackMods(E(), actor, target, prof, melee, S, bearers);
  const aid = String(actor.id ?? '');
  if (aid !== '' && OA.groupHasKeyword(S, aid, 'ORKS')) ENH.mergeAttackMods(S, m, actor, target, prof, melee, S, bearers);
  return m;
}

function mods(actor: string, target: string, melee: boolean, wname = '', bearers: unknown[] = []): Dict {
  const prof = { name: wname, type: melee ? 'Melee' : 'Ranged', range: melee ? 0 : 24 };
  return attackModsGodot(U(actor), U(target), prof, melee, bearers);
}

function alive(uid: string): number {
  return (U(uid).models ?? []).filter((m: Dict) => m.alive ?? true).length;
}
function woundsLeft(uid: string): number {
  let n = 0;
  for (const m of U(uid).models ?? []) if (m.alive ?? true) n += Number(m.current_wounds ?? m.wounds ?? 1);
  return n;
}

/** _seed_where(n, pred): a test seed whose first make_rng() rolls n D6 satisfying pred; leaves that seed set. */
function seedWhere(n: number, pred: (r: number[]) => boolean): number {
  for (let s = 1; s < 800; s++) {
    const rolls = new SeedSource({ testModeSeed: s }).make().rollD6(n);
    if (pred(rolls)) {
      setTestSeed(s);
      return s;
    }
  }
  setTestSeed(-1);
  return -1;
}

function firstWeapon(uid: string, ranged: boolean): string {
  const ws: Dict = ranged ? W.getUnitWeapons(uid, S, LOADOUT) : W.getUnitMeleeWeapons(uid, S, LOADOUT);
  for (const mid of Object.keys(ws)) {
    for (const wid of ws[mid]) {
      const prof = W.getWeaponProfile(String(wid), S, WT) as Dict;
      if (ranged === (String(prof.type ?? '').toLowerCase() !== 'melee')) return String(wid);
    }
  }
  return '';
}

function rangedHits(uid: string, wid: string, target: string, seed: number): number {
  const mids = (U(uid).models as Dict[]).map((m, i) => String(m.id ?? `m${i + 1}`));
  const act = { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [{ weapon_id: wid, target_unit_id: target, model_ids: mids }] } };
  const board = cloneValue(S);
  const res = resolveShoot(createAttackEnv(ctx, board, LOADOUT), act, board, new GodotRng(BigInt(seed))) as Dict;
  let hits = 0;
  for (const d of res.dice ?? []) if (['to_hit', 'hit_roll'].includes(String(d.context ?? ''))) hits += Number(d.successes ?? 0);
  return hits;
}

// ---------------------------------------------------------------------------- 0

test('0. ability names fold to module slugs', () => {
  fresh();
  assert.ok(OA.has(S, U('U_WARBOSS_A'), 'boss_ammo_runt'), "Boss' Ammo Runt (Warboss)");
  assert.ok(OA.has(S, U('U_BOYZ_C'), 'ammo_runts'), "Ammo Runts (Boyz, '(Once per battle, per unit)' suffix folded)");
  assert.ok(OA.has(S, U('U_GHAZGHKULL_THRAKA_A'), 'prophet'), 'Prophet of Da Great Waaagh! (Ghazghkull)');
  assert.ok(OA.has(S, U('U_MOZROG_SKRAGBAD_A'), 'da_bigger_dey_iz'), "Da Bigger Dey iz... (Mozrog, '...' vs '…')");
  assert.ok(OA.has(S, U('U_BIGBOSS_A'), 'sumfin_to_prove'), "Sumfin' to Prove (Bigboss)");
  assert.ok(!OA.has(S, U('U_BOYZ_C'), 'bomb_squigs'), 'no false positive: Boyz do not have Bomb Squigs');
  assert.ok(OA.has(S, U('U_SQUIGHOG_BOYZ_A'), 'bomb_squig') && !OA.has(S, U('U_SQUIGHOG_BOYZ_A'), 'bomb_squigs'), 'Bomb Squig (singular) is not Bomb Squigs');
});

// ---------------------------------------------------------------------------- 1

test("1. Boss' Ammo Runt (this model) / Ammo Runts (this unit)", () => {
  fresh(P_SHOOT);
  place('U_BOYZ_C', 10, 30);
  place('U_WARBOSS_A', 10, 31.5);
  attach('U_WARBOSS_A', 'U_BOYZ_C');
  const c = { phase: 'shooting', unit_id: 'U_BOYZ_C' };
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_shoot', c, 'boss_ammo_runt')), ['U_WARBOSS_A'], "Boss' Ammo Runt offered when the Warboss' attached unit is selected to shoot");
  assert.deepEqual(offerUnits(offer(1, 'unit_selected_to_shoot', c, 'ammo_runts')), ['U_BOYZ_C'], 'Ammo Runts offered on the Boyz');
  assert.ok(isEmpty(offer(2, 'unit_selected_to_shoot', c, 'ammo_runts')), 'not offered to the opponent');
  assert.ok(isEmpty(offer(1, 'unit_has_shot', c, 'ammo_runts')), 'not offered in another window');
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'before: no +1 to hit');
  let r = useAb(1, 'boss_ammo_runt', 'U_WARBOSS_A', 'unit_selected_to_shoot', c);
  assert.ok(r.success && Number(S.players['1'].cp) === 6, "USE Boss' Ammo Runt succeeds (0 CP)");
  assert.ok(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, '', ['U_WARBOSS_A:m1']).hit_plus, 'Warboss model batch: +1 to hit');
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, '', ['m1', 'm2']).hit_plus, "Boyz-only batch: no +1 (this MODEL's attacks)");
  assert.ok(isEmpty(offer(1, 'unit_selected_to_shoot', c, 'boss_ammo_runt')), "Boss' Ammo Runt: once per battle (no 2nd offer)");
  r = useAb(1, 'ammo_runts', 'U_BOYZ_C', 'unit_selected_to_shoot', c);
  assert.ok(r.success, 'USE Ammo Runts succeeds');
  assert.ok(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, '', ['m1']).hit_plus, "Ammo Runts: the unit's ranged attacks have +1 to hit");
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).hit_plus, 'Ammo Runts: melee attacks unaffected');
  transition(P_SHOOT, P_CHG);
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false, '', ['m1']).hit_plus, 'expires at the end of the phase');
  phase(P_SHOOT);
  assert.ok(isEmpty(offer(1, 'unit_selected_to_shoot', c, 'ammo_runts')), 'Ammo Runts: once per battle');
  // A/B: the same seed, +1 to hit -> at least as many hits, more on some seed.
  fresh(P_SHOOT);
  place('U_BOYZ_D', 10, 40);
  const wid = firstWeapon('U_BOYZ_D', true);
  place('U_CUSTODIAN_GUARD_A', 10, 46);
  let more = false;
  let neverLess = true;
  for (const s of [3, 5, 7, 11, 13]) {
    delete F('U_BOYZ_D')[OA.F_AMMO_RUNTS];
    const a = rangedHits('U_BOYZ_D', wid, 'U_CUSTODIAN_GUARD_A', s);
    F('U_BOYZ_D')[OA.F_AMMO_RUNTS] = true;
    const b = rangedHits('U_BOYZ_D', wid, 'U_CUSTODIAN_GUARD_A', s);
    if (b < a) neverLess = false;
    if (b > a) more = true;
  }
  assert.ok(neverLess && more, `A/B (same seeds): Ammo Runts never fewer hits, more on some seed (weapon ${wid})`);
});

// ---------------------------------------------------------------------------- 2

test('2. Pulsa Rokkit', () => {
  fresh(P_SHOOT);
  U('U_TANKBUSTAS_A').meta.abilities.push({ name: 'Pulsa Rokkit (Once per battle, per unit)', type: 'Wargear' });
  place('U_TANKBUSTAS_A', 10, 20);
  const c = { phase: 'shooting', unit_id: 'U_TANKBUSTAS_A' };
  assert.ok(isEmpty(offer(1, 'unit_selected_to_shoot', c, 'pulsa_rokkit')), 'no enemy MONSTER/VEHICLE within 24": not offered');
  U('U_GUNWAGON_A').owner = 2;
  place('U_GUNWAGON_A', 10, 35);
  const o = offer(1, 'unit_selected_to_shoot', c, 'pulsa_rokkit');
  assert.deepEqual(secondaryIds(o, 'U_TANKBUSTAS_A'), ['U_GUNWAGON_A'], 'offered with the enemy VEHICLE as the target option');
  assert.ok(!useAb(1, 'pulsa_rokkit', 'U_TANKBUSTAS_A', 'unit_selected_to_shoot', c, 'U_CUSTODIAN_GUARD_A').success, 'USE with an invalid target refused');
  assert.ok(useAb(1, 'pulsa_rokkit', 'U_TANKBUSTAS_A', 'unit_selected_to_shoot', c, 'U_GUNWAGON_A').success, 'USE succeeds');
  const m = mods('U_TANKBUSTAS_A', 'U_GUNWAGON_A', false);
  assert.ok(m.ap === 1 && m.lethal, 'vs the selected unit: +1 AP and [LETHAL HITS]');
  const m2 = mods('U_TANKBUSTAS_A', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(m2.ap === 0 && !m2.lethal, 'vs another unit: nothing');
  assert.ok(isEmpty(offer(1, 'unit_selected_to_shoot', c, 'pulsa_rokkit')), 'once per battle');
});

// ---------------------------------------------------------------------------- 3

test('3. Bomb Squigs / Bomb Squig', () => {
  fresh(P_MOV);
  place('U_TANKBUSTAS_A', 10, 40);
  place('U_CUSTODIAN_GUARD_A', 10, 48);
  const c = { phase: 'movement', unit_id: 'U_TANKBUSTAS_A' };
  assert.ok(secondaryIds(offer(1, 'unit_ended_normal_move', c, 'bomb_squigs'), 'U_TANKBUSTAS_A').includes('U_CUSTODIAN_GUARD_A'), 'offered after a normal move with a visible enemy within 12"');
  assert.ok(isEmpty(offer(2, 'unit_ended_normal_move', { phase: 'movement', unit_id: 'U_TANKBUSTAS_A' }, 'bomb_squigs')), "not offered in the opponent's turn");
  place('U_CUSTODIAN_GUARD_A', 10, 56);
  assert.ok(!secondaryIds(offer(1, 'unit_ended_normal_move', c, 'bomb_squigs'), 'U_TANKBUSTAS_A').includes('U_CUSTODIAN_GUARD_A'), 'enemy beyond 12": not an option');
  place('U_CUSTODIAN_GUARD_A', 10, 48);
  const hitSeed = seedWhere(1, (r) => r[0] >= 3);
  const missSeed = seedWhere(1, (r) => r[0] <= 2);
  const w0 = woundsLeft('U_CUSTODIAN_GUARD_A');
  setTestSeed(missSeed);
  let r = useAb(1, 'bomb_squigs', 'U_TANKBUSTAS_A', 'unit_ended_normal_move', c, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && woundsLeft('U_CUSTODIAN_GUARD_A') === w0, 'USE (D6 1-2): no mortal wounds');
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c, 'bomb_squigs')), 'once per turn');
  S.meta.battle_round = 3;
  setTestSeed(hitSeed);
  r = useAb(1, 'bomb_squigs', 'U_TANKBUSTAS_A', 'unit_ended_normal_move', c, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && woundsLeft('U_CUSTODIAN_GUARD_A') < w0, 'USE next turn (D6 3+): D3 mortal wounds');
  S.meta.battle_round = 4;
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c, 'bomb_squigs')), 'twice per battle: no third use');
  setTestSeed(-1);
  place('U_SQUIGHOG_BOYZ_A', 20, 40);
  place('U_CUSTODIAN_GUARD_B', 20, 47);
  const c2 = { phase: 'movement', unit_id: 'U_SQUIGHOG_BOYZ_A' };
  assert.ok(!isEmpty(offer(1, 'unit_ended_normal_move', c2, 'bomb_squig')), 'Bomb Squig offered on Squighog Boyz');
  r = useAb(1, 'bomb_squig', 'U_SQUIGHOG_BOYZ_A', 'unit_ended_normal_move', c2, 'U_CUSTODIAN_GUARD_B');
  assert.ok(r.success, 'USE Bomb Squig succeeds');
  S.meta.battle_round = 5;
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c2, 'bomb_squig')), 'Bomb Squig: once per battle');
});

// ---------------------------------------------------------------------------- 4

test('4. Might Is Right / Paired Krumpas / Tide of Muscle / Get Out da Way!', () => {
  fresh(P_FIGHT);
  place('U_WARBOSS_A', 10, 30);
  place('U_BOYZ_C', 20, 30);
  let m = mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(m.attacks === 0 && m.strength === 0, 'Might Is Right: no charge — no bonus');
  F('U_WARBOSS_A').charged_this_turn = true;
  m = mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(m.attacks === 3 && m.strength === 2, 'Might Is Right: charged — melee +3 A, +2 S');
  assert.equal(mods('U_WARBOSS_A', 'U_CUSTODIAN_GUARD_A', false).attacks, 0, 'Might Is Right: ranged unaffected');
  const wid = firstWeapon('U_WARBOSS_A', false);
  place('U_CUSTODIAN_GUARD_A', 10, 31.6);
  const act = { type: 'FIGHT', actor_unit_id: 'U_WARBOSS_A', payload: { assignments: [{ attacker: 'U_WARBOSS_A', target: 'U_CUSTODIAN_GUARD_A', weapon: wid }] } };
  const melee = (): Dict => {
    const board = cloneValue(S);
    return resolveMeleeAttacks(createAttackEnv(ctx, board, LOADOUT), cloneValue(act), board, new GodotRng(5n));
  };
  const resB = melee();
  delete F('U_WARBOSS_A').charged_this_turn;
  const resA = melee();
  const att = (res: Dict): number => (res.dice ?? []).filter((d: Dict) => d.context === 'hit_roll_melee').reduce((n: number, d: Dict) => n + Number(d.total_attacks ?? 0), 0);
  assert.equal(att(resB), att(resA) + 3, `A/B melee (seed 5): charged Warboss makes 3 more attacks (${wid})`);
  U('U_NOBZ_A').meta.abilities.push({ name: 'Paired Krumpas', type: 'Wargear' });
  place('U_NOBZ_A', 10, 20);
  const pk = mods('U_NOBZ_A', 'U_CUSTODIAN_GUARD_A', true, 'Kustom Krumpa');
  assert.ok(pk.hit_reroll === 'failed' && pk.wound_reroll === 'failed', 'Paired Krumpas: Kustom Krumpa re-rolls hits and wounds');
  const pk2 = mods('U_NOBZ_A', 'U_CUSTODIAN_GUARD_A', true, 'Big Choppa');
  assert.ok(pk2.hit_reroll === '' && pk2.wound_reroll === '', 'Paired Krumpas: other weapons unaffected');
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).lethal, 'Tide of Muscle: not charged — no [LETHAL HITS]');
  F('U_BOYZ_C').charged_this_turn = true;
  assert.ok(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).lethal, 'Tide of Muscle: charged, Fight phase — melee [LETHAL HITS]');
  phase(P_SHOOT);
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true).lethal, 'Tide of Muscle: only in the Fight phase');
  assert.ok(C.chargeMovesThroughModels(S, 'U_NOBZ_A'), 'Get Out da Way!: detected on Nobz');
  assert.ok(!C.chargeMovesThroughModels(S, 'U_BOYZ_C'), 'Get Out da Way!: not on Boyz');
});

// ---------------------------------------------------------------------------- 5

test("5. Arrogant Invulnerability / Krumpin' Time", () => {
  fresh(P_FIGHT);
  place('U_MEGANOBZ_B', 10, 30);
  assert.equal(C.defenceMods(E(), U('U_MEGANOBZ_B'), false).ap_worsen, 1, 'Arrogant Invulnerability: incoming AP worsened by 1');
  assert.ok(getEffectWorsenAp(U('U_MEGANOBZ_B'), E()) >= 1, 'EffectPrimitives.get_effect_worsen_ap reads it');
  const wid = firstWeapon('U_CUSTODIAN_GUARD_A', false);
  const prof = W.getWeaponProfile(wid, S, WT) as Dict;
  const sr = prepareMeleeSaveResolution(createAttackEnv(ctx, S, LOADOUT), 1, 'U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', prof, S);
  assert.ok(Number(prof.ap ?? 0) === 0 || Number(sr.ap ?? 99) === worsenAp(Number(prof.ap ?? 0), 1), `A/B save AP: Custodian ${wid} AP ${prof.ap} -> ${sr.ap} vs Meganobz`);
  assert.ok(!mods('U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', true).hit_plus, "Krumpin' Time: not riled up — no bonus");
  F('U_MEGANOBZ_B').ork11e_riled_up = true;
  assert.ok(mods('U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', true).hit_plus, "Krumpin' Time: riled up in the Fight phase — +1 to hit");
  phase(P_SHOOT);
  assert.ok(!mods('U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', false).hit_plus, "Krumpin' Time: not in the Shooting phase");
});

// ---------------------------------------------------------------------------- 6

test('6. Kustom Force Field / More Dakka / Kustom Dakka / Even More Dakka', () => {
  fresh(P_SHOOT);
  place('U_MEGANOBZ_B', 10, 30);
  place('U_BIG_MEK_IN_MEGA_ARMOUR_A', 10, 32);
  attach('U_BIG_MEK_IN_MEGA_ARMOUR_A', 'U_MEGANOBZ_B');
  assert.equal(C.defenceMods(E(), U('U_MEGANOBZ_B'), false).invuln, 4, 'Kustom Force Field: the whole attached unit has a 4+ invuln vs ranged');
  assert.equal(C.defenceMods(E(), U('U_MEGANOBZ_B'), true).invuln, 0, 'Kustom Force Field: not vs melee');
  assert.equal(getEffectInvuln(U('U_MEGANOBZ_B'), E()), 4, 'EffectPrimitives.get_effect_invuln (Shooting phase) = 4');
  const m = mods('U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(m.ignores_cover, 'More Dakka: ranged [IGNORES COVER]');
  assert.equal(m.sustained, 0, 'More Dakka: not riled up — no [SUSTAINED HITS]');
  F('U_MEGANOBZ_B').ork11e_riled_up = true;
  assert.equal(mods('U_MEGANOBZ_B', 'U_CUSTODIAN_GUARD_A', false).sustained, 1, 'More Dakka: riled up — ranged [SUSTAINED HITS 1]');
  place('U_MEK_A', 20, 30);
  assert.ok(mods('U_MEK_A', 'U_CUSTODIAN_GUARD_A', false).ignores_cover, 'Kustom Dakka (Mek): ranged [IGNORES COVER]');
  assert.ok(!mods('U_MEK_A', 'U_CUSTODIAN_GUARD_A', true).ignores_cover, 'Kustom Dakka: melee unaffected');
  place('U_BIG_MEK_DAKKARIG_A', 30, 30);
  assert.equal(mods('U_BIG_MEK_DAKKARIG_A', 'U_CUSTODIAN_GUARD_A', false).sustained, 0, 'Even More Dakka: not riled up — nothing');
  F('U_BIG_MEK_DAKKARIG_A').ork11e_riled_up = true;
  assert.equal(mods('U_BIG_MEK_DAKKARIG_A', 'U_CUSTODIAN_GUARD_A', false).sustained, 1, 'Even More Dakka: riled up — [SUSTAINED HITS 1]');
  place('U_NAZDREG_A', 40, 30);
  assert.ok(mods('U_NAZDREG_A', 'U_CUSTODIAN_GUARD_A', false).ignores_cover, "Nazdreg's Know-wotz: ranged [IGNORES COVER]");
});

// ---------------------------------------------------------------------------- 7

test("7. Prophet of da Great Waaagh! / Da Grand Warlord's Ladz", () => {
  fresh(P_FIGHT);
  place('U_GHAZGHKULL_THRAKA_A', 20, 20);
  place('U_BOYZ_C', 20, 24);
  place('U_BOYZ_D', 20, 40);
  const m = mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(m.hit_plus && m.wound_plus, 'Prophet aura: ORKS unit within 6" — melee +1 hit and +1 wound');
  const m2 = mods('U_BOYZ_D', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(!m2.hit_plus && !m2.wound_plus, 'Prophet aura: unit beyond 6" — nothing');
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false).wound_plus, 'Prophet aura: ranged attacks unaffected');
  assert.ok(mods('U_GHAZGHKULL_THRAKA_A', 'U_CUSTODIAN_GUARD_A', true).wound_plus, 'Prophet aura: Ghazghkull is within his own aura');
  place('U_BOYZ_C', 20, 40);
  place('U_BOYZ_D', 30, 50);
  assert.ok(!C.conditionalLoneOperative(E(), U('U_GHAZGHKULL_THRAKA_A')), "Da Grand Warlord's Ladz: no ORKS INFANTRY within 3\" — no Lone Operative");
  place('U_BOYZ_C', 20, 21.5);
  assert.ok(hasLoneOperative(U('U_GHAZGHKULL_THRAKA_A'), { unitHas, env: E() }), "Da Grand Warlord's Ladz: Boyz within 3\" — Lone Operative (RulesEngine.has_lone_operative)");
  attach('U_GHAZGHKULL_THRAKA_A', 'U_MEGANOBZ_B');
  place('U_MEGANOBZ_B', 20, 19);
  place('U_BOYZ_C', 20, 40);
  assert.ok(!C.conditionalLoneOperative(E(), U('U_GHAZGHKULL_THRAKA_A')), '...his own bodyguard does not count');
});

// ---------------------------------------------------------------------------- 8

test('8. Support Shokka / Boss of da Hunt / Beast Snagga Following / Speednob Support', () => {
  fresh(P_SHOOT);
  const lo = (id: string): boolean => hasLoneOperative(U(id), { unitHas, env: E() });
  place('U_BIG_MEK_WITH_SHOKK_ATTACK_GUN_A', 10, 10);
  assert.ok(!lo('U_BIG_MEK_WITH_SHOKK_ATTACK_GUN_A'), 'Support Shokka: alone — no Lone Operative');
  place('U_BOYZ_C', 10, 12);
  assert.ok(lo('U_BIG_MEK_WITH_SHOKK_ATTACK_GUN_A'), 'Support Shokka: within 3" of Boyz — Lone Operative');
  place('U_BEASTBOSS_ON_SQUIGOSAUR_A', 30, 10);
  place('U_MOZROG_SKRAGBAD_A', 40, 30);
  assert.ok(!C.conditionalLoneOperative(E(), U('U_BEASTBOSS_ON_SQUIGOSAUR_A')), 'Boss of da Hunt: alone — no');
  place('U_BEAST_SNAGGA_BOYZ_B', 30, 13);
  assert.ok(C.conditionalLoneOperative(E(), U('U_BEASTBOSS_ON_SQUIGOSAUR_A')), 'Boss of da Hunt: within 3" of Beast Snagga Boyz — Lone Operative');
  assert.ok(!C.conditionalLoneOperative(E(), U('U_MOZROG_SKRAGBAD_A')), 'Beast Snagga Following: Mozrog away from every BEAST SNAGGA unit — no');
  place('U_MOZROG_SKRAGBAD_A', 34, 15.5);
  assert.ok(C.conditionalLoneOperative(E(), U('U_MOZROG_SKRAGBAD_A')), 'Beast Snagga Following: within 3" of Beast Snagga Boyz — Lone Operative');
  place('U_WARTRAKKS_A', 10, 30);
  assert.ok(!C.conditionalLoneOperative(E(), U('U_WARTRAKKS_A')), 'Speednob Support: alone — no');
  place('U_WARBIKERS_A', 10, 32);
  assert.ok(C.conditionalLoneOperative(E(), U('U_WARTRAKKS_A')), 'Speednob Support: each model within 3" of Speed Freeks — Lone Operative');
});

// ---------------------------------------------------------------------------- 9

test('9. Rokkit Charge / Warpath', () => {
  fresh(P_FIGHT);
  place('U_STORMBOYZ_A', 10, 30);
  const c = { phase: 'fight', unit_id: 'U_STORMBOYZ_A' };
  assert.ok(isEmpty(offer(1, 'unit_selected_to_fight', c, 'rokkit_charge')), 'Rokkit Charge: not charged — not offered');
  F('U_STORMBOYZ_A').charged_this_turn = true;
  assert.ok(!isEmpty(offer(1, 'unit_selected_to_fight', c, 'rokkit_charge')), 'Rokkit Charge: charged — offered');
  let r = useAb(1, 'rokkit_charge', 'U_STORMBOYZ_A', 'unit_selected_to_fight', c);
  const m = mods('U_STORMBOYZ_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(r.success && m.attacks === 1 && m.strength === 1 && F('U_STORMBOYZ_A').effect_grant_hazardous_melee, 'Rokkit Charge: melee +1 A, +1 S and [HAZARDOUS]');
  assert.ok(isEmpty(offer(1, 'unit_selected_to_fight', c, 'rokkit_charge')), 'Rokkit Charge: not offered twice');
  transition(P_FIGHT, 11);
  assert.ok(!(OA.F_ROKKIT_CHARGE in F('U_STORMBOYZ_A')) && !F('U_STORMBOYZ_A').effect_grant_hazardous_melee, 'Rokkit Charge expires with the phase (and its [HAZARDOUS] grant)');
  fresh(P_FIGHT);
  place('U_WEIRDBOY_A', 10, 30);
  place('U_KILL_RIG_A', 30, 30);
  const cw = { phase: 'fight', unit_id: 'U_WEIRDBOY_A' };
  assert.ok(!isEmpty(offer(1, 'unit_selected_to_fight', cw, 'warpath')), 'Warpath offered on the Weirdboy when selected to fight');
  seedWhere(1, (x) => x[0] >= 2);
  r = useAb(1, 'warpath', 'U_WEIRDBOY_A', 'unit_selected_to_fight', cw);
  const mw = mods('U_WEIRDBOY_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(r.success && mw.wound_reroll === 'ones' && mw.psychic, 'Warpath (Weirdboy): melee re-roll wound rolls of 1 + [PSYCHIC]');
  assert.ok(!F('U_WEIRDBOY_A').battle_shocked, 'psychic roll 2+: not battle-shocked');
  assert.ok(isEmpty(offer(1, 'unit_selected_to_fight', cw, 'warpath')), 'Warpath: not offered again this phase');
  const ck = { phase: 'fight', unit_id: 'U_KILL_RIG_A' };
  r = useAb(1, 'warpath', 'U_KILL_RIG_A', 'unit_selected_to_fight', ck);
  const mk = mods('U_KILL_RIG_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(r.success && mk.lethal && mk.psychic, 'Warpath (Kill Rig, Wurrboy): melee [LETHAL HITS] + [PSYCHIC]');
  const seed1 = seedWhere(1, (x) => x[0] === 1);
  fresh(P_FIGHT);
  place('U_WEIRDBOY_A', 10, 30);
  setTestSeed(seed1);
  r = useAb(1, 'warpath', 'U_WEIRDBOY_A', 'unit_selected_to_fight', cw);
  assert.ok(r.success && F('U_WEIRDBOY_A').battle_shocked && mods('U_WEIRDBOY_A', 'U_CUSTODIAN_GUARD_A', true).wound_reroll === 'ones', 'psychic roll of 1: the unit is battle-shocked (effect still applies)');
  assert.ok(isEmpty(offer(1, 'unit_selected_to_fight', cw, 'warpath')), 'battle-shocked: Warpath not offered');
  setTestSeed(-1);
});

// ---------------------------------------------------------------------------- 10

test("10. Krushin' Impetus / Intimidating Motivation / Get Back in da Race! / Keep Huntin'!", () => {
  fresh(P_CHG);
  place('U_WARBOSS_IN_MEGA_ARMOUR_A', 10, 51);
  place('U_CUSTODIAN_GUARD_A', 9, 52.4);
  const c = { phase: 'charge', unit_id: 'U_WARBOSS_IN_MEGA_ARMOUR_A' };
  assert.ok(secondaryIds(offer(1, 'unit_ended_charge_move', c, 'krushin_impetus'), 'U_WARBOSS_IN_MEGA_ARMOUR_A').includes('U_CUSTODIAN_GUARD_A'), "Krushin' Impetus offered with the engaged enemy");
  const w0 = woundsLeft('U_CUSTODIAN_GUARD_A');
  seedWhere(1, (x) => x[0] >= 3);
  let r = useAb(1, 'krushin_impetus', 'U_WARBOSS_IN_MEGA_ARMOUR_A', 'unit_ended_charge_move', c, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && woundsLeft('U_CUSTODIAN_GUARD_A') === w0 - 1, `Krushin' Impetus: one D6 per engaged model, 3+ = 1 MW (${w0} -> ${woundsLeft('U_CUSTODIAN_GUARD_A')})`);
  setTestSeed(-1);
  place('U_CUSTODIAN_GUARD_A', 30, 52);
  assert.ok(isEmpty(offer(1, 'unit_ended_charge_move', c, 'krushin_impetus')), "Krushin' Impetus: nothing engaged — not offered");
  fresh(P_MOV);
  place('U_WARBOSS_A', 10, 30);
  place('U_BOYZ_C', 10, 33);
  F('U_BOYZ_C').battle_shocked = true;
  const c2 = { phase: 'movement', unit_id: 'U_WARBOSS_A', move_type: 'normal' };
  assert.ok(secondaryIds(offer(1, 'unit_selected_to_move', c2, 'intimidating_motivation'), 'U_WARBOSS_A').includes('U_BOYZ_C'), 'Intimidating Motivation: offered at the start of the move (friendly ORKS within 6")');
  assert.ok(!isEmpty(offer(1, 'unit_ended_normal_move', c2, 'intimidating_motivation')), 'Intimidating Motivation: also at the end of a normal move');
  r = useAb(1, 'intimidating_motivation', 'U_WARBOSS_A', 'unit_selected_to_move', c2, 'U_BOYZ_C');
  assert.ok(r.success && !F('U_BOYZ_C').battle_shocked && OA.groupRiledUp(S, 'U_BOYZ_C'), 'USE: Boyz no longer battle-shocked and riled up');
  place('U_NAZDREG_A', 24, 30);
  const cn = { phase: 'movement', unit_id: 'U_NAZDREG_A', move_type: 'normal' };
  assert.ok(isEmpty(offer(1, 'unit_selected_to_move', cn, 'intimidating_motivation')), "once per battle round PER ARMY: Nazdreg's Intimidating Motivation not offered");
  transition(P_MOV, P_SHOOT);
  assert.ok(OA.groupRiledUp(S, 'U_BOYZ_C'), 'still riled up later this turn');
  phase(P_CMD, 2);
  transition(11, P_CMD);
  assert.ok(OA.groupRiledUp(S, 'U_BOYZ_C'), "still riled up in the opponent's turn");
  S.meta.battle_round = 3;
  phase(P_CMD, 1);
  transition(11, P_CMD);
  assert.ok(!OA.groupRiledUp(S, 'U_BOYZ_C'), 'riled up ends at the start of your next turn');
  phase(P_MOV, 1);
  assert.ok(!isEmpty(offer(1, 'unit_selected_to_move', c2, 'intimidating_motivation')) && !isEmpty(offer(1, 'unit_selected_to_move', cn, 'intimidating_motivation')), 'next battle round: offered again (Nazdreg too)');
  fresh(P_MOV);
  place('U_DEFFKILLA_WARTRIKE_A', 10, 30);
  place('U_WARBIKERS_A', 10, 33);
  place('U_BOYZ_C', 14, 30);
  const opts = secondaryIds(offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_DEFFKILLA_WARTRIKE_A', move_type: 'normal' }, 'get_back_in_da_race'), 'U_DEFFKILLA_WARTRIKE_A');
  assert.ok(opts.includes('U_WARBIKERS_A') && !opts.includes('U_BOYZ_C'), `Get Back in da Race!: SPEED FREEKS options only (${opts})`);
  place('U_BEASTBOSS_A', 30, 30);
  place('U_BEAST_SNAGGA_BOYZ_B', 30, 33);
  const opts2 = secondaryIds(offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_BEASTBOSS_A', move_type: 'normal' }, 'keep_huntin'), 'U_BEASTBOSS_A');
  assert.ok(opts2.includes('U_BEAST_SNAGGA_BOYZ_B') && !opts2.includes('U_BOYZ_C'), `Keep Huntin'!: BEAST SNAGGA options only (${opts2})`);
});

// ---------------------------------------------------------------------------- 11

test('11. Clever Know-wotz', () => {
  fresh(P_MOV);
  place('U_MEK_A', 10, 30);
  place('U_GUNWAGON_A', 10, 32);
  wound('U_GUNWAGON_A', 4);
  const w0 = woundsLeft('U_GUNWAGON_A');
  const c = { phase: 'movement', unit_id: 'U_MEK_A', move_type: 'normal' };
  assert.ok(secondaryIds(offer(1, 'unit_selected_to_move', c, 'clever_know_wotz'), 'U_MEK_A').includes('U_GUNWAGON_A'), 'offered with the ORKS VEHICLE within 3"');
  const r = useAb(1, 'clever_know_wotz', 'U_MEK_A', 'unit_selected_to_move', c, 'U_GUNWAGON_A');
  assert.ok(r.success && woundsLeft('U_GUNWAGON_A') > w0 && woundsLeft('U_GUNWAGON_A') <= w0 + 3, `heals D3 wounds (${w0} -> ${woundsLeft('U_GUNWAGON_A')})`);
  assert.ok(mods('U_GUNWAGON_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'its attacks have +1 to hit');
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c, 'clever_know_wotz')), 'once per phase per Mek');
  place('U_STOMPA_B', 14, 30);
  transition(P_MOV, P_SHOOT);
  assert.ok(mods('U_GUNWAGON_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, '+1 to hit survives into the Shooting phase');
  S.meta.battle_round = 3;
  transition(P_CMD, P_MOV);
  assert.ok(!mods('U_GUNWAGON_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, '+1 to hit ends at the start of your next Movement phase');
  assert.ok(!secondaryIds(offer(1, 'unit_selected_to_move', c, 'clever_know_wotz'), 'U_MEK_A').includes('U_STOMPA_B'), 'TITANIC vehicles are not eligible');
});

// ---------------------------------------------------------------------------- 12

test('12. Makari, Hoist Dat Banner!', () => {
  fresh(P_MOV, 1, 2);
  place('U_GHAZGHKULL_THRAKA_A', 10, 10);
  place('U_BOYZ_C', 10, 30);
  place('U_BOYZ_D', 30, 30);
  place('U_MEGANOBZ_B', 40, 30);
  const c = { phase: 'movement' };
  assert.ok(!isEmpty(offer(1, 'movement_phase_start', c, 'makari')), 'offered at the start of the Movement phase');
  let r = useAb(1, 'makari', 'U_GHAZGHKULL_THRAKA_A', 'movement_phase_start', c, 'U_BOYZ_C');
  assert.ok(r.success && OA.groupRiledUp(S, 'U_BOYZ_C') && r.followup?.type === 'ork11e_reoffer', '1st pick riled up + re-offer follow-up');
  const o = offer(1, 'movement_phase_start', c, 'makari');
  assert.ok(!isEmpty(o) && !secondaryIds(o, 'U_GHAZGHKULL_THRAKA_A').includes('U_BOYZ_C'), '2nd pick offered (battle round 2), the 1st is no option');
  r = useAb(1, 'makari', 'U_GHAZGHKULL_THRAKA_A', 'movement_phase_start', c, 'U_BOYZ_D');
  assert.ok(r.success && OA.groupRiledUp(S, 'U_BOYZ_D'), '2nd pick riled up');
  assert.ok(isEmpty(offer(1, 'movement_phase_start', c, 'makari')), 'no 3rd pick in battle round 2');
  S.meta.battle_round = 4;
  assert.ok(isEmpty(offer(1, 'movement_phase_start', c, 'makari')), 'once per battle');
});

// ---------------------------------------------------------------------------- 13

const STRAT_RULES = {
  is_unit_engaged: (id: string, board: Dict) => isUnitEngaged(id, board),
  unit_has_ranged_weapon_11e: (id: string, board: Dict) => {
    const ws = W.getUnitWeapons(id, board, LOADOUT);
    for (const mid of Object.keys(ws)) for (const wid of ws[mid]) if (String((W.getWeaponProfile(String(wid), board, WT) as Dict).type ?? '').toLowerCase() !== 'melee') return true;
    return false;
  },
} as unknown as StratagemRules;

test("13. Found 'Em! / Drive-by Skorchin'", () => {
  fresh(P_MOV);
  place('U_KOMMANDOS_A', 10, 40);
  place('U_CUSTODIAN_GUARD_A', 10, 48);
  const c = { phase: 'movement', unit_id: 'U_KOMMANDOS_A', move_type: 'normal' };
  const baseDet = detectionRangeBaseInches(U('U_CUSTODIAN_GUARD_A'));
  let r = useAb(1, 'found_em', 'U_KOMMANDOS_A', 'unit_selected_to_move', c, 'U_CUSTODIAN_GUARD_A');
  const det = detectionRangeInchesFor(U('U_CUSTODIAN_GUARD_A').models[0], U('U_CUSTODIAN_GUARD_A'), U('U_KOMMANDOS_A').models[0], S, { memo: createTargetingMemo(), env: E() });
  assert.ok(r.success && Math.abs(det - (baseDet + 3.0)) < 1e-6, `Found 'Em!: target +3" detection range (TerrainManager) ${det} vs base ${baseDet}`);
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c, 'found_em')), "Found 'Em!: once per phase");
  transition(P_MOV, P_SHOOT);
  assert.equal(C.detectionRangeBonus(E(), U('U_CUSTODIAN_GUARD_A')), 3.0, 'still +3" later this turn');
  transition(11, P_CMD);
  assert.equal(C.detectionRangeBonus(E(), U('U_CUSTODIAN_GUARD_A')), 0.0, 'ends at the end of the turn');
  fresh(P_MOV);
  place('U_WARBUGGIES_A', 10, 44);
  place('U_CUSTODIAN_GUARD_A', 10, 48);
  const c2 = { phase: 'movement', unit_id: 'U_WARBUGGIES_A', move_type: 'normal' };
  assert.ok(secondaryIds(offer(1, 'unit_ended_normal_move', c2, 'drive_by_skorchin'), 'U_WARBUGGIES_A').includes('U_CUSTODIAN_GUARD_A'), "Drive-by Skorchin': non-MONSTER/VEHICLE enemy within 6\" offered");
  r = useAb(1, 'drive_by_skorchin', 'U_WARBUGGIES_A', 'unit_ended_normal_move', c2, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && C.blocksFireOverwatch(S, 'U_CUSTODIAN_GUARD_A'), 'the enemy cannot be targeted with Fire Overwatch');
  const owA = fireOverwatchShooterReason11e(ctx, S, STRAT_RULES, 2, 'U_CUSTODIAN_GUARD_A');
  const owB = fireOverwatchShooterReason11e(ctx, S, STRAT_RULES, 2, 'U_CUSTODIAN_GUARD_B');
  assert.ok(owA.startsWith("Drive-by Skorchin'") && owB === '', `StratagemManager's 11e Fire Overwatch target check refuses it (other Custodians still eligible) A: '${owA}' / B: '${owB}'`);
});

// ---------------------------------------------------------------------------- 14

test('14. Gut Hatch / Idol of Belligerence / Beastscent', () => {
  fresh(P_MOV);
  place('U_MORKANAUT_A', 10, 30);
  const c = { phase: 'movement', unit_id: 'U_MORKANAUT_A' };
  assert.ok(isEmpty(offer(1, 'unit_ended_normal_move', c, 'gut_hatch')), 'Gut Hatch: nobody embarked — not offered');
  embark('U_BOYZ_C', 'U_MORKANAUT_A');
  const r = useAb(1, 'gut_hatch', 'U_MORKANAUT_A', 'unit_ended_normal_move', c);
  assert.ok(r.success && r.followup?.type === 'assault_disembark', 'Gut Hatch: assault_disembark follow-up');
  place('U_STOMPA_B', 30, 30);
  embark('U_BOYZ_D', 'U_STOMPA_B');
  const d = applyD(A.onDisembark(E(), 'U_BOYZ_D', 'U_STOMPA_B'));
  assert.ok(d.length > 0 && OA.groupRiledUp(S, 'U_BOYZ_D'), 'Idol of Belligerence: the disembarking unit is riled up');
  assert.equal(F('U_BOYZ_D')[OA.F_RILED]?.until, 'start_of_your_next_turn', '...until the start of your next turn');
  phase(P_MOV, 2);
  place('U_BOYZ_C', 40, 30);
  assert.equal(A.onDisembark(E(), 'U_BOYZ_C', 'U_STOMPA_B').length, 0, "Idol: not in the opponent's turn");
  phase(P_MOV, 1);
  place('U_KILL_RIG_A', 10, 45);
  embark('U_NOBZ_A', 'U_KILL_RIG_A');
  applyD(A.onDisembark(E(), 'U_NOBZ_A', 'U_KILL_RIG_A'));
  assert.ok(mods('U_NOBZ_A', 'U_GUNWAGON_A', true).wound_plus || mods('U_NOBZ_A', 'U_STOMPA_B', true).wound_plus || OA.F_BEASTSCENT in F('U_NOBZ_A'), 'Beastscent: disembarking unit +1 to wound vs MONSTER/VEHICLE');
  assert.ok(!mods('U_NOBZ_A', 'U_CUSTODIAN_GUARD_A', true).wound_plus, 'Beastscent: not vs INFANTRY');
});

// ---------------------------------------------------------------------------- 15

test("15. Supreme Kunnin'", () => {
  fresh(P_MOV, 2);
  place('U_NAZDREG_A', 10, 40);
  place('U_CUSTODIAN_GUARD_A', 10, 46);
  const c = { phase: 'movement', enemy_unit_id: 'U_CUSTODIAN_GUARD_A' };
  let o = offer(1, 'enemy_ended_move', c, 'supreme_kunnin');
  assert.deepEqual(offerUnits(o), ['U_NAZDREG_A'], "offered when an enemy ends a move within 8\" (opponent's turn)");
  assert.equal((o.targets?.[0]?.variants ?? []).length, 1, 'variants: D6" only while not riled up');
  F('U_NAZDREG_A').ork11e_riled_up = true;
  o = offer(1, 'enemy_ended_move', c, 'supreme_kunnin');
  assert.equal((o.targets?.[0]?.variants ?? []).length, 2, 'riled up: the 5" option too');
  const r = useAb(1, 'supreme_kunnin', 'U_NAZDREG_A', 'enemy_ended_move', c, '', 'riled5');
  assert.ok(r.success && r.followup.type === 'reactive_normal_move' && Number(r.followup.max_inches) === 5.0, 'USE: reactive normal move follow-up of up to 5"');
  assert.ok(isEmpty(offer(1, 'enemy_ended_move', c, 'supreme_kunnin')), 'once per phase per army');
  phase(P_MOV, 1);
  assert.equal(A.targets(E(), 'supreme_kunnin', 1, 'enemy_ended_move', c).length, 0, 'not in your own turn');
});

// ---------------------------------------------------------------------------- 16

test("16. Kunnin' Infiltrator / Aerial Manoover", () => {
  fresh(P_FIGHT, 2);
  place('U_DEFFKOPTAS_A', 10, 30);
  const c = { phase: 'fight' };
  assert.ok(offerUnits(offer(1, 'fight_phase_end', c, 'aerial_manoover')).includes('U_DEFFKOPTAS_A'), "Aerial Manoover: end of the opponent's Fight phase, unengaged — offered");
  const r = useAb(1, 'aerial_manoover', 'U_DEFFKOPTAS_A', 'fight_phase_end', c);
  assert.ok(r.success && Number(U('U_DEFFKOPTAS_A').status ?? 0) === 7, 'Aerial Manoover: placed in strategic reserves');
  place('U_BOSS_SNIKROT_A', 30, 30);
  assert.ok(!offerUnits(offer(1, 'fight_phase_end', c, 'kunnin_infiltrator')).includes('U_BOSS_SNIKROT_A'), "Kunnin' Infiltrator: not hidden (no dense terrain) — not offered");
  phase(P_FIGHT, 1);
  assert.ok(isEmpty(offer(1, 'fight_phase_end', c, 'aerial_manoover')), 'not in your own Fight phase');
});

// ---------------------------------------------------------------------------- 17

test('17. Burna Bomb / Boom Bomb', () => {
  fresh(P_FIGHT, 2);
  place('U_BURNA_BOMMER_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 50);
  const c = { phase: 'fight' };
  assert.ok(secondaryIds(offer(1, 'fight_phase_end', c, 'burna_bomb'), 'U_BURNA_BOMMER_A').includes('U_CUSTODIAN_GUARD_A'), "Burna Bomb offered (end of the opponent's Fight phase, visible enemy within 36\")");
  seedWhere(1, (x) => x[0] >= 2);
  let w0 = woundsLeft('U_CUSTODIAN_GUARD_A');
  let r = useAb(1, 'burna_bomb', 'U_BURNA_BOMMER_A', 'fight_phase_end', c, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && woundsLeft('U_CUSTODIAN_GUARD_A') < w0, 'Burna Bomb (2+): D3 mortal wounds');
  const cg = U('U_CUSTODIAN_GUARD_A');
  assert.ok(C.cannotBeHidden(S, cg) && !isModelHidden(cg.models[0], cg, S, { memo: createTargetingMemo(), env: E() }), '...the unit cannot be hidden');
  phase(P_SHOOT, 1);
  place('U_BOYZ_C', 10, 40);
  assert.ok(mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false).ignores_cover, "...ranged attacks against it have [IGNORES COVER] (Burna-bommer's player)");
  transition(P_FIGHT, P_CMD);
  assert.ok(C.cannotBeHidden(S, U('U_CUSTODIAN_GUARD_A')), "...still active during the user's next turn");
  phase(P_CMD, 2);
  transition(11, P_CMD);
  assert.ok(!C.cannotBeHidden(S, U('U_CUSTODIAN_GUARD_A')), "...ends after the user's next turn");
  setTestSeed(-1);
  fresh(P_FIGHT, 2);
  place('U_BLITZA_BOMMER_A', 10, 30);
  place('U_CUSTODIAN_GUARD_A', 10, 50);
  w0 = woundsLeft('U_CUSTODIAN_GUARD_A');
  r = useAb(1, 'boom_bomb', 'U_BLITZA_BOMMER_A', 'fight_phase_end', c, 'U_CUSTODIAN_GUARD_A');
  assert.ok(r.success && woundsLeft('U_CUSTODIAN_GUARD_A') < w0, 'Boom Bomb: always inflicts mortal wounds (D3 / 3 / D3+3)');
  assert.ok(!offerUnits(offer(1, 'fight_phase_end', c, 'boom_bomb')).includes('U_BLITZA_BOMMER_A'), 'Boom Bomb: one drop per phase (the trigger happens once)');
  delete F('U_BLITZA_BOMMER_A')[OA.F_USES];
  assert.ok(offerUnits(offer(1, 'fight_phase_end', c, 'boom_bomb')).includes('U_BLITZA_BOMMER_A'), 'Boom Bomb: offered again once the use is cleared (control)');
  place('U_CUSTODIAN_GUARD_A', 10, 58);
  place('U_BLITZA_BOMMER_A', 10, 30);
  assert.ok(!secondaryIds(offer(1, 'fight_phase_end', c, 'boom_bomb'), 'U_BLITZA_BOMMER_A').includes('U_CUSTODIAN_GUARD_A'), 'Boom Bomb: enemy beyond 24" — not an option');
});

// ---------------------------------------------------------------------------- 18

test("18. Rokkit Barrage / Squig Barrage / Bust 'Em / Madcap Artillery", () => {
  fresh(P_SHOOT);
  place('U_TANKBUSTAS_A', 10, 30);
  const c = { phase: 'shooting', unit_id: 'U_TANKBUSTAS_A', hit_unit_ids: ['U_CUSTODIAN_GUARD_A', 'U_CUSTODIAN_GUARD_B'] };
  assert.equal(secondaryIds(offer(1, 'unit_has_shot', c, 'rokkit_barrage'), 'U_TANKBUSTAS_A').length, 2, 'Rokkit Barrage: 2 units hit — offered with both');
  assert.ok(useAb(1, 'rokkit_barrage', 'U_TANKBUSTAS_A', 'unit_has_shot', c, 'U_CUSTODIAN_GUARD_B').success, 'USE: the selected unit makes a battle-shock roll');
  assert.ok(isEmpty(offer(1, 'unit_has_shot', c, 'rokkit_barrage')), 'once per phase');
  fresh(P_SHOOT);
  place('U_TANKBUSTAS_A', 10, 30);
  const ld = C.bestLeadership(E(), 'U_CUSTODIAN_GUARD_A');
  seedWhere(2, (x) => x[0] + x[1] - 1 < ld && x[0] + x[1] >= ld);
  const diffs = applyD(A.afterUnitShot(E(), 'U_TANKBUSTAS_A', ['U_CUSTODIAN_GUARD_A']));
  assert.ok(F('U_CUSTODIAN_GUARD_A').battle_shocked, `1 unit hit: Rokkit Barrage resolves automatically (a roll that passes at +0 fails at -1) ${JSON.stringify(diffs)}`);
  setTestSeed(-1);
  fresh(P_SHOOT);
  place('U_RUKKATRUKK_SQUIGBUGGIES_A', 10, 30);
  applyD(A.afterUnitShot(E(), 'U_RUKKATRUKK_SQUIGBUGGIES_A', ['U_CUSTODIAN_GUARD_A']));
  place('U_BOYZ_C', 10, 20);
  assert.ok(attackModsGodot(U('U_CUSTODIAN_GUARD_A'), U('U_BOYZ_C'), { name: 'x' }, true).hit_minus, "Squig Barrage: the hit unit's attacks have -1 to hit");
  fresh(P_SHOOT);
  place('U_WARTRAKKS_A', 10, 30);
  place('U_WARBIKERS_A', 20, 30);
  place('U_BOYZ_C', 30, 30);
  applyD(A.afterUnitShot(E(), 'U_WARTRAKKS_A', ['U_CUSTODIAN_GUARD_A']));
  assert.ok(mods('U_WARBIKERS_A', 'U_CUSTODIAN_GUARD_A', false).lethal, "Bust 'Em: SPEED FREEKS attacks vs it have [LETHAL HITS]");
  assert.ok(!mods('U_BOYZ_C', 'U_CUSTODIAN_GUARD_A', false).lethal, "Bust 'Em: other ORKS units do not");
  transition(11, P_CMD);
  assert.ok(!mods('U_WARBIKERS_A', 'U_CUSTODIAN_GUARD_A', false).lethal, "Bust 'Em: ends at the end of the turn");
  fresh(P_SHOOT);
  place('U_MEK_GUNZ_A', 10, 30);
  const mg = U('U_MEK_GUNZ_A');
  mg.meta.weapons = (mg.meta.weapons ?? []).filter((w: Dict) => String(w.name ?? '').toLowerCase().includes('traktor') || String(w.type ?? '').toLowerCase() === 'melee');
  applyD(A.afterUnitShot(E(), 'U_MEK_GUNZ_A', ['U_CUSTODIAN_GUARD_A']));
  assert.ok(C.cannotTakeToSkies(S, 'U_CUSTODIAN_GUARD_A'), `Madcap Artillery (Traktor Kannon): the hit unit is grounded — cannot take to the skies ${JSON.stringify(F('U_CUSTODIAN_GUARD_A')[OA.F_MADCAP] ?? null)}`);
  fresh(P_SHOOT);
  place('U_MEK_GUNZ_A', 10, 30);
  assert.equal(H.madcapEffect(E(), 'U_MEK_GUNZ_A'), '', 'Madcap Artillery: every option listed, no wargear — no single weapon, no effect');
  U('U_MEK_GUNZ_A').meta.wargear = ['1x Smasha Gun'];
  delete U('U_MEK_GUNZ_A')._loadout_version;
  for (const m of U('U_MEK_GUNZ_A').models) delete m.ranged_loadout;
  assert.equal(H.madcapEffect(E(), 'U_MEK_GUNZ_A'), 'smashed', "Madcap Artillery: wargear '1x Smasha Gun' — smashed");
  F('U_CUSTODIAN_GUARD_B')[OA.F_MADCAP] = { player: 1, effect: 'smashed' };
  assert.equal(C.moveModifier(E(), U('U_CUSTODIAN_GUARD_B')), -2.0, "Madcap 'smashed': -2\" M");
  F('U_CUSTODIAN_GUARD_C')[OA.F_MADCAP] = { player: 1, effect: 'zapped' };
  assert.equal(C.leadershipPenalty(E(), 'U_CUSTODIAN_GUARD_C'), 1, "Madcap 'zapped': -1 Ld (needs 1 more on the battle-shock roll)");
  F('U_CUSTODIAN_GUARD_C')[OA.F_MADCAP] = { player: 1, effect: 'wobbled' };
  assert.ok(attackModsGodot(U('U_CUSTODIAN_GUARD_C'), U('U_BOYZ_C'), { name: 'x' }, false).target_cover, "Madcap 'wobbled': its targets have the benefit of cover");
});

// ---------------------------------------------------------------------------- 19

test('19. Crude Surgery / Catch Dat Red Bit / Fix Dat Armour Up / Push Dat Bit Back In', () => {
  fresh(P_CMD);
  place('U_BOYZ_C', 10, 30);
  place('U_PAINBOY_A', 10, 31.5);
  attach('U_PAINBOY_A', 'U_BOYZ_C');
  for (const i of [8, 9]) {
    U('U_BOYZ_C').models[i].alive = false;
    U('U_BOYZ_C').models[i].current_wounds = 0;
  }
  const c = { phase: 'command' };
  let o = offer(1, 'battle_shock_step_start', c, 'crude_surgery');
  assert.ok(offerUnits(o).includes('U_PAINBOY_A') && (o.targets[0].variants ?? []).length === 2, 'Crude Surgery offered (wounds lost), with the Catch Dat Red Bit option');
  let r = useAb(1, 'crude_surgery', 'U_PAINBOY_A', 'battle_shock_step_start', c, '', 'heal3');
  assert.ok(r.success && alive('U_BOYZ_C') === 10, `heal 3: two destroyed Boyz return (1 wound each) ... ${alive('U_BOYZ_C')}`);
  assert.ok(isEmpty(offer(1, 'battle_shock_step_start', c, 'crude_surgery')), 'once per Command phase');
  fresh(P_CMD);
  place('U_BOYZ_C', 10, 30);
  place('U_PAINBOY_A', 10, 31.5);
  attach('U_PAINBOY_A', 'U_BOYZ_C');
  U('U_BOYZ_C').models[9].alive = false;
  transition(P_CMD, P_MOV);
  assert.equal(alive('U_BOYZ_C'), 10, 'not used in the window: heals 3 at the end of the Command phase');
  fresh(P_CMD);
  place('U_BOYZ_C', 10, 30);
  place('U_PAINBOY_A', 10, 31.5);
  attach('U_PAINBOY_A', 'U_BOYZ_C');
  for (let i = 4; i < 10; i++) U('U_BOYZ_C').models[i].alive = false;
  r = useAb(1, 'crude_surgery', 'U_PAINBOY_A', 'battle_shock_step_start', c, '', 'heal3_d3');
  assert.ok(r.success && alive('U_BOYZ_C') >= 8, `Catch Dat Red Bit: 3 + D3 models back (${alive('U_BOYZ_C')})`);
  S.meta.battle_round = 3;
  for (let i = 4; i < 10; i++) U('U_BOYZ_C').models[i].alive = false;
  o = offer(1, 'battle_shock_step_start', c, 'crude_surgery');
  assert.equal((o.targets[0].variants ?? []).length, 1, 'Catch Dat Red Bit: once per battle (only the plain option next turn)');
  fresh(P_CMD);
  place('U_BIG_MEK_IN_MEGA_ARMOUR_A', 10, 30);
  assert.ok(isEmpty(offer(1, 'battle_shock_step_start', c, 'fix_dat_armour_up')), 'Fix Dat Armour Up: no wounds lost — not offered');
  wound('U_BIG_MEK_IN_MEGA_ARMOUR_A', 4);
  const w0 = woundsLeft('U_BIG_MEK_IN_MEGA_ARMOUR_A');
  r = useAb(1, 'fix_dat_armour_up', 'U_BIG_MEK_IN_MEGA_ARMOUR_A', 'battle_shock_step_start', c);
  assert.ok(r.success && woundsLeft('U_BIG_MEK_IN_MEGA_ARMOUR_A') === w0 + 3, 'Fix Dat Armour Up: heals 3');
  wound('U_BIG_MEK_IN_MEGA_ARMOUR_A', 4);
  S.meta.battle_round = 3;
  assert.ok(isEmpty(offer(1, 'battle_shock_step_start', c, 'fix_dat_armour_up')), 'Fix Dat Armour Up: once per battle');
  fresh(P_CMD);
  place('U_PAINBOSS_A', 10, 30);
  place('U_BEAST_SNAGGA_BOYZ_B', 10, 34);
  U('U_BEAST_SNAGGA_BOYZ_B').models[9].alive = false;
  o = offer(1, 'battle_shock_step_start', c, 'push_dat_bit_back_in');
  assert.ok(secondaryIds(o, 'U_PAINBOSS_A').includes('U_BEAST_SNAGGA_BOYZ_B'), 'Push Dat Bit Back In: wounded BEAST SNAGGA unit within 6" offered');
  r = useAb(1, 'push_dat_bit_back_in', 'U_PAINBOSS_A', 'battle_shock_step_start', c, 'U_BEAST_SNAGGA_BOYZ_B');
  assert.ok(r.success && alive('U_BEAST_SNAGGA_BOYZ_B') === 10, 'heals 3 (the destroyed model returns)');
});

// ---------------------------------------------------------------------------- 20

test('20. Full Throttle', () => {
  fresh(P_CMD);
  place('U_WAZDAKKA_GUTSMEK_A', 10, 30);
  const c = { phase: 'command' };
  const o = offer(1, 'battle_shock_step_start', c, 'full_throttle');
  assert.ok(offerUnits(o).includes('U_WAZDAKKA_GUTSMEK_A') && (o.targets[0].variants ?? []).length >= 2, 'Full Throttle offered with the engines as options');
  let r = useAb(1, 'full_throttle', 'U_WAZDAKKA_GUTSMEK_A', 'battle_shock_step_start', c, '', 'turbo');
  assert.ok(r.success && F('U_WAZDAKKA_GUTSMEK_A').effect_advance_and_charge && F('U_WAZDAKKA_GUTSMEK_A').effect_fall_back_and_charge, 'Turbo Engine: advance / fall back and still charge');
  assert.ok(isEmpty(offer(1, 'battle_shock_step_start', c, 'shokk_attack_engine')), 'Shokk Attack Engine not available (Turbo chosen)');
  S.meta.battle_round = 3;
  transition(11, P_CMD);
  assert.ok(!F('U_WAZDAKKA_GUTSMEK_A').effect_advance_and_charge, 'ends at the start of your next Command phase');
  r = useAb(1, 'full_throttle', 'U_WAZDAKKA_GUTSMEK_A', 'battle_shock_step_start', c, '', 'shokk');
  assert.ok(r.success && C.engineOf(S, 'U_WAZDAKKA_GUTSMEK_A') === 'shokk', 'Shokk Attack Engine chosen');
  r = useAb(1, 'shokk_attack_engine', 'U_WAZDAKKA_GUTSMEK_A', 'battle_shock_step_start', c);
  assert.ok(r.success && Number(U('U_WAZDAKKA_GUTSMEK_A').status) === 7, 'Shokk Attack Engine: unengaged — placed in strategic reserves');
});

// ---------------------------------------------------------------------------- 21

test('21. Da Jump', () => {
  fresh(P_MOV);
  place('U_WEIRDBOY_A', 10, 30);
  const c = { phase: 'movement' };
  assert.ok(offerUnits(offer(1, 'movement_phase_start', c, 'da_jump')).includes('U_WEIRDBOY_A') && !isEmpty(offer(1, 'movement_phase_end', c, 'da_jump')), 'offered at the start (and the end) of the Movement phase');
  assert.ok(!unitHasDeepStrike(ctx, S, 'U_WEIRDBOY_A'), 'before: no Deep Strike');
  const r = useAb(1, 'da_jump', 'U_WEIRDBOY_A', 'movement_phase_start', c);
  assert.ok(r.success && Number(U('U_WEIRDBOY_A').status) === 7 && unitHasDeepStrike(ctx, S, 'U_WEIRDBOY_A'), 'USE: strategic reserves + Deep Strike (GameState.unit_has_deep_strike)');
  assert.ok(isEmpty(offer(1, 'movement_phase_end', c, 'da_jump')), 'once per army per battle round');
  place('U_WEIRDBOY_A', 10, 30);
  transition(P_MOV, P_SHOOT);
  assert.ok(!unitHasDeepStrike(ctx, S, 'U_WEIRDBOY_A'), 'Deep Strike ends once the unit has arrived');
});

// ---------------------------------------------------------------------------- 22

test('22. vehicle passives', () => {
  fresh(P_SHOOT);
  place('U_WAZBOM_BLASTAJET_A', 4, 10);
  assert.ok(C.defenceMods(E(), U('U_WAZBOM_BLASTAJET_A'), false).invuln === 5 && C.defenceMods(E(), U('U_WAZBOM_BLASTAJET_A'), true).invuln === 5, 'Blastajet Force Field: 5+ invuln (ranged and melee)');
  assert.ok(!mods('U_WAZBOM_BLASTAJET_A', 'U_CUSTODIAN_GUARD_A', false).wound_plus, 'Go fer da Weak Spot: vs INFANTRY — no');
  U('U_GUNWAGON_A').owner = 2;
  place('U_GUNWAGON_A', 30, 50);
  assert.ok(mods('U_WAZBOM_BLASTAJET_A', 'U_GUNWAGON_A', false).wound_plus, 'Go fer da Weak Spot: vs a VEHICLE in your Shooting phase — +1 to wound');
  place('U_BATTLEWAGON_A', 14, 10);
  assert.ok(C.defenceMods(E(), U('U_BATTLEWAGON_A'), false).damage_minus === 1 && C.defenceMods(E(), U('U_BATTLEWAGON_A'), true).damage_minus === 0, 'Mobile Fortress: -1 D vs ranged only');
  place('U_DEFF_DREAD_A', 24, 10);
  assert.ok(C.defenceMods(E(), U('U_DEFF_DREAD_A'), true).damage_minus === 1 && C.defenceMods(E(), U('U_DEFF_DREAD_A'), false).damage_minus === 1, "Dread 'Ard: -1 D vs every attack");
  assert.equal(getEffectMinusDamage(U('U_DEFF_DREAD_A'), E()), 1, "EffectPrimitives.get_effect_minus_damage reads Dread 'Ard");
  place('U_DAKKAJET_A', 34, 10);
  assert.ok(mods('U_DAKKAJET_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'Strafing Run: vs a non-FLY unit — +1 to hit');
  U('U_DEFFKOPTAS_A').owner = 2;
  place('U_DEFFKOPTAS_A', 34, 50);
  assert.ok(!mods('U_DAKKAJET_A', 'U_DEFFKOPTAS_A', false).hit_plus, 'Strafing Run: vs a FLY unit — nothing');
  const wid = firstWeapon('U_DAKKAJET_A', true);
  place('U_CUSTODIAN_GUARD_A', 34, 22);
  let more = false;
  let neverLess = true;
  const abil: Dict[] = U('U_DAKKAJET_A').meta.abilities;
  for (const s of [2, 4, 6, 8, 10]) {
    U('U_DAKKAJET_A').meta.abilities = abil.filter((a) => String(a.name ?? '') !== 'Strafing Run');
    const a = rangedHits('U_DAKKAJET_A', wid, 'U_CUSTODIAN_GUARD_A', s);
    U('U_DAKKAJET_A').meta.abilities = abil;
    const b = rangedHits('U_DAKKAJET_A', wid, 'U_CUSTODIAN_GUARD_A', s);
    if (b < a) neverLess = false;
    if (b > a) more = true;
  }
  assert.ok(neverLess && more, `A/B (same seeds): Strafing Run never fewer hits, more on some seed (${wid})`);
  U('U_DEFFKOPTAS_A').owner = 1;
  place('U_DEFFKOPTAS_A', 4, 20);
  assert.ok(!mods('U_DEFFKOPTAS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'Deff from Above: no ingress this turn — no +1');
  U('U_DEFFKOPTAS_A').arrived_from_reserves_turn = 2;
  assert.ok(mods('U_DEFFKOPTAS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'Deff from Above: ingress move this turn — +1 to hit (your Shooting phase)');
  phase(P_SHOOT, 2);
  assert.ok(!mods('U_DEFFKOPTAS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, "Deff from Above: not in the opponent's Shooting phase");
  phase(P_SHOOT, 1);
  place('U_MORKANAUT_A', 4, 30);
  assert.equal(mods('U_MORKANAUT_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, 'ones', "Big an' Shooty: your Shooting phase — re-roll hit rolls of 1");
  place('U_GORKANAUT_A', 14, 30);
  assert.equal(mods('U_GORKANAUT_A', 'U_CUSTODIAN_GUARD_A', true).hit_reroll, 'ones', "Big an' Stompy: melee — re-roll hit rolls of 1");
  assert.equal(mods('U_GORKANAUT_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, '', "Big an' Stompy: ranged unaffected");
  U('U_GUNWAGON_A').owner = 1;
  place('U_GUNWAGON_A', 24, 30);
  assert.equal(mods('U_GUNWAGON_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, 'ones', 'Mobile Arsenal: your Shooting phase — re-roll hit rolls of 1');
  phase(P_SHOOT, 2);
  assert.equal(mods('U_GUNWAGON_A', 'U_CUSTODIAN_GUARD_A', false).hit_reroll, '', "Mobile Arsenal: not in the opponent's Shooting phase (overwatch)");
  phase(P_SHOOT, 1);
  place('U_KILLA_KANS_A', 34, 30);
  assert.ok(mods('U_KILLA_KANS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'Spiteful Power Trip: target without T7+ models — +1 to hit');
  U('U_STOMPA_B').owner = 2;
  place('U_STOMPA_B', 34, 46);
  assert.ok(!mods('U_KILLA_KANS_A', 'U_STOMPA_B', false).hit_plus, 'Spiteful Power Trip: target with T7+ — nothing');
  place('U_GARGANTUAN_SQUIGGOTH_A', 4, 40);
  const wb = mods('U_GARGANTUAN_SQUIGGOTH_A', 'U_CUSTODIAN_GUARD_A', false);
  assert.ok(wb.ignore_hit_penalties, 'Walking Bastion: ignores hit-roll penalties');
  const bits = ork11eAbHitBits(E(), HitModifier.MINUS_ONE, [], wb);
  assert.ok(!(bits & HitModifier.MINUS_ONE), 'Walking Bastion: a -1 to hit is stripped from the hit modifiers');
  place('U_BIG_MEK_DAKKARIG_A', 14, 40);
  assert.equal(mods('U_BIG_MEK_DAKKARIG_A', 'U_CUSTODIAN_GUARD_A', false, 'Blitzkannon').attacks, 6, 'Blitz Dem Gitz!: blitzkannon vs non-MONSTER/VEHICLE — +6 A');
  assert.equal(mods('U_BIG_MEK_DAKKARIG_A', 'U_STOMPA_B', false, 'Blitzkannon').attacks, 0, 'Blitz Dem Gitz!: vs a MONSTER/VEHICLE — nothing');
  place('U_HUNTA_RIG_A', 24, 40);
  assert.equal(mods('U_HUNTA_RIG_A', 'U_CUSTODIAN_GUARD_A', true, 'Butcha Boyz').attacks, 0, 'Fully Loaded Butchery: nobody embarked — +0 A');
  embark('U_BEAST_SNAGGA_BOYZ_B', 'U_HUNTA_RIG_A');
  assert.equal(mods('U_HUNTA_RIG_A', 'U_CUSTODIAN_GUARD_A', true, 'Butcha Boyz').attacks, 20, 'Fully Loaded Butchery: 10 embarked models — +20 A on Butcha Boyz');
  assert.equal(C.stratagemCpDiscount(S, 'CRUSHING IMPACT', 'U_HUNTA_RIG_A'), 1, 'Tramplasquig Charge: Crushing Impact on the Hunta Rig is -1 CP');
  assert.ok(C.stratagemCpDiscount(S, 'SMOKESCREEN', 'U_HUNTA_RIG_A') === 0 && C.stratagemCpDiscount(S, 'CRUSHING IMPACT', 'U_GUNWAGON_A') === 0, 'Tramplasquig Charge: other stratagems / units unaffected');
  // Through the registered hook with StratagemManager.gd:1010's arguments (strat_name, target_unit_id), as validate.ts orkCpDiscount calls it.
  assert.equal(ctx.codex.sum('stratagem_cp_discount', E(), 'CRUSHING IMPACT', 'U_HUNTA_RIG_A'), 1, 'Tramplasquig Charge via the codex hook: -1 CP');
  assert.equal(ctx.codex.sum('stratagem_cp_discount', E(), 'CRUSHING IMPACT', 'U_GUNWAGON_A'), 0, 'Tramplasquig Charge via the codex hook: other units 0');
  U('U_STOMPA_B').owner = 1;
  transition(P_SHOOT, P_CHG);
  assert.ok(OA.groupRiledUp(S, 'U_STOMPA_B'), 'Waaagh! Effigy: the Stompa is riled up (permanently)');
});

// ---------------------------------------------------------------------------- 23

test('23. Beast Snagga datasheet abilities', () => {
  fresh(P_FIGHT);
  place('U_BEASTBOSS_A', 10, 10);
  assert.ok(mods('U_BEASTBOSS_A', 'U_CUSTODIAN_GUARD_A', true).hit_plus && mods('U_BEASTBOSS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, 'Dodge Dis!: +1 to hit (all attacks)');
  place('U_BEASTBOSS_ON_SQUIGOSAUR_A', 20, 10);
  place('U_BEAST_SNAGGA_BOYZ_B', 20, 14);
  place('U_BOYZ_C', 20, 15.5);
  assert.equal(C.chargeRollBonus(S, 'U_BEAST_SNAGGA_BOYZ_B').bonus, 1, 'Thundering Stampede: BEAST SNAGGA unit within 6" — +1 to charge rolls');
  assert.equal(C.chargeRollBonus(S, 'U_BOYZ_C').bonus, 0, 'Thundering Stampede: not for non-BEAST SNAGGA units');
  place('U_BEAST_SNAGGA_BOYZ_B', 20, 40);
  assert.equal(C.chargeRollBonus(S, 'U_BEAST_SNAGGA_BOYZ_B').bonus, 0, 'Thundering Stampede: beyond 6" — nothing');
  place('U_PAINBOSS_A', 30, 10);
  const t = Math.trunc(Number(U('U_PAINBOSS_A').meta.stats.toughness ?? 5));
  assert.ok(C.incomingWoundPenalty(S, U('U_PAINBOSS_A'), t + 1, t) && ork11eAbWoundPenalty(E(), U('U_PAINBOSS_A'), t + 1, t), 'Hardy Bioniks: S > T attacks have -1 to wound');
  assert.ok(!C.incomingWoundPenalty(S, U('U_PAINBOSS_A'), t, t), 'Hardy Bioniks: S <= T — no penalty');
  place('U_SQUIGHOG_BOYZ_A', 40, 20);
  assert.equal(C.moveModifier(E(), U('U_PAINBOSS_A')), 0.0, "Runnin' wiv da Herd: unattached — +0\" M");
  attach('U_PAINBOSS_A', 'U_SQUIGHOG_BOYZ_A');
  assert.equal(C.moveModifier(E(), U('U_PAINBOSS_A')), 4.0, "Runnin' wiv da Herd: attached to a MOUNTED unit — +4\" M");
  place('U_MOZROG_SKRAGBAD_A', 10, 30);
  transition(P_CHG, P_FIGHT);
  assert.equal(F('U_MOZROG_SKRAGBAD_A')[OA.F_FOD_MODE], 'one_last_kill', 'One Last Kill: Fight On Death marker at the start of the Fight phase');
  transition(P_FIGHT, 11);
  assert.ok(!(OA.F_FOD_MODE in F('U_MOZROG_SKRAGBAD_A')), 'One Last Kill: marker cleared after the Fight phase');
  U('U_GUNWAGON_A').owner = 2;
  place('U_GUNWAGON_A', 10, 33);
  phase(P_FIGHT);
  assert.equal(mods('U_MOZROG_SKRAGBAD_A', 'U_GUNWAGON_A', true).wound_reroll, 'failed', 'Da Bigger Dey Iz: melee vs a VEHICLE — re-roll the wound roll');
  assert.equal(mods('U_MOZROG_SKRAGBAD_A', 'U_CUSTODIAN_GUARD_A', true).wound_reroll, '', 'Da Bigger Dey Iz: vs INFANTRY — nothing');
  assert.equal(mods('U_SQUIGHOG_BOYZ_A', 'U_CUSTODIAN_GUARD_A', true).damage, 0, 'Brutal Impact: no charge — +0 D');
  F('U_SQUIGHOG_BOYZ_A').charged_this_turn = true;
  assert.equal(mods('U_SQUIGHOG_BOYZ_A', 'U_CUSTODIAN_GUARD_A', true).damage, 1, 'Brutal Impact: charged — +1 D');
  fresh(P_CHG);
  U('U_GUNWAGON_A').owner = 2;
  place('U_GUNWAGON_A', 10, 30);
  place('U_BEAST_SNAGGA_BOYZ_B', 8, 33.2);
  const ld = C.bestLeadership(E(), 'U_GUNWAGON_A');
  assert.ok(H.engagedEnemyIds(S, 'U_BEAST_SNAGGA_BOYZ_B').includes('U_GUNWAGON_A'), 'Mobbed precondition: the Gunwagon is engaged with the Beast Snagga Boyz');
  const failSeed = seedWhere(2, (x) => x[0] + x[1] >= ld && x[0] + x[1] - 1 < ld);
  const md = applyD(A.onChargeMoveEnded(E(), 'U_BEAST_SNAGGA_BOYZ_B'));
  assert.ok(F('U_GUNWAGON_A').battle_shocked, `Mobbed: the -1 turns a pass into a failed battle-shock roll (seed ${failSeed}) ${JSON.stringify(md)}`);
  setTestSeed(-1);
  delete F('U_GUNWAGON_A').battle_shocked;
  place('U_GUNWAGON_A', 30, 30);
  assert.equal(A.onChargeMoveEnded(E(), 'U_BEAST_SNAGGA_BOYZ_B').length, 0, 'Mobbed: nothing engaged — no roll');
});

// ---------------------------------------------------------------------------- 24

test('24. misc passives', () => {
  fresh(P_FIGHT);
  place('U_BIGBOSS_A', 10, 10);
  assert.ok(mods('U_BIGBOSS_A', 'U_CUSTODIAN_GUARD_A', true).hit_plus, "Sumfin' to Prove: melee +1 to hit");
  assert.ok(!mods('U_BIGBOSS_A', 'U_CUSTODIAN_GUARD_A', false).hit_plus, "Sumfin' to Prove: ranged — nothing");
  place('U_BANNERNOB_A', 20, 10);
  assert.equal(C.chargeRollBonus(S, 'U_BANNERNOB_A').bonus, 1, 'Waaagh! Banner: +1 to charge rolls');
  place('U_BREAKA_BOYZ_A', 30, 10);
  assert.equal(C.chargeRollBonus(S, 'U_BREAKA_BOYZ_A').bonus, 1, 'Trophy Hunters: +1 to charge rolls');
  assert.equal(C.chargeRollBonus(S, 'U_BIGBOSS_A').bonus, 0, 'no charge bonus without an ability');
  place('U_DEFFKILLA_WARTRIKE_A', 40, 10);
  assert.ok(C.advanceRollBonus(S, 'U_DEFFKILLA_WARTRIKE_A') === 1 && C.advanceRollBonus(S, 'U_BIGBOSS_A') === 0, 'Fuel-mixa Grot: +1 to advance rolls');
  place('U_ZODGROD_WORTSNAGGA_A', 10, 20);
  place('U_GRETCHIN_E', 10, 22);
  attach('U_ZODGROD_WORTSNAGGA_A', 'U_GRETCHIN_E');
  transition(P_FIGHT, 11);
  assert.ok(OA.groupRiledUp(S, 'U_GRETCHIN_E'), 'Super Runts: the unit is riled up (whole attached unit)');
  const sr = mods('U_GRETCHIN_E', 'U_CUSTODIAN_GUARD_A', true, 'Scavenged Shivs');
  assert.ok(sr.attacks === 1 && sr.ws === 1 && sr.strength === 1, 'Super Runts: Scavenged Shivs +1 A, WS and S');
  assert.equal(mods('U_GRETCHIN_E', 'U_CUSTODIAN_GUARD_A', true, 'Grot Blasta').attacks, 0, 'Super Runts: other weapons unaffected');
  fresh(P_SHOOT);
  place('U_FLASH_GITZ_A', 2, 40);
  assert.equal(mods('U_FLASH_GITZ_A', 'U_CUSTODIAN_GUARD_A', false).ap, 0, 'Finderz Keeperz: nobody on an objective — +0 AP');
  place('U_FLASH_GITZ_A', 19.5, 4);
  assert.equal(mods('U_FLASH_GITZ_A', 'U_CUSTODIAN_GUARD_A', false).ap, 1, 'Finderz Keeperz: the unit within range of an objective — +1 AP');
  phase(P_SHOOT, 2);
  assert.equal(mods('U_FLASH_GITZ_A', 'U_CUSTODIAN_GUARD_A', false).ap, 0, 'Finderz Keeperz: only in your Shooting phase');
  phase(P_FIGHT, 1);
  place('U_WARBIKERS_A', 10, 30);
  F('U_WARBIKERS_A').charged_this_turn = true;
  const hs = mods('U_WARBIKERS_A', 'U_CUSTODIAN_GUARD_A', true);
  assert.ok(hs.strength === 1 && hs.damage === 1, 'High-speed Carnage: charged — melee +1 S, +1 D');
  delete F('U_WARBIKERS_A').charged_this_turn;
  assert.equal(mods('U_WARBIKERS_A', 'U_CUSTODIAN_GUARD_A', true).strength, 0, 'High-speed Carnage: no charge — nothing');
  assert.equal(ctx.codex.fold('transport_space', E(), 'U_GRETCHIN_A', 10), 5, 'Downtrodden: 10 Gretchin take 5 transport spaces');
  assert.equal(ctx.codex.fold('transport_space', E(), 'U_BOYZ_C', 10), 10, 'Downtrodden: other units unaffected');
  assert.equal(unitCapacityCost(E(), U('U_GRETCHIN_A'), U('U_BATTLEWAGON_A')), 5, 'TransportManager capacity cost uses Downtrodden');
  place('U_BOYZ_C', 10, 51.2);
  place('U_CUSTODIAN_GUARD_A', 10, 52.6);
  assert.ok(C.engagedCanStartAction(S, 'U_BOYZ_C'), 'Never Too Busy to Fight: engaged Boyz may still start an action');
  fresh(P_MOV);
  place('U_GRETCHIN_A', 19.0, 4.0);
  applyChanges(S, checkAllObjectives(S, ctx).changes as Change[]);
  applyD(A.onMovementPhaseEnd(E(), 1));
  const sec = getStickyObjectives(S) as Dict;
  assert.ok(sec.obj_home_1 !== undefined && Number(sec.obj_home_1.player) === 1, `Thievin' Scavengers: the objective the Gretchin control is secured ${JSON.stringify(sec)}`);
});

// ---------------------------------------------------------------------------- 25

test('25. Taktikal Know-wotz (split flag set by hand: split_unit_at_deployment is not ported)', () => {
  fresh(P_MOV);
  const a = U('U_KOMMANDOS_A');
  const b = cloneValue(a);
  a.flags.ork11e_ab_tk_split = 'bomb_squig';
  b.flags.ork11e_ab_tk_split = 'found_em';
  assert.ok(OA.has(S, a, 'bomb_squig') && !OA.has(S, a, 'found_em'), 'Squad A keeps Bomb Squig only');
  assert.ok(OA.has(S, b, 'found_em') && !OA.has(S, b, 'bomb_squig'), "Squad B has Found 'Em! only");
  assert.ok(OA.has(S, b, 'nowhere_to_hide') && OA.has(S, a, 'nowhere_to_hide'), 'both keep Nowhere to Hide');
});

// ---------------------------------------------------------------------------- 26

test("26. That'll Learn Ya", () => {
  fresh(P_CMD);
  place('U_GRETCHIN_A', 10, 30);
  place('U_RUNTHERD_A', 10, 32);
  attach('U_RUNTHERD_A', 'U_GRETCHIN_A');
  for (const gid of ['U_GRETCHIN_A', 'U_RUNTHERD_A']) F(gid).battle_shocked = true;
  const c = { phase: 'command', unit_id: 'U_GRETCHIN_A' };
  const o = offer(1, 'unit_battle_shocked', c, 'thatll_learn_ya');
  assert.ok(!isEmpty(o), 'offered when the unit becomes battle-shocked (4+ Gretchin)');
  const r = useAb(1, 'thatll_learn_ya', !isEmpty(o) ? offerUnits(o)[0] : 'U_GRETCHIN_A', 'unit_battle_shocked', c);
  assert.ok(r.success && alive('U_GRETCHIN_A') < 10 && alive('U_GRETCHIN_A') >= 7 && !F('U_GRETCHIN_A').battle_shocked && !F('U_RUNTHERD_A').battle_shocked, 'D3 Gretchin destroyed, the unit no longer battle-shocked');
  F('U_GRETCHIN_A').battle_shocked = true;
  assert.ok(isEmpty(offer(1, 'unit_battle_shocked', c, 'thatll_learn_ya')), 'once per battle round');
});

// ---------------------------------------------------------------------------- 27

test('27. Shokk-boosta', () => {
  fresh(P_MOV);
  place('U_BIG_MEK_A', 10, 30);
  assert.ok(isEmpty(offer(1, 'unit_selected_to_move', { phase: 'movement', unit_id: 'U_BIG_MEK_A', move_type: 'normal' }, 'shokk_boosta')), 'not offered for a normal move');
  const c = { phase: 'movement', unit_id: 'U_BIG_MEK_A', move_type: 'advance' };
  const r = useAb(1, 'shokk_boosta', 'U_BIG_MEK_A', 'unit_selected_to_move', c);
  assert.ok(r.success && C.shokkBoostaActive(S, 'U_BIG_MEK_A'), 'USE (advance): Shokk-boosta active');
  seedWhere(1, (x) => x[0] <= 2);
  const w0 = woundsLeft('U_BIG_MEK_A');
  applyD(A.onAdvanceMoveEnded(E(), 'U_BIG_MEK_A'));
  assert.ok(woundsLeft('U_BIG_MEK_A') < w0 && !C.shokkBoostaActive(S, 'U_BIG_MEK_A'), `end of the advance: one hazard roll per model (failed on a 1-2: mortal wound) ${w0} -> ${woundsLeft('U_BIG_MEK_A')}`);
  setTestSeed(-1);
});

// ---------------------------------------------------------------------------- 28 (ai_score part)

test('28. ai_score returns a number for every activated ability', () => {
  fresh(P_SHOOT);
  place('U_BOYZ_C', 10, 30);
  const c = { phase: 'shooting', unit_id: 'U_BOYZ_C', window_id: 'unit_selected_to_shoot' };
  const offers = A.windowOffers(E(), 1, 'unit_selected_to_shoot', c);
  assert.ok(offers.some((o) => o.is_ability), 'the ability window offers carry the ability offer');
  const all: string[] = [];
  for (const w of Object.keys(A.WINDOW_ABILITIES)) for (const s of A.WINDOW_ABILITIES[w]) if (!all.includes(s)) all.push(s);
  assert.ok(all.every((s) => typeof A.aiScore(E(), 1, A.sidOf(s), 'U_BOYZ_C', 'unit_selected_to_shoot', c) === 'number'), `ai_score returns a number for all ${all.length} activated abilities`);
});

// ---------------------------------------------------------------------------- 29 (data part)

test('29. pre-codex abilities removed (ABILITY_EFFECTS / ABILITY_NAME_CANON data)', () => {
  const at = new AbilityTables(JSON.parse(readFileSync(join(GENERATED_DIR, 'abilities-tables.json'), 'utf8')));
  const AE = at.d.ABILITY_EFFECTS;
  for (const n of ['Mekaniak', 'Sawbonez', 'Grot Oiler', 'Grot Riggers', 'Grot Orderly', 'Shooty Power Trip', 'Distraction Grot', 'Ammo Runt', 'Da Biggest and da Best', 'Dead Brutal', "Da Boss' Ladz", 'Splat!', 'Drive-by Dakka', "Hold Still and Say 'Aargh!'", 'Piston-driven Brutality', "Clankin' Forward", "Stompin' Forward", 'Special Dose', 'Monster Hunters', 'Runtherd', 'Patrol Squad', 'Get Da Good Bitz', 'Ramshackle', 'Gun-crazy Show-offs', 'Blastajet Attack Run', 'Red Skull Kommandos']) {
    assert.ok(!Object.hasOwn(AE, n), `ABILITY_EFFECTS has no '${n}' row`);
  }
  assert.ok(Object.hasOwn(AE, 'Tank Hunters'), 'Tank Hunters kept (Death Guard)');
  for (const n of ['Might is Right', 'Kustom Force Field', 'More Dakka', "Krumpin' Time", "Big an' Shooty", 'Fuel-mixa Grot', 'Da Jump']) {
    const row = AE[n] ?? {};
    assert.ok(String(row.condition ?? '') === 'ork11e' && Array.isArray(row.effects) && row.effects.length === 0, `collision row '${n}' is an inert ork11e row (no effects)`);
  }
  assert.ok(!Object.hasOwn(ABILITY_NAME_CANON, 'Ramshackle but Rugged'), "ABILITY_NAME_CANON drops 'Ramshackle but Rugged'");
});

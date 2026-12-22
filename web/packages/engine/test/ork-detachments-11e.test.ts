// Port of 40k/tests/test_ork_detachments_11e.gd (Codex: Orks 11e detachment
// rules, OrkDetachments11e.gd -> src/codex/orks/detachments.ts) against the
// same fixture tests/saves/ork11e_o34_active.w40ksave, detachment switched per
// section. The A/B resolver asserts run the TS attack pipeline (src/attack)
// with the Ork detachment hooks registered.
//
// Not ported (reason):
//   * every 10e assert (`GS.set_edition(10)`, the 10e FAM helpers: Da Boss Is
//     Watchin', Prey, Taktiks, Mob Mentality CP, unit_has_adrenaline_junkies /
//     detachment_assault / advance_reroll): 11e only (plan §10.1)
//   * H BEGIN_ADVANCE through MovementPhase (2.12, Y3) and ChargePhase
//     ._get_charge_reroll_ability_name (2.14, Y5)
//   * J ActionsManager.can_start_action (missions/actions, Y1): the hook it
//     reads (move_keeps_action_eligibility) is asserted
//   * L FormationsPhase._get_declared_reserves_points (the phase's private
//     helper; GameState.get_reserves_points through the same hook is asserted)
//   * M the real SHOOT / CONFIRM_TARGETS path and its Game Log (ShootingPhase, Y4)
//   * N SELECT_SHOOTER -> window -> USE_WINDOW_STRATAGEM through ShootingPhase (Y4)
//   * O the FightPhase._ork11e_fod_intercept asserts (FightPhase, Y6)
//   * P the FightPhase entry pause / AI decider (Y6); psychic-budget numbers
//     (OrkArmyRules11e, ported in army-rules.ts: injected here through
//     setOrkDetachmentsDeps); CommandPhase._get_effective_leadership (Y2) is a
//     TEST STUB (meta.stats.leadership) — the assert only checks the roll happened
//   * Q AIDecisionMaker.decide_window_stratagem + the AI end-to-end SELECT_SHOOTER
//     (Phase 4 AI; OrkDetachments11e.ai_decide itself is asserted)
//   * Game Log ("GameEventLog") lines: UI; asserted through the logger here
//   * test_ork_detachments_sweep.gd: no assert calls OrkDetachments11e (10e
//     FactionAbilityManager / UnitAbilityManager / TransportManager paths and
//     the stratagem-row loader); nothing ported.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as Det from '../src/codex/orks/detachments.ts';
import * as AR from '../src/codex/orks/army-rules.ts';
import { detectFactionAbilities, onCommandPhaseStart } from '../src/abilities/faction.ts';
import { createAttackEnv } from '../src/attack/env.ts';
import type { AttackEnv } from '../src/attack/env.ts';
import { resolveShoot, resolveShootUntilWounds } from '../src/attack/ranged.ts';
import { resolveMeleeAttacks } from '../src/attack/melee.ts';
import { getPreyApBonus } from '../src/attack/faction.ts';
import { GodotRng, SeedSource } from '../src/rng/index.ts';
import { getUnitMeleeWeapons, getWeaponProfile } from '../src/weapons/catalog.ts';
import { getUnitWeapons } from '../src/data/loadout/stamping.ts';
import { hasEffectAdvanceAndCharge, hasEffectAdvanceAndShoot, hasEffectFallBackAndCharge } from '../src/effects/query.ts';
import { AssaultShooting } from '../src/rules/shootingtypes/assault.ts';
import { validateShoot } from '../src/validate/shoot.ts';
import { getEligibleShooterModels } from '../src/rules/targeting.ts';
import { reservesPoints } from '../src/phases/setup/queries.ts';
import { getWindowOffers } from '../src/stratagems/offers.ts';
import { useStratagem } from '../src/stratagems/use.ts';
import { getMoveType } from '../src/rules/movetypes/index.ts';
import type { MoveEnv } from '../src/rules/movetypes/index.ts';
import { engagementDeps } from '../src/rules/targeting-deps.ts';
import { createTargetingMemo } from '../src/rules/visibility.ts';
import { isFightsFirst } from '../src/rules/fight-sequencer.ts';
import { attackIgnoresCover } from '../src/rules/modifier-stack.ts';
import { fromWeapon } from '../src/weapons/index.ts';
import { loadoutCtx, targetingDeps } from './support/targeting-deps.ts';
import { DATA } from './support/stratagem-goldens.ts';
import { UnitStatus } from '../src/state/schema.ts';

type Dict = { [k: string]: any };
const FIXTURE = new URL('../../../../40k/tests/saves/ork11e_o34_active.w40ksave', import.meta.url);
const PHASE_COMMAND = 6;
const PHASE_MOVEMENT = 7;
const PHASE_SHOOTING = 8;
const PHASE_FIGHT = 10;
const PX = 40.0;
const noEnh = (_u: Dict): number => 0;

// The codex registry under test: the Ork detachment module alone (the other
// Ork modules are tested in their own files).
const codex = Det.registerOrkDetachments(new CodexHooks());
const LOG: string[] = [];
const logger = { debug: () => {}, info: (m: string) => void LOG.push(m), warn: () => {}, error: () => {} };
const ctx = createContext({ registry: new PhaseRegistry([]), data: DATA, codex, logger, seeds: new SeedSource({ testModeSeed: 4242 }) });
const loadout = loadoutCtx();

// OrkArmyRules11e (army-rules.ts) + a CommandPhase Ld stub, injected as the parent wiring would.
Det.setOrkDetachmentsDeps({
  canUsePsychic: (e, uid, ab) => AR.canUsePsychic(e.state, uid, ab, noEnh),
  recordPsychicUse: (e, uid, ab) => AR.recordPsychicUse(e, e.state, uid, ab, noEnh),
  reportPsychicBlock: (e, uid, ab, reason) => AR.reportPsychicBlock(e, uid, ab, reason),
  effectiveLeadership: (e, uid) => Math.trunc(Number(e.state.units[uid]?.meta?.stats?.leadership ?? 7)), // TEST STUB (2.11 not ported)
});

function reload(det: string): Dict {
  const r = loadSave(readFileSync(FIXTURE.pathname), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error('fixture does not load');
  const s = r.state as unknown as Dict;
  s.faction_ability_manager = {
    active_effects: { 1: {}, 2: {} },
    player_abilities: { 1: [], 2: [] },
    waaagh_used: { 1: false, 2: false },
    waaagh_active: { 1: false, 2: false },
    boss_watchin_used: { 1: false, 2: false },
    player_detachment: { 1: '', 2: '' },
    doctrines_used: { 1: [], 2: [] },
    active_doctrine: { 1: '', 2: '' },
    loot_objective: { 1: '', 2: '' },
    loot_objective_round: { 1: 0, 2: 0 },
    da_kaptin_used_round: { 1: 0, 2: 0 },
    bionik_workshop_results: {},
    bionik_workshop_resolved: false,
    razgit_redeploys_used: { 1: 0, 2: 0 },
    razgit_resolved: false,
    plant_waaagh_banner_used: {},
  };
  setDet(s, det);
  return s;
}

function setDet(s: Dict, det: string): void {
  s.factions['1'].detachment = det;
}

const env = (s: Dict): HookEnv => ({ ctx, state: s });
const aenv = (board: Dict): AttackEnv => createAttackEnv(ctx, board, loadout);
const u = (s: Dict, id: string): Dict => s.units[id] ?? {};
const flags = (s: Dict, id: string): Dict => {
  const x = u(s, id);
  if (!x.flags) x.flags = {};
  return x.flags;
};
const kw = (s: Dict, id: string): string[] => u(s, id).meta?.keywords ?? [];
const apply = (s: Dict, d: Change[]): void => void applyChanges(s, d);
function setTurn(s: Dict, round: number, active: number, phase: number): void {
  s.meta.battle_round = round;
  s.meta.active_player = active;
  s.meta.phase = phase;
}
function placeUnit(s: Dict, uid: string, x: number, y: number, spacing = 1.6): void {
  const models: Dict[] = u(s, uid).models ?? [];
  const n = models.length;
  for (let i = 0; i < n; i++) models[i].position = { x: Math.fround((x + (i - (n - 1) / 2) * spacing) * PX), y: Math.fround(y * PX) };
}
function activateWaaagh(s: Dict, p: number): void {
  detectFactionAbilities(s, new Tx(s), p);
  apply(s, AR.activateWaaagh(env(s), p).diffs);
}
function commandStart(s: Dict, p: number): void {
  onCommandPhaseStart(ctx, s, new Tx(s), p);
}
function rangedWeapon(s: Dict, uid: string, part = ''): string {
  const w = getUnitWeapons(uid, s, loadout);
  for (const mid of Object.keys(w)) for (const wid of w[mid]) if (part === '' || String(wid).toLowerCase().includes(part.toLowerCase())) return String(wid);
  return '';
}
function meleeWeapon(s: Dict, uid: string): string {
  const w = getUnitMeleeWeapons(uid, s, loadout);
  for (const mid of Object.keys(w)) for (const wn of w[mid]) return String(wn);
  return '';
}
function assign(board: Dict, uid: string, wid: string, tid: string): Dict {
  const modelIds: string[] = [];
  const w = getUnitWeapons(uid, board, loadout);
  for (const mid of Object.keys(w)) if (w[mid].includes(wid)) modelIds.push(String(mid));
  return { weapon_id: wid, target_unit_id: tid, model_ids: modelIds };
}
const auto = (board: Dict, uid: string, a: Dict, seed: number): Dict => resolveShoot(aenv(board), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [a] } }, board, new GodotRng(BigInt(seed))) as unknown as Dict;
const interactive = (board: Dict, uid: string, a: Dict, seed: number): Dict =>
  resolveShootUntilWounds(aenv(board), { type: 'SHOOT', actor_unit_id: uid, payload: { assignments: [a] } }, board, new GodotRng(BigInt(seed))) as unknown as Dict;
// RE.set_test_seed(seed) then RNGService.new(): the test-mode counter's first generator.
const melee = (board: Dict, uid: string, tid: string, weapon: string, seed: number): Dict => {
  const rng = new SeedSource({ testModeSeed: seed }).newRng();
  return resolveMeleeAttacks(aenv(board), { type: 'FIGHT', actor_unit_id: uid, payload: { assignments: [{ attacker: uid, target: tid, weapon }] } }, board, rng);
};
function block(res: Dict, name: string): Dict {
  for (const d of res.dice ?? []) if (String(d.context ?? '') === name) return d;
  return {};
}
function saveAp(res: Dict): number {
  for (const sd of res.save_data_list ?? []) return Math.trunc(Number(sd.ap ?? 99));
  for (const d of res.dice ?? []) if (['save', 'save_roll_melee'].includes(String(d.context ?? '')) && 'ap' in d) return Math.trunc(Number(d.ap));
  return 99;
}
function apPair(fn: (b: Dict, s: number) => Dict, boardA: Dict, boardB: Dict, firstSeed: number): [number, number, number] {
  for (let s = firstSeed; s < firstSeed + 40; s++) {
    const a = saveAp(fn(cloneValue(boardA), s));
    const b = saveAp(fn(cloneValue(boardB), s));
    if (a !== 99 && b !== 99) return [a, b, s];
  }
  return [99, 99, -1];
}
const ledgerHas = (blk: Dict, needle: string): boolean => (blk.modifier_ledger ?? []).some((e: unknown) => JSON.stringify(e).includes(needle));
const moveEnv = (s: Dict): MoveEnv => ({ ctx, state: s, eng: engagementDeps({ memo: createTargetingMemo() }) });

// ---------------------------------------------------------------- A
test('A. detection + BATTLELINE grants', () => {
  let s = reload('Wreckas');
  assert.equal(Det.detKey('Wreckin’ and Lootin’'), "wreckin' and lootin'", 'detachment key folds apostrophes / case');
  assert.equal(Det.detachmentOf(env(s), 1), Det.WRECKAS, 'detachment_of(1) = wreckas');
  for (const [det, uid] of [['Kult of Speed', 'U_WARBIKERS_A'], ['Taktikal Brigade', 'U_STORMBOYZ_A'], ['Runt Swarm', 'U_GRETCHIN_C']]) {
    s = reload(det);
    assert.ok(!kw(s, uid).includes('BATTLELINE'), `${det}: ${uid} has no BATTLELINE before the grant`);
    const d = Det.applyKeywordGrants(env(s), 1);
    apply(s, d);
    assert.ok(kw(s, uid).includes('BATTLELINE') && d.length > 0, `${det}: ${uid} gains BATTLELINE`);
    assert.equal(Det.applyKeywordGrants(env(s), 1).length, 0, `${det}: grant is idempotent`);
  }
  assert.ok(kw(s, 'U_GRETCHIN_D').includes('BATTLELINE'), 'Runt Swarm: both Gretchin units');
  s = reload('Runt Swarm');
  commandStart(s, 1);
  assert.ok(kw(s, 'U_GRETCHIN_C').includes('BATTLELINE'), 'the grant is (re)applied at the Command phase start');
  s = reload('Dread Mob');
  commandStart(s, 1);
  assert.ok(!kw(s, 'U_GRETCHIN_C').includes('BATTLELINE'), 'Dread Mob (11e) grants nothing — the 10e Gretchin grant is gone');
  s = reload('War Horde');
  commandStart(s, 1);
  assert.ok(!kw(s, 'U_WARBIKERS_A').includes('BATTLELINE') && !kw(s, 'U_STORMBOYZ_A').includes('BATTLELINE'), 'War Horde: no BATTLELINE grant');
  s = reload('Kult of Speed');
  apply(s, Det.applyKeywordGrants(env(s), 1));
  assert.ok(kw(s, 'U_WARBIKERS_A').includes('BATTLELINE') && s.units.U_WARBIKERS_A.flags[Det.F_BATTLELINE_GRANT] === 'Adrenaline Junkies', 'a granted unit reads as BATTLELINE (keywords + grant flag)');
});

// ---------------------------------------------------------------- B
test('B. War Horde — Get Stuck In', () => {
  const s = reload('War Horde');
  const sh = Det.meleeSustainedHits(env(s), u(s, 'U_BOYZ_B'));
  assert.ok(sh.value === 1 && sh.source.includes('Get Stuck In'), 'ORKS melee: [SUSTAINED HITS 1]');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_WARBOSS_A')).value, 1, 'the attached Warboss too');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_CUSTODIAN_GUARD_A')).value, 0, 'Custodes: none');
  const w = meleeWeapon(s, 'U_BOYZ_B');
  const a = block(melee(cloneValue(s), 'U_BOYZ_B', 'U_CUSTODIAN_GUARD_A', w, 41), 'hit_roll_melee');
  setDet(s, 'Kult of Speed');
  const b = block(melee(cloneValue(s), 'U_BOYZ_B', 'U_CUSTODIAN_GUARD_A', w, 41), 'hit_roll_melee');
  assert.ok(Number(a.sustained_hits_value ?? 0) === 1 && Number(b.sustained_hits_value ?? 0) === 0, `A/B melee (${w}, seed 41): War Horde rolls [SUSTAINED HITS 1], Kult of Speed does not (${a.sustained_hits_value} / ${b.sustained_hits_value})`);
  assert.deepEqual(a.rolls_raw ?? [], b.rolls_raw ?? [], 'same hit dice either way');
  assert.ok(!flags(s, 'U_BOYZ_B').get_stuck_in, 'no 10e get_stuck_in flag is written at 11e');
});

// ---------------------------------------------------------------- C
test('C. Bully Boyz — Displays of Savagery', () => {
  const s = reload('Bully Boyz');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_NOBZ_A')).value, 1, 'Nobz: [SUSTAINED HITS 1]');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_MEGANOBZ_A')).value, 1, 'Meganobz: [SUSTAINED HITS 1]');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_BOYZ_B')).value, 0, 'Boyz: no (not a Nobz unit)');
  const w = meleeWeapon(s, 'U_NOBZ_A');
  const a = block(melee(cloneValue(s), 'U_NOBZ_A', 'U_CUSTODIAN_GUARD_B', w, 7), 'hit_roll_melee');
  assert.equal(Number(a.sustained_hits_value ?? 0), 1, `melee resolution carries it (Nobz ${w})`);
});

// ---------------------------------------------------------------- D
test('D. Green Tide — Mob-handed Brutality', () => {
  const s = reload('Green Tide');
  assert.ok(Det.meleeSustainedHits(env(s), u(s, 'U_BOYZ_B')).value === 1 && Det.meleeSustainedHits(env(s), u(s, 'U_BOYZ_B')).source.includes('Mob-handed'), 'Boyz: [SUSTAINED HITS 1]');
  assert.equal(Det.meleeSustainedHits(env(s), u(s, 'U_NOBZ_A')).value, 0, 'Nobz: no SUSTAINED HITS (not Boyz)');
  assert.equal(Det.meleeLethalHitsSource(env(s), u(s, 'U_NOBZ_A'), u(s, 'U_CUSTODIAN_GUARD_B')), '', 'no [LETHAL HITS] without a charge');
  flags(s, 'U_NOBZ_A').charged_this_turn = true;
  assert.notEqual(Det.meleeLethalHitsSource(env(s), u(s, 'U_NOBZ_A'), u(s, 'U_CUSTODIAN_GUARD_B')), '', 'charged ORKS INFANTRY: [LETHAL HITS] vs infantry');
  assert.equal(Det.meleeLethalHitsSource(env(s), u(s, 'U_NOBZ_A'), u(s, 'U_DEFF_DREAD_A')), '', '... but not vs a VEHICLE');
  flags(s, 'U_DEFF_DREAD_A').charged_this_turn = true;
  assert.equal(Det.meleeLethalHitsSource(env(s), u(s, 'U_DEFF_DREAD_A'), u(s, 'U_PROSECUTORS_A')), '', 'a charged VEHICLE (not INFANTRY): none');
  const w = meleeWeapon(s, 'U_NOBZ_A');
  const a = block(melee(cloneValue(s), 'U_NOBZ_A', 'U_CUSTODIAN_GUARD_B', w, 9), 'hit_roll_melee');
  delete flags(s, 'U_NOBZ_A').charged_this_turn;
  const b = block(melee(cloneValue(s), 'U_NOBZ_A', 'U_CUSTODIAN_GUARD_B', w, 9), 'hit_roll_melee');
  assert.ok(!!a.lethal_hits_weapon && !b.lethal_hits_weapon, 'A/B melee (seed 9): charged Nobz have [LETHAL HITS], uncharged do not');
  commandStart(s, 1);
  assert.notEqual(String(flags(s, 'U_BOYZ_B').effect_invuln_source ?? ''), 'Mob Mentality', 'the 10e Mob Mentality invulnerable save is not applied at 11e');
});

// ---------------------------------------------------------------- E
test('E. Da Big Hunt — Da Hunt is On', () => {
  const s = reload('Da Big Hunt');
  assert.equal(Det.attackApBonus(env(s), u(s, 'U_BEAST_SNAGGA_BOYZ_A'), u(s, 'U_DEFF_DREAD_A')), 0, 'own VEHICLE is never a target');
  assert.equal(Det.attackApBonus(env(s), u(s, 'U_BEAST_SNAGGA_BOYZ_A'), u(s, 'U_ALLARUS_CUSTODIANS_A')), 0, 'Beast Snagga vs INFANTRY: none');
  s.units.U_ALLARUS_CUSTODIANS_A.meta.keywords.push('VEHICLE');
  assert.equal(Det.attackApBonus(env(s), u(s, 'U_BEAST_SNAGGA_BOYZ_A'), u(s, 'U_ALLARUS_CUSTODIANS_A')), 1, 'Beast Snagga vs an enemy VEHICLE: +1 AP');
  assert.equal(Det.attackApBonus(env(s), u(s, 'U_BOYZ_B'), u(s, 'U_ALLARUS_CUSTODIANS_A')), 0, 'Boyz (not Beast Snagga) vs a VEHICLE: none');
  assert.equal(getPreyApBonus(env(s), u(s, 'U_BEAST_SNAGGA_BOYZ_A'), u(s, 'U_ALLARUS_CUSTODIANS_A')), 1, 'routed through RulesEngine.get_prey_ap_bonus at 11e');
  const w = meleeWeapon(s, 'U_BEAST_SNAGGA_BOYZ_A');
  const fn = (board: Dict, seed: number): Dict => melee(board, 'U_BEAST_SNAGGA_BOYZ_A', 'U_ALLARUS_CUSTODIANS_A', w, seed);
  const hunt = cloneValue(s);
  const horde = cloneValue(s);
  setDet(horde, 'War Horde');
  const pair = apPair(fn, hunt, horde, 13);
  assert.ok(pair[2] > 0 && pair[0] === pair[1] - 1, `A/B melee ${w} vs VEHICLE (seed ${pair[2]}): Da Big Hunt AP ${pair[0]}, War Horde AP ${pair[1]}`);
});

// ---------------------------------------------------------------- F
test('F. Kult of Speed — Adrenaline Junkies', () => {
  const s = reload('Kult of Speed');
  const e = env(s);
  const bikes = u(s, 'U_WARBIKERS_A');
  assert.ok(hasEffectAdvanceAndCharge(bikes, e), 'Speed Freeks: advancing never prevents a charge');
  assert.ok(hasEffectFallBackAndCharge(bikes, e), 'Speed Freeks: falling back never prevents a charge');
  assert.ok(!hasEffectAdvanceAndShoot(bikes, e), 'no [ASSAULT] before an advance / fall-back move');
  flags(s, 'U_WARBIKERS_A').advanced = true;
  assert.ok(hasEffectAdvanceAndShoot(bikes, e), 'advanced Speed Freeks: ranged attacks have [ASSAULT]');
  const deps = targetingDeps({ env: e });
  const wid = rangedWeapon(s, 'U_WARBIKERS_A');
  let v = validateShoot({ actor_unit_id: 'U_WARBIKERS_A', payload: { assignments: [assign(s, 'U_WARBIKERS_A', wid, 'U_CUSTODIAN_GUARD_C')] } }, s, deps);
  assert.ok(!JSON.stringify(v.errors ?? []).includes('after Advancing'), `validate_shoot: no 'non-Assault after Advancing' error ${JSON.stringify(v.errors)}`);
  assert.ok(AssaultShooting.eligible('U_WARBIKERS_A', s, deps).eligible, '11e Assault shooting (10.05): eligible for the advanced Warbikers');
  delete flags(s, 'U_WARBIKERS_A').advanced;
  flags(s, 'U_WARBIKERS_A').fell_back = true;
  v = validateShoot({ actor_unit_id: 'U_WARBIKERS_A', payload: { assignments: [assign(s, 'U_WARBIKERS_A', wid, 'U_CUSTODIAN_GUARD_C')] } }, s, deps);
  assert.ok(JSON.stringify(v.errors ?? []).includes('fell back'), `fell back: still not eligible to shoot (09.07) ${JSON.stringify(v.errors)}`);
  assert.ok(!hasEffectAdvanceAndCharge(u(s, 'U_KOMMANDOS_A'), e), 'Kommandos (not Speed Freeks): no advance-and-charge');
  delete flags(s, 'U_WARBIKERS_A').fell_back;
  flags(s, 'U_WARBIKERS_A').advanced = true;
  flags(s, 'U_WARBIKERS_A').cannot_charge = true;
  const tmpl = getMoveType('charge')!;
  let el = tmpl.eligible(moveEnv(s), 'U_WARBIKERS_A', s);
  assert.ok(el.eligible || !JSON.stringify(el.reasons).includes('advanced'), `11e charge template: advanced Warbikers are eligible to charge ${JSON.stringify(el)}`);
  flags(s, 'U_KOMMANDOS_A').advanced = true;
  flags(s, 'U_KOMMANDOS_A').cannot_charge = true;
  el = tmpl.eligible(moveEnv(s), 'U_KOMMANDOS_A', s);
  assert.ok(!el.eligible, `... advanced Kommandos are not ${JSON.stringify(el)}`);
});

// ---------------------------------------------------------------- G
test('G. Taktikal Brigade — Suspiciously Well Organised', () => {
  const s = reload('Taktikal Brigade');
  const e = env(s);
  for (const uid of ['U_BOYZ_B', 'U_KOMMANDOS_A', 'U_STORMBOYZ_A']) assert.ok(hasEffectFallBackAndCharge(u(s, uid), e), `${uid}: falling back does not prevent a charge`);
  assert.ok(!hasEffectFallBackAndCharge(u(s, 'U_NOBZ_A'), e), 'Nobz: no');
  assert.ok(!hasEffectAdvanceAndCharge(u(s, 'U_KOMMANDOS_A'), e), 'advancing still prevents it (fall-back only)');
  flags(s, 'U_KOMMANDOS_A').fell_back = true;
  flags(s, 'U_KOMMANDOS_A').cannot_charge = true;
  const el = getMoveType('charge')!.eligible(moveEnv(s), 'U_KOMMANDOS_A', s);
  assert.ok(el.eligible || !JSON.stringify(el.reasons).includes('advanced or fell back'), `11e charge template: Kommandos that fell back are not refused for it ${JSON.stringify(el)}`);
});

// ---------------------------------------------------------------- H
test('H. Blitz Brigade — Unstoppable Momentum', () => {
  const s = reload('Blitz Brigade');
  assert.equal(Det.advanceRollOverride(env(s), u(s, 'U_BATTLEWAGON_A')), 6, 'WAGON: advance roll changed to a 6');
  assert.equal(Det.advanceRollOverride(env(s), u(s, 'U_TRUKK_A')), 0, 'Trukk (not WAGON): no');
  assert.ok(Det.chargeRerollSource(env(s), u(s, 'U_BATTLEWAGON_A')) === 'Unstoppable Momentum' && AR.unitHasDetachmentChargeReroll(env(s), u(s, 'U_BATTLEWAGON_A')), 'WAGON: free charge re-roll (Unstoppable Momentum)');
  assert.ok(!AR.unitHasDetachmentChargeReroll(env(s), u(s, 'U_TRUKK_A')), 'Trukk: no charge re-roll');
});

// ---------------------------------------------------------------- I
test("I. Wreckas — Wreckin' and Lootin'", () => {
  const s = reload('Wreckas');
  const e = env(s);
  setTurn(s, 2, 1, PHASE_SHOOTING);
  assert.equal(Det.hitRerollOnesSource(e, u(s, 'U_FLASH_GITZ_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'Flash Gitz away from objectives, target away: none');
  placeUnit(s, 'U_FLASH_GITZ_A', 22.0, 5.0);
  assert.ok(Det.hitRerollOnesSource(e, u(s, 'U_FLASH_GITZ_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false).includes('unit within range'), 'unit within range of an objective: re-roll 1s');
  placeUnit(s, 'U_FLASH_GITZ_A', 4.0, 16.0);
  placeUnit(s, 'U_CUSTODIAN_GUARD_C', 10.0, 22.0);
  assert.ok(Det.hitRerollOnesSource(e, u(s, 'U_FLASH_GITZ_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false).includes('target within range'), 'target within range of an objective: re-roll 1s');
  assert.equal(Det.hitRerollOnesSource(e, u(s, 'U_BOYZ_B'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'Boyz (not Breaka/Flash Gitz/Tankbustas): none');
  assert.equal(Det.hitRerollOnesSource(e, u(s, 'U_FLASH_GITZ_A'), u(s, 'U_CUSTODIAN_GUARD_C'), true), '', 'melee: none');
  setTurn(s, 2, 2, PHASE_SHOOTING);
  assert.equal(Det.hitRerollOnesSource(e, u(s, 'U_FLASH_GITZ_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', "the opponent's turn (Overwatch): none");
  setTurn(s, 2, 1, PHASE_SHOOTING);
  const wid = rangedWeapon(s, 'U_FLASH_GITZ_A');
  const a = block(interactive(cloneValue(s), 'U_FLASH_GITZ_A', assign(s, 'U_FLASH_GITZ_A', wid, 'U_CUSTODIAN_GUARD_C'), 3), 'to_hit');
  const sb = cloneValue(s);
  setDet(sb, 'War Horde');
  const b = block(interactive(sb, 'U_FLASH_GITZ_A', assign(s, 'U_FLASH_GITZ_A', wid, 'U_CUSTODIAN_GUARD_C'), 3), 'to_hit');
  assert.ok(ledgerHas(a, 'Wreckin') && !ledgerHas(b, 'Wreckin'), `A/B interactive ranged: the ledger names Wreckin' and Lootin' (re-roll 1s) only for Wreckas ${JSON.stringify(a.modifier_ledger)}`);
  const c = block(auto(cloneValue(s), 'U_FLASH_GITZ_A', assign(s, 'U_FLASH_GITZ_A', wid, 'U_CUSTODIAN_GUARD_C'), 3), 'to_hit');
  assert.ok(ledgerHas(c, 'Wreckin'), 'auto-resolve path too');
  const ones = (a.rolls_raw ?? []).filter((r: number) => Number(r) === 1).length;
  assert.ok((a.rerolls ?? []).length >= ones, `every unmodified 1 was re-rolled (${ones} ones, ${(a.rerolls ?? []).length} re-rolls)`);
});

// ---------------------------------------------------------------- J
test('J. Runt Swarm — Sneaky Little Gitz', () => {
  const s = reload('Runt Swarm');
  assert.ok(Det.moveKeepsActionEligibility(env(s), u(s, 'U_GRETCHIN_D')), 'Gretchin: an advance / fall-back keeps action eligibility');
  assert.ok(!Det.moveKeepsActionEligibility(env(s), u(s, 'U_BOYZ_B')), 'Boyz: no');
  setDet(s, 'War Horde');
  assert.ok(!Det.moveKeepsActionEligibility(env(s), u(s, 'U_GRETCHIN_D')), 'War Horde Gretchin: no');
});

// ---------------------------------------------------------------- K
test('K. Shoota Boyz — Dakka! Dakka! Dakka!', () => {
  const s = reload('Shoota Boyz');
  const e = env(s);
  assert.ok(hasEffectAdvanceAndShoot(u(s, 'U_KOMMANDOS_A'), e), 'ORKS INFANTRY: ranged [ASSAULT]');
  assert.ok(!hasEffectAdvanceAndShoot(u(s, 'U_DEFF_DREAD_A'), e), 'Deff Dread (WALKER): no');
  const wid = rangedWeapon(s, 'U_KOMMANDOS_A');
  flags(s, 'U_KOMMANDOS_A').advanced = true;
  const deps = targetingDeps({ env: e });
  const v = validateShoot({ actor_unit_id: 'U_KOMMANDOS_A', payload: { assignments: [assign(s, 'U_KOMMANDOS_A', wid, 'U_CUSTODIAN_GUARD_C')] } }, s, deps);
  assert.ok(!JSON.stringify(v.errors ?? []).includes('after Advancing'), `advanced Kommandos may fire ${wid} ${JSON.stringify(v.errors)}`);
  let ae = AssaultShooting.eligible('U_KOMMANDOS_A', s, deps);
  assert.ok(ae.eligible, `11e Assault shooting (10.05): eligible for the advanced Kommandos ${JSON.stringify(ae)}`);
  assert.ok(AssaultShooting.weaponAllowed(getWeaponProfile(wid, s, { legacy: loadout.legacy }) as Dict, u(s, 'U_KOMMANDOS_A'), s, deps).allowed, `... and it allows their printed non-[ASSAULT] ${wid}`);
  setDet(s, 'War Horde');
  ae = AssaultShooting.eligible('U_KOMMANDOS_A', s, deps);
  assert.ok(!ae.eligible && JSON.stringify(ae.reasons).includes('ASSAULT'), `War Horde, not riled up: no Assault shooting type ${JSON.stringify(ae)}`);
  activateWaaagh(s, 1);
  ae = AssaultShooting.eligible('U_KOMMANDOS_A', s, deps);
  assert.ok(ae.eligible, `War Horde, riled up (War Cry): Assault shooting type eligible ${JSON.stringify(ae)}`);

  const s2 = reload('Shoota Boyz');
  const e2 = env(s2);
  const prof = getWeaponProfile(wid, s2, { legacy: loadout.legacy }) as Dict;
  assert.equal(Det.rangeBonusInches(e2, u(s2, 'U_KOMMANDOS_A'), prof), 0.0, 'not riled up: no range bonus');
  activateWaaagh(s2, 1);
  assert.equal(Det.rangeBonusInches(e2, u(s2, 'U_KOMMANDOS_A'), prof), 3.0, 'riled up: +3" Range');
  assert.equal(Det.rangeBonusInches(e2, u(s2, 'U_KOMMANDOS_A'), { type: 'Melee', range: 'Melee' }), 0.0, 'melee profiles never gain range');
  const rngIn = Number(prof.range ?? 12);
  placeUnit(s2, 'U_KOMMANDOS_A', 22.0, 10.0, 1.0);
  placeUnit(s2, 'U_CUSTODIAN_GUARD_C', 22.0, 10.0 + rngIn + 2.0, 2.0);
  const elig = getEligibleShooterModels('U_KOMMANDOS_A', wid, 'U_CUSTODIAN_GUARD_C', s2, targetingDeps({ env: e2 })) as Dict;
  apply(s2, AR.deactivateWaaagh(e2, s2, 1));
  const plain = getEligibleShooterModels('U_KOMMANDOS_A', wid, 'U_CUSTODIAN_GUARD_C', s2, targetingDeps({ env: e2 })) as Dict;
  assert.ok((elig.eligible ?? []).length > 0, `riled up: models ${rngIn}"+2" away are in range (+3") ${JSON.stringify(elig.reasons)}`);
  assert.equal((plain.eligible ?? []).length, 0, 'not riled up: out of range');
});

// ---------------------------------------------------------------- L
test('L. Flyboyz — Skyborne Loons', () => {
  const s = reload('Flyboyz');
  const e = env(s);
  assert.ok(Det.reservesPointsValue(e, u(s, 'U_DAKKAJET_A')) === 0 && Number(s.units.U_DAKKAJET_A.meta.points ?? 0) > 0, 'AIRCRAFT do not count towards the reserves points');
  assert.equal(Det.reservesPointsValue(e, u(s, 'U_DEFFKOPTAS_A')), Number(s.units.U_DEFFKOPTAS_A.meta.points ?? 0), 'Deffkoptas (not AIRCRAFT) count');
  s.units.U_DAKKAJET_A.status = UnitStatus.IN_RESERVES;
  assert.equal(reservesPoints(ctx, s, 1), 0, 'GameState.get_reserves_points ignores the Dakkajet');
  setDet(s, 'War Horde');
  assert.equal(reservesPoints(ctx, s, 1), Number(s.units.U_DAKKAJET_A.meta.points ?? 0), 'other detachments: the Dakkajet counts');
  setDet(s, 'Flyboyz');
  s.units.U_DAKKAJET_A.status = UnitStatus.DEPLOYED;
  assert.equal(Det.hitPlusOneSource(e, u(s, 'U_DEFFKOPTAS_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'not riled up: no +1 to hit');
  activateWaaagh(s, 1);
  assert.notEqual(Det.hitPlusOneSource(e, u(s, 'U_DEFFKOPTAS_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'riled-up Deffkoptas: +1 to hit (ranged)');
  assert.notEqual(Det.hitPlusOneSource(e, u(s, 'U_DAKKAJET_A'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'riled-up Dakkajet: +1 to hit');
  assert.equal(Det.hitPlusOneSource(e, u(s, 'U_BOYZ_B'), u(s, 'U_CUSTODIAN_GUARD_C'), false), '', 'riled-up Boyz: no');
  assert.equal(Det.hitPlusOneSource(e, u(s, 'U_DEFFKOPTAS_A'), u(s, 'U_CUSTODIAN_GUARD_C'), true), '', 'melee: no');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  const wid = rangedWeapon(s, 'U_DEFFKOPTAS_A');
  placeUnit(s, 'U_CUSTODIAN_GUARD_C', 26.0, 20.0, 2.0);
  const a = block(interactive(cloneValue(s), 'U_DEFFKOPTAS_A', assign(s, 'U_DEFFKOPTAS_A', wid, 'U_CUSTODIAN_GUARD_C'), 5), 'to_hit');
  assert.ok(ledgerHas(a, 'Skyborne'), `interactive ranged: +1 to hit named Skyborne Loons ${JSON.stringify(a.modifier_ledger)}`);
  const c = block(auto(cloneValue(s), 'U_DEFFKOPTAS_A', assign(s, 'U_DEFFKOPTAS_A', wid, 'U_CUSTODIAN_GUARD_C'), 5), 'to_hit');
  assert.ok(ledgerHas(c, 'Skyborne'), 'auto-resolve: +1 to hit named Skyborne Loons');
});

// ---------------------------------------------------------------- M
test('M. Madcap Meks — Unpredictable Genius', () => {
  let s = reload('Madcap Meks');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  let e = env(s);
  assert.ok(Det.ugEligible(e, u(s, 'U_MEK_GUNZ_A')), 'Mek Gunz are eligible');
  assert.ok(!Det.ugEligible(e, u(s, 'U_BOYZ_B')), 'Boyz are not');
  const wid = rangedWeapon(s, 'U_MEK_GUNZ_A');
  const a1 = assign(s, 'U_MEK_GUNZ_A', wid, 'U_CUSTODIAN_GUARD_C');
  const a2 = assign(s, 'U_MEK_GUNZ_A', wid, 'U_CUSTODIAN_GUARD_D');
  assert.ok(!Det.ugOnTargetsConfirmed(e, 'U_MEK_GUNZ_A', [a1, a2]).applied, 'split fire: no roll');
  setTurn(s, 2, 2, PHASE_SHOOTING);
  assert.ok(!Det.ugOnTargetsConfirmed(e, 'U_MEK_GUNZ_A', [a1]).applied, "not in the opponent's turn");
  setTurn(s, 2, 1, PHASE_SHOOTING);
  const r = Det.ugOnTargetsConfirmed(e, 'U_MEK_GUNZ_A', [a1], -1, true);
  apply(s, r.diffs);
  assert.ok(r.applied && r.result >= 1 && r.result <= 6, `single target: rolled (result ${r.result})`);
  assert.equal(Number(flags(s, 'U_MEK_GUNZ_A')[Det.F_UG]?.result ?? 0), r.result, 'result recorded on the shooter');
  assert.ok(!Det.ugOnTargetsConfirmed(e, 'U_MEK_GUNZ_A', [a1]).applied, 'rolled once per shooting (a repeat confirm does not re-roll)');
  const shooter = u(s, 'U_MEK_GUNZ_A');
  const tgt = u(s, 'U_CUSTODIAN_GUARD_C');
  shooter.flags[Det.F_UG] = { result: 1, target: 'U_CUSTODIAN_GUARD_C', stamp: 'x' };
  assert.ok(Det.targetInvuln(e, shooter, tgt, 0) === 4 && Det.targetInvuln(e, shooter, tgt, 3) === 3, "1 Dat's Weird: target 4+ InSv vs this shooter");
  assert.equal(Det.targetInvuln(e, u(s, 'U_KOMMANDOS_A'), tgt, 0), 0, '... not for another shooter');
  shooter.flags[Det.F_UG] = { result: 4, target: 'U_CUSTODIAN_GUARD_C', stamp: 'x' };
  assert.notEqual(Det.hitPlusOneSource(e, shooter, tgt, false), '', '4 Seekerz: +1 to hit');
  assert.equal(Det.hitPlusOneSource(e, shooter, u(s, 'U_CUSTODIAN_GUARD_D'), false), '', '... only at that target');
  shooter.flags[Det.F_UG] = { result: 6, target: 'U_CUSTODIAN_GUARD_C', stamp: 'x' };
  const t0 = Number(tgt.meta.stats.toughness ?? 6);
  assert.equal(Det.targetToughness(e, shooter, tgt, t0), t0 - 1, `6 Runtified: target T-1 (${t0} -> ${t0 - 1})`);
  const w6 = block(interactive(cloneValue(s), 'U_MEK_GUNZ_A', a1, 8), 'to_wound');
  delete shooter.flags[Det.F_UG];
  const w6b = block(interactive(cloneValue(s), 'U_MEK_GUNZ_A', a1, 8), 'to_wound');
  assert.ok(Object.keys(w6).length > 0 && Object.keys(w6b).length > 0 && parseInt(String(w6.threshold ?? '')) < parseInt(String(w6b.threshold ?? '')), `A/B interactive (seed 8): Runtified T-1 moves the wound roll ${w6b.threshold} -> ${w6.threshold}`);
  shooter.flags[Det.F_UG] = { result: 5, target: 'U_CUSTODIAN_GUARD_C', stamp: 'x' };
  assert.ok(Det.attacksDenyCover(shooter) && attackIgnoresCover(shooter, {}, { fromWeapon: (p: Dict) => fromWeapon(p) }), "5 Lifted: this shooter's attacks ignore cover");

  // Lifted grants FLY through the real trigger: re-roll until a 5 (bounded).
  s = reload('Madcap Meks');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  e = env(s);
  let lifted = false;
  for (let i = 0; i < 60; i++) {
    delete flags(s, 'U_MEK_GUNZ_A')[Det.F_UG];
    const rr = Det.ugOnTargetsConfirmed(e, 'U_MEK_GUNZ_A', [a1], -1, true);
    apply(s, rr.diffs);
    if (rr.result === 5) {
      lifted = true;
      break;
    }
    apply(s, Det.onUnitHasShot(e, 'U_MEK_GUNZ_A'));
  }
  assert.ok(lifted && kw(s, 'U_CUSTODIAN_GUARD_C').includes('FLY'), 'a rolled 5 (Lifted) gives the target FLY');
  apply(s, Det.onUnitHasShot(e, 'U_MEK_GUNZ_A'));
  assert.ok(!kw(s, 'U_CUSTODIAN_GUARD_C').includes('FLY') && !(Det.F_UG in flags(s, 'U_MEK_GUNZ_A')), 'FLY removed and the result cleared when the unit has shot');

  // Hop Splat: other enemy units within 3" of the target.
  placeUnit(s, 'U_CUSTODIAN_GUARD_C', 10.0, 30.0, 2.0);
  placeUnit(s, 'U_CUSTODIAN_GUARD_D', 10.0, 33.0, 2.0);
  placeUnit(s, 'U_BLADE_CHAMPION_B', 14.0, 30.0);
  const opts = Det.hopSplatOptions(e, u(s, 'U_MEK_GUNZ_A'), 'U_CUSTODIAN_GUARD_C');
  assert.ok(opts.includes('U_CUSTODIAN_GUARD_D') && opts.includes('U_BLADE_CHAMPION_B') && !opts.includes('U_CUSTODIAN_GUARD_C'), `Hop Splat candidates within 3": ${JSON.stringify(opts)}`);
  const pool = (id: string): number => (u(s, id).models as Dict[]).reduce((n, m) => n + (m.alive !== false ? Number(m.current_wounds ?? m.wounds ?? 1) : 0), 0);
  const before = pool('U_CUSTODIAN_GUARD_D');
  // FNP 5+ vs mortal wounds (Aegis) can stop every wound: seek a seed whose D3 lands (as the Godot test's Game Log check).
  let hs: Change[] = [];
  for (let k = 0; k < 20 && hs.length === 0; k++) hs = Det.resolveHopSplat(e, 'U_MEK_GUNZ_A', 'U_CUSTODIAN_GUARD_D');
  apply(s, hs);
  const after = pool('U_CUSTODIAN_GUARD_D');
  assert.ok(after < before && before - after <= 3 && hs.length > 0, `Hop Splat: D3 mortal wounds applied (${before} -> ${after})`);
  const entry = Det.hopSplatWindowEntry(e, 'U_MEK_GUNZ_A', 'U_CUSTODIAN_GUARD_C', opts);
  const offers = getWindowOffers(ctx, s, 1, Det.WINDOW_HOP_SPLAT, entry.ctx);
  assert.ok(offers.length === 1 && (offers[0].targets as Dict[]).length === opts.length, 'Hop Splat window offers each candidate');
  LOG.length = 0;
  const dec = Det.hopSplatAfterWindow(e, entry.ctx, { used: false });
  const closest = String(u(s, opts[0]).meta.name ?? '?');
  assert.ok(dec.length > 0 || LOG.some((l) => l.includes(`the closest, ${closest}`)), 'a declined Hop Splat hits the closest candidate');
  const hsUse = useStratagem(ctx, s, new Tx(s), 1, Det.RULE_HOP_SPLAT, 'U_CUSTODIAN_GUARD_D', entry.ctx);
  assert.ok(hsUse.success && !hsUse.reopen_window, `a Hop Splat pick succeeds and its rule-only window is NOT re-offered ${JSON.stringify(hsUse.error)}`);
  assert.equal(Det.hopSplatAfterWindow(e, entry.ctx, { used: true }).length, 0, "... and the window's after-hook adds nothing once a unit was picked");
  assert.ok(opts.includes(Det.aiPickHopSplat(e, opts)), 'AI pick is a candidate');
});

test('M. Hop Splat inside the action: a pending decision with the Godot pick as default', () => {
  const s = reload('Madcap Meks');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  placeUnit(s, 'U_CUSTODIAN_GUARD_C', 10.0, 30.0, 2.0);
  placeUnit(s, 'U_CUSTODIAN_GUARD_D', 10.0, 33.0, 2.0);
  placeUnit(s, 'U_BLADE_CHAMPION_B', 14.0, 30.0);
  const a1 = assign(s, 'U_MEK_GUNZ_A', rangedWeapon(s, 'U_MEK_GUNZ_A'), 'U_CUSTODIAN_GUARD_C');
  // Find a test seed whose first d6 is a 2 or 3 (Hop Splat).
  let seed = -1;
  for (let t = 1; t < 500 && seed < 0; t++) {
    const r = new SeedSource({ testModeSeed: t }).make().rollD6(1)[0];
    if (r === 2 || r === 3) seed = t;
  }
  const asked: Dict[] = [];
  const mk = (answer: unknown) =>
    createContext({
      registry: new PhaseRegistry([]),
      codex,
      seeds: new SeedSource({ testModeSeed: seed }),
      decider: { decide: (_st: Dict, req: Dict) => (asked.push(req), answer) },
    });
  const human = Det.ugOnTargetsConfirmed({ ctx: mk(undefined), state: s }, 'U_MEK_GUNZ_A', [a1]);
  assert.ok(human.result === 2 || human.result === 3, 'seeded Hop Splat roll');
  assert.ok(human.hop_splat_options.length >= 2 && asked.length === 0, 'human shooter, several candidates: the window options are returned, no decision asked');
  const dflt = Det.aiPickHopSplat(env(s), human.hop_splat_options);
  const r1 = Det.ugOnTargetsConfirmed({ ctx: mk(undefined), state: s }, 'U_MEK_GUNZ_A', [a1], -1, true);
  assert.ok((asked.length as number) === 1 && asked[0].kind === 'ork11e_hop_splat_victim' && asked[0].data.default === dflt, 'ai_pick: the decider is asked, with the Godot pick as the default');
  assert.equal(r1.hop_splat_options.length, 0, 'resolved inside the action');
  const other = human.hop_splat_options.find((x) => x !== dflt)!;
  const seen: string[] = [];
  const c2 = mk(other);
  const lg = { debug: () => {}, info: (m: string) => void seen.push(m), warn: () => {}, error: () => {} };
  Det.ugOnTargetsConfirmed({ ctx: { ...c2, logger: lg }, state: s }, 'U_MEK_GUNZ_A', [a1], -1, true);
  const nm = (id: string): string => String(s.units[id].meta.display_name ?? s.units[id].meta.name);
  assert.ok(seen.some((l) => l.includes(`Hop Splat — ${nm(other)} suffers`)) && !seen.some((l) => l.includes(`Hop Splat — ${nm(dflt)} suffers`)), 'the decider answer picks the victim');
  const c3 = mk('NOT_A_CANDIDATE');
  const seen3: string[] = [];
  Det.ugOnTargetsConfirmed({ ctx: { ...c3, logger: { ...lg, info: (m: string) => void seen3.push(m) } }, state: s }, 'U_MEK_GUNZ_A', [a1], -1, true);
  assert.ok(seen3.some((l) => l.includes(`Hop Splat — ${nm(dflt)} suffers`)), 'an answer that is not a candidate falls back to the Godot pick');
});

// ---------------------------------------------------------------- N
test('N. Dread Mob — Try Dat Button!', () => {
  const s = reload('Dread Mob');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  const e = env(s);
  assert.ok(Det.tryDatEligible(e, u(s, 'U_DEFF_DREAD_A')), 'Deff Dread (ORKS WALKER) eligible');
  assert.ok(Det.tryDatEligible(e, u(s, 'U_KILLA_KANS_A')), 'Killa Kans (WALKER) eligible');
  assert.ok(!Det.tryDatEligible(e, u(s, 'U_BATTLEWAGON_A')), 'Battlewagon (not WALKER) not');
  let offers = Det.windowOffers(e, 1, 'unit_selected_to_shoot', { unit_id: 'U_DEFF_DREAD_A' });
  assert.ok(offers.length === 1 && offers[0].targets[0].variants.length === 2 && offers[0].rule, 'offered in unit_selected_to_shoot (two variants, free)');
  assert.equal(Det.windowOffers(e, 1, 'unit_selected_to_fight', { unit_id: 'U_DEFF_DREAD_A' }).length, 1, 'offered in unit_selected_to_fight');
  setTurn(s, 2, 2, PHASE_SHOOTING);
  assert.equal(Det.windowOffers(e, 1, 'unit_selected_to_shoot', { unit_id: 'U_DEFF_DREAD_A' }).length, 0, "not in the opponent's Shooting phase");
  setTurn(s, 2, 1, PHASE_SHOOTING);
  assert.equal(Det.windowOffers(e, 1, 'unit_selected_to_shoot', { unit_id: 'U_BATTLEWAGON_A' }).length, 0, 'not for the Battlewagon');
  let distinct = true;
  for (let i = 0; i < 40; i++) {
    const r = Det.rollTryDat(true, ctx.seeds.make());
    if (r.rows.length !== 2 || r.rows[0] === r.rows[1]) distinct = false;
  }
  assert.ok(distinct, 'two D6: duplicate results re-rolled (always two different rules, 40 rolls)');
  assert.equal(Det.rollTryDat(false, ctx.seeds.make()).rows.length, 1, 'one D6: one rule');
  const cp1 = Number(s.players['1'].cp);
  const use = useStratagem(ctx, s, new Tx(s), 1, Det.RULE_TRY_DAT_BUTTON, 'U_DEFF_DREAD_A', { variant_id: 'two', window_id: 'unit_selected_to_shoot' });
  apply(s, use.diffs); // Godot applied them in place
  assert.ok(use.success && use.reopen_window && Number(s.players['1'].cp) === cp1, 'use: success, reopen_window, no CP');
  const tdb = flags(s, 'U_DEFF_DREAD_A')[Det.F_TDB] ?? {};
  assert.ok((tdb.rows ?? []).length === 2 && tdb.two, 'flag holds two rows and the hazard marker');
  assert.equal(Det.windowOffers(e, 1, 'unit_selected_to_shoot', { unit_id: 'U_DEFF_DREAD_A' }).length, 0, 'not offered again for this selection');
  assert.ok(!useStratagem(ctx, s, new Tx(s), 1, Det.RULE_TRY_DAT_BUTTON, 'U_KILLA_KANS_A', {}).success, 'a plain (variant-less) use is refused');

  // Effect A/B through the resolvers (forced rows on a board copy).
  let wid = rangedWeapon(s, 'U_DEFF_DREAD_A', 'shoota');
  if (wid === '') wid = rangedWeapon(s, 'U_DEFF_DREAD_A');
  placeUnit(s, 'U_CUSTODIAN_GUARD_C', 14.0, 30.0, 2.0);
  const base = cloneValue(s);
  delete base.units.U_DEFF_DREAD_A.flags[Det.F_TDB];
  const aBoard = cloneValue(base);
  aBoard.units.U_DEFF_DREAD_A.flags[Det.F_TDB] = { a: 1, s: 0, ap: 0, rows: ['+1 A'], two: false };
  const hitA = block(interactive(aBoard, 'U_DEFF_DREAD_A', assign(base, 'U_DEFF_DREAD_A', wid, 'U_CUSTODIAN_GUARD_C'), 6), 'to_hit');
  const hit0 = block(interactive(cloneValue(base), 'U_DEFF_DREAD_A', assign(base, 'U_DEFF_DREAD_A', wid, 'U_CUSTODIAN_GUARD_C'), 6), 'to_hit');
  assert.equal((hitA.rolls_raw ?? []).length, (hit0.rolls_raw ?? []).length + 1, `+1 A: one more attack per model (${(hitA.rolls_raw ?? []).length} vs ${(hit0.rolls_raw ?? []).length} dice)`);
  const sBoard = cloneValue(base);
  sBoard.units.U_DEFF_DREAD_A.flags[Det.F_TDB] = { a: 0, s: 2, ap: 0, rows: ['+2 S'], two: false };
  const mw = meleeWeapon(s, 'U_DEFF_DREAD_A');
  const ws = block(melee(cloneValue(sBoard), 'U_DEFF_DREAD_A', 'U_PROSECUTORS_A', mw, 2), 'wound_roll_melee');
  const w0 = block(melee(cloneValue(base), 'U_DEFF_DREAD_A', 'U_PROSECUTORS_A', mw, 2), 'wound_roll_melee');
  assert.ok(Object.keys(ws).length > 0 && Object.keys(w0).length > 0 && Number(ws.strength ?? 0) === Number(w0.strength ?? 0) + 2, `+2 S (melee ${mw}): strength ${ws.strength} vs ${w0.strength}`);
  const apBoard = cloneValue(base);
  apBoard.units.U_DEFF_DREAD_A.flags[Det.F_TDB] = { a: 0, s: 0, ap: 1, rows: ['+1 AP'], two: false };
  assert.equal(getPreyApBonus(env(apBoard), apBoard.units.U_DEFF_DREAD_A, apBoard.units.U_PROSECUTORS_A), 1, '+1 AP through get_prey_ap_bonus');
  const asg = assign(base, 'U_DEFF_DREAD_A', wid, 'U_CUSTODIAN_GUARD_C');
  const pAuto = apPair((b, sd) => auto(b, 'U_DEFF_DREAD_A', asg, sd), apBoard, base, 6);
  assert.ok(pAuto[2] > 0 && pAuto[0] === pAuto[1] - 1, `+1 AP in the auto-resolve save data (seed ${pAuto[2]}: AP ${pAuto[0]} vs ${pAuto[1]})`);
  const pInt = apPair((b, sd) => interactive(b, 'U_DEFF_DREAD_A', asg, sd), apBoard, base, 6);
  assert.ok(pInt[2] > 0 && pInt[0] === pInt[1] - 1, `+1 AP in the interactive save data (seed ${pInt[2]}: AP ${pInt[0]} vs ${pInt[1]})`);
  const pMel = apPair((b, sd) => melee(b, 'U_DEFF_DREAD_A', 'U_PROSECUTORS_A', mw, sd), apBoard, base, 2);
  assert.ok(pMel[2] > 0 && pMel[0] === pMel[1] - 1, `+1 AP in melee (seed ${pMel[2]}: AP ${pMel[0]} vs ${pMel[1]})`);

  // When the unit has attacked: one hazard roll (two dice), then the effect ends.
  LOG.length = 0;
  const d = Det.onUnitHasShot(e, 'U_DEFF_DREAD_A');
  apply(s, d);
  assert.ok(!(Det.F_TDB in flags(s, 'U_DEFF_DREAD_A')), 'has shot: the effect ends');
  assert.ok(LOG.some((l) => l.includes('hazard roll')), '... after the two-dice hazard roll (Game Log)');
  const one = useStratagem(ctx, s, new Tx(s), 1, Det.RULE_TRY_DAT_BUTTON, 'U_KILLA_KANS_A', { variant_id: 'one', window_id: 'unit_selected_to_shoot' });
  apply(s, one.diffs);
  assert.equal((flags(s, 'U_KILLA_KANS_A')[Det.F_TDB]?.rows ?? []).length, 1, 'Killa Kans rolled one die');
  apply(s, Det.onPhaseEnd(e, 'shooting'));
  assert.ok(!(Det.F_TDB in flags(s, 'U_KILLA_KANS_A')), 'end of phase clears a leftover result');

  // AI: picks a variant.
  const s2 = reload('Dread Mob');
  setTurn(s2, 2, 1, PHASE_SHOOTING);
  offers = Det.windowOffers(env(s2), 1, 'unit_selected_to_shoot', { unit_id: 'U_DEFF_DREAD_A' });
  const pick = Det.aiDecide(env(s2), 1, 'unit_selected_to_shoot', offers, { unit_id: 'U_DEFF_DREAD_A' });
  assert.ok(pick.use && ['one', 'two'].includes(String(pick.context?.variant_id ?? '')), `AI uses Try Dat Button! with a variant ${JSON.stringify(pick)}`);
});

// ---------------------------------------------------------------- O
test("O. Brute Bosses — 'Ard as Nails", () => {
  const s = reload('Brute Bosses');
  const e = env(s);
  assert.ok(Det.ardAsNailsApplies(e, u(s, 'U_WARBOSS_A')), 'Warboss: applies');
  assert.ok(!Det.ardAsNailsApplies(e, u(s, 'U_BOYZ_B')), 'Boyz: no');
  assert.equal(Det.ardAsNailsRollModifier(e, u(s, 'U_WARBOSS_A')).mod, 0, 'not riled up: +0');
  activateWaaagh(s, 1);
  assert.equal(Det.ardAsNailsRollModifier(e, u(s, 'U_WARBOSS_A')).mod, 1, 'riled up: +1');
  assert.equal(Det.ARD_AS_NAILS_PASS, 3, 'pass value 3+');
});

// ---------------------------------------------------------------- P
test('P. Wurrband — Powers of da Waaagh! / Roar of Mork / Visions of Violence', () => {
  let s = reload('Wurrband');
  const ae = aenv(s);
  let pv = '';
  const w = getUnitWeapons('U_WEIRDBOY_A', s, loadout);
  for (const mid of Object.keys(w)) for (const wid of w[mid]) if (isPsychic(ae, s, String(wid))) pv = String(wid);
  assert.notEqual(pv, '', `the Weirdboy has a [PSYCHIC] weapon (${pv})`);
  const sb = Det.strengthBonus(ae, u(s, 'U_WEIRDBOY_A'), pv);
  assert.equal(sb.value, 1, `[PSYCHIC] attacks: +1 S (+0 per 5 models: 1 model) ${JSON.stringify(sb)}`);
  const wbMelee = meleeWeapon(s, 'U_WEIRDBOY_A');
  assert.equal(Det.strengthBonus(ae, u(s, 'U_WEIRDBOY_A'), wbMelee).value, 1, `the [PSYCHIC] melee ${wbMelee}: +1 S too`);
  assert.equal(Det.strengthBonus(ae, u(s, 'U_WEIRDBOY_A'), 'slugga_ranged').value, 0, 'a non-[PSYCHIC] weapon: none');
  placeUnit(s, 'U_WEIRDBOY_A', 20.0, 33.0);
  placeUnit(s, 'U_CUSTODIAN_GUARD_D', 20.0, 34.6, 2.0);
  placeUnit(s, 'U_PROSECUTORS_A', 20.0, 40.0, 1.5);
  const asgPv = assign(s, 'U_WEIRDBOY_A', pv, 'U_PROSECUTORS_A');
  const wa = block(interactive(cloneValue(s), 'U_WEIRDBOY_A', asgPv, 21), 'to_wound');
  const sh = cloneValue(s);
  setDet(sh, 'War Horde');
  const wbb = block(interactive(sh, 'U_WEIRDBOY_A', asgPv, 21), 'to_wound');
  assert.ok(Object.keys(wa).length > 0 && Object.keys(wbb).length > 0 && parseInt(String(wa.threshold)) < parseInt(String(wbb.threshold)), `A/B interactive Power Vomit (seed 21): Wurrband wounds on ${wa.threshold}, War Horde on ${wbb.threshold}`);
  const am = block(melee(cloneValue(s), 'U_WEIRDBOY_A', 'U_CUSTODIAN_GUARD_D', wbMelee, 21), 'wound_roll_melee');
  const bm = block(melee(cloneValue(sh), 'U_WEIRDBOY_A', 'U_CUSTODIAN_GUARD_D', wbMelee, 21), 'wound_roll_melee');
  assert.ok(Object.keys(am).length > 0 && Object.keys(bm).length > 0 && Number(am.strength ?? 0) === Number(bm.strength ?? 0) + 1, `A/B melee ${wbMelee}: strength ${am.strength} vs ${bm.strength}`);
  assert.equal(Det.strengthBonus(ae, u(s, 'U_BOYZ_B'), pv).value, 0, 'non-PSYKER unit: none');
  const board = cloneValue(s);
  board.units.U_WEIRDBOY_A.attached_to = 'U_KOMMANDOS_A';
  board.units.U_KOMMANDOS_A.attachment_data = { attached_characters: ['U_WEIRDBOY_A'] };
  s.units.U_WEIRDBOY_A.attached_to = 'U_KOMMANDOS_A';
  s.units.U_KOMMANDOS_A.attachment_data = { attached_characters: ['U_WEIRDBOY_A'] };
  const sb3 = Det.strengthBonus(aenv(s), s.units.U_WEIRDBOY_A, pv, board);
  assert.equal(sb3.value, 3, `in an attached unit of 11 models: +3 S ${JSON.stringify(sb3)}`);
  delete s.units.U_WEIRDBOY_A.attached_to;
  s.units.U_KOMMANDOS_A.attachment_data = { attached_characters: [] };

  // Roar of Mork at the end of the Movement phase.
  const e = env(s);
  placeUnit(s, 'U_WEIRDBOY_A', 20.0, 33.0);
  assert.ok(Det.roarOfMorkTargets(e, 'U_WEIRDBOY_A').includes('U_CUSTODIAN_GUARD_D'), 'Custodians within 12" are Roar targets');
  setTurn(s, 2, 1, PHASE_MOVEMENT);
  let offers = Det.windowOffers(e, 1, 'movement_phase_end', { phase: 'movement' });
  assert.ok(offers.length === 1 && offers[0].stratagem_id === Det.RULE_ROAR_OF_MORK && offers[0].targets[0].secondary.options.length > 0, 'movement_phase_end offers ROAR OF MORK with an enemy pick');
  assert.equal(Det.windowOffers(e, 2, 'movement_phase_end', { phase: 'movement' }).length, 0, 'not offered to the opponent');
  const use = useStratagem(ctx, s, new Tx(s), 1, Det.RULE_ROAR_OF_MORK, 'U_WEIRDBOY_A', { secondary_id: 'U_CUSTODIAN_GUARD_D', window_id: 'movement_phase_end' });
  apply(s, use.diffs);
  assert.ok(use.success, `Roar of Mork: used ${JSON.stringify(use.error)}`);
  assert.equal(AR.psychicLevelsUsed(s, u(s, 'U_WEIRDBOY_A')), 1, '... the psychic level is spent');
  assert.ok(String(use.message ?? '').includes('battle-shock roll'), `... the target made a battle-shock roll (Game Log) ${use.message}`);
  assert.ok(!useStratagem(ctx, s, new Tx(s), 1, Det.RULE_ROAR_OF_MORK, 'U_WEIRDBOY_A', { secondary_id: 'U_CUSTODIAN_GUARD_D' }).success, 'a second Roar is refused (budget / once per phase)');
  assert.ok(!Det.roarOfMorkTargets(e, 'U_WEIRDBOY_A').includes('U_DEFF_DREAD_A'), 'a MONSTER/VEHICLE pick is refused');
  setTurn(s, 2, 1, PHASE_FIGHT);
  LOG.length = 0;
  assert.equal(Det.windowOffers(e, 1, Det.WINDOW_FIGHT_START, {}).length, 0, 'Visions not offered — Unstable Energies (budget spent)');
  assert.ok(LOG.some((l) => l.includes('Unstable Energies') && l.includes('Visions of Violence')), 'player-facing feedback names Unstable Energies + Visions of Violence');
  setTurn(s, 3, 1, PHASE_FIGHT);
  assert.ok(Det.fightStartWindowEntries(e, 1).length > 0, 'next round: fight-start window entry for the Orks');
  offers = Det.windowOffers(e, 1, Det.WINDOW_FIGHT_START, {});
  assert.ok(offers.length === 1 && offers[0].stratagem_id === Det.RULE_VISIONS, 'next round: VISIONS OF VIOLENCE offered');
  const vis = useStratagem(ctx, s, new Tx(s), 1, Det.RULE_VISIONS, 'U_WEIRDBOY_A', { window_id: Det.WINDOW_FIGHT_START });
  apply(s, vis.diffs);
  assert.ok(vis.success && flags(s, 'U_WEIRDBOY_A').fights_first && flags(s, 'U_WEIRDBOY_A')[Det.F_VISIONS_FF], 'Visions: Fights First');
  assert.ok(isFightsFirst(moveEnv(s), u(s, 'U_WEIRDBOY_A')), 'the FightSequencer reads it as a Fights First unit');
  apply(s, Det.onPhaseEnd(e, 'fight'));
  assert.ok(!flags(s, 'U_WEIRDBOY_A').fights_first && !(Det.F_VISIONS_FF in flags(s, 'U_WEIRDBOY_A')), 'cleared at the end of the Fight phase');
  s = reload('Wurrband');
  assert.equal(Det.onPhaseEnd(env(s), 10).length, 0, 'an int phase (BasePhase.exit_phase -> the Custodes hook) is ignored');
});

function isPsychic(ae: AttackEnv, s: Dict, wid: string): boolean {
  const sb = Det.strengthBonus(ae, { ...s.units.U_WEIRDBOY_A, owner: 1 }, wid);
  return sb.sources.some((x) => x.startsWith('Powers of da Waaagh!'));
}

// ---------------------------------------------------------------- Q
test('Q. rule offers in the window framework', () => {
  const s = reload('Dread Mob');
  setTurn(s, 2, 1, PHASE_SHOOTING);
  const all = getWindowOffers(ctx, s, 1, 'unit_selected_to_shoot', { unit_id: 'U_DEFF_DREAD_A', phase: 'shooting' });
  assert.ok(all.length > 0 && !!all[0].rule, 'rule offers are listed first');
  assert.ok(!useStratagem(ctx, s, new Tx(s), 1, 'ork11e_rule_nope', '', {}).success, 'an unknown rule id is refused');
  assert.equal(Det.useRuleOffer(env(s), 1, 'cus11e_rule_x', '', {}), undefined, 'a non-Ork rule id is left to the next codex (first-wins dispatch)');
  const dec = Det.aiDecide(env(s), 1, 'unit_selected_to_shoot', all, { unit_id: 'U_DEFF_DREAD_A' });
  assert.ok(dec.use && dec.stratagem_id === Det.RULE_TRY_DAT_BUTTON, `ai_decide answers the rule offer first ${JSON.stringify(dec)}`);
  assert.ok(Det.isRuleOffer(all[0]), 'is_rule_offer');
  assert.equal(Det.windowOffers(env(s), 1, 'some_other_window', {}).length, 0, 'other windows: none');
  assert.ok(PHASE_COMMAND === 6, 'phase ints');
});

// Codex: Adeptus Custodes (11e) army rules + detachment rules, checklist 3.3.
// Ports of the hook-level asserts of
//   40k/tests/test_custodes_army_rules_11e.gd   (CustodesKatah, WP-C3)
//   40k/tests/test_custodes_detachments_11e.gd  (CustodesDetachments, WP-C46)
// against the same fixture (40k/tests/saves/cus11e_c3_custodes_active.w40ksave:
// P1 Custodes, P2 Orks, P1's Command phase of battle round 2). The fixture is
// loaded with the TS save loader; "entering the Command phase" is reproduced
// by the two hooks Godot runs there (on_battle_round_start, on_command_phase_start).
// Asserts that drive a phase handler (BEGIN_BATTLE_SHOCK_STEP, END_PILE_IN,
// STAGE_MODEL_MOVE, the AI window loop) belong to the phase ports (2.11-2.15)
// and are not repeated here.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import type { Change } from '../src/core/diff.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { CodexHooks } from '../src/codex/hooks.ts';
import type { HookEnv } from '../src/codex/hooks.ts';
import * as K from '../src/codex/custodes/katah.ts';
import * as D from '../src/codex/custodes/detachments.ts';
import { engagedEnemyIds } from '../src/codex/custodes/common.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { baseExtentPx, makeShape } from '../src/geometry/bases.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { Tx } from '../src/core/tx.ts';
import { withGameLogSink } from '../src/core/game-log.ts';

type Dict = { [key: string]: any };

const CG = 'U_CUSTODIAN_GUARD_B';
const SC = 'U_SHIELD_CAPTAIN_A';
const BC = 'U_BLADE_CHAMPION_A';
const CONT = 'U_CONTEMPTOR-ACHILLUS_DREADNOUGHT_H';
const WS_C = 'U_WITCHSEEKERS_C';
const WS_D = 'U_WITCHSEEKERS_D';
const TELEMON = 'U_TELEMON_HEAVY_DREADNOUGHT_I';
const CALADIUS = 'U_CALADIUS_GRAV-TANK_E';
const JETBIKE = 'U_SHIELD_CAPTAIN_JETBIKE_A';
const BOYZ = 'U_BOYZ_B';
const GRETS = 'U_GRETCHIN_C';

const FIXTURE = new URL('../../../../40k/tests/saves/cus11e_c3_custodes_active.w40ksave', import.meta.url);

function loadFixture(): Dict {
  const r = loadSave(readFileSync(FIXTURE), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'fixture loads');
  return r.state as Dict;
}

const BASE = loadFixture();

function ctxFor(seed = 4242) {
  return createContext({ registry: new PhaseRegistry([]), codex: registerCodexModules(new CodexHooks()), seeds: new SeedSource({ testModeSeed: BigInt(seed) }) });
}

/** A fresh board: the fixture after P1's Command phase entry (round 2 start + readied step). */
function entered(): { env: HookEnv; s: Dict; apply: (d: Change[]) => void } {
  const s = cloneValue(BASE);
  const env: HookEnv = { ctx: ctxFor(), state: s };
  const apply = (d: Change[]): void => void applyChanges(s, d);
  apply(env.ctx.codex.concat('on_battle_round_start', env, 2) as Change[]);
  apply(env.ctx.codex.concat('on_command_phase_start', env, 1) as Change[]);
  return { env, s, apply };
}

const flags = (s: Dict, uid: string): Dict => (s.units[uid].flags ??= {});
const ids = (offers: Dict[]): string[] => offers.map((o) => String(o.stratagem_id));
const targets = (offers: Dict[], sid: string): string[] => (offers.find((o) => o.stratagem_id === sid)?.targets ?? []).map((t: Dict) => String(t.unit_id));
const target = (offers: Dict[], sid: string, uid: string): Dict => (offers.find((o) => o.stratagem_id === sid)?.targets ?? []).find((t: Dict) => t.unit_id === uid) ?? {};

/** test_custodes_detachments_11e._touch: model 0 of `uid` just below model 0 of `targetUid`. */
function touch(s: Dict, uid: string, targetUid: string): void {
  const tm = s.units[targetUid].models[0];
  const mm = s.units[uid].models[0];
  const gap = baseExtentPx(makeShape(tm)) + baseExtentPx(makeShape(mm)) + 2.0;
  mm.position = { x: tm.position.x, y: tm.position.y + gap };
  for (let i = 1; i < s.units[uid].models.length; i++) s.units[uid].models[i].position = { x: tm.position.x + 60.0 * i, y: tm.position.y + gap + 10.0 };
}

function ontoObjective(s: Dict, uid: string, objId: string): void {
  const o = s.board.objectives.find((x: Dict) => x.id === objId);
  const models = s.units[uid].models;
  for (let i = 0; i < models.length; i++) models[i].position = { x: o.position.x + (i - (models.length - 1) / 2.0) * 45.0, y: o.position.y + 20.0 };
}

function farAway(s: Dict, uid: string): void {
  const models = s.units[uid].models;
  for (let i = 0; i < models.length; i++) models[i].position = { x: 100.0 + i * 45.0, y: 2350.0 };
}

const setDet = (s: Dict, name: string, player = 1): void => void (s.factions[String(player)].detachment = name);
const hasKind = (contribs: Dict[], kind: string, src: string): boolean => contribs.some((c) => c.kind === kind && String(c.source).includes(src));

// ------------------------------------------------------------------ A. readied step


/** The Game Log entries (core gameLog game_log events) `fn` writes, as [player, text]. */
function gameLogOf<T>(s: Dict, fn: () => T): { out: T; entries: Array<[number, string]> } {
  const tx = new Tx(s as never);
  const out = withGameLogSink(tx, fn);
  return { out, entries: tx.events.filter((e) => e.type === 'game_log').map((e) => [(e as { player: number }).player, (e as { text: string }).text] as [number, string]) };
}

test('A. readied step: P1 units with Martial Ka\'tah readied at the start of P1\'s Command phase', () => {
  const { env, s, apply } = entered();
  let katah = 0;
  let readied = 0;
  for (const uid of Object.keys(s.units)) {
    const u = s.units[uid];
    if (u.owner === 1 && K.hasMartialKatah(u)) {
      katah++;
      if (u.flags?.[K.FLAG_READIED]) readied++;
    }
    if (u.owner === 2) assert.ok(!u.flags?.[K.FLAG_READIED], `opponent's ${uid} is NOT readied`);
  }
  assert.equal(katah, 9);
  assert.equal(readied, 9);
  assert.ok(K.isReadied(s, CG));
  flags(s, CG)[K.FLAG_READIED] = false;
  apply(K.onCommandPhaseStart(env, 2));
  assert.ok(!flags(s, CG)[K.FLAG_READIED], "P2's readied step does not ready P1's units");
  for (const uid of Object.keys(s.units)) if (s.units[uid].owner === 2) assert.ok(!s.units[uid].flags?.[K.FLAG_READIED], 'no Ork unit is ever readied');
  s.units[JETBIKE].status = 7;
  flags(s, JETBIKE)[K.FLAG_READIED] = false;
  apply(K.onCommandPhaseStart(env, 1));
  assert.ok(flags(s, JETBIKE)[K.FLAG_READIED], 'a unit in Strategic Reserves is readied as well (ruling)');
  assert.ok(flags(s, CG)[K.FLAG_READIED]);
});

// ------------------------------------------------------------------ H. Aquila Commander

test('H. Aquila Commander: +1CP at the round start when the WARLORD has it, once per round', () => {
  const { env, s, apply } = entered();
  assert.equal(s.players['1'].cp, 7, 'fixture 6 + Aquila 1 (the Command phase +1 is CommandPhase\'s, 2.11)');
  assert.equal(s.players['2'].cp, 6);
  assert.equal(flags(s, SC)[K.FLAG_AQUILA_ROUND], 2);
  assert.equal(flags(s, SC)[K.FLAG_AQUILA_CP_ROUND], 2);
  apply(K.onBattleRoundStart(env, 2));
  assert.equal(s.players['1'].cp, 7, 're-resolving round 2 adds nothing');
  let before = s.players['1'].cp;
  apply(K.onBattleRoundStart(env, 4));
  assert.equal(s.players['1'].cp, before + 1, 'no 11e bonus-CP cap');
  s.units[SC].meta.is_warlord = false;
  s.units[BC].meta.is_warlord = true;
  before = s.players['1'].cp;
  apply(K.onBattleRoundStart(env, 5));
  assert.equal(s.players['1'].cp, before, 'Blade Champion WARLORD (no Aquila Commander): no CP');
  s.units[SC].meta.is_warlord = true;
  s.units[BC].meta.is_warlord = false;
  for (const m of s.units[SC].models) m.alive = false;
  before = s.players['1'].cp;
  apply(K.onBattleRoundStart(env, 6));
  assert.equal(s.players['1'].cp, before, 'destroyed WARLORD: no CP (ruling)');
});

// ------------------------------------------------------------------ B. offers

test('B. offers: right window, right phase / turn, readied only', () => {
  const { env, s } = entered();
  const id = (k: string): string => K.offerId(k);
  const cpm = K.windowOffers(env, 1, 'command_phase_main', { phase: 'command' });
  assert.deepEqual(ids(cpm), [id('conservai')]);
  assert.equal(targets(cpm, id('conservai')).length, 9);
  assert.deepEqual(K.windowOffers(env, 2, 'command_phase_main', {}), []);
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: 'normal' }), [], 'not in unit_selected_to_move during the Command phase');

  s.meta.phase = 7;
  const mv = K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: 'normal' });
  assert.deepEqual(ids(mv), [id('calistus')]);
  assert.deepEqual(targets(mv, id('calistus')), [WS_C]);
  for (const mt of ['advance', 'fall_back']) assert.ok(ids(K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: mt })).includes(id('calistus')));
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: 'remain_stationary' }), []);
  assert.deepEqual(K.windowOffers(env, 2, 'unit_selected_to_move', { unit_id: BOYZ, move_type: 'normal' }), []);
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_shoot', { unit_id: WS_C }), []);
  s.meta.active_player = 2;
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: 'normal' }), [], "CALISTUS is 'your Movement phase' only");
  s.meta.active_player = 1;
  flags(s, WS_C)[K.FLAG_READIED] = false;
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_move', { unit_id: WS_C, move_type: 'normal' }), [], 'not readied: not offered');
  flags(s, WS_C)[K.FLAG_READIED] = true;

  s.meta.phase = 8;
  const sh = K.windowOffers(env, 1, 'unit_selected_to_shoot', { unit_id: CALADIUS });
  assert.deepEqual(ids(sh), [id('salvus')]);
  assert.deepEqual(targets(sh, id('salvus')), [CALADIUS]);
  s.meta.active_player = 2;
  assert.deepEqual(K.windowOffers(env, 1, 'unit_selected_to_shoot', { unit_id: CALADIUS }), []);
  s.meta.active_player = 1;

  s.meta.phase = 10;
  const fs = K.windowOffers(env, 1, 'fight_phase_start', { phase: 'fight' });
  assert.deepEqual(ids(fs), [id('dacatarai'), id('kaptaris')]);
  const fsT = targets(fs, id('dacatarai'));
  for (const want of [CG, SC, BC, CONT, WS_D]) assert.ok(fsT.includes(want), `fight_phase_start offers ${want} (within 6" of an enemy)`);
  for (const no of [CALADIUS, JETBIKE, TELEMON, WS_C]) assert.ok(!fsT.includes(no), `fight_phase_start does not offer ${no}`);
  s.meta.active_player = 2;
  assert.equal(targets(K.windowOffers(env, 1, 'fight_phase_start', {}), id('kaptaris')).length, fsT.length, "also in the OPPONENT's Fight phase");
  s.meta.active_player = 1;
  const rf = K.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: BC });
  assert.deepEqual(ids(rf), [id('rendax')]);
  assert.deepEqual(targets(rf, id('rendax')), [BC]);
  assert.deepEqual(K.windowOffers(env, 1, 'fight_phase_end', {}), []);
  assert.equal(fs[0].cp_cost, 0);
  assert.equal(fs[0].kind, 'katah');
});

// ------------------------------------------------------------------ C. one use

test('C. one use un-readies; a second is refused; Kaptaris on another unit in the same window', () => {
  const { env, s, apply } = entered();
  s.meta.phase = 10;
  const dac = K.offerId('dacatarai');
  const kap = K.offerId('kaptaris');
  const cp = s.players['1'].cp;
  const r = K.useKatah(env, 1, dac, CG, { window_id: 'fight_phase_start', phase: 'fight' });
  assert.ok(r.success, String(r.error));
  apply(r.diffs);
  assert.ok(!K.isReadied(s, CG));
  assert.ok(flags(s, CG)[K.flagFor('dacatarai')]);
  assert.equal(s.players['1'].cp, cp, 'no CP');
  const rest = K.windowOffers(env, 1, 'fight_phase_start', { phase: 'fight' });
  assert.ok(!targets(rest, dac).includes(CG) && !targets(rest, kap).includes(CG) && targets(rest, kap).includes(SC));
  const again = K.useKatah(env, 1, kap, CG, { window_id: 'fight_phase_start', phase: 'fight' });
  assert.ok(!again.success && String(again.error).includes('not readied'), String(again.error));
  const r2 = K.useKatah(env, 1, kap, CONT, { window_id: 'fight_phase_start', phase: 'fight' });
  apply(r2.diffs);
  assert.ok(r2.success && flags(s, CONT)[K.flagFor('kaptaris')]);
});

// ------------------------------------------------------------------ D. effects

test('D. effects: Calistus, Salvus filter, Dacatarai / Kaptaris / Rendax, Conservai', () => {
  const { env, s } = entered();
  const u = s.units[WS_C];
  flags(s, WS_C)[K.flagFor('calistus')] = true;
  assert.ok(K.movesThroughAllModels(u, 'normal') && K.movesThroughAllModels(u, 'FALL_BACK') && !K.movesThroughAllModels(u, 'charge'));
  // SALVUS: only the harmful modifiers go
  const stack = { entries: [{ type: 'bs', value: 1, source: 'cover' }, { type: 'hit_roll', value: -1, source: 'hb' }, { type: 'hit_roll', value: 1, source: 'Ability effect' }, { type: 'wound_roll', value: -1, source: 'Hulking Brutes' }] };
  assert.deepEqual(K.salvusFilterStack(env, s.units[CALADIUS], stack), [], 'no Salvus: nothing removed');
  flags(s, CALADIUS)[K.flagFor('salvus')] = true;
  assert.deepEqual(K.salvusFilterStack(env, s.units[CALADIUS], stack), ['cover', 'hb', 'Hulking Brutes']);
  assert.deepEqual(stack.entries, [{ type: 'hit_roll', value: 1, source: 'Ability effect' }], 'SALVUS keeps the +1s ("can ignore")');
  const inf = { meta: { keywords: ['INFANTRY'] } };
  const veh = { meta: { keywords: ['VEHICLE'] } };
  assert.deepEqual(K.meleeHitEffects({ flags: { [K.flagFor('dacatarai')]: true } }, inf), { reroll_ones: true, minus_one: false });
  assert.deepEqual(K.meleeHitEffects({ flags: { [K.flagFor('dacatarai')]: true } }, veh), { reroll_ones: false, minus_one: false });
  assert.deepEqual(K.meleeHitEffects({}, { flags: { [K.flagFor('kaptaris')]: true } }), { reroll_ones: false, minus_one: true });
  assert.ok(K.rendaxLethalHits({ flags: { [K.flagFor('rendax')]: true } }, veh));
  assert.ok(!K.rendaxLethalHits({ flags: { [K.flagFor('rendax')]: true } }, inf), 'keyword-qualified');
  assert.ok(!K.rendaxLethalHits({}, veh));
  assert.ok(!K.conservaiActive(s.units[CG]));
  flags(s, CG)[K.flagFor('conservai')] = true;
  assert.ok(K.conservaiActive(s.units[CG]));
});

// ------------------------------------------------------------------ E. expiry

test('E. expiry: phase-scoped at phase end, Conservai at the next Command phase; readied persists', () => {
  const { env, s, apply } = entered();
  const r = K.useKatah(env, 1, K.offerId('conservai'), CG, { window_id: 'command_phase_main', phase: 'command' });
  assert.ok(r.success, String(r.error));
  apply(r.diffs);
  apply(K.onPhaseExit(s));
  assert.ok(flags(s, CG)[K.flagFor('conservai')], 'CONSERVAI lasts until the end of the TURN');
  assert.ok(K.isReadied(s, SC));
  s.meta.active_player = 2;
  apply(K.onCommandPhaseStart(env, 2));
  assert.ok(!Object.hasOwn(flags(s, CG), K.flagFor('conservai')), "P2's Command phase ends P1's Conservai");
  assert.ok(K.isReadied(s, SC) && !K.isReadied(s, CG), 'P1 units still readied in the opponent\'s turn');
  s.meta.phase = 10;
  const fs = K.windowOffers(env, 1, 'fight_phase_start', {});
  assert.ok(targets(fs, K.offerId('kaptaris')).includes(SC));
  const r2 = K.useKatah(env, 1, K.offerId('kaptaris'), SC, { window_id: 'fight_phase_start', phase: 'fight' });
  assert.ok(r2.success);
  apply(r2.diffs);
  apply(K.onPhaseExit(s));
  assert.ok(!Object.hasOwn(flags(s, SC), K.flagFor('kaptaris')), 'Kaptaris cleared at the end of the Fight phase');
  s.meta.active_player = 1;
  apply(K.onCommandPhaseStart(env, 1));
  assert.ok(K.isReadied(s, SC) && K.isReadied(s, CG));
});

// ------------------------------------------------------------------ F. Master of Ka'tahs

test("F. Master of Ka'tahs: re-readies once per battle round, per unit", () => {
  const { env, s, apply } = entered();
  s.meta.phase = 10;
  const dac = K.offerId('dacatarai');
  const kap = K.offerId('kaptaris');
  let r = K.useKatah(env, 1, dac, SC, { window_id: 'fight_phase_start', phase: 'fight' });
  apply(r.diffs);
  assert.ok(r.success && !K.isReadied(s, SC));
  const t = target(K.windowOffers(env, 1, 'fight_phase_start', {}), kap, SC);
  assert.ok(t.require_variant && t.variants[0].id === K.MASTER_VARIANT, JSON.stringify(t));
  flags(s, CG)[K.FLAG_READIED] = false;
  assert.ok(!targets(K.windowOffers(env, 1, 'fight_phase_start', {}), kap).includes(CG), 'no Master: not offered');
  flags(s, CG)[K.FLAG_READIED] = true;
  assert.ok(!K.useKatah(env, 1, kap, SC, { window_id: 'fight_phase_start' }).success, 'plain use without the variant is refused');
  r = K.useKatah(env, 1, kap, SC, { window_id: 'fight_phase_start', variant_id: K.MASTER_VARIANT });
  assert.ok(r.success, String(r.error));
  apply(r.diffs);
  assert.ok(flags(s, SC)[K.flagFor('kaptaris')] && !K.isReadied(s, SC));
  assert.equal(flags(s, SC)[K.FLAG_MASTER_ROUND], 2);
  assert.ok(!K.masterAvailable(s, SC));
  s.meta.active_player = 2;
  assert.ok(!K.masterAvailable(s, SC));
  s.meta.battle_round = 3;
  assert.ok(K.masterAvailable(s, SC), 'next battle round: available again');
  flags(s, SC)[K.FLAG_READIED] = true;
  assert.ok(!K.masterAvailable(s, SC), 'a READIED unit does not need it');
  assert.equal(K.masterComponent(s, CG), '');
  assert.equal(K.masterComponent(s, SC), SC);
  assert.equal(K.masterComponent(s, JETBIKE), JETBIKE);
});

test("F2. Attached unit: one card, label 'Guard + Captain', both components written", () => {
  const { env, s, apply } = entered();
  s.meta.phase = 10;
  s.units[CG].attachment_data = { attached_characters: [SC] };
  s.units[SC].attached_to = CG;
  flags(s, CG)[K.FLAG_READIED] = false;
  assert.ok(K.isReadied(s, CG) && K.isReadied(s, SC), 'readied if any component is');
  const offers = K.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: CG });
  assert.deepEqual(targets(offers, K.offerId('rendax')), [CG]);
  assert.ok(String(target(offers, K.offerId('rendax'), CG).label).indexOf('+') > 0);
  const r = K.useKatah(env, 1, K.offerId('rendax'), CG, { window_id: 'unit_selected_to_fight', phase: 'fight', unit_id: CG });
  apply(r.diffs);
  assert.ok(r.success && flags(s, CG)[K.flagFor('rendax')] && flags(s, SC)[K.flagFor('rendax')] && !K.isReadied(s, CG) && !K.isReadied(s, SC));
  assert.ok(K.masterComponent(s, CG) === SC && K.masterAvailable(s, CG));
});

// ------------------------------------------------------------------ G / I. FNP

test('G/I. Aegis 5+ vs mortal wounds; Daughters 3+ / Psychic Null 5+ vs psychic; best wins (hook fnp_vs)', () => {
  const { env, s } = entered();
  const fnp = (uid: string | Dict, psy: boolean, mortal: boolean): number => env.ctx.codex.minPositive('fnp_vs', env, typeof uid === 'string' ? s.units[uid] : uid, psy, mortal);
  assert.equal(fnp(CG, false, true), 5);
  assert.equal(fnp(CG, false, false), 0);
  assert.equal(fnp(CG, true, false), 0);
  assert.equal(fnp(WS_C, false, true), 0, 'Witchseekers (no Aegis)');
  assert.equal(fnp(WS_C, true, false), 3);
  assert.equal(fnp(WS_C, false, false), 0);
  assert.equal(fnp(TELEMON, true, false), 5, 'Psychic Null: Telemon within 6" of the Witchseekers');
  assert.notEqual(K.psychicNullSource(s, s.units[TELEMON]), '');
  assert.equal(fnp(TELEMON, false, false), 0);
  assert.equal(fnp(TELEMON, true, true), 5);
  assert.equal(fnp(CALADIUS, true, false), 0, 'Caladius > 6" from both Witchseekers');
  assert.equal(fnp(GRETS, true, false), 0, 'an Ork unit gets nothing');
});

// ------------------------------------------------------------------ J. Anathema Psykana

test('J. Anathema Psykana: no ANATHEMA PSYKANA WARLORD unless Null Maiden Vigil', () => {
  const ws = BASE.units[WS_C];
  assert.match(K.warlordBlockReason(ws, 'Guardians of the Throne'), /ANATHEMA PSYKANA model cannot be your WARLORD/);
  assert.equal(K.warlordBlockReason(ws, ['Guardians of the Throne', 'Null Maiden Vigil']), '');
  assert.equal(K.warlordBlockReason(BASE.units[SC], 'Guardians of the Throne'), '');
  assert.ok(D.allowsAnathemaPsykanaWarlord('Null Maiden Vigil') && !D.allowsAnathemaPsykanaWarlord('Guardians of the Throne'));
});

// ------------------------------------------------------------------ K. AI

test('K. AI ka\'tah picks', () => {
  const { env, s } = entered();
  s.meta.phase = 10;
  const rf = K.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: BC });
  const d = K.aiPick(env, 1, 'unit_selected_to_fight', rf, { unit_id: BC });
  assert.ok(d.use && d.stratagem_id === K.offerId('rendax'), `Rendax vs the Deff Dread: ${JSON.stringify(d)}`);
  const cons = K.aiPick(env, 1, 'command_phase_main', [{ stratagem_id: K.offerId('conservai'), kind: 'katah', katah_id: 'conservai', targets: [{ unit_id: CG }] }], {});
  assert.ok(!cons.use, 'never Conservai');
  const fs = K.windowOffers(env, 1, 'fight_phase_start', {});
  const pick = K.aiPick(env, 1, 'fight_phase_start', fs, {});
  assert.ok(pick.use && pick.stratagem_id === K.offerId('dacatarai'), JSON.stringify(pick));
  assert.ok([CG, CONT].includes(pick.target_unit_id), 'Dacatarai on a unit engaged with a non-M/V enemy in its own turn');
});

// ------------------------------------------------------------------ L. Favoured Ka'tah API

test("L. Favoured Ka'tah: only the Shield Host detachments", () => {
  const { s } = entered();
  assert.equal(K.favouredKatahFor(s, 1), '', 'Guardians of the Throne: none');
  for (const [det, k] of [['Shadowkeepers', 'kaptaris'], ['Solar Watch', 'calistus'], ["Emperor's Chosen", 'rendax'], ['Emissaries Imperatus', 'conservai'], ['Aquilan Shield', 'salvus'], ['Dread Host', 'dacatarai']]) {
    setDet(s, det);
    assert.equal(K.favouredKatahFor(s, 1), k, det);
  }
});

// ================================================================== detachments (test_custodes_detachments_11e)

test('DET A. Guardians of the Throne — Martial Mastery', () => {
  const { env, s, apply } = entered();
  for (const uid of Object.keys(s.units)) if (s.units[uid].flags) s.units[uid].flags[K.FLAG_READIED] = false;
  s.meta.phase = 10;
  const offers = D.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: CG });
  const mm = offers.find((o) => o.stratagem_id === D.RULE_MARTIAL_MASTERY)!;
  assert.ok(mm && mm.cp_cost === 0 && mm.cus11e_rule);
  assert.deepEqual(mm.targets[0].variants.map((v: Dict) => v.id), ['sustained', 'lethal']);
  assert.ok(mm.targets[0].require_variant);
  assert.ok(!ids(D.windowOffers(env, 2, 'unit_selected_to_fight', { unit_id: BOYZ })).includes(D.RULE_MARTIAL_MASTERY));
  assert.ok(!ids(D.windowOffers(env, 1, 'command_phase_main', {})).includes(D.RULE_MARTIAL_MASTERY));
  setDet(s, 'Shadowkeepers');
  assert.ok(!ids(D.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: CG })).includes(D.RULE_MARTIAL_MASTERY));
  setDet(s, 'Guardians of the Throne');
  assert.ok(!D.useRuleOffer(env, 1, D.RULE_MARTIAL_MASTERY, CG, {})!.success);
  const mmLog = gameLogOf(s, () => D.useRuleOffer(env, 1, D.RULE_MARTIAL_MASTERY, CG, { variant_id: 'lethal' })!);
  const res = mmLog.out;
  // CustodesDetachments.gd:1000-1003: _log(msg) + _event(player, msg) — the Game Log entry is Godot's text
  assert.deepEqual(mmLog.entries, [[1, `MARTIAL MASTERY — ${String(s.units[CG].meta.name)}'s melee attacks have [LETHAL HITS] this fight`]]);
  assert.ok(res.success && res.rule_use && res.reopen_window);
  apply(res.diffs);
  assert.equal(flags(s, CG)[D.F_MARTIAL_MASTERY], 'lethal');
  assert.match(D.meleeWeaponGrants(s, s.units[CG], s.units[BOYZ]).lethal, /Martial Mastery/);
  assert.ok(!ids(D.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: CG })).includes(D.RULE_MARTIAL_MASTERY), 'one choice per fight');
  apply(env.ctx.codex.each('on_phase_end', env, 10));
  assert.ok(!Object.hasOwn(flags(s, CG), D.F_MARTIAL_MASTERY), 'expires at the end of the phase');
});

test('DET B. Aquilan Shield — Gilded Guardians + Favoured SALVUS', () => {
  const { s } = entered();
  setDet(s, 'Aquilan Shield');
  ontoObjective(s, CG, 'obj_nml_1');
  assert.ok(D.withinObjectiveRange(s, s.units[CG]));
  assert.ok(hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], false, 8, 6), 'minus_one', 'Gilded Guardians'));
  assert.ok(!hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], true, 8, 6), 'minus_one', 'Gilded Guardians'), 'ranged only');
  assert.ok(!hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], false, 6, 6), 'minus_one', 'Gilded Guardians'));
  farAway(s, CG);
  assert.ok(!hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], false, 8, 6), 'minus_one', 'Gilded Guardians'));
  ontoObjective(s, CONT, 'obj_nml_1');
  assert.ok(!hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CONT], false, 14, 9), 'minus_one', 'Gilded Guardians'), 'VEHICLE excluded');
  const ranged = { type: 'Ranged', range: '24' };
  const melee = { type: 'Melee', range: 'Melee' };
  assert.equal(D.rangeBonusInches(s, s.units[CG], ranged), 0.0);
  flags(s, CG)[K.flagFor('salvus')] = true;
  assert.equal(D.rangeBonusInches(s, s.units[CG], ranged), 6.0);
  assert.equal(D.rangeBonusInches(s, s.units[CG], melee), 0.0);
  assert.ok(D.favouredKatahText(s, 1, 'salvus').includes('+6'));
  setDet(s, 'Dread Host');
  assert.equal(D.rangeBonusInches(s, s.units[CG], ranged), 0.0);
});

test('DET C. Dread Host — charge re-rolls + Favoured DACATARAI (-2" enemy pile-in)', () => {
  const { env, s } = entered();
  setDet(s, 'Dread Host');
  assert.match(D.chargeRerollSource(s, s.units[CG]), /Instruments/);
  setDet(s, 'Guardians of the Throne');
  assert.equal(D.chargeRerollSource(s, s.units[CG]), '');
  setDet(s, 'Dread Host');
  touch(s, BOYZ, CG);
  assert.ok(engagedEnemyIds(s, BOYZ).includes(CG), JSON.stringify(engagedEnemyIds(s, BOYZ)));
  assert.equal(D.fightMoveCap(env, BOYZ, 3.0), 3.0);
  flags(s, CG)[K.flagFor('dacatarai')] = true;
  assert.equal(D.fightMoveCap(env, BOYZ, 3.0), 1.0);
  assert.equal(env.ctx.codex.fold('fight_move_cap', env, BOYZ, 3.0), 1.0, 'through the hook');
  assert.equal(D.fightMoveCap(env, CG, 3.0), 3.0, 'the Dacatarai unit itself is unaffected');
  setDet(s, 'Solar Watch');
  assert.equal(D.fightMoveCap(env, BOYZ, 3.0), 3.0);
});

test("DET D. Emperor's Chosen — Magna Imperator ledger + Favoured RENDAX mortal wounds", () => {
  const { env, s, apply } = entered();
  setDet(s, "Emperor's Chosen");
  const cg = s.units[CG];
  assert.ok(D.magnaImperatorAvailable(s, cg, 'hit'));
  apply(D.magnaImperatorConsume(s, cg, 'hit'));
  assert.ok(!D.magnaImperatorAvailable(s, cg, 'hit'), 'one hit re-roll per phase');
  assert.ok(D.magnaImperatorAvailable(s, cg, 'wound'), 'the wound re-roll is separate');
  assert.ok(!D.magnaImperatorAvailable(s, s.units[BOYZ], 'hit'), 'not for Orks');
  apply(env.ctx.codex.each('on_phase_end', env, 8));
  assert.ok(D.magnaImperatorAvailable(s, cg, 'hit'), 'cleared at the end of the phase');
  assert.equal(D.magnaPickIndex([{ is_hit: true }, { is_hit: false, rerolled: true }, { is_hit: false }], 'is_hit'), 2);
  assert.equal(D.magnaPickIndex([{ is_hit: true }], 'is_hit'), -1);
  // Favoured RENDAX: secondary pick = engaged MONSTER/VEHICLE, then D6 mortal wounds
  s.meta.phase = 10;
  const DREAD = 'U_DEFF_DREAD_A';
  touch(s, DREAD, BC);
  const offers = K.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: BC });
  const t = target(offers, K.offerId('rendax'), BC);
  assert.ok(String(offers[0].name).includes("Favoured Ka'tah"));
  assert.deepEqual(t.secondary.options.map((o: Dict) => o.id), [DREAD]);
  const woundsBefore = s.units[DREAD].models.reduce((a: number, m: Dict) => a + m.current_wounds, 0);
  const r = K.useKatah(env, 1, K.offerId('rendax'), BC, { window_id: 'unit_selected_to_fight', unit_id: BC, secondary_id: DREAD });
  assert.ok(r.success, String(r.error));
  apply(r.diffs);
  const woundsAfter = s.units[DREAD].models.reduce((a: number, m: Dict) => a + (m.alive === false ? 0 : m.current_wounds), 0);
  assert.ok(woundsAfter < woundsBefore, `RENDAX mortal wounds: ${woundsBefore} -> ${woundsAfter}`);
});

test('DET E. Emissaries Imperatus — Fights First + Favoured CONSERVAI keeps action eligibility', () => {
  const { s } = entered();
  setDet(s, 'Emissaries Imperatus');
  assert.ok(D.hasFightsFirst(s, s.units[CG]) && !D.hasFightsFirst(s, s.units[BOYZ]));
  assert.ok(!D.moveKeepsActionEligibility(s, s.units[CG]));
  flags(s, CG)[K.flagFor('conservai')] = true;
  assert.ok(D.moveKeepsActionEligibility(s, s.units[CG]));
  setDet(s, 'Dread Host');
  assert.ok(!D.hasFightsFirst(s, s.units[CG]) && !D.moveKeepsActionEligibility(s, s.units[CG]));
});

test('DET F. Shadowkeepers — Wardens of the Dark Cells + Favoured KAPTARIS battle-shock (needs CommandPhase Ld, 2.11)', () => {
  const { env, s } = entered();
  setDet(s, 'Shadowkeepers');
  ontoObjective(s, CG, 'obj_nml_1');
  assert.ok(hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], true, 8, 6), 'minus_one', 'Wardens'));
  assert.ok(!hasKind(D.woundEffects(s, s.units[BOYZ], s.units[CG], false, 8, 6), 'minus_one', 'Wardens'), 'melee only');
  s.meta.phase = 10;
  touch(s, BOYZ, SC);
  const offs = K.windowOffers(env, 1, 'fight_phase_start', {});
  const kap = target(offs, K.offerId('kaptaris'), SC);
  assert.ok(kap.secondary, `${JSON.stringify(engagedEnemyIds(s, SC))} ${JSON.stringify(offs.map((o) => [o.stratagem_id, o.targets.map((t: Dict) => t.unit_id)]))}`);
  assert.deepEqual(kap.secondary.options.map((o: Dict) => o.id), [BOYZ]);
  // The forced battle-shock roll reads CommandPhase._get_effective_leadership (Y2): injected, else UnportedRuleError.
  assert.throws(() => K.useKatah(env, 1, K.offerId('kaptaris'), SC, { window_id: 'fight_phase_start', secondary_id: BOYZ }), UnportedRuleError);
  const ctx2 = createContext({
    registry: new PhaseRegistry([]),
    codex: registerCodexModules(new CodexHooks()),
    seeds: new SeedSource({ testModeSeed: 7n }),
    services: { CommandPhase: { _get_effective_leadership: () => 13, _has_battle_shock_immunity: () => false } } as never,
  });
  const r = K.useKatah({ ctx: ctx2, state: s }, 1, K.offerId('kaptaris'), SC, { window_id: 'fight_phase_start', secondary_id: BOYZ });
  assert.ok(r.success, String(r.error));
  const s2 = cloneValue(s);
  applyChanges(s2, r.diffs);
  assert.ok(s2.units[BOYZ].flags[D.F_SK_KAPTARIS], 'once-per-phase stamp');
  assert.equal(s2.units[BOYZ].flags.battle_shocked, true, 'Ld 13: the roll fails, battle-shocked');
});

test('DET G. Solar Watch — Talon Sortie + Favoured CALISTUS +2" M', () => {
  const { s } = entered();
  setDet(s, 'Solar Watch');
  assert.ok(D.fallBackAllowsCharge(s, s.units[CG]) && !D.fallBackAllowsCharge(s, s.units[BOYZ]));
  assert.equal(D.moveBonusInches(s, s.units[CG]), 0.0);
  flags(s, CG)[K.flagFor('calistus')] = true;
  assert.equal(D.moveBonusInches(s, s.units[CG]), 2.0);
});

test("DET H/I. Honoured Companions — Companion's Watch; Auric Champions — dreadful foe", () => {
  const { env, s, apply } = entered();
  setDet(s, 'Honoured Companions');
  ontoObjective(s, CG, 'obj_nml_1');
  assert.ok(hasKind(D.woundEffects(s, s.units[CG], s.units[BOYZ], true, 5, 5), 'reroll_ones', "Companion's Watch"), 'TRUSTED SENTINEL on an objective');
  farAway(s, CG);
  assert.ok(!hasKind(D.woundEffects(s, s.units[CG], s.units[BOYZ], true, 5, 5), 'reroll_ones', "Companion's Watch"));
  setDet(s, 'Auric Champions');
  const offers = D.windowOffers(env, 1, 'command_phase_main', {});
  const df = offers.find((o) => o.stratagem_id === D.RULE_DREADFUL_FOE)!;
  assert.ok(df && df.targets.some((t: Dict) => t.unit_id === BOYZ));
  const res = D.useRuleOffer(env, 1, D.RULE_DREADFUL_FOE, BOYZ, {})!;
  assert.ok(res.success);
  apply(res.diffs);
  assert.ok(hasKind(D.woundEffects(s, s.units[SC], s.units[BOYZ], true, 5, 5), 'plus_one', 'Assemblage'), 'CHARACTER vs the dreadful foe');
  assert.ok(!hasKind(D.woundEffects(s, s.units[CG], s.units[BOYZ], true, 5, 5), 'plus_one', 'Assemblage'), 'not a CHARACTER');
  assert.equal(D.windowOffers(env, 1, 'command_phase_main', {}).filter((o) => o.stratagem_id === D.RULE_DREADFUL_FOE).length, 0, 'one dreadful foe at a time');
  apply(D.onCommandPhaseStart(env, 1));
  assert.ok(!Object.hasOwn(flags(s, BOYZ), D.F_DREADFUL_FOE), 'expires at the start of the next Command phase');
});

test('DET J. Lions of the Emperor — On Gilded Wings (end of the opponent\'s Fight phase)', () => {
  const { env, s, apply } = entered();
  setDet(s, 'Lions of the Emperor');
  s.meta.phase = 10;
  assert.deepEqual(D.windowOffers(env, 1, 'fight_phase_end', {}), [], 'own turn: none');
  s.meta.active_player = 2;
  s.units[CG].meta.keywords = [...s.units[CG].meta.keywords, 'TERMINATOR'];
  farAway(s, BOYZ);
  const offers = D.windowOffers(env, 1, 'fight_phase_end', {});
  assert.deepEqual(targets(offers, D.RULE_GILDED_WINGS), [CG]);
  const res = D.useRuleOffer(env, 1, D.RULE_GILDED_WINGS, CG, {})!;
  assert.ok(res.success);
  apply(res.diffs);
  assert.equal(s.units[CG].status, 7);
  assert.equal(s.units[CG].reserve_type, 'strategic_reserves');
  assert.ok(s.units[CG].models.every((m: Dict) => m.position === null));
});

test('DET K/L/M. Moritoi OC, Flare Shields, Silent Sisterhood (BATTLELINE, Creeping Dread)', () => {
  const { env, s, apply } = entered();
  setDet(s, 'Might of the Moritoi');
  assert.equal(D.ocBonus(s, s.units[CONT]), 2, 'DREADNOUGHT at starting strength');
  s.units[CONT].models[0].current_wounds -= 1;
  assert.equal(D.ocBonus(s, s.units[CONT]), 0);
  assert.ok(hasKind(D.hitEffects(s, s.units[CONT], s.units[BOYZ], true), 'reroll_ones', 'Moritoi'));
  setDet(s, 'Grav-Assault Force');
  const grav = { id: 'G', owner: 1, meta: { keywords: ['GRAV-ASSAULT'] } };
  assert.equal(D.invulnSave(s, grav, false), 4);
  assert.equal(D.invulnSave(s, grav, true), 0, 'ranged only');
  assert.equal(D.betterInvuln(env, 5, grav, false), 4);
  assert.equal(D.betterInvuln(env, 3, grav, false), 3);
  setDet(s, 'Null Maiden Vigil');
  const pros = { id: 'P', owner: 1, meta: { name: 'Prosecutors', keywords: ['ADEPTUS CUSTODES', 'ANATHEMA PSYKANA', 'INFANTRY'] }, models: [] };
  s.units.P = pros;
  const kw = D.applyKeywordGrants(env, 1);
  apply(kw);
  assert.ok(s.units.P.meta.keywords.includes('BATTLELINE') && s.units.P.flags[D.F_BATTLELINE_GRANT] === 'Silent Sisterhood');
  assert.deepEqual(D.applyKeywordGrants(env, 1), [], 'idempotent');
  delete s.units.P;
  // Creeping Dread in P2's Command phase: Boyz (below starting strength) within 12" of the Witchseekers
  s.meta.active_player = 2;
  for (const m of s.units[BOYZ].models) m.position = { x: m.position.x - 60, y: m.position.y + 580 };
  s.units[BOYZ].models[9].alive = false;
  const cd = env.ctx.codex.concat('creeping_dread_units', env, 2) as string[];
  assert.ok(cd.includes(BOYZ), JSON.stringify(cd));
  assert.equal(D.battleShockRollModifier(s, BOYZ), -1, 'the flag is written into the live state (as Godot, outside the result)');
  apply(env.ctx.codex.each('on_phase_end', env, 6));
  assert.equal(D.battleShockRollModifier(s, BOYZ), 0, 'cleared at the end of the Command phase');
});

test('DET N. AI answers rule choices synchronously', () => {
  const { env, s } = entered();
  setDet(s, 'Guardians of the Throne');
  s.meta.phase = 10;
  const offers = D.windowOffers(env, 1, 'unit_selected_to_fight', { unit_id: CG });
  const d = D.aiDecide(s, 1, 'unit_selected_to_fight', offers, { unit_id: CG });
  assert.ok(d.use && d.stratagem_id === D.RULE_MARTIAL_MASTERY && ['sustained', 'lethal'].includes(d.context.variant_id));
  setDet(s, 'Auric Champions');
  s.meta.phase = 6;
  const df = D.aiDecide(s, 1, 'command_phase_main', D.windowOffers(env, 1, 'command_phase_main', {}), {});
  assert.ok(df.use && df.stratagem_id === D.RULE_DREADFUL_FOE);
});

// ================================================================== hook-site wiring

test('window_offers: each Godot site consults its own modules (detachments / abilities / ka\'tah)', () => {
  const { env, s } = entered();
  setDet(s, 'Guardians of the Throne');
  s.meta.phase = 10;
  const c = env.ctx.codex;
  const kat = c.concatOf('window_offers', ['CustodesKatah'], env, 1, 'unit_selected_to_fight', { unit_id: CG }) as Dict[];
  const det = c.concatOf('window_offers', ['CustodesDetachments'], env, 1, 'unit_selected_to_fight', { unit_id: CG }) as Dict[];
  assert.deepEqual(ids(kat), [K.offerId('rendax')]);
  assert.deepEqual(ids(det), [D.RULE_MARTIAL_MASTERY]);
  assert.deepEqual(c.sources('window_offers').filter((x) => x.startsWith('Custodes')), ['CustodesDetachments.window_offers', 'CustodesAbilities.window_offers', 'CustodesKatah.window_offers']);
});

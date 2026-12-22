// Checklist 3.1: codex/common, the generic CodexDispatcher, the codex ledgers,
// and the Ork / Custodes hooks of the setup phases.
//
// Ported asserts (registry sections; the window / phase-flow / AI sections of
// both Godot tests belong to the stratagem framework, src/stratagems):
//   40k/tests/test_ork_codex_framework.gd       A. registry (:119-187)
//   40k/tests/test_custodes_codex_framework.gd  A. registry (:84-138), F. dispatch per detachment (:219-237)
// Oracles: Godot's own dump of the four codex registries (src/data/generated/
// stratagems-core.json `codex_registries`) and the bundles' recorded phase diffs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  CodexDispatcher,
  CodexHooks,
  HOOK_SPECS,
  CUSTODES_COMMON,
  CUSTODES_DISPATCHER,
  ORK_COMMON,
  ORK_DISPATCHER,
  attachedGroupIds,
  codexDispatcherFor,
  codexDispatchers,
  codexLedgers,
  inPlaceDiffs,
  isOnBattlefield,
  isOnBattlefieldPlaced,
  ledgerClearDiffs,
  ledgerHas,
  ledgerSetDiffs,
  orbHitsAppendDiffs,
  registerCodexModules,
} from '../src/codex/index.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { createContext, PhaseRegistry } from '../src/core/index.ts';
import { FactionStratagemLoader } from '../src/data/stratagems/loader.ts';
import type { CoreStratagemData, FactionStratagemData } from '../src/data/stratagems/loader.ts';
import { GodotRng } from '../src/rng/index.ts';
import { UnportedRuleError } from '../src/phases/unported.ts';
import { abilitiesOnPhaseTransitionInPlace, detachmentsOnPhaseEnd, katahOnPhaseExit, warlordBlockReason } from '../src/codex/custodes/index.ts';
import { fold as orkFold, has as orkHas, onPhaseTransitionInPlace, rileUpDiffs } from '../src/codex/orks/abilities.ts';
import { orkOnPhaseEnd, reservesPointsValue, transportSpace } from '../src/codex/orks/index.ts';
import { Phase, UnitStatus } from '../src/state/schema.ts';
import { hasEffectAdvanceAndShoot } from '../src/effects/query.ts';
import { sw11eAssault } from '../src/rules/shootingtypes/assault.ts';

const GEN = new URL('../src/data/generated/', import.meta.url);
const FACTION = JSON.parse(readFileSync(new URL('stratagems-faction.json', GEN), 'utf8')) as FactionStratagemData;
const CORE = JSON.parse(readFileSync(new URL('stratagems-core.json', GEN), 'utf8')) as CoreStratagemData;
const loader = new FactionStratagemLoader(FACTION);
const fixture = (name: string): URL => new URL(`./fixtures/${name}`, import.meta.url);
const readGz = (name: string): any => JSON.parse(gunzipSync(readFileSync(fixture(name))).toString('utf8'));

type Dict = { [k: string]: any };
const env = (state: Dict) => ({ ctx: createContext({ registry: new PhaseRegistry([]) }), state });

// ---------------------------------------------------------------- A. registry (Orks)

test('Ork dispatcher registry (test_ork_codex_framework A)', () => {
  const ids = ORK_DISPATCHER.allRegisteredIds();
  assert.equal(ids.length, 40, '40 csv ids registered');
  assert.equal(new Set(ids).size, ids.length, 'no csv id registered twice');
  const counts = Object.fromEntries(ORK_DISPATCHER.groups.map((g) => [g.name, g.ids.length]));
  assert.deepEqual(counts, { OrkCodexFight: 9, OrkCodexShooting: 8, OrkCodexShootingReactive: 6, OrkCodexMovement: 12, OrkCodexOther: 5 });
  const impl = ORK_DISPATCHER.allImplementedIds();
  assert.deepEqual(impl.filter((i) => !ids.includes(i)), [], 'every implemented id is registered');
  assert.ok(impl.includes('hit-em-harder-war-horde'), "HIT 'EM HARDER is implemented");
  const rows = loader.loadFactionStratagems('Orks', '');
  const marked = rows.filter((s) => ORK_DISPATCHER.handles(s));
  assert.equal(marked.length, 40, 'all 40 Ork CSV rows carry the custom:ork11e marker');
  assert.deepEqual(marked.filter((s) => ORK_DISPATCHER.groupFor(s) === null).map((s) => s.csv_id), [], 'every Ork CSV row is registered');
  const warHorde = loader.loadFactionStratagems('Orks', 'War Horde').filter((s) => ORK_DISPATCHER.handles(s));
  assert.equal(warHorde.length, 6, 'War Horde: 6 codex rows');
  for (const s of warHorde) assert.equal(ORK_DISPATCHER.isImplemented(s), impl.includes(s.csv_id), `implemented flag follows the registry (${s.csv_id})`);
});

// ---------------------------------------------------------------- A/F. registry (Custodes)

test('Custodes dispatcher registry (test_custodes_codex_framework A, F)', () => {
  const ids = CUSTODES_DISPATCHER.allRegisteredIds();
  assert.equal(ids.length, 41, '41 csv ids registered');
  assert.equal(new Set(ids).size, ids.length, 'no csv id registered twice');
  const counts = Object.fromEntries(CUSTODES_DISPATCHER.groups.map((g) => [g.name, g.ids.length]));
  assert.deepEqual(counts, { CustodesCodexFight: 11, CustodesCodexShooting: 9, CustodesCodexMovement: 13, CustodesCodexOther: 8 });
  for (const g of CUSTODES_DISPATCHER.groups) assert.deepEqual(g.ids.filter((c) => g.aiKind?.[c] === undefined), [], `${g.name}: every id has an AI kind`);
  assert.equal(CUSTODES_DISPATCHER.allImplementedIds().length, 41, 'all 41 implemented');
  const rows = loader.loadFactionStratagems('Adeptus Custodes', '');
  const marked = rows.filter((s) => CUSTODES_DISPATCHER.handles(s));
  assert.equal(marked.length, 41, 'all 41 AC CSV rows carry the custom:custodes11e marker');
  assert.deepEqual(marked.filter((s) => CUSTODES_DISPATCHER.groupFor(s) === null).map((s) => s.csv_id), [], 'every AC CSV row is registered');
  const noWindows = marked.filter((s) => (s.timing?.windows ?? []).length === 0).map((s) => s.csv_id).sort();
  assert.deepEqual(noWindows, ['gilded-champion-auric-champions', 'honoured-interred-might-of-the-moritoi', 'unleash-the-lions-lions-of-the-emperor'], 'exactly the three S-panel stratagems have no window');
  const byName: Dict = {};
  for (const s of rows) byName[s.name] = (byName[s.name] ?? 0) + 1;
  assert.deepEqual([byName['IN AURAMITE CLAD'], byName['SUPERHUMAN FOCUS'], byName['SWIFT AS THE EAGLE']], [2, 2, 2], 'printed twice, told apart by csv_id');
  const all = codexDispatchers(CORE);
  for (const det of ['Null Maiden Vigil', 'Auric Champions', 'Lions of the Emperor', 'Might of the Moritoi', 'Shadowkeepers', 'Guardians of the Throne', 'Honoured Companions', 'Solar Watch', "Emperor's Chosen", 'Emissaries Imperatus', 'Aquilan Shield', 'Grav-Assault Force', 'Dread Host']) {
    const codexRows = loader.loadFactionStratagems('Adeptus Custodes', det).filter((s) => CUSTODES_DISPATCHER.handles(s));
    assert.ok(codexRows.length >= 2, `${det}: ${codexRows.length} codex rows`);
    for (const s of codexRows) {
      assert.ok(CUSTODES_DISPATCHER.isImplemented(s), `${det}: ${s.csv_id} implemented`);
      assert.equal(codexDispatcherFor(s, all), CUSTODES_DISPATCHER, `${det}: ${s.csv_id} dispatched to CustodesCodex11e`);
    }
  }
});

test("the dispatchers' registries equal Godot's dump (stratagems-core.json codex_registries)", () => {
  const regs = CORE.codex_registries;
  for (const d of codexDispatchers(CORE)) {
    const reg = regs[d.key as keyof typeof regs];
    assert.equal(d.marker, reg.marker, d.key);
    assert.deepEqual([...d.allRegisteredIds()].sort(), Object.keys(reg.ids).sort(), `${d.key}: registered ids`);
    assert.deepEqual([...d.allImplementedIds()].sort(), Object.keys(reg.ids).filter((k) => reg.ids[k]).sort(), `${d.key}: implemented ids`);
  }
  // A core / legacy row belongs to no codex.
  assert.equal(codexDispatcherFor({ csv_id: 'x', effects: [{ type: 'grant_keyword' }] }, codexDispatchers(CORE)), null);
});

// ---------------------------------------------------------------- dispatcher behaviour

test('CodexDispatcher: Godot messages, unported group functions, cost and labels', () => {
  const e = env({ units: {} });
  const strat = (csv: string, extra: Dict = {}) => ({ name: 'X', csv_id: csv, cp_cost: 2, effects: [{ type: 'custom:test11e' }], ...extra });
  const d = new CodexDispatcher({
    key: 'test',
    label: 'Ork codex',
    script: 'TestCodex11e',
    marker: 'custom:test11e',
    item: 'test item',
    groups: [
      { name: 'G1', ids: ['a', 'b'], implemented: { a: true, b: false }, aiKind: { a: 'offensive' } },
      { name: 'G2', ids: ['c'], implemented: { c: true }, validate: () => ({ ok: true }), variantCpCost: (_s, v) => (v === 'cheap' ? 1 : -1), variantLabel: (_s, v) => `[${v}]` },
    ],
  });
  assert.ok(d.handles(strat('zzz')), 'handles() is true for an unregistered marker row');
  assert.equal(d.isRegistered(strat('zzz')), false);
  assert.deepEqual(d.validate(e, strat('zzz'), 1, 'U', {}), { ok: false, reason: 'X is not registered in the Ork codex dispatcher' });
  assert.deepEqual(d.validate(e, strat('b'), 1, 'U', {}), { ok: false, reason: 'X is not yet mechanically implemented' });
  assert.deepEqual(d.validate(e, strat('c'), 1, 'U', {}), { ok: true });
  assert.throws(() => d.validate(e, strat('a'), 1, 'U', {}), (err: unknown) => err instanceof UnportedRuleError && /G1\.validate/.test((err as Error).message));
  assert.deepEqual(d.eligibleTargets(e, strat('b'), 1, 'w', {}), [], 'unimplemented rows offer nothing');
  assert.deepEqual(d.apply(e, strat('zzz'), 'U', {}), [], 'unregistered: nothing applied');
  assert.equal(d.cpCostFor(strat('c'), {}), 2);
  assert.equal(d.cpCostFor(strat('c'), { variant_id: 'cheap' }), 1);
  assert.equal(d.cpCostFor(strat('c'), { variant_id: 'other' }), 2, 'a negative variant cost keeps the base');
  assert.equal(d.variantLabel(strat('c'), 'x'), '[x]');
  assert.equal(d.variantLabel(strat('a'), 'x'), '', 'a group without labels');
  assert.equal(d.aiKind(strat('a')), 'offensive');
  assert.equal(d.aiKind(strat('zzz')), 'utility');
  assert.equal(d.allowsBattleShockedTarget(e, strat('b'), {}), false);
  assert.equal(d.handles({ effects: [] }), false);
  assert.equal(d.handles({ effects: ['custom:test11e'] }), false, 'the marker must be a dictionary');
});

// ---------------------------------------------------------------- common

test('codex common: battlefield tests, attached groups, dice adaptors, in-place diffs', () => {
  const placed = { owner: 1, status: UnitStatus.DEPLOYED, models: [{ alive: true, position: { x: 40, y: 40 } }] };
  const unplaced = { owner: 1, status: UnitStatus.DEPLOYED, models: [{ alive: true, position: null }] };
  assert.equal(isOnBattlefield(unplaced), true, 'Ork: no position needed');
  assert.equal(isOnBattlefieldPlaced(unplaced), false, 'Custodes/SW: an alive model with a position');
  assert.equal(isOnBattlefieldPlaced(placed), true);
  assert.equal(isOnBattlefield({ ...placed, status: UnitStatus.IN_RESERVES }), false);
  assert.equal(isOnBattlefield({ ...placed, embarked_in: 'T' }), false);
  assert.equal(ORK_COMMON.isOnBattlefield, isOnBattlefield);
  assert.equal(CUSTODES_COMMON.isOnBattlefield, isOnBattlefieldPlaced);

  const state = {
    units: {
      B: { owner: 1, models: [{ alive: true }], attachment_data: { attached_characters: ['C'] } },
      C: { owner: 1, models: [{ alive: true }], attached_to: 'B' },
    },
  };
  assert.deepEqual(attachedGroupIds(state, 'C'), ['B', 'C']);
  assert.deepEqual(attachedGroupIds(state, 'B'), ['B', 'C']);

  // One d6 per die; D3 = ceil(d6 / 2) for every codex (same draws).
  const seq = (n: number) => {
    const r = new GodotRng(n);
    return r.rollD6(6);
  };
  const ref = seq(77);
  const a = new GodotRng(77);
  assert.deepEqual([ORK_COMMON.d6(a), ORK_COMMON.d3(a), CUSTODES_COMMON.d6(a), CUSTODES_COMMON.d3(a)], [ref[0], Math.ceil(ref[1] / 2), ref[2], Math.ceil(ref[3] / 2)]);
  assert.throws(() => ORK_COMMON.d6(null), /no RNG injected/, "GODOT DEFECT: Godot's unseeded fallback is not reproduced");

  const s2: Dict = { units: { U: { flags: { a: 1, gone: true, m: { armed: false } } } } };
  const diffs = inPlaceDiffs(s2, (w) => {
    delete w.units.U.flags.gone;
    w.units.U.flags.m.armed = true;
    w.units.U.flags.n = 5;
  });
  assert.equal(s2.units.U.flags.gone, true, 'the live state is untouched');
  const after = cloneValue(s2);
  applyChanges(after, diffs);
  assert.deepEqual(after.units.U.flags, { a: 1, m: { armed: true }, n: 5 });
});

// ---------------------------------------------------------------- ledgers

test('codex ledgers live in phase_state.codex and are written by diffs', () => {
  const s: Dict = { phase_state: {} };
  assert.equal(ledgerHas(s, 'magna_used', 'U|1:1:8|hit'), false);
  applyChanges(s, ledgerSetDiffs(s, 'magna_used', 'U|1:1:8|hit'));
  assert.equal(ledgerHas(s, 'magna_used', 'U|1:1:8|hit'), true);
  applyChanges(s, orbHitsAppendDiffs(s, 'S|1:1:8', 'T1'));
  applyChanges(s, orbHitsAppendDiffs(s, 'S|1:1:8', 'T1'));
  applyChanges(s, orbHitsAppendDiffs(s, 'S|1:1:8', 'T2'));
  assert.deepEqual(codexLedgers(s).orb_hits, { 'S|1:1:8': ['T1', 'T2'] });
  // CustodesDetachments.on_phase_end clears magna_used and (via the enhancements) orb_hits.
  applyChanges(s, detachmentsOnPhaseEnd(s, Phase.SHOOTING));
  assert.deepEqual([codexLedgers(s).magna_used, codexLedgers(s).orb_hits], [{}, {}]);
  assert.deepEqual(ledgerClearDiffs(s, 'magna_used'), [], 'nothing to clear');
  assert.throws(() => ledgerSetDiffs(s, 'reroll_one_used', 'a.b'), /contains '\.'/);
});

// ---------------------------------------------------------------- hook registration

test('registerCodexModules registers in Godot order per hook', () => {
  const codex = registerCodexModules(new CodexHooks());
  // PhaseManager.gd:159-170 order (HOOK_SPECS.on_phase_transition.impls): every module that registers it, in Godot's order (checked below).
  for (const src of ['OrkAbilities11e.on_phase_transition', 'CustodesAbilities.on_phase_transition', 'SWAbilities11e.on_phase_transition', 'SMDetachmentsA.on_phase_transition', 'SMAbilitiesB.on_phase_transition', 'SMAbilitiesC.on_phase_transition', 'SMAbilitiesA.on_phase_transition']) assert.ok(codex.sources('on_phase_transition').includes(src), `on_phase_transition: ${src} registered`);
  for (const name of ['on_phase_transition', 'oc_bonus', 'advance_allows_charge', 'window_offers', 'apply_list_build'] as const) {
    const godot = (HOOK_SPECS[name].impls as readonly string[]).map((i) => i.split(':')[0].split('/').pop()!.replace('.gd', ''));
    const got = codex.sources(name).map((x) => x.split('.')[0]);
    assert.deepEqual(got, godot.filter((g) => got.includes(g)), `${name}: registered in Godot's call order`);
  }
  assert.deepEqual(codex.sources('on_phase_end'), ['CustodesDetachments.on_phase_end', 'OrkDetachments11e.on_phase_end']);
  assert.deepEqual(codex.sources('warlord_block_reason'), ['CustodesKatah.warlord_block_reason', 'SWAbilities11e.warlord_block_reason']);
});

// ---------------------------------------------------------------- Orks: setup-phase hooks

const stompa = (owner: number, extra: Dict = {}): Dict => ({
  id: `S${owner}`,
  owner,
  status: UnitStatus.DEPLOYED,
  meta: { keywords: ['ORKS', 'VEHICLE'], abilities: [{ name: 'Waaagh! Effigy' }], points: 800 },
  models: [{ alive: true, position: { x: 100, y: 100 } }],
  flags: {},
  ...extra,
});

test("Ork fold / has (OrkAbilities11e names, folded)", () => {
  assert.equal(orkFold("  Waaagh!  Effigy (Aura)"), 'waaagh effigy');
  assert.equal(orkFold("Krumpin' Time…"), 'krumpin time');
  assert.equal(orkHas({ units: {} }, stompa(1), 'waaagh_effigy'), true);
  assert.equal(orkHas({ units: {} }, stompa(1), 'super_runts'), false);
});

test('Waaagh! Effigy: riled up at every phase start, exactly the flags Godot writes (bundle g04, REDEPLOYMENT entry)', () => {
  const b = readGz('replay/g04_ovo_disruption_vs_reconnaissance_2_4004.json.gz');
  const ev = b.phase_events.find((e: Dict) => e.phase === Phase.REDEPLOYMENT);
  const godot = ev.state_diffs.filter((d: Dict) => d.path.startsWith('units.'));
  assert.ok(godot.length > 0);
  // Godot's state just before the transition: the recorded post-transition state with those writes undone.
  const state: Dict = { meta: { battle_round: ev.battle_round, active_player: ev.active_player, phase: Phase.DEPLOYMENT }, units: {} };
  for (const id of new Set(godot.map((d: Dict) => d.path.split('.')[1]))) {
    const u = cloneValue(b.final_snapshot.units[id as string]);
    u.flags = {};
    u.status = UnitStatus.DEPLOYED;
    for (const m of u.models) {
      m.alive = true;
      m.position = { x: 1, y: 1 };
    }
    state.units[id as string] = u;
  }
  const ours = inPlaceDiffs(state, (w) => onPhaseTransitionInPlace(w, Phase.DEPLOYMENT, Phase.REDEPLOYMENT));
  const canon = (v: unknown): unknown => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Dict)[k])])) : v);
  const norm = (ds: Dict[]) => ds.map((d) => `${d.op} ${d.path} ${JSON.stringify(canon(d.value))}`).sort();
  assert.deepEqual(norm(ours), norm(godot));
  // Re-asserted, not re-written: a second transition finds the marker and changes nothing.
  const after = cloneValue(state);
  applyChanges(after, ours);
  assert.deepEqual(inPlaceDiffs(after, (w) => onPhaseTransitionInPlace(w, Phase.REDEPLOYMENT, Phase.FIRST_TURN_ROLLOFF)), []);
});

test('rile_up_diffs keeps a better invuln and a permanent marker; reserves value, transport space', () => {
  const s: Dict = { meta: { battle_round: 2, active_player: 1 }, units: { S1: stompa(1, { flags: { effect_invuln: 4, ork11e_ab_riled: { until: 'permanent', set: ['x'] } } }) } };
  const d = rileUpDiffs(s, 'S1', 1, 'start_of_your_next_turn', 'Test');
  assert.ok(!d.some((x) => x.path.endsWith('effect_invuln')), '4+ is better than 5+');
  const marker = d.find((x) => x.path.endsWith('ork11e_ab_riled')) as Dict;
  assert.deepEqual(marker.value, { player: 1, until: 'permanent', source: 'Test', set: ['x', 'waaagh_active', 'ork11e_riled_up', 'effect_advance_and_charge', 'effect_advance_and_shoot'], set_turn_key: '2:1' });

  const flyboyz = { factions: { '1': { detachment: 'Flyboyz' } } };
  assert.equal(reservesPointsValue(env(flyboyz), { owner: 1, meta: { points: 120, keywords: ['ORKS', 'AIRCRAFT'] } }), 0, 'Skyborne Loons');
  assert.equal(reservesPointsValue(env(flyboyz), { owner: 1, meta: { points: 120, keywords: ['ORKS'] } }), 120);
  assert.equal(reservesPointsValue(env({ factions: {} }), { owner: 2, meta: { points: 95 } }), 95, 'any faction: its points');
  const grots = { units: { G: { meta: { abilities: ['Downtrodden'] }, models: [{ alive: true, name: 'Gretchin' }, { alive: true, name: 'Gretchin' }, { alive: true, name: 'Gretchin' }, { alive: true, name: 'Runtherd' }, { alive: false }] } } };
  assert.equal(transportSpace(grots, 'G', 5), 3, 'ceil(3 / 2) + 1 runtherd');
  assert.equal(transportSpace({ units: { X: { meta: {}, models: [] } } }, 'X', 7), 7);
});

test("OrkDetachments11e.on_phase_end takes the phase NAME; the int call (BasePhase) is the Custodes one", () => {
  const s: Dict = { units: { U: { flags: { ork11e_tdb: {}, ork11e_visions_ff: true, fights_first: true } } } };
  assert.deepEqual(orkOnPhaseEnd(env(s), Phase.FIGHT), []);
  assert.deepEqual(orkOnPhaseEnd(env(s), 'fight').map((d) => d.path), ['units.U.flags.ork11e_tdb', 'units.U.flags.ork11e_visions_ff', 'units.U.flags.fights_first']);
  assert.deepEqual(detachmentsOnPhaseEnd({ units: { U: { flags: { cus11e_martial_mastery: 1 } } } }, 'fight'), []);
});

// ---------------------------------------------------------------- Custodes: setup-phase hooks

test('Custodes: warlord rule, ka\'tah expiry, ability expiry', () => {
  const sister = { id: 'V', meta: { name: 'Vigilators', keywords: ['ANATHEMA PSYKANA'] } };
  assert.equal(warlordBlockReason(sister, 'Lions of the Emperor'), 'Anathema Psykana: an ANATHEMA PSYKANA model cannot be your WARLORD (Vigilators)');
  assert.equal(warlordBlockReason(sister, ['Lions of the Emperor', 'Null Maiden Vigil']), '');
  assert.equal(warlordBlockReason({ meta: { keywords: ['ADEPTUS CUSTODES'] } }, ''), '');
  const s: Dict = { units: { A: { flags: { cus11e_katah_conservai: true, cus11e_katah_dacatarai: true } }, B: { flags: { cus11e_katah_rendax: true } } } };
  assert.deepEqual(katahOnPhaseExit(s).map((d) => d.path), ['units.A.flags.cus11e_katah_dacatarai', 'units.B.flags.cus11e_katah_rendax'], 'Conservai lasts the turn');
  const w: Dict = { meta: { active_player: 2 }, units: { A: { flags: { cus11e_ab_detected: { player: 1 }, cus11e_ab_no_charge: true, cus11e_ab_firebombed: { player: 2 } } } } };
  abilitiesOnPhaseTransitionInPlace(w, Phase.SCOUT, Phase.COMMAND);
  assert.deepEqual(w.units.A.flags, { cus11e_ab_firebombed: { player: 2, armed: true } });
});

test('setup hooks are neutral for codex-free units (the cf_* bundles keep replaying)', () => {
  const codex = registerCodexModules(new CodexHooks());
  const e = env({ units: { X: { id: 'X', owner: 1, meta: { keywords: ['INFANTRY'], points: 50 }, models: [] } }, factions: {} });
  const u = e.state.units.X;
  assert.equal(codex.any('grants_deep_strike', e, u), false);
  assert.equal(codex.any('grants_infiltrators', e, u), false);
  assert.equal(codex.sum('scouts_distance', e, u), 0);
  assert.equal(codex.sum('reserves_points_value', e, u), 50);
  assert.deepEqual(codex.concat('leader_extras', e, u), []);
  assert.equal(codex.first('warlord_block_reason', e, u, []), '');
  assert.deepEqual(codex.each('on_phase_exit', e, Phase.DEPLOYMENT), []);
});

// ---------------------------------------------------------------- registry kinds fixed from Godot evidence (OVERRIDES)

test('hook kinds: FNP = _better_fnp, allocated_damage = pipe, restrict_fight_candidates = fold, blocks_charge per site', () => {
  const e = env({ units: {} });
  const c = new CodexHooks();
  assert.equal(c.minPositive('unit_fnp', e, {}), 0, 'none registered: no FNP');
  c.register('unit_fnp', () => 0, 'CustodesDetachments.unit_fnp').register('unit_fnp', () => 5, 'SMAbilitiesC.unit_fnp');
  assert.equal(c.minPositive('unit_fnp', e, {}), 5, '0 = none');
  c.register('unit_fnp', () => 4, 'X.unit_fnp').register('unit_fnp', () => 6, 'Y.unit_fnp');
  assert.equal(c.minPositive('unit_fnp', e, {}), 4, 'lower positive wins (never a sum)');

  // RulesEngine.gd:3740-3747: Praesidium Shield (-1, min 1) then Refuse to Yield on the result.
  const minusOne = (label: string) => (_e: unknown, dmg: number) => (dmg > 1 ? { damage: Math.max(1, dmg - 1), note: `${label}: -1` } : { damage: dmg, note: '' });
  c.register('allocated_damage', minusOne('PS'), 'CustodesAbilities.allocated_damage').register('allocated_damage', minusOne('RY'), 'SMAbilitiesB.allocated_damage');
  const p3 = c.pipe('allocated_damage', e, 3, {}, {}, 0);
  assert.equal(p3.value, 1);
  assert.deepEqual(p3.results.map((r) => r.result.note), ['PS: -1', 'RY: -1']);
  const p2 = c.pipe('allocated_damage', e, 2, {}, {}, 0);
  assert.equal(p2.value, 1, 'the second sees 1 and does nothing');
  assert.deepEqual(p2.results.map((r) => r.result.note), ['PS: -1', '']);
  assert.equal(new CodexHooks().pipe('allocated_damage', e, 4, {}, {}, 0).value, 4, 'neutral: the input damage');

  c.register('restrict_fight_candidates', (_e, _p, cands) => (cands.includes('B') ? ['B'] : cands), 'CustodesCodex11e.restrict_fight_candidates');
  c.register('restrict_fight_candidates', (_e, _p, cands) => cands.filter((x) => x !== 'A'), 'SMCodex11e.restrict_fight_candidates');
  assert.deepEqual(c.fold('restrict_fight_candidates', e, 1, ['A', 'B', 'C']), ['B']);
  assert.deepEqual(c.fold('restrict_fight_candidates', e, 1, ['A', 'C']), ['C']);
  assert.deepEqual(new CodexHooks().fold('restrict_fight_candidates', e, 1, ['A']), ['A'], 'neutral: the candidates unchanged');

  c.register('blocks_charge', () => false, 'CustodesAbilities.blocks_charge').register('blocks_charge', () => true, 'SMAbilitiesC.blocks_charge');
  assert.equal(c.any('blocks_charge', e, {}), true, 'RulesEngine.eligible_to_charge: both');
  assert.equal(c.anyOf('blocks_charge', ['CustodesAbilities'], e, {}), false, 'ChargeMove11e.gd:48: Custodes only (GODOT DEFECT R5)');
});

test('ranged_attacks_have_assault per site: EffectPrimitives ORs all four, AssaultShooting.gd:54 SWArmyRules11e only (GODOT DEFECT C1-1)', () => {
  for (const [script, atAssaultSite] of [['OrkDetachments11e', false], ['SWArmyRules11e', true], ['SWAbilities11e', false], ['SMAbilitiesC', false]] as const) {
    const e = env({ units: {} });
    e.ctx.codex.register('ranged_attacks_have_assault', () => true, `${script}.ranged_attacks_have_assault`);
    assert.equal(hasEffectAdvanceAndShoot({}, e as any), true, `EffectPrimitives.gd:855-859 has_effect_advance_and_shoot: ${script}`);
    assert.equal(sw11eAssault({}, e as any), atAssaultSite, `AssaultShooting._sw11e_assault: ${script}`);
  }
});

// Port of 40k/tests/test_sw11e_codex_data.gd (Codex: Space Marines 11e,
// Space Wolves DATA layer, WP-S1) through the TS army loader.
//
// NOT RE-PORTED here (and why): the per-unit stats / counts / points / engine
// weapons and the per-model wargear checks of sw11e_codex_test and
// sw11e_gw_import_2000 — both armies are in the whole-army Godot golden
// (test/data-army.test.ts, godot-data-army.json.gz: every loaded field equals
// ArmyListManager.load_army_list), which is stricter than these spot checks.
// FactionStratagemLoader.get_faction_code: stratagem data loading is the
// stratagem registry's (its own goldens).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GENERATED_DIR, REPO_ROOT } from '../src/data/build.ts';
import { loadArmyList } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { canAttach } from '../src/rules/attachments.ts';
import { smCtx } from './support/sm11e.ts';
import type { Obj } from './support/sm11e.ts';

const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const load = (name: string): Obj => loadArmyList(readFileSync(join(REPO_ROOT, '40k/armies', `${name}.json`), 'utf8'), 1, { tables }, name);
const abilityNames = (u: Obj): string[] => ((u.meta?.abilities ?? []) as unknown[]).map((a) => (a !== null && typeof a === 'object' ? String((a as Obj).name ?? '') : String(a)));
const num = (v: unknown): number => Math.trunc(Number(v));

test('SW codex data: 21 Space Wolves codex datasheets in units.json', () => {
  const units = JSON.parse(readFileSync(join(REPO_ROOT, '40k/data/40kdc/units.json'), 'utf8')) as Obj[];
  const sw = units.filter((u) => u.faction_id === 'adeptus-astartes' && String(u.source ?? '').startsWith('wahapedia-11e@')
    && (u.faction_keywords ?? []).map((k: unknown) => String(k).toUpperCase()).includes('SPACE WOLVES'));
  assert.equal(new Set(sw.map((u) => u.name)).size, 21);
});

test('SW codex data: army rule — Combat Doctrines, no Oath of Moment; spot values', () => {
  const army = load('sw11e_codex_test');
  assert.ok(Object.keys(army.units ?? {}).length > 0, 'sw11e_codex_test loads');
  const oath: string[] = [];
  const doctrines: string[] = [];
  for (const uid of Object.keys(army.units)) {
    const names = abilityNames(army.units[uid]);
    if (names.includes('Oath of Moment')) oath.push(uid);
    const n = names.filter((x) => x === 'Combat Doctrines').length;
    if (n !== 1) doctrines.push(`${uid} x${n}`);
  }
  assert.deepEqual(oath, [], 'no Space Wolves army unit carries the index Oath of Moment');
  assert.deepEqual(doctrines, [], 'every unit carries Combat Doctrines exactly once');
  const logan = army.units.U_LOGAN_GRIMNAR_A.meta;
  assert.ok(num(logan.stats.toughness) === 6 && num(logan.stats.wounds) === 8 && num(logan.stats.invuln) === 4 && num(logan.points) === 150, JSON.stringify([logan.stats, logan.points]));
  const gh = army.units.U_GREY_HUNTERS_A.meta;
  assert.ok(num(gh.stats.toughness) === 5 && num(gh.stats.objective_control) === 3 && num(gh.points) === 180, JSON.stringify([gh.stats, gh.points]));
  const ws = army.units.U_WOLF_SCOUTS_A.meta;
  assert.ok(num(ws.stats.move) === 8 && num(ws.stats.save) === 3, `Wolf Scouts card shows the Wolf Scout profile ${JSON.stringify(ws.stats)}`);
  assert.equal(army.units.U_ULRIK_THE_SLAYER_A.meta.name, 'Ulrik the Slayer');
  assert.ok(abilityNames(army.units.U_THUNDERWOLF_CAVALRY_B).includes('Storm Shield') && !abilityNames(army.units.U_THUNDERWOLF_CAVALRY_A).includes('Storm Shield'), 'Storm Shield only when taken');
  assert.ok(abilityNames(army.units.U_VENERABLE_DREADNOUGHT_B).includes('Blizzard Shield') && !abilityNames(army.units.U_VENERABLE_DREADNOUGHT_A).includes('Blizzard Shield'), 'Blizzard Shield only when taken');
  assert.ok(num(army.units.U_THUNDERWOLF_CAVALRY_B.meta.points) > 230, 'Thunderwolf Cavalry 6 models = 230 + priced storm shields');
});

test('SW codex data: Stratagems.csv / Detachments.csv', () => {
  const rows = readFileSync(join(REPO_ROOT, '40k/data/Stratagems.csv'), 'utf8').split('\n').filter((l) => l.startsWith('SW|')).map((l) => l.split('|'));
  assert.equal(rows.length, 12, 'Stratagems.csv: 12 SW rows');
  assert.ok(rows.every((r) => r[11].includes('custom:sw11e')), 'every SW row is marked custom:sw11e');
  assert.deepEqual([...new Set(rows.map((r) => r[7]))].sort(), ['Champions of Fenris', 'Saga of the Beastslayer', 'Saga of the Great Wolf']);
  const stale = readFileSync(join(REPO_ROOT, '40k/data/Detachments.csv'), 'utf8').split('\n').map((l) => l.split('|'))
    .filter((p) => p.length > 2 && p[1] === 'SW' && ['Saga of the Hunter', 'Saga of the Bold', 'Legends of Saga and Song', 'Veterans of the Fang'].includes(p[2]));
  assert.deepEqual(stale, [], 'pre-codex Space Wolves detachments gone from Detachments.csv');
});

test('SW codex data: the GW-app import (sw11e_gw_import_2000)', () => {
  const gw = load('sw11e_gw_import_2000');
  const units = gw.units as Obj;
  assert.equal(Object.keys(units).length, 12);
  assert.equal(Object.values(units).reduce((a: number, u: Obj) => a + num(u.meta.points), 0), 2000);
  assert.deepEqual(Object.keys(units).filter((uid) => abilityNames(units[uid]).includes('Oath of Moment')), [], 'no unit lists Oath of Moment');
  const state: Obj = { units, factions: { '1': gw.faction ?? {}, '2': { name: 'Orks' } }, meta: { phase: 0, active_player: 1, battle_round: 1 } };
  const e = { ctx: smCtx(), state };
  for (const [c, b] of [['U_LOGAN_GRIMNAR_A', 'U_TERMINATOR_ASSAULT_SQUAD_A'], ['U_ANCIENT_IN_TERMINATOR_ARMOUR_A', 'U_TERMINATOR_ASSAULT_SQUAD_A'], ['U_CHAPLAIN_ON_BIKE_A', 'U_OUTRIDER_SQUAD_A'], ['U_CAPTAIN_ON_BIKE_A', 'U_WULFEN_WITH_STORM_SHIELDS_A']]) {
    const r = canAttach(e, c, b);
    assert.ok(r.valid, `${c} can attach to ${b}: ${JSON.stringify(r)}`);
  }
  assert.ok(!canAttach(e, 'U_CHAPLAIN_ON_BIKE_A', 'U_GREY_HUNTERS_A').valid, 'an illegal pairing is still refused');
});

// Loadout domain parity: src/data/loadout/ against Godot's UnitLoadoutResolver
// and RulesEngine MA-LOADOUT stamping.
//
// Oracle: test/fixtures/godot-data-loadout.json.gz, written by
// 40k/tools/parity/datagoldens/loadout.gd through export_data_goldens.gd. Every
// army in 40k/armies is loaded by Godot's ArmyListManager.load_army_list; the
// processed units are the INPUT here, so this test does not depend on the
// army-loader port. Regenerate: see src/data/README.md (loadout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readGolden, plain, assertGoldenEqual } from './support/godot-golden.ts';
import type { Golden } from './support/godot-golden.ts';
import { REPO_ROOT, GENERATED_DIR, generatedText } from '../src/data/build.ts';
import { buildGenerated, readLoadoutSources } from '../src/data/loadout/build.ts';
import {
  LoadoutResolver,
  buildLoadoutIndex,
  LOADOUT_RESOLVER_VERSION,
  generateWeaponId,
  getModelWeaponIds,
  ensureLoadoutResolved,
  roleWeaponMenus,
  kitsMatchWeapons,
  datasheetModelKits,
  positionalRoles,
  getSpecialWeaponModelIds,
  getUnitWeapons,
} from '../src/data/loadout/index.ts';
import type { LoadoutContext, LegacyWeaponTables, LoadoutIndex } from '../src/data/loadout/index.ts';

type Obj = { [k: string]: any };

const G = readGolden('godot-data-loadout.json.gz') as { [k: string]: Golden };
const genJson = (name: string): any => JSON.parse(readFileSync(GENERATED_DIR + name, 'utf8'));
const index = genJson('loadout-index.json') as LoadoutIndex;
const legacy = genJson('loadout-legacy-weapons.json') as LegacyWeaponTables;
const ctx: LoadoutContext = { resolver: new LoadoutResolver(index, { edition: 11 }), legacy };

test('ingest: TS index built from 40k/data/40kdc equals Godot static tables', () => {
  const idx = buildLoadoutIndex(readLoadoutSources(REPO_ROOT));
  const rep = assertGoldenEqual(idx, G.index, 'loadout index');
  assert.equal(rep.jsReorderedKeys, 0);
});

test('generated files are current (npm run build:data -- loadout)', () => {
  for (const [name, value] of Object.entries(buildGenerated(REPO_ROOT))) {
    assert.equal(readFileSync(GENERATED_DIR + name, 'utf8'), generatedText(value), `${name} is stale`);
  }
});

test('legacy weapon tables and constants', () => {
  assertGoldenEqual(legacy, (G as Obj).legacy_tables, 'legacy tables');
  assert.equal(LOADOUT_RESOLVER_VERSION, plain(G.resolver_version));
  for (const [name, type, id] of plain(G.weapon_id_samples) as [string, string, string][]) {
    assert.equal(generateWeaponId(name, type), id, `${name}/${type}`);
  }
});

function stampView(u: Obj): Obj {
  return {
    keys: Object.keys(u),
    _loadout_version: u._loadout_version ?? null,
    _loadout_checked: u._loadout_checked ?? null,
    models: (u.models ?? []).map((m: Obj) => {
      const v: Obj = { keys: Object.keys(m) };
      if ('ranged_loadout' in m) v.ranged_loadout = m.ranged_loadout;
      if ('melee_loadout' in m) v.melee_loadout = m.melee_loadout;
      return v;
    }),
  };
}

const modelIds = (u: Obj): string[][][] => (u.models ?? []).map((m: Obj) => [getModelWeaponIds(u, m, 'Ranged'), getModelWeaponIds(u, m, 'Melee')]);

function unitRecord(uIn: Obj): Obj {
  const r = ctx.resolver;
  const u = structuredClone(uIn);
  const meta = u.meta && typeof u.meta === 'object' ? u.meta : {};
  const menu = meta.weapons ?? u.weapons ?? [];
  const equipped = r.getEquippedWeapons(u);
  const key = r.datasheetKey(u);
  const menus = roleWeaponMenus(u, ctx);
  const roleMenus: Obj = {};
  if (menus) menus.forEach((s, i) => (roleMenus[String(i)] = Object.fromEntries([...s].map((k) => [k, true]))));
  const rec: Obj = {
    datasheet_key: key,
    equipped_idx: equipped.map((w) => (Array.isArray(menu) ? menu.indexOf(w) : -1)),
    equipped_names: r.getEquippedWeaponNames(u),
    positional_roles: positionalRoles(key, (u.models ?? []).length, ctx),
    kits_match: kitsMatchWeapons(u, ctx),
    model_kits: datasheetModelKits(u, ctx),
    role_menus: roleMenus,
    ids_before: modelIds(u),
  };
  const s1 = structuredClone(u);
  ensureLoadoutResolved(s1, ctx);
  rec.stamped = stampView(s1);
  rec.ids_after = modelIds(s1);
  rec.special_ids = getSpecialWeaponModelIds(structuredClone(u), ctx);
  return rec;
}

const armies = (G as Obj).armies as Golden[];
let totals = { armies: 0, units: 0, records: 0, models: 0, stamped: 0 };

for (const army of armies as Obj[]) {
  const name = army.name as string;
  test(`army ${name}: every unit through the resolver and the stamping`, () => {
    const units = plain(army.units) as Obj;
    for (const uid of Object.keys(units)) {
      const u = units[uid];
      const want = army.per_unit[uid] as Obj;
      const got: Obj = { base: unitRecord(u) };
      const v1 = structuredClone(u);
      if (v1.meta && typeof v1.meta === 'object' && !Array.isArray(v1.meta)) v1.meta.wargear = [];
      got.no_wargear = unitRecord(v1);
      if (Array.isArray(u.models) && u.models.length > 1) {
        const v2 = structuredClone(u);
        v2.models = [v2.models[0]];
        got.single_model = unitRecord(v2);
      }
      assertGoldenEqual(got, want, `${name}/${uid}`);
      totals.units++;
      for (const k of Object.keys(got)) {
        totals.records++;
        totals.models += got[k].stamped.models.length;
        totals.stamped += got[k].stamped.models.filter((m: Obj) => 'ranged_loadout' in m || 'melee_loadout' in m).length;
      }
    }
    const board = { units: structuredClone(units) };
    const unitWeapons: Obj = {};
    for (const uid of Object.keys(board.units)) unitWeapons[uid] = getUnitWeapons(uid, board, ctx);
    assertGoldenEqual(unitWeapons, army.unit_weapons, `${name} get_unit_weapons`);
    const stamped: Obj = {};
    for (const uid of Object.keys(board.units)) stamped[uid] = stampView(board.units[uid]);
    assertGoldenEqual(stamped, army.board_stamped, `${name} board after get_unit_weapons`);
    // Synthetic links: unit 0 leads unit 1 (forward list) and unit 2 (back-pointer), Firing Deck loans on unit 0.
    const linked = { units: structuredClone(units) };
    const ids = Object.keys(linked.units);
    if (ids.length >= 3) {
      linked.units[ids[0]].attachment_data = { attached_characters: [ids[1], 'missing_unit'] };
      linked.units[ids[2]].attached_to = ids[0];
      const fl = linked.units[ids[0]].flags ?? {};
      fl.firing_deck_weapons = [{ weapon_id: 'big_shoota_ranged' }, { weapon_id: '' }, { weapon_id: 'kannon_ranged' }];
      linked.units[ids[0]].flags = fl;
    }
    const linkedWeapons: Obj = {};
    for (const uid of [...ids.slice(0, 3), 'U_BOYZ_A', 'no_such_unit']) linkedWeapons[uid] = getUnitWeapons(uid, linked, ctx);
    assertGoldenEqual(linkedWeapons, army.linked_unit_weapons, `${name} get_unit_weapons with attachments / firing deck`);
    totals.armies++;
  });
}

test('coverage summary', () => {
  assert.equal(totals.armies, armies.length);
  assert.ok(armies.length >= 17, `expected every army in 40k/armies, got ${armies.length}`);
  console.log(`[data-loadout] ${totals.armies} armies, ${totals.units} units, ${totals.records} unit records, ${totals.models} models (${totals.stamped} stamped) deep-equal Godot`);
});

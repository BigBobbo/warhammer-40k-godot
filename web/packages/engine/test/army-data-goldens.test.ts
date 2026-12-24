// ARMY DATA parity at load against Godot (session AI2): golden fixtures/godot-army-data-goldens.json.gz
// from 40k/tools/parity/export_army_data_goldens.gd (see its header). Every datasheet the Army Builder
// offers for Orks (62) and Adeptus Custodes (29), in each loadout variant / model count the builder
// produces (40k/tools/parity/gen_army_data_pool.mjs), one army per faction. The web game's new-game
// path loads the same text with loadArmyListDetailed (board buildNewGame's call); every unit dict
// must equal Godot's ArmyListManager.load_army_list unit field by field (meta: stats, weapons +
// profiles, keywords, abilities, points, ...; models + base sizes; attachment / transport data; ...),
// the army's other fields too, and the construction result (valid / errors / warnings).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { GENERATED_DIR } from '../src/data/build.ts';
import { loadArmyListDetailed } from '../src/data/army/index.ts';
import type { ArmyDataTables } from '../src/data/army/index.ts';
import { parseGodotJson } from '../src/state/canonical.ts';

type Dict = { [k: string]: any };

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-army-data-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));
const isObj = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);

test('army data at load matches Godot for every Orks / Custodes datasheet variant the builder exports', () => {
  const fails: string[] = [];
  let checks = 0;
  let units = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 500)} vs godot ${canon(godot).slice(0, 500)}`);
  };
  /** Field by field (one level into meta and per model), so a mismatch names the field. */
  const eqUnit = (w: string, mine: Dict, godot: Dict): void => {
    eq(`${w} fields`, Object.keys(mine).sort(), Object.keys(godot).sort());
    for (const k of Object.keys(godot)) {
      if (k === 'meta' && isObj(godot.meta) && isObj(mine.meta)) {
        eq(`${w} meta fields`, Object.keys(mine.meta).sort(), Object.keys(godot.meta).sort());
        for (const mk of Object.keys(godot.meta)) eq(`${w} meta.${mk}`, mine.meta[mk], godot.meta[mk]);
      } else if (k === 'models' && Array.isArray(godot.models) && Array.isArray(mine.models)) {
        eq(`${w} models.length`, mine.models.length, godot.models.length);
        godot.models.forEach((m: unknown, i: number) => eq(`${w} models[${i}]`, mine.models[i], m));
      } else eq(`${w} ${k}`, mine[k], godot[k]);
    }
  };
  for (const fid of Object.keys(golden.armies)) {
    const g = golden.armies[fid];
    const r = loadArmyListDetailed(g.text, 1, { tables }, '_army_data_probe');
    eq(`${fid} load error`, r.error, '');
    if (r.error !== '') continue;
    const army = r.army as Dict;
    eq(`${fid} army fields`, Object.keys(army).sort(), Object.keys(g.loaded).sort());
    for (const k of Object.keys(g.loaded)) if (k !== 'units') eq(`${fid} ${k}`, army[k], g.loaded[k]);
    eq(`${fid} unit ids`, Object.keys(army.units), Object.keys(g.loaded.units));
    for (const uid of Object.keys(g.loaded.units)) {
      units++;
      const gu = g.loaded.units[uid];
      eqUnit(`${fid} ${uid} (${gu.meta?.name})`, army.units[uid] ?? {}, gu);
    }
    const c = r.construction as Dict;
    eq(`${fid} construction`, { valid: c.valid, errors: c.errors, warnings: c.warnings }, g.construction);
  }
  assert.equal(units, 330, 'every builder variant (Orks 236 + Custodes 94)');
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 40).join('\n')}`);
});

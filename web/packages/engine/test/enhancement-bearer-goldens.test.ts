// Enhancement BEARER legality at army load against Godot (session AI2): golden
// fixtures/godot-enhancement-bearer-goldens.json.gz from
// 40k/tools/parity/export_enhancement_bearer_goldens.gd (see its header). Every codex enhancement of
// the Orks and Adeptus Custodes detachments, alone on every pool unit (each datasheet the Army Builder
// exports for the faction + the units of the repo's army files), in a one-unit army of the
// enhancement's detachment. The web game's new-game path loads it with loadArmyListDetailed (board
// buildNewGame -> the same call): the construction result (valid / errors / warnings: the bearer
// problems are warnings in both, a load is never refused over one) and the bearer after the list
// build (enhancements, keywords, stats, ability and weapon names) must equal Godot's
// ArmyListManager.load_army_list + validate_army_construction_points. The Army Builder's own offer
// (builder-core canBear) is compared in web/apps/builder/tests/enhancement-bearer-godot.test.mjs.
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

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(new URL('./fixtures/godot-enhancement-bearer-goldens.json.gz', import.meta.url))))) as Dict;
const tables = JSON.parse(readFileSync(join(GENERATED_DIR, 'army-40kdc.json'), 'utf8')) as ArmyDataTables;
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x !== null && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, (x as Dict)[k]])) : x));

/** The one-unit army the exporter wrote (faction block with the enhancement's detachment, the unit carrying it). */
export function probeArmy(g: Dict, e: Dict, p: Dict): Dict {
  const src = g.units[`${p.file}|${p.unit_id}`];
  const unit = structuredClone(src.unit);
  unit.meta.enhancements = [e.name];
  const faction = { ...structuredClone(src.faction), detachment: e.detachment };
  delete faction.detachments;
  return { faction, units: { [p.unit_id]: unit } };
}

test('enhancement bearer legality at army load matches Godot (Orks + Custodes codex enhancements x unit pool)', () => {
  const fails: string[] = [];
  let checks = 0;
  let refused = 0;
  const eq = (what: string, mine: unknown, godot: unknown): void => {
    checks++;
    if (canon(mine) !== canon(godot)) fails.push(`${what}: ts ${canon(mine).slice(0, 400)} vs godot ${canon(godot).slice(0, 400)}`);
  };
  for (const pr of golden.pairs as Dict[]) {
    const e = golden.enhancements[pr.e];
    const p = golden.pool[e.faction][pr.u];
    const w = `${e.name} [${e.detachment}] on ${p.name} (${p.file})`;
    const r = loadArmyListDetailed(JSON.stringify(probeArmy(golden, e, p)), 1, { tables }, '_bearer_probe');
    eq(`${w} load failed`, r.error !== '', pr.load_failed === true);
    if (pr.load_failed === true || r.error !== '') continue;
    if (pr.problem !== '') refused++;
    const c = r.construction as Dict;
    eq(`${w} construction`, { valid: c.valid, errors: c.errors, warnings: c.warnings }, pr.construction);
    const u = r.army.units[p.unit_id];
    eq(`${w} bearer after load`, {
      enhancements: u.meta.enhancements ?? [], keywords: u.meta.keywords ?? [], stats: u.meta.stats ?? {},
      abilities: (u.meta.abilities ?? []).map((x: unknown) => (x !== null && typeof x === 'object' ? String((x as Dict).name ?? '') : String(x))),
      weapons: (u.meta.weapons ?? []).map((x: unknown) => (x !== null && typeof x === 'object' ? String((x as Dict).name ?? '') : String(x))),
    }, pr.after);
  }
  assert.ok(golden.enhancements.length === 67 && golden.pairs.length > 4000, 'scope');
  assert.ok(refused > 0 && refused < golden.pairs.length, 'both legal and illegal bearers');
  assert.deepEqual(fails, [], `${fails.length} mismatches of ${checks}:\n${fails.slice(0, 30).join('\n')}`);
});

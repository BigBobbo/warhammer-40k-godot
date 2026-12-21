// Build-time export of the loadout domain (see ../build.ts):
//   loadout-index.json          UnitLoadoutResolver's static tables, built from
//                               40k/data/40kdc by the ported ingest (ingest.ts)
//   loadout-legacy-weapons.json RulesEngine.WEAPON_PROFILES / UNIT_WEAPONS. These
//                               are GDScript constants, so the Godot dump is the
//                               data: copied from the golden
//                               test/fixtures/godot-data-loadout.json.gz
//                               (export_data_goldens.gd --only=loadout).
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseGodotJsonText } from '../../state/godot-json.ts';
import { buildLoadoutIndex } from './ingest.ts';

/** _read_json_array: the parsed array, or null when missing / not an array. */
function readJsonArray(path: string): unknown[] | null {
  if (!existsSync(path)) return null;
  const v = parseGodotJsonText(readFileSync(path, 'utf8'));
  return Array.isArray(v) ? v : null;
}

export function readLoadoutSources(repoRoot: string) {
  const d = join(repoRoot, '40k/data/40kdc');
  return {
    compositions: readJsonArray(join(d, 'unitCompositions.json')),
    wargearOptions: readJsonArray(join(d, 'wargearOptions.json')),
    legacyCompositions: readJsonArray(join(d, 'legacy/unitCompositions_1.0.19.json')),
    legacyWargearOptions: readJsonArray(join(d, 'legacy/wargearOptions_1.0.19.json')),
    weapons: readJsonArray(join(d, 'weapons.json')),
    units: readJsonArray(join(d, 'units.json')),
  };
}

export function legacyTablesFromGolden(repoRoot: string): unknown {
  const p = join(repoRoot, 'web/packages/engine/test/fixtures/godot-data-loadout.json.gz');
  const g = JSON.parse(gunzipSync(readFileSync(p)).toString('utf8')) as { legacy_tables: unknown };
  return g.legacy_tables;
}

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  return {
    'loadout-index.json': buildLoadoutIndex(readLoadoutSources(repoRoot)),
    'loadout-legacy-weapons.json': legacyTablesFromGolden(repoRoot),
  };
}

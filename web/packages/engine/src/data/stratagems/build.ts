// Build-time export for src/data/generated/stratagems-*.json (node:fs; build only).
//
//   stratagems-faction.json  faction codes + every Stratagems.csv row parsed with the
//                            ported _parse_stratagem_row (Boarding Actions rows
//                            carry b: true; only the SM fallback reads them).
//   stratagems-core.json     Godot's code-built tables, copied from the oracle
//                            test/fixtures/godot-data-stratagems_core.json.gz
//                            (StratagemManager core registry, codex implemented
//                            registries, _CUSTOM_IMPLEMENTED_NAMES). The dump IS
//                            the data here: regenerate the oracle first.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parseCsvText } from '../csv.ts';
import { buildFactionCodes, parseStratagemRow } from './parse.ts';
import type { FactionStratagemData, CoreStratagemData, StratagemRowData } from './loader.ts';
import { stripEdges } from '../godot-string.ts';

export function buildFactionData(factionsCsv: string, stratagemsCsv: string): FactionStratagemData {
  const codes = buildFactionCodes(parseCsvText(factionsCsv));
  const rows: StratagemRowData[] = [];
  for (const row of parseCsvText(stratagemsCsv)) {
    const f = stripEdges(row.faction_id ?? '');
    const s = parseStratagemRow(row, f);
    const r: StratagemRowData = { f, d: stripEdges(row.detachment ?? ''), s: Object.keys(s).length ? s : null };
    if (String(row.type ?? '').includes('Boarding Actions')) r.b = true;
    rows.push(r);
  }
  return { name_to_code: codes.name_to_code, code_to_name: codes.code_to_name, rows };
}

export function buildCoreData(repoRoot: string): CoreStratagemData {
  const p = join(repoRoot, 'web/packages/engine/test/fixtures/godot-data-stratagems_core.json.gz');
  const g = JSON.parse(gunzipSync(readFileSync(p)).toString('utf8'));
  return { core: g.core, codex_registries: g.codex_registries, custom_implemented_names: g.custom_implemented_names };
}

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const read = (f: string): string => readFileSync(join(repoRoot, '40k/data', f), 'utf8');
  return {
    'stratagems-faction.json': buildFactionData(read('Factions.csv'), read('Stratagems.csv')),
    'stratagems-core.json': buildCoreData(repoRoot),
  };
}

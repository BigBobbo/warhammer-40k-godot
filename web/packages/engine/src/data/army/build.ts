// Build-time export for the army domain (see ../build.ts):
//   army-40kdc.json      the enhancement / detachment records the army loader
//                        reads, reduced to the fields it uses (./data.ts)
//   army-allowlist.json  data/army_allowlist.json "shown" (ArmyListManager._load_army_allowlist)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseGodotJsonText } from '../../state/godot-json.ts';
import { reduceTables } from './data.ts';
import { gdStr, isArr, isDict } from './godot.ts';

/** ArmyListManager._load_army_allowlist (ArmyListManager.gd:424): str() of every "shown" id. */
export function parseAllowlist(text: string): string[] {
  const parsed = parseGodotJsonText(text);
  if (isDict(parsed) && isArr(parsed.shown)) return parsed.shown.map((x: unknown) => gdStr(x));
  return [];
}

/** EnhancementRules11e._load_json (EnhancementRules11e.gd:38): an Array, or an Array under enhancements/detachments/data. */
function loadArray(text: string): unknown[] {
  const parsed = parseGodotJsonText(text);
  if (isArr(parsed)) return parsed;
  if (isDict(parsed)) for (const k of ['enhancements', 'detachments', 'data']) if (isArr(parsed[k])) return parsed[k];
  return [];
}

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const dc = join(repoRoot, '40k/data/40kdc');
  return {
    'army-40kdc.json': reduceTables(loadArray(readFileSync(join(dc, 'enhancements.json'), 'utf8')), loadArray(readFileSync(join(dc, 'detachments.json'), 'utf8'))),
    'army-allowlist.json': parseAllowlist(readFileSync(join(repoRoot, '40k/data/army_allowlist.json'), 'utf8')),
  };
}

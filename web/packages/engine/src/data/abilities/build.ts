// The ability table and effect vocabulary are GDScript constants: the generated
// file is cut from Godot's dump (test/fixtures/godot-data-abilities.json.gz,
// written by 40k/tools/parity/datagoldens/abilities.gd). Regenerate that first.
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { join } from 'node:path';
import { parseGodotJsonText } from '../../state/godot-json.ts';
import type { AbilityTablesData } from './tables.ts';

export const GOLDEN = 'web/packages/engine/test/fixtures/godot-data-abilities.json.gz';

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const g = parseGodotJsonText(gunzipSync(readFileSync(join(repoRoot, GOLDEN))).toString('utf8')) as any;
  const data: AbilityTablesData = {
    ABILITY_EFFECTS: g.unit_ability_manager.constants.ABILITY_EFFECTS,
    EFFECT_PRIMITIVES: g.effect_primitives.constants,
  };
  return { 'abilities-tables.json': data };
}

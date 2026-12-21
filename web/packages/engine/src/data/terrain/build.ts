// Build-time export of 40k/terrain_layouts (index_11e.json + every layout file)
// as Godot's JSON.parse returns them.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseGodotJsonText } from '../../state/godot-json.ts';

export function buildGenerated(repoRoot: string): Record<string, unknown> {
  const dir = join(repoRoot, '40k/terrain_layouts');
  const layouts: { [id: string]: unknown } = {};
  let index: unknown = null;
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    const parsed = parseGodotJsonText(readFileSync(join(dir, f), 'utf8'));
    if (f === 'index_11e.json') index = parsed;
    else if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) layouts[f.slice(0, -5)] = parsed;
  }
  return { 'terrain-layouts.json': { index, layouts } };
}

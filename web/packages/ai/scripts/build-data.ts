// Builds src/data/generated/ai-data.json from the shipped Godot AI data:
//   40k/data/ai_config.json, 40k/data/ai_profiles/*.json, 40k/data/ai_plans/*.json
// (the res:// files Godot reads; user:// overrides are runtime input, not shipped),
// plus what PlanValidator / PlanManager read from disk besides the plans:
//   planEnv.zones      res://deployment_zones/<id>.json (PlanValidator.zone_json)
//   planEnv.layoutIds  res://terrain_layouts/<id>.json names (PlanValidator.layout_exists)
//   planEnv.armies     res://armies/<keys.army_file>.json of every shipped plan
//                      (PlanManager._army_json: faction for matching, units for the badge)
// The JSON values are copied verbatim (parsed and re-serialised, key order kept).
//
//   node scripts/build-data.ts          write
//   node scripts/build-data.ts --check  exit 1 if stale
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const GODOT = join(PKG, '..', '..', '..', '40k');
const DATA = join(GODOT, 'data');
export const OUT = join(PKG, 'src', 'data', 'generated', 'ai-data.json');

function readDir(dir: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // PlanManager._list_dir_json sorts paths; keep that order (code-point sort of file names).
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    out[f] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  }
  return out;
}

function planEnv(plans: Record<string, unknown>): unknown {
  const zones: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(readDir(join(GODOT, 'deployment_zones')))) zones[f.replace(/\.json$/, '')] = v;
  const layoutIds = readdirSync(join(GODOT, 'terrain_layouts')).filter((n) => n.endsWith('.json')).map((n) => n.replace(/\.json$/, '')).sort();
  const armies: Record<string, unknown> = {};
  for (const plan of Object.values(plans)) {
    const file = String(((plan as { keys?: { army_file?: unknown } }).keys ?? {}).army_file ?? '');
    if (file === '' || file in armies) continue;
    try {
      const j = JSON.parse(readFileSync(join(GODOT, 'armies', `${file}.json`), 'utf8')) as { faction?: unknown; units?: unknown };
      armies[file] = { faction: j.faction ?? {}, units: j.units ?? {} };
    } catch {
      armies[file] = {};
    }
  }
  return { zones, layoutIds, armies: Object.fromEntries(Object.entries(armies).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) };
}

export function build(): string {
  const plans = readDir(join(DATA, 'ai_plans'));
  const data = {
    source: '40k/data (ai_config.json, ai_profiles/, ai_plans/), 40k/deployment_zones, 40k/terrain_layouts (names), 40k/armies (plan armies)',
    config: JSON.parse(readFileSync(join(DATA, 'ai_config.json'), 'utf8')),
    profiles: readDir(join(DATA, 'ai_profiles')),
    plans,
    planEnv: planEnv(plans),
  };
  return JSON.stringify(data, null, 1) + '\n';
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = build();
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = readFileSync(OUT, 'utf8'); } catch { /* missing */ }
    if (cur !== text) { console.error(`${relative(PKG, OUT)} is stale: run npm run gen:data -w @w40k/ai`); process.exit(1); }
    console.log(`${relative(PKG, OUT)} is up to date`);
  } else {
    writeFileSync(OUT, text);
    console.log(`wrote ${relative(PKG, OUT)}`);
  }
}

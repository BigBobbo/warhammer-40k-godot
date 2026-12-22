// Builds src/data/generated/ai-data.json from the shipped Godot AI data:
//   40k/data/ai_config.json, 40k/data/ai_profiles/*.json, 40k/data/ai_plans/*.json
// (the res:// files Godot reads; user:// overrides are runtime input, not shipped).
// The JSON values are copied verbatim (parsed and re-serialised, key order kept).
//
//   node scripts/build-data.ts          write
//   node scripts/build-data.ts --check  exit 1 if stale
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PKG = join(HERE, '..');
const DATA = join(PKG, '..', '..', '..', '40k', 'data');
export const OUT = join(PKG, 'src', 'data', 'generated', 'ai-data.json');

function readDir(dir: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // PlanManager._list_dir_json sorts paths; keep that order (code-point sort of file names).
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json')).sort()) {
    out[f] = JSON.parse(readFileSync(join(dir, f), 'utf8'));
  }
  return out;
}

export function build(): string {
  const data = {
    source: '40k/data (ai_config.json, ai_profiles/, ai_plans/)',
    config: JSON.parse(readFileSync(join(DATA, 'ai_config.json'), 'utf8')),
    profiles: readDir(join(DATA, 'ai_profiles')),
    plans: readDir(join(DATA, 'ai_plans')),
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

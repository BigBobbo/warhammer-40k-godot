// Unit pool for export_enhancement_bearer_goldens.gd (session AI2): every datasheet the Army
// Builder offers for Orks and Adeptus Custodes (superseded pre-codex datasheets skipped), added with
// its default size and loadout to a builder roster and exported in the game's army format
// (store.toGameJson -> gameformat.rosterToGame), the way a player's list reaches the game.
//
// Usage (repo root, after `cd web && npm ci`):
//   node 40k/tools/parity/gen_enhancement_bearer_pool.mjs 40k/tools/parity/data/enhancement-bearer-pool.json
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const S = await import(pathToFileURL(join(ROOT, 'web', 'packages', 'builder-core', 'src', 'store.js')).href);

const out = {};
for (const fid of ['orks', 'adeptus-custodes']) {
  S.resetRoster();
  S.setFaction(fid);
  const raws = (S.dc.RAW_DATA.units ?? []).filter((u) => u.faction_id === fid && !u.superseded_by_codex).sort((a, b) => a.name.localeCompare(b.name));
  for (const r of raws) S.addUnit(r.id);
  const army = S.toGameJson().army;
  army.faction.created_date = '2026-12-23';
  out[fid] = army;
}
const dest = process.argv[2];
if (!dest) throw new Error('usage: gen_enhancement_bearer_pool.mjs OUT.json');
writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.error(`wrote ${dest}: ${Object.entries(out).map(([k, a]) => `${k} ${Object.keys(a.units).length} units`).join(', ')}`);

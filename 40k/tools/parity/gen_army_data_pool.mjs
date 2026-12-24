// Army-data parity pool for export_army_data_goldens.gd (session AI2): every datasheet the Army
// Builder offers for Orks and Adeptus Custodes (superseded pre-codex datasheets skipped), in every
// loadout variant the builder can produce, exported in the game's army format
// (store.toGameJson -> gameformat.rosterToGame), as a player's list reaches the game.
//
// Variants per datasheet (deduplicated by model count + weapon counts):
//   - the default loadout at each size the points tiers name (min, each tier's first and last size);
//   - at the smallest and at the largest size: each loadout row (weapon / wargear id) raised to its
//     maximum, then each one lowered to its minimum, through store.setWeaponCount (the builder's own
//     swap balancing).
// One army per faction (all variants together, unit ids from the builder).
//
// Usage (repo root, after `cd web && npm ci`):
//   node 40k/tools/parity/gen_army_data_pool.mjs /tmp/army-data-pool.json
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { writeFileSync } from 'node:fs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const S = await import(pathToFileURL(join(ROOT, 'web', 'packages', 'builder-core', 'src', 'store.js')).href);

const key = (ru) => `${ru.ref.id}|${ru.model_count}|${[...S.countsOf(ru)].filter(([, n]) => n > 0).sort(([a], [b]) => a.localeCompare(b)).map(([id, n]) => `${id}=${n}`).join(',')}`;

function sizesOf(raw) {
  const all = S.sizeChoices(raw);
  const out = new Set([all[0], all[all.length - 1]]);
  for (const t of raw.points ?? []) {
    out.add(t.models);
    out.add(t.models_max ?? t.models);
  }
  return [...out].filter((n) => all.includes(n)).sort((a, b) => a - b);
}

const out = {};
const summary = [];
for (const fid of ['orks', 'adeptus-custodes']) {
  S.resetRoster();
  S.setFaction(fid);
  const raws = (S.dc.RAW_DATA.units ?? []).filter((u) => u.faction_id === fid && !u.superseded_by_codex).sort((a, b) => a.name.localeCompare(b.name));
  const seen = new Set();
  const keep = () => {
    const i = S.state.roster.units.length - 1;
    const k = key(S.state.roster.units[i]);
    if (seen.has(k)) S.removeUnit(i);
    else seen.add(k);
  };
  for (const r of raws) {
    const sizes = sizesOf(r);
    for (const n of sizes) {
      S.addUnit(r.id);
      S.setModelCount(S.state.roster.units.length - 1, n);
      keep();
    }
    for (const n of new Set([sizes[0], sizes[sizes.length - 1]])) {
      S.addUnit(r.id);
      S.setModelCount(S.state.roster.units.length - 1, n);
      const rows = S.loadoutRows(S.state.roster.units[S.state.roster.units.length - 1]);
      S.removeUnit(S.state.roster.units.length - 1);
      for (const row of rows) {
        for (const want of [row.max, row.min]) {
          if (want === row.count) continue;
          S.addUnit(r.id);
          const i = S.state.roster.units.length - 1;
          S.setModelCount(i, n);
          S.setWeaponCount(i, row.id, want);
          keep();
        }
      }
    }
  }
  const army = S.toGameJson().army;
  army.faction.created_date = '2026-12-23';
  out[fid] = army;
  summary.push(`${fid} ${raws.length} datasheets, ${Object.keys(army.units).length} units`);
}
const dest = process.argv[2];
if (!dest) throw new Error('usage: gen_army_data_pool.mjs OUT.json');
writeFileSync(dest, JSON.stringify(out, null, 1) + '\n');
console.error(`wrote ${dest}: ${summary.join('; ')}`);

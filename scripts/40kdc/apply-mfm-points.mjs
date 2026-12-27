#!/usr/bin/env node
// The official points (Games Workshop's Munitorum Field Manual) on the game's own data.
//
// 40k/data/40kdc/{units,enhancements,detachments}.json get their points from the Wahapedia
// codex export (wahapedia-import.mjs), which is older than GW's newest points update. This
// script puts the MFM's numbers over them, for the factions named: every datasheet's price
// steps, its priced wargear, each detachment's Detachment Points and its enhancements' points.
// Nothing else on a record is touched. Names are matched within the faction; a name GW prices
// that the data lacks stops the run, so a renamed datasheet cannot be missed.
//
// Input: web/apps/calc/src/data/mfm-points-data.mjs, GW's pages as parsed by
// gen_calc_mfm_points.mjs (run that first to pick up a new update).
//
// Usage (repo root or scripts/40kdc):
//   node scripts/40kdc/apply-mfm-points.mjs [--check] [--faction orks --faction adeptus-custodes]
// Then re-run the generators that read the data:
//   gen_codex_builder_patch.mjs, gen_{custodes,orks}_builder_patch.py  the web overlays
//     (npm run mfm-points: fetch GW's pages, apply, regenerate these)
//   generate-armies.mjs <file>                    the bundled rosters (review the diff: it also
//                                                 re-derives stats, not only points)
//   web/packages/ai/scripts/build-data.ts         the plans' copy of those rosters
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { looseName } from './lib.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = join(root, '40k', 'data', '40kdc');
export const DEFAULT_FACTIONS = ['adeptus-custodes', 'orks'];

/** "Augury Uplink (one per army) (Upgrade)" / "GRAV‑TANK" -> the key names are matched on (as the calc's mfmKey). */
const key = (s) => looseName(String(s ?? '').replace(/[‐-―]/g, '-').replace(/\s*\([^)]*\)/g, ' '));

/** GW's price steps -> the data's tiers. One price for every copy carries no copy range, as the importer writes it. */
export function tiersOf(steps) {
  const flat = steps.length === 1 && steps[0][0] === 1 && steps[0][1] == null;
  return steps.flatMap(([lo, hi, sizes]) => sizes.map(([models, cost]) =>
    (flat ? { models, cost } : { models, cost, unit_count_min: lo, unit_count_max: hi })));
}

/** Put the MFM's points on { units, enhancements, detachments } in place. Returns the changes and the names not found. */
export function applyMfm(data, mfm, factions = DEFAULT_FACTIONS) {
  const changes = [], missing = [];
  const fmt = (ts) => (ts ?? []).map(t => `${t.models}x${t.unit_count_min ? ` #${t.unit_count_min}${t.unit_count_max == null ? '+' : `-${t.unit_count_max}`}` : ''}=${t.cost}`).join(', ');
  for (const fid of factions) {
    const page = Object.values(mfm.factions).find(f => f.ids.includes(fid));
    if (!page) throw new Error(`no MFM page prices ${fid}`);
    for (const [name, steps, wargear] of page.u) {
      const u = data.units.find(x => x.faction_id === fid && key(x.name) === key(name));
      if (!u) { missing.push(`${fid}: ${name}`); continue; }
      const tiers = tiersOf(steps);
      if (JSON.stringify(u.points) !== JSON.stringify(tiers)) {
        changes.push(`${fid}::${u.id}: ${fmt(u.points)} -> ${fmt(tiers)}`);
        u.points = tiers;
      }
      for (const [item, cost] of wargear ?? []) {
        const w = (u.wargear_points ?? []).find(x => key(x.name) === key(item));
        if (!w) { missing.push(`${fid}: ${name} / ${item}`); continue; }
        if (w.cost !== cost) { changes.push(`${fid}::${u.id} per ${w.name}: ${w.cost} -> ${cost}`); w.cost = cost; }
      }
    }
    for (const [name, dp, enhs] of page.d) {
      const d = data.detachments.find(x => x.faction_id === fid && key(x.name) === key(name));
      if (!d) { missing.push(`${fid}: ${name}`); continue; }
      if (dp > 0 && d.detachment_points !== dp) { changes.push(`${fid}::${d.id}: ${d.detachment_points} DP -> ${dp} DP`); d.detachment_points = dp; }
      for (const [en, cost] of enhs) {
        const e = data.enhancements.find(x => (d.enhancement_ids ?? []).includes(x.id) && key(x.name) === key(en));
        if (!e) { missing.push(`${fid}: ${name} / ${en}`); continue; }
        if (e.cost !== cost) { changes.push(`${fid}::${e.id}: ${e.cost} -> ${cost}`); e.cost = cost; }
      }
    }
  }
  return { changes, missing };
}

async function main() {
  const args = process.argv.slice(2);
  const factions = args.flatMap((a, i) => (a === '--faction' ? [args[i + 1]] : []));
  const { MFM } = await import('../../web/apps/calc/src/data/mfm-points-data.mjs');
  const names = ['units', 'enhancements', 'detachments'];
  const data = Object.fromEntries(names.map(n => [n, JSON.parse(readFileSync(join(DATA, `${n}.json`), 'utf8'))]));
  const { changes, missing } = applyMfm(data, MFM, factions.length ? factions : undefined);
  for (const c of changes) console.log(c);
  if (missing.length) { console.error(`priced by GW, not in the data:\n  ${missing.join('\n  ')}`); process.exit(1); }
  if (args.includes('--check')) {
    console.log(changes.length ? `STALE: ${changes.length} prices differ from MFM ${MFM.version}` : `up to date with MFM ${MFM.version} (${MFM.date})`);
    process.exit(changes.length ? 1 : 0);
  }
  for (const n of names) writeFileSync(join(DATA, `${n}.json`), `${JSON.stringify(data[n], null, 1)}\n`);
  console.log(`MFM ${MFM.version} (${MFM.date}): ${changes.length} prices changed`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

// Build an event pack for the combat calculator's List library (web/apps/calc/src/packview.mjs) from an event's
// published lists.
//
//   cd server && node tools/gen-event-pack.mjs <raw.json> <id> "<Event name>" [YYYY-MM-DD] [source]
//
// <raw.json>: an array of { player, text, placing?, listUrl?, ... } (one per list, as scraped from the event's page). Each list is read
// with the app's own importer, so the pack carries the faction, detachments, Force Disposition and points the app
// will show; a list the importer cannot read is kept (it still loads as pasted) and reported here.
// Writes web/apps/calc/public/events/<id>.json (served as /calc/events/<id>.json): { id, name, date, source, generated, lists: [{ player, faction, detachments,
// disposition, points, units, placing?, url?, text }] }, sorted by player.
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const [rawPath, id, name, date = null, source = null] = process.argv.slice(2);
if (!rawPath || !id || !name) {
  console.error('usage: node tools/gen-event-pack.mjs <raw.json> <id> "<Event name>" [YYYY-MM-DD] [source]');
  process.exit(1);
}
// The calc's modules import the shared packages by name (@w40k/*), which resolve through web/node_modules.
if (!existsSync(join(here, '..', '..', 'web', 'node_modules', '@w40k', 'builder-core'))) {
  console.error('gen-event-pack: web/node_modules/@w40k is missing: run `cd web && npm ci` first (the Combat Calc lives in web/apps/calc since Phase 0 S7)');
  process.exit(1);
}
const A = await import(new URL('../../web/apps/calc/src/adapter.mjs', import.meta.url).href);
const { dispositionName } = await import(new URL('../../web/packages/geometry/src/board.mjs', import.meta.url).href);

const raw = JSON.parse(readFileSync(rawPath, 'utf8'));
const items = Array.isArray(raw) ? raw : (raw.lists ?? []);
const lists = [], problems = [];
for (const r of items) {
  const text = String(r.text ?? r.list ?? '').trim();
  const player = String(r.player ?? r.name ?? '').trim() || 'Unknown player';
  if (!text) { problems.push(`${player}: no list text`); continue; }
  const row = { player, faction: null, detachments: [], disposition: null, points: null, units: 0,
    ...(r.placing != null && r.placing !== '' ? { placing: Number(r.placing) || r.placing } : {}), ...(r.listUrl ? { url: r.listUrl } : {}), text };
  try {
    const a = A.importArmy(text);
    row.faction = a.faction;
    row.detachments = (a.roster.detachments ?? []).map(d => d.ref?.raw_name ?? d.ref?.id).filter(Boolean);
    row.disposition = a.roster.force_disposition ? dispositionName(a.roster.force_disposition) : null;
    row.points = (a.roster.units ?? []).reduce((s, u) => s + (Number(u.points) || 0), 0) || null;
    row.units = a.units.length;
    const unknown = a.warnings.filter(w => /not recognised/.test(w));
    if (unknown.length) problems.push(`${player}: ${unknown.join('; ')}`);
    if (!row.detachments.length) problems.push(`${player}: no detachment read`);
  } catch (e) {
    problems.push(`${player}: could not be read (${e.message})`);
  }
  lists.push(row);
}
lists.sort((a, b) => a.player.localeCompare(b.player, 'en', { sensitivity: 'base' }));
const out = { id, name, date, source, generated: new Date().toISOString().slice(0, 10), lists };
const file = join(here, '..', '..', 'web', 'apps', 'calc', 'public', 'events', `${id}.json`);
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, JSON.stringify(out) + '\n');
console.log(`[event-pack] ${name}: ${lists.length} lists → ${file}`);
const byFaction = {};
for (const l of lists) byFaction[l.faction ?? '?'] = (byFaction[l.faction ?? '?'] ?? 0) + 1;
console.log(`[event-pack] factions: ${Object.entries(byFaction).sort((a, b) => b[1] - a[1]).map(([f, n]) => `${f} ${n}`).join(', ')}`);
if (problems.length) console.log(`[event-pack] ${problems.length} notes:\n  ${problems.join('\n  ')}`);

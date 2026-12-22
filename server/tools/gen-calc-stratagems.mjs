// Bundle 11e stratagems for the combat calculator: HTML stripped, split into
// WHEN / TARGET / EFFECT / RESTRICTIONS.
//
// Sources:
//  1. a trimmed snapshot of Wahapedia's own 11e CSV export,
//     tools/data/wahapedia-11e-stratagems.psv (https://wahapedia.ru/wh40k11ed/Stratagems.csv,
//     flavour text dropped): the rules as printed now - its text, CP, turn and phase are used
//     wherever it has the stratagem (rules audit, December 2026: the game's import was an older
//     printing for 350 of 1,462 stratagems);
//  2. the game's Wahapedia import, 40k/data/Stratagems.csv: the ids (saved choices refer to
//     them), the faction a chapter detachment is filed under, and the stratagems of detachments
//     the export no longer has.
// Matched on stratagem name + detachment name (Wahapedia files the chapter detachments under SM,
// the game under the chapter). Entries without text are kept (name, CP, phase) so they are listed.
//
// Run: cd server && npm run gen:calc-stratagems
//      ... -- --snapshot <csvdir>     refresh the snapshot from a full export first
import { readFileSync, writeFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const SRC = join(here, '..', '..', '40k', 'data', 'Stratagems.csv');
const SNAPSHOT = join(here, 'data', 'wahapedia-11e-stratagems.psv');
const OUT = join(here, '..', '..', 'web', 'apps', 'calc', 'src', 'data', 'stratagems-11e.mjs');

// A record is one line with "|" between the fields - but a long text can hold line breaks (Wahapedia's export), and
// a file can leave its last columns out (the game's import): a line starts a new record when it has the fields up to
// the description and begins with a faction id; any other line goes on with the record before it.
function readPsv(path) {
  const lines = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const cols = lines.shift().split('|').filter(Boolean);
  const di = cols.indexOf('description');
  const starts = (l) => (l.match(/\|/g) ?? []).length >= di && /^[A-Za-z]{0,4}\|/.test(l);
  const recs = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    if (starts(l) || !recs.length) recs.push(l); else recs[recs.length - 1] += `<br>${l}`;
  }
  return recs.map(rec => {
    const f = rec.replace(/\|$/, '').split('|');
    // what is beyond the description belongs to it, unless the file has columns after it
    const tail = cols.length - 1 - di;
    const desc = tail ? f[di] ?? '' : f.slice(di).join('|');
    return Object.fromEntries(cols.map((h, i) => [h, i === di ? desc : f[i] ?? '']));
  });
}
const snapDir = process.argv.includes('--snapshot') ? process.argv[process.argv.indexOf('--snapshot') + 1] : null;
if (snapDir) {
  const rows = readPsv(join(snapDir, 'Stratagems.csv'));
  const cols = ['faction_id', 'name', 'id', 'type', 'cp_cost', 'turn', 'phase', 'detachment', 'detachment_id', 'description'];
  writeFileSync(SNAPSHOT, [cols.join('|'), ...rows.map(r => cols.map(c => String(r[c] ?? '').replace(/\|/g, '/')).join('|'))].join('\n') + '\n');
  console.log(`snapshot: ${rows.length} stratagems -> ${SNAPSHOT}`);
}
// letters and digits only: apostrophe / dash / comma variants differ between the two sources
const loose = (x) => String(x ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
const keyOf = (name, det) => `${loose(name)}|${loose(det)}`;
function editDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
// same detachment and a name within 2 edits (typos like "FEROICITY") = the same stratagem
function nearKey(k, keys) {
  const [n, det] = k.split('|');
  for (const other of keys) {
    const [n2, det2] = other.split('|');
    if (det2 === det && Math.abs(n2.length - n.length) <= 2 && editDistance(n, n2) <= 2) return other;
  }
  return null;
}

function clean(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    // a list keeps its bullets, one to a line (the rules are read a bullet at a time)
    .replace(/<li[^>]*>/gi, '\n• ').replace(/<\/(li|ul|ol)>/gi, '\n')
    .replace(/<\/?(b|i|span|div|p|a)[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|&#8217;/g, '’').replace(/&quot;/g, '"')
    .replace(/[ \t\u00a0]+/g, ' ').replace(/ *\n */g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function section(text, label, next) {
  // (with no later section to stop at, the text runs to the end: an empty alternative would stop it at once - that
  // is how every RESTRICTIONS line was lost before December 2026)
  const re = new RegExp(`${label}:\\s*([\\s\\S]*?)(?=${[...next.map(n => `${n}:`), '$'].join('|')})`, 'i');
  const m = text.match(re);
  return m ? m[1].trim() : '';
}

function entry(r, desc, source) {
  const missing = !desc || /not available/i.test(desc) || !/EFFECT:/i.test(desc);
  return {
    faction: r.faction_id,
    id: r.id,
    name: r.name,
    cp: Number(r.cp_cost) || 0,
    turn: String(r.turn ?? '').replace(/[‘’]/g, "'"),
    phase: r.phase,
    detachment: r.detachment,
    detachmentId: r.detachment_id,
    when: missing ? '' : section(desc, 'WHEN', ['TARGET', 'EFFECT', 'RESTRICTIONS']),
    target: missing ? '' : section(desc, 'TARGET', ['EFFECT', 'RESTRICTIONS']),
    effect: missing ? '' : section(desc, 'EFFECT', ['RESTRICTIONS']),
    restrictions: missing ? '' : section(desc, 'RESTRICTIONS', []),
    missing,
    source,
  };
}

// detachment stratagems, plus the 11e core set (type "Core Stratagem", no detachment —
// Explosives, Crushing Impact, Epic Challenge, Command Re-roll ...) filed under "Core".
// The older "Core – ..." / Boarding Actions / Challenger rows are left out.
const wahapedia = readPsv(SNAPSHOT)
  .map(r => (!r.detachment && /^Core Stratagem/.test(r.type) ? { ...r, detachment: 'Core', detachment_id: 'core', faction_id: 'CORE' } : r))
  .filter(r => r.detachment && r.name);
const byKey = new Map();
for (const r of wahapedia) {
  const desc = clean(r.description);
  if (/EFFECT:/i.test(desc) && !/not available/i.test(desc)) byKey.set(keyOf(r.name, r.detachment), { r, desc });
}

const out = [];
const seen = new Set();
let filled = 0, updated = 0;
const consumed = new Set();
for (const r of readPsv(SRC)) {
  const k = keyOf(r.name, r.detachment);
  if (seen.has(k)) continue; // the game import repeats a few rows verbatim
  seen.add(k);
  let desc = clean(r.description);
  let source = 'game';
  const wk = byKey.has(k) ? k : nearKey(k, byKey.keys());
  if (wk) consumed.add(wk);
  let row = r;
  if (wk) {
    // the export has it: its printing is the one to use (text, CP, turn, phase); the game's id and filing are kept
    const w = byKey.get(wk);
    if (/not available/i.test(desc)) filled++;
    else if (desc !== w.desc || String(r.cp_cost) !== String(w.r.cp_cost) || r.turn !== w.r.turn || r.phase !== w.r.phase) updated++;
    desc = w.desc; source = 'wahapedia-export';
    row = { ...r, cp_cost: w.r.cp_cost, turn: w.r.turn || r.turn, phase: w.r.phase || r.phase };
  }
  out.push(entry(row, desc, source));
}
let added = 0;
for (const [k, { r, desc }] of byKey) {
  if (seen.has(k) || consumed.has(k)) continue;
  out.push(entry(r, desc, 'wahapedia-export'));
  added++;
}

writeFileSync(OUT, `// GENERATED by server/tools/gen-calc-stratagems.mjs from tools/data/wahapedia-11e-stratagems.psv
// (Wahapedia's 11e export) and 40k/data/Stratagems.csv (the game's import). Do not edit by hand.
export const STRATAGEMS = ${JSON.stringify(out)};
`);
console.log(`wrote ${out.length} stratagems (${out.filter(s => !s.missing).length} with text; from the Wahapedia export: ${filled} filled, ${updated} brought up to date, ${added} added; ${out.filter(s => s.source === 'game').length} only in the game's import) -> ${OUT}`);

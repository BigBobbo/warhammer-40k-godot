#!/usr/bin/env node
// Combat Calc: the official points from Games Workshop's Munitorum Field Manual
// (https://40k-rules.warhammer-community.com/en/<faction>), for the calculator only.
//
// The rules data's points come from 40kdc / Wahapedia snapshots that are older
// than the newest points update (MFM v1.7, 9 December 2026). This script reads
// GW's own points pages and writes what they print, per faction:
//   - each datasheet's price steps (models -> pts, for the 1st..Nth copy)
//   - priced wargear ("per Praesidium Shield 35 pts")
//   - each detachment's Detachment Points and its enhancements' points
// Output: web/apps/calc/src/data/mfm-points-data.mjs (before Phase 0 S7 server/public/calc/), applied by calc/adapter.mjs
// applyMfmPoints() when the calculator loads (matched by name). The Army Builder
// and the game never load it: their own data takes the same numbers from
// apply-mfm-points.mjs (Orks and Adeptus Custodes).
//
// Usage:
//   node scripts/40kdc/gen_calc_mfm_points.mjs                # fetch the live pages
//   node scripts/40kdc/gen_calc_mfm_points.mjs <dir>          # read <dir>/p_<slug>.html (saved pages) instead
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..', '..');
const OUT = join(root, 'web/apps/calc/src/data/mfm-points-data.mjs');
const BASE_URL = 'https://40k-rules.warhammer-community.com/en/';
const fromDir = process.argv[2] ? resolve(process.argv[2]) : null;

// GW page slug -> the rules data's faction ids whose datasheets the page prices. A Space Marine chapter with a page
// of its own (Black Templars, Blood Angels, ...) prices its own datasheets there; the Space Marines page prices the
// Adeptus Astartes datasheets and those of the chapters without a page. A chapter page also lists the Space Marine
// datasheets it can take: "fb" (fallback) lets a name the chapter's own data lacks match an Adeptus Astartes
// datasheet that no page priced by its own faction.
const SM_PAGE = ['adeptus-astartes', 'crimson-fists', 'imperial-fists', 'iron-hands', 'raven-guard', 'salamanders', 'ultramarines', 'white-scars'];
const SM_FB = ['adeptus-astartes'];
export const FALLBACK = { 'black-templars': SM_FB, 'blood-angels': SM_FB, 'dark-angels': SM_FB, deathwatch: SM_FB, 'space-wolves': SM_FB };
export const PAGES = {
  'adepta-sororitas': ['adepta-sororitas'],
  'adeptus-custodes': ['adeptus-custodes'],
  'adeptus-mechanicus': ['adeptus-mechanicus'],
  aeldari: ['aeldari'],
  'astra-militarum': ['astra-militarum'],
  'black-templars': ['black-templars'],
  'blood-angels': ['blood-angels'],
  'chaos-daemons': ['chaos-daemons'],
  'chaos-knights': ['chaos-knights'],
  'chaos-space-marines': ['chaos-space-marines'],
  'dark-angels': ['dark-angels'],
  'death-guard': ['death-guard'],
  deathwatch: ['deathwatch'],
  drukhari: ['drukhari'],
  'emperors-children': ['emperors-children'],
  'genestealer-cults': ['genestealer-cults'],
  'grey-knights': ['grey-knights'],
  'imperial-agents': ['agents-of-the-imperium'],
  'imperial-knights': ['imperial-knights'],
  'leagues-of-votann': ['leagues-of-votann'],
  necrons: ['necrons'],
  orks: ['orks'],
  'space-marines': SM_PAGE,
  'space-wolves': ['space-wolves'],
  'tau-empire': ['tau-empire'],
  'thousand-sons': ['thousand-sons'],
  tyranids: ['tyranids'],
  'world-eaters': ['world-eaters'],
};

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'" };
const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
  if (ENTITIES[e]) return ENTITIES[e];
  if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16));
  if (/^#/.test(e)) return String.fromCodePoint(Number(e.slice(1)));
  return m;
});
const VOID = new Set(['br', 'img', 'meta', 'link', 'input', 'hr', 'path', 'source', 'col', 'wbr', 'area', 'base', 'circle', 'line', 'rect', 'polyline', 'polygon']);

/** The page's rendered text, one entry per text node: { cls (class of its element), tag, text }. Scripts and styles skipped. */
export function tokens(html) {
  const out = [], stack = [];
  const re = /<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1>|<\/([a-zA-Z0-9]+)\s*>|<([a-zA-Z0-9]+)((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>|([^<]+)/g;
  let m;
  while ((m = re.exec(html))) {
    if (m[2]) { const t = m[2].toLowerCase(); for (let i = stack.length - 1; i >= 0; i--) if (stack[i].tag === t) { stack.length = i; break; } }
    else if (m[3]) {
      const tag = m[3].toLowerCase();
      if (VOID.has(tag) || m[5] === '/') continue;
      const cls = /\bclass="([^"]*)"/.exec(m[4] ?? '')?.[1] ?? '';
      stack.push({ tag, cls });
    } else if (m[6]) {
      const text = decode(m[6]).replace(/\s+/g, ' ').trim();
      if (text) { const top = stack[stack.length - 1] ?? { tag: '', cls: '' }; out.push({ tag: top.tag, cls: top.cls, text }); }
    }
  }
  return out;
}

const ptsOf = (s) => { const m = /(\d+)\s*pts$/i.exec(s); return m ? Number(m[1]) : null; };
const isPts = (t) => ptsOf(t.text) != null;
/** "YOUR 1ST TO 2ND UNITS COST" -> [1, 2]; "YOUR 3RD + UNIT COSTS" -> [3, null]; "YOUR UNIT COSTS" -> [1, null]. */
export function copiesOf(text) {
  const m = /^YOUR (?:(\d+)(?:ST|ND|RD|TH)(?: TO (\d+)(?:ST|ND|RD|TH))?( \+)? )?UNITS? COSTS?$/i.exec(text.trim());
  if (!m) return null;
  if (!m[1]) return [1, null];
  const lo = Number(m[1]);
  return [lo, m[2] ? Number(m[2]) : m[3] ? null : lo];
}
const isUnitHead = (t) => (t.tag === 'div' && /\btext-xl\b/.test(t.cls) && /\bfont-bold\b/.test(t.cls) && /bg-slate-500/.test(t.cls)) || (t.tag === 'span' && /\bkeep-all\b/.test(t.cls) && /\btext-xl\b/.test(t.cls));
const isDetHead = (t) => t.tag === 'span' && /\bbreak-all\b/.test(t.cls) && /\btext-xl\b/.test(t.cls);
const isTierHead = (t) => t.tag === 'div' && /bg-slate-200/.test(t.cls) && copiesOf(t.text) != null;

/** One faction page -> { name, version, detachments: [{ name, dp, enhancements: [[name, pts]] }], units: [{ name, tiers: [[min, max, [[models, pts]]]], wargear: [[name, pts]] }] } */
export function parsePage(html) {
  const T = tokens(html);
  const page = { name: null, version: null, detachments: [], units: [] };
  page.name = T.find(t => t.tag === 'h1' && !/FACTION POINTS/.test(t.text))?.text ?? null;
  page.version = T.find(t => t.tag === 'h2' && /^v\d/.test(t.text))?.text ?? null;
  let mode = null, det = null, unit = null, tier = null, inWargear = false;
  for (let i = 0; i < T.length; i++) {
    const t = T[i];
    if (t.tag === 'h3' && /^DETACHMENTS$/.test(t.text)) { mode = 'det'; continue; }
    if (t.tag === 'h3' && /^UNITS$/.test(t.text)) { mode = 'unit'; det = null; continue; }
    if (!mode) continue;
    if (mode === 'det') {
      if (isDetHead(t)) { det = { name: t.text, dp: null, enhancements: [] }; page.detachments.push(det); continue; }
      if (!det) continue;
      if (det.dp == null && /^\d+\s*DP$/i.test(t.text)) { det.dp = parseInt(t.text, 10); continue; }
      // an enhancement: its name, then its points
      if (!isPts(t) && T[i + 1] && isPts(T[i + 1]) && t.tag === 'span') { det.enhancements.push([t.text, ptsOf(T[i + 1].text)]); i++; }
      continue;
    }
    // units
    if (isUnitHead(t)) { unit = { name: t.text, tiers: [], wargear: [] }; page.units.push(unit); tier = null; inWargear = false; continue; }
    if (!unit) continue;
    if (isTierHead(t)) { const [lo, hi] = copiesOf(t.text); tier = [lo, hi, []]; unit.tiers.push(tier); inWargear = false; continue; }
    if (/^(LEADER|SUPPORT)$/.test(t.text)) { tier = null; inWargear = false; continue; }
    if (/^WARGEAR OPTIONS$/.test(t.text)) { tier = null; inWargear = true; continue; }
    if (t.tag === 'h3') { tier = null; inWargear = false; continue; }
    const mm = /^(\d+) models?$/i.exec(t.text);
    if (tier && mm && T[i + 1] && isPts(T[i + 1])) { tier[2].push([Number(mm[1]), ptsOf(T[i + 1].text)]); i++; continue; }
    if (inWargear && !isPts(t) && T[i + 1] && isPts(T[i + 1])) { unit.wargear.push([t.text.replace(/^per\s+/i, ''), ptsOf(T[i + 1].text)]); i++; continue; }
  }
  page.units = page.units.filter(u => u.tiers.some(x => x[2].length));
  return page;
}

async function load(slug) {
  if (fromDir) {
    const f = join(fromDir, `p_${slug}.html`);
    if (!existsSync(f)) throw new Error(`missing ${f}`);
    return readFileSync(f, 'utf8');
  }
  const r = await fetch(BASE_URL + slug, { headers: { 'User-Agent': 'Mozilla/5.0 (points data generator)' } });
  if (!r.ok) throw new Error(`${slug}: HTTP ${r.status}`);
  return r.text();
}

async function main() {
  // the update log names the version and its date
  let date = null, version = null;
  try {
    const log = fromDir && existsSync(join(fromDir, 'upd.html')) ? readFileSync(join(fromDir, 'upd.html'), 'utf8') : await (await fetch(BASE_URL + 'update-log', { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
    const h = tokens(log).find(t => t.tag === 'h2' && /^v\d+(\.\d+)* - /.test(t.text));
    if (h) {
      const [, v, d] = /^(v[\d.]+) - (.+)$/.exec(h.text);
      version = v;
      const dt = new Date(`${d} UTC`);
      if (!Number.isNaN(dt.getTime())) date = dt.toISOString().slice(0, 10);
    }
  } catch (e) { console.warn('update log not read:', e.message); }
  const factions = {};
  let nUnits = 0, nDets = 0;
  for (const [slug, ids] of Object.entries(PAGES)) {
    const p = parsePage(await load(slug));
    if (!p.units.length) throw new Error(`${slug}: no units parsed`);
    if (version && p.version && p.version !== version) console.warn(`${slug}: page says ${p.version}, update log ${version}`);
    factions[slug] = {
      ids,
      ...(FALLBACK[slug] ? { fb: FALLBACK[slug] } : {}),
      u: p.units.map(u => [u.name, u.tiers, ...(u.wargear.length ? [u.wargear] : [])]),
      d: p.detachments.map(d => [d.name, d.dp, d.enhancements]),
    };
    nUnits += p.units.length; nDets += p.detachments.length;
    console.log(`${slug}: ${p.units.length} datasheets, ${p.detachments.length} detachments, ${p.detachments.reduce((s, d) => s + d.enhancements.length, 0)} enhancements`);
  }
  const data = { version, date, source: BASE_URL, factions };
  const head = `// GENERATED by scripts/40kdc/gen_calc_mfm_points.mjs from Games Workshop's Munitorum Field Manual
// (${BASE_URL}<faction>), ${version ?? 'version not known'}${date ? ` of ${date}` : ''}. Do not edit by hand: re-run the script.
//
// Per GW faction page: ids = the rules data's faction ids it prices; fb = faction ids a name not found there may match;
// u = [datasheet name, [[1st copy, last copy (null: and up), [[models, pts]]]], [[wargear, pts]]?];
// d = [detachment name, Detachment Points, [[enhancement name, pts]]].
// Applied by calc/adapter.mjs applyMfmPoints() (matched by name). Points values are numerical facts.
`;
  writeFileSync(OUT, `${head}export const MFM = ${JSON.stringify(data)};\n`);
  console.log(`wrote ${OUT}: ${nUnits} datasheets, ${nDets} detachments (${version}, ${date})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

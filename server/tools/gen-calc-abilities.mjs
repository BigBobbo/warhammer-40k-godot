// Bundle the printed 11e ability texts of every datasheet for the combat calculator.
//
// The calculator's rules data (40kdc) carries most unit abilities as structured records ported before the 11th
// edition was out ("pre-launch-provisional"), shown through a description put together from that structure. The
// calculator reads rules from their TEXT, so it needs the text as printed. This tool takes it from trimmed
// snapshots of Wahapedia's 11e CSV export, flavour text dropped:
//   tools/data/wahapedia-11e-abilities.psv     Datasheets.csv + Datasheets_abilities.csv + Abilities.csv + Source.csv
//   tools/data/wahapedia-11e-detachments.psv   Abilities.csv (army rules) + Detachment_abilities.csv + Enhancements.csv
//   tools/data/wahapedia-11e-datasheets.psv    Datasheets_models.csv (stat lines) + Datasheets_keywords.csv + Damaged
//   tools/data/wahapedia-11e-weapons.psv       Datasheets_wargear.csv (weapon profiles)
// and writes web/apps/calc/src/data/abilities-11e.mjs (Combat Calc; before Phase 0 S7 public/calc/abilities-11e.mjs): per datasheet of the app, its core abilities and its datasheet / wargear
// abilities; per detachment of the app, its rules and the text of its enhancements; per faction, its army rules.
//
//   cd server && node tools/gen-calc-abilities.mjs                      module from the snapshot
//   cd server && node tools/gen-calc-abilities.mjs --snapshot <csvdir>  refresh the snapshot from a full export first
//   ... --report                                                         print the comparison with the app's own data
import { readFileSync, writeFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = join(here, 'data', 'wahapedia-11e-abilities.psv');
const SNAPSHOT_DET = join(here, 'data', 'wahapedia-11e-detachments.psv');
const SNAPSHOT_DS = join(here, 'data', 'wahapedia-11e-datasheets.psv');
const SNAPSHOT_W = join(here, 'data', 'wahapedia-11e-weapons.psv');
const OUT = join(here, '..', '..', 'web', 'apps', 'calc', 'src', 'data', 'abilities-11e.mjs');
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const opt = (f) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : null; };

// A record of the export is one line, "|" between and after the fields - but a long text can hold line breaks and
// "|" of its own: lines are joined until the record is whole, and what is too many goes back into the text field.
function readPsv(path, textField = 'description') {
  const lines = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
  const head = lines.shift().split('|');
  const cols = head.filter(Boolean);
  const n = head.length - 1;                 // separators in a whole record
  const ti = cols.indexOf(textField);
  const out = [];
  let cur = null;
  for (const l of lines) {
    if (cur == null && !l.trim()) continue;
    cur = cur == null ? l : `${cur}\n${l}`;
    if ((cur.match(/\|/g) ?? []).length < n) continue;
    let f = cur.split('|');
    if (f.length - 1 > n && ti >= 0) { const extra = f.length - 1 - n; f = [...f.slice(0, ti), f.slice(ti, ti + extra + 1).join('/'), ...f.slice(ti + extra + 1)]; }
    out.push(Object.fromEntries(cols.map((h, i) => [h, f[i] ?? ''])));
    cur = null;
  }
  return out;
}
const oneLine = (t) => String(t ?? '').replace(/\|/g, '/').replace(/\r?\n/g, '<br>');

// ---------------------------------------------------------------------------
// 1. the snapshot
if (opt('--snapshot')) {
  const dir = opt('--snapshot');
  const ds = readPsv(join(dir, 'Datasheets.csv')), da = readPsv(join(dir, 'Datasheets_abilities.csv'));
  const ab = new Map(readPsv(join(dir, 'Abilities.csv')).map(a => [a.id, a]));
  const src = new Map(readPsv(join(dir, 'Source.csv')).map(s => [s.id, s]));
  const fac = new Map(readPsv(join(dir, 'Factions.csv')).map(f => [f.id, f.name]));
  const upd = readPsv(join(dir, 'Last_update.csv'))[0]?.last_update ?? '';
  const byDs = new Map();
  for (const r of da) (byDs.get(r.datasheet_id) ?? byDs.set(r.datasheet_id, []).get(r.datasheet_id)).push(r);
  const rows = [`faction|datasheet|source|edition|type|name|parameter|text|${upd}`];
  for (const d of ds) {
    if (d.virtual === 'true') continue;
    const s = src.get(d.source_id);
    const list = (byDs.get(d.id) ?? []).sort((x, y) => Number(x.line) - Number(y.line));
    // a datasheet without abilities still gets a row, so that it counts as known
    if (!list.length) rows.push([fac.get(d.faction_id) ?? d.faction_id, d.name, s?.name ?? '', s?.edition ?? '', '-', '', '', ''].join('|') + '|');
    for (const r of list) {
      const a = r.ability_id ? ab.get(r.ability_id) : null;
      const type = /^Fortification/.test(r.type) || /^Special/.test(r.type) ? 'Datasheet' : r.type;
      if (type === 'Wargear profile') continue;                         // a note of a weapon profile ("One Shot")
      const name = (r.name || a?.name || '').trim();
      // core and army rules: the name is enough (their text is the core rules' / the army rule's)
      const text = type === 'Core' || type === 'Faction' ? '' : (r.description || '').replace(/\|/g, '/');
      rows.push([fac.get(d.faction_id) ?? d.faction_id, d.name, s?.name ?? '', s?.edition ?? '', type, name, (r.parameter || '').trim(), text].join('|') + '|');
    }
  }
  writeFileSync(SNAPSHOT, rows.join('\n') + '\n');
  console.log(`snapshot: ${rows.length - 1} rows of ${ds.length} datasheets (export of ${upd}) -> ${SNAPSHOT}`);
  // army rules, detachment rules, enhancements
  const dr = [`kind|faction|detachment|name|cost|text|${upd}`];
  for (const a of ab.values()) if (a.faction_id) dr.push(['army', fac.get(a.faction_id) ?? a.faction_id, '', a.name.trim(), '', oneLine(a.description)].join('|') + '|');
  for (const d of readPsv(join(dir, 'Detachments.csv'), 'legend')) dr.push(['detachment', fac.get(d.faction_id) ?? d.faction_id, d.name.trim(), '', d.dp, ''].join('|') + '|');
  for (const r of readPsv(join(dir, 'Detachment_abilities.csv'))) dr.push(['rule', fac.get(r.faction_id) ?? r.faction_id, r.detachment.trim(), r.name.trim(), '', oneLine(r.description)].join('|') + '|');
  for (const e of readPsv(join(dir, 'Enhancements.csv'))) dr.push(['enhancement', fac.get(e.faction_id) ?? e.faction_id, e.detachment.trim(), e.name.trim(), e.cost, oneLine(e.description)].join('|') + '|');
  writeFileSync(SNAPSHOT_DET, dr.join('\n') + '\n');
  console.log(`snapshot: ${dr.length - 1} army rules, detachment rules and enhancements -> ${SNAPSHOT_DET}`);
  // stat lines, keywords, Damaged
  const sl = [`faction|datasheet|source|edition|kind|name|v1|v2|v3|v4|v5|v6|v7|v8|${upd}`];
  const models = readPsv(join(dir, 'Datasheets_models.csv'), 'base_size_descr'), kws = readPsv(join(dir, 'Datasheets_keywords.csv'), 'keyword');
  const grp = (rows) => { const m = new Map(); for (const r of rows) (m.get(r.datasheet_id) ?? m.set(r.datasheet_id, []).get(r.datasheet_id)).push(r); return m; };
  const mBy = grp(models), kBy = grp(kws);
  for (const d of ds) {
    if (d.virtual === 'true') continue;
    const s = src.get(d.source_id);
    const pre = [fac.get(d.faction_id) ?? d.faction_id, d.name, s?.name ?? '', s?.edition ?? ''];
    for (const m of (mBy.get(d.id) ?? []).sort((x, y) => Number(x.line) - Number(y.line))) sl.push([...pre, 'line', m.name.trim(), m.M, m.T, m.Sv, m.inv_sv, oneLine(m.inv_sv_descr).trim(), m.W, m.Ld, m.OC].join('|') + '|');
    for (const k of kBy.get(d.id) ?? []) sl.push([...pre, 'keyword', k.keyword.trim(), k.model.trim(), k.is_faction_keyword, '', '', '', '', '', ''].join('|') + '|');
    if (d.damaged_w) sl.push([...pre, 'damaged', '', d.damaged_w, '', '', '', '', '', '', ''].join('|') + '|');
  }
  writeFileSync(SNAPSHOT_DS, sl.join('\n') + '\n');
  console.log(`snapshot: ${sl.length - 1} stat lines, keywords and Damaged thresholds -> ${SNAPSHOT_DS}`);
  // weapon profiles
  const wl = [`faction|datasheet|source|edition|name|type|range|A|skill|S|AP|D|abilities|${upd}`];
  const wBy = grp(readPsv(join(dir, 'Datasheets_wargear.csv'), 'description'));
  for (const d of ds) {
    if (d.virtual === 'true') continue;
    const s = src.get(d.source_id);
    for (const w of (wBy.get(d.id) ?? []).sort((x, y) => Number(x.line) - Number(y.line))) {
      if (!w.name.trim()) continue;
      wl.push([fac.get(d.faction_id) ?? d.faction_id, d.name, s?.name ?? '', s?.edition ?? '', w.name.trim(), w.type, w.range, w.A, w.BS_WS, w.S, w.AP, w.D, oneLine(w.description)].join('|') + '|');
    }
  }
  writeFileSync(SNAPSHOT_W, wl.join('\n') + '\n');
  console.log(`snapshot: ${wl.length - 1} weapon profiles -> ${SNAPSHOT_W}`);
}
if (!existsSync(SNAPSHOT)) { console.error(`no snapshot at ${SNAPSHOT}: run with --snapshot <csvdir>`); process.exit(1); }

// ---------------------------------------------------------------------------
// 2. text as printed: inline tags go without a space ("MONSTER/VEHICLE" stays one phrase), lists become bullets
export function clean(html) {
  return String(html ?? '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<li[^>]*>/gi, '\n• ').replace(/<\/(li|ul|ol|p|div|tr|table)>/gi, '\n').replace(/<(ul|ol|p|div|tr|table)[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&rsquo;|&#8217;/g, '’').replace(/&lsquo;/g, '‘').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{2,}/g, '\n').trim();
}
const loose = (x) => String(x ?? '').toUpperCase().normalize('NFD').replace(/[^A-Z0-9]+/g, '');
const FACTION_ID = { 'Imperial Agents': 'agents-of-the-imperium', 'T’au Empire': 'tau-empire', 'Emperor’s Children': 'emperors-children', 'Space Marines': 'adeptus-astartes' };
const factionId = (name) => FACTION_ID[name] ?? name.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-');
// the id the rules data gives a core ability: "Feel No Pain 5+" -> feel-no-pain-5, 'Scouts 6"' -> scouts-6, "Deadly Demise D6+2" -> deadly-demise-d6-2
export const coreId = (name, parameter) => `${name} ${parameter ?? ''}`.toLowerCase().replace(/\(.*?\)/g, '').replace(/["+]+(?=\s|$)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const snap = readPsv(SNAPSHOT);
const asOf = readFileSync(SNAPSHOT, 'utf8').split(/\r?\n/, 1)[0].split('|').at(-1);
// official datasheets: faction id + name -> [{source, edition, rows}] (the same name can be printed more than once)
const official = new Map();
for (const r of snap) {
  const key = `${factionId(r.faction)}::${loose(r.datasheet)}`;
  const list = official.get(key) ?? official.set(key, []).get(key);
  let d = list.find(x => x.source === r.source);
  if (!d) list.push(d = { name: r.datasheet, source: r.source, edition: r.edition, rows: [] });
  if (r.type !== '-') d.rows.push(r);
}
// the printing to use when a name has several: the faction's own current book before Legends / Forge World
const rank = (d) => (/Legends/i.test(d.source) ? 2 : /Forge World/i.test(d.source) ? 1 : 0) * 10 + (d.edition === '11' ? 0 : 1);
const pick = (key) => { const l = official.get(key); return l ? [...l].sort((a, b) => rank(a) - rank(b))[0] : null; };

// ---------------------------------------------------------------------------
// 3. the app's datasheets
// The Army Builder's store (web/packages/builder-core since Phase 0 S8) imports the shared data packages by name
// (@w40k/data/*), which resolve through web/node_modules.
if (!existsSync(join(here, '..', '..', 'web', 'node_modules', '@w40k', 'data'))) {
  console.error('gen-calc-abilities: web/node_modules/@w40k is missing: run `cd web && npm ci` first (the builder store lives in web/packages/builder-core since Phase 0 S8)');
  process.exit(1);
}
const { dc, conv } = await import(new URL('../../web/packages/builder-core/src/store.js', import.meta.url).href);
const units = dc.RAW_DATA.units ?? [];
const texts = [];
const textIndex = new Map();
const tx = (t) => { if (!textIndex.has(t)) { textIndex.set(t, texts.length); texts.push(t); } return textIndex.get(t); };
const out = {};
const report = { matched: 0, unmatched: [], coreSame: 0, coreDiff: [], abilities: 0, named: { same: 0, appOnly: 0, officialOnly: 0 }, hadText: { same: 0, differs: 0 }, bySource: {} };
const norm = (t) => String(t ?? '').replace(/[‘’']/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
for (const u of units) {
  const d = pick(`${u.faction_id}::${loose(u.name)}`) ?? pick(`${u.faction_id}::${loose(u.name.replace(/s$/i, ''))}`) ?? pick(`${u.faction_id}::${loose(u.name)}S`);
  if (!d) { report.unmatched.push(`${u.faction_id}::${u.id}`); continue; }
  report.matched++;
  report.bySource[d.source] = (report.bySource[d.source] ?? 0) + 1;
  const core = d.rows.filter(r => r.type === 'Core').map(r => `${r.name}${r.parameter ? ` ${r.parameter}` : ''}`.replace(/\s+/g, ' ').trim());
  const faction = d.rows.filter(r => r.type === 'Faction').map(r => r.name);
  const abil = d.rows.filter(r => r.type !== 'Core' && r.type !== 'Faction')
    .map(r => [r.name, r.type === 'Wargear' ? 'w' : r.type === 'Primarch' ? 'p' : r.type === 'Psychic' ? 'y' : 'u', tx(clean(r.text))]);
  out[`${u.faction_id}::${u.id}`] = { s: d.source + (d.edition && d.edition !== '11' ? ` (${d.edition}th edition)` : ''), c: core, f: faction, a: abil };
  // comparison with the app's own records
  const app = (u.ability_ids ?? []).map(id => ({ id, a: conv.ares.resolve(u.faction_id, id) })).filter(x => x.a);
  const appCore = new Set(app.filter(x => x.a.ability_type === 'core').map(x => String(x.id)));
  const offCore = new Set(d.rows.filter(r => r.type === 'Core').map(r => coreId(r.name, r.parameter)));
  const cd = { unit: `${u.faction_id}::${u.id}`, appOnly: [...appCore].filter(x => !offCore.has(x)), officialOnly: [...offCore].filter(x => !appCore.has(x)) };
  if (cd.appOnly.length || cd.officialOnly.length) report.coreDiff.push(cd); else report.coreSame++;
  const appAb = app.filter(x => x.a.ability_type === 'unit' || x.a.ability_type === 'wargear');
  const offNames = new Map(abil.map(a => [loose(a[0].replace(/\(.*?\)/g, '')), a]));
  report.abilities += abil.length;
  for (const x of appAb) {
    const o = offNames.get(loose(String(x.a.name).replace(/\(.*?\)/g, '')));
    if (!o) { report.named.appOnly++; continue; }
    report.named.same++;
    if (x.a.rules_text) { if (norm(x.a.rules_text) === norm(texts[o[2]])) report.hadText.same++; else report.hadText.differs++; }
  }
  const appNames = new Set(appAb.map(x => loose(String(x.a.name).replace(/\(.*?\)/g, ''))));
  for (const k of offNames.keys()) if (!appNames.has(k)) report.named.officialOnly++;
}

// ---------------------------------------------------------------------------
// 4. the app's detachments (rules, enhancements) and army rules
const dsnap = existsSync(SNAPSHOT_DET) ? readPsv(SNAPSHOT_DET, 'text') : [];
const dets = {};
const army = {};
const drep = { detachments: 0, detUnmatched: 0, rules: 0, enh: 0, enhUnmatched: 0, armyRules: 0, dp: 0 };
const byDet = new Map();
for (const r of dsnap) {
  if (r.kind === 'army') { (army[factionId(r.faction)] ??= []).push([r.name, tx(clean(r.text))]); drep.armyRules++; continue; }
  const k = `${factionId(r.faction)}::${loose(r.detachment)}`;
  (byDet.get(k) ?? byDet.set(k, []).get(k)).push(r);
}
const enhById = new Map((dc.RAW_DATA.enhancements ?? []).map(e => [e.id, e]));
// a Chapter's detachment (Iron Hands: Medusa's Wrath) is the app's under the Chapter, the export's under Space Marines:
// the parent faction too (1.215.0)
const parentOf = new Map((dc.RAW_DATA.factions ?? []).map(f => [f.id, f.parent_faction_id ?? null]));
for (const d of dc.RAW_DATA.detachments ?? []) {
  const rows = byDet.get(`${d.faction_id}::${loose(d.name)}`) ?? (parentOf.get(d.faction_id) ? byDet.get(`${parentOf.get(d.faction_id)}::${loose(d.name)}`) : null);
  if (!rows) { drep.detUnmatched++; continue; }
  drep.detachments++;
  const r = rows.filter(x => x.kind === 'rule').map(x => [x.name, tx(clean(x.text))]);
  const e = {};
  for (const id of d.enhancement_ids ?? []) {
    const rec = enhById.get(id);
    const o = rec && rows.find(x => x.kind === 'enhancement' && loose(x.name) === loose(String(rec.name).replace(/\(upgrade\)/i, '')));
    if (o) { e[id] = tx(clean(o.text)); drep.enh++; } else drep.enhUnmatched++;
  }
  drep.rules += r.length;
  // detachment points as printed
  const dp = Number(rows.find(x => x.kind === 'detachment')?.cost);
  if (dp > 0 && dp !== Number(d.detachment_points)) drep.dp++;
  dets[`${d.faction_id}::${d.id}`] = { r, e, ...(dp > 0 ? { p: dp } : {}) };
}

// ---------------------------------------------------------------------------
// 5. stat lines, keywords and Damaged thresholds of the app's datasheets
const ssnap = existsSync(SNAPSHOT_DS) ? readPsv(SNAPSHOT_DS, 'v8') : [];
const offStat = new Map();
for (const r of ssnap) {
  const key = `${factionId(r.faction)}::${loose(r.datasheet)}`;
  const list = offStat.get(key) ?? offStat.set(key, []).get(key);
  let d = list.find(x => x.source === r.source);
  if (!d) list.push(d = { source: r.source, edition: r.edition, lines: [], kw: [], fkw: [], damaged: 0, chars: [] });
  const num = (v) => { const n = parseInt(String(v).replace(/[^0-9]/g, ''), 10); return Number.isFinite(n) ? n : 0; };
  if (r.kind === 'line') {
    // the invulnerable save: for all attacks, or "against ranged attacks only" / "against melee attacks only";
    // any other note (one model only, see an ability) is not a number to apply
    const note = r.v5.replace(/^\*\s*/, '').trim();
    const inv = num(r.v4);
    const kind = !inv ? '' : !note ? 'a' : /^against ranged attacks only\.?$/i.test(note) ? 'r' : /^against melee attacks only\.?$/i.test(note) ? 'm' : '?';
    d.lines.push([r.name, num(r.v1), num(r.v2), num(r.v3), inv, kind, num(r.v6), num(r.v7), num(r.v8)]);
  } else if (r.kind === 'keyword') {
    (r.v2 === 'true' ? d.fkw : d.kw).push(r.name);
    // CHARACTER printed for some models only ("Character: SAINT CELESTINE", "CULT DEMAGOGUE ONLY"): the others are not
    if (/^character$/i.test(r.name) && r.v1 && !/^all( models)?$/i.test(r.v1)) d.chars.push(r.v1.replace(/\s+(?:models?\s+)?only\.?$/i, '').trim());
  }
  else if (r.kind === 'damaged') d.damaged = num(String(r.v1).split('-').pop());
}
const stat = {};
const srep = { units: 0, lines: 0, unmatchedLines: 0, changed: { M: 0, T: 0, Sv: 0, W: 0, Ld: 0, OC: 0, InSv: 0 }, kwUnits: 0, damaged: 0 };
for (const u of units) {
  const key = `${u.faction_id}::${u.id}`;
  if (!out[key]) continue;                                           // only the datasheets matched above
  const l = offStat.get(`${u.faction_id}::${loose(u.name)}`) ?? offStat.get(`${u.faction_id}::${loose(u.name.replace(/s$/i, ''))}`) ?? offStat.get(`${u.faction_id}::${loose(u.name)}S`);
  const d = l ? [...l].sort((a, b) => rank(a) - rank(b))[0] : null;
  if (!d) continue;
  srep.units++;
  const profs = u.profiles ?? [];
  const lines = [];
  for (const p of profs) {
    const o = profs.length === 1 && d.lines.length === 1 ? d.lines[0]
      : d.lines.find(x => loose(x[0]) === loose(p.name)) ?? d.lines.find(x => loose(x[0]).replace(/S$/, '') === loose(p.name).replace(/S$/, ''));
    if (!o) { srep.unmatchedLines++; continue; }
    srep.lines++;
    const cur = { M: p.M ?? 0, T: p.T, Sv: p.Sv, W: p.W, Ld: p.Ld, OC: p.OC, InSv: p.invuln_sv ?? 0 };
    const off = { M: o[1], T: o[2], Sv: o[3], W: o[6], Ld: o[7], OC: o[8], InSv: o[5] === 'a' ? o[4] : o[5] === '' ? 0 : cur.InSv };
    for (const k of Object.keys(off)) if (Number(cur[k] ?? 0) !== Number(off[k] ?? 0)) srep.changed[k]++;
    lines.push([p.name, ...o.slice(1)]);
  }
  const kwSame = (a, b) => JSON.stringify([...new Set(a.map(loose))].sort()) === JSON.stringify([...new Set(b.map(loose))].sort());
  if (!kwSame([...(u.keywords ?? []), ...(u.faction_keywords ?? [])], [...d.kw, ...d.fkw])) srep.kwUnits++;
  if (d.damaged) srep.damaged++;
  stat[key] = { l: lines, k: [...new Set(d.kw)], f: [...new Set(d.fkw)], ...(d.damaged ? { d: d.damaged } : {}), ...(d.chars.length ? { c: [...new Set(d.chars)] } : {}) };
}

// ---------------------------------------------------------------------------
// 6. weapon profiles of the app's datasheets: only those that differ from the rules data
const { parseWeaponKeywords, num: wnum } = await import('../../scripts/40kdc/wahapedia-import.mjs');
const wsnap = existsSync(SNAPSHOT_W) ? readPsv(SNAPSHOT_W, 'abilities') : [];
const offW = new Map();
for (const r of wsnap) {
  const key = `${factionId(r.faction)}::${loose(r.datasheet)}`;
  const list = offW.get(key) ?? offW.set(key, []).get(key);
  let d = list.find(x => x.source === r.source);
  if (!d) list.push(d = { source: r.source, edition: r.edition, rows: [] });
  d.rows.push(r);
}
// the abilities every weapon of the rules data can carry in the form the calculator reads; a rule of one faction's
// weapon ("conversion", a Hunter profile) is kept as the rules data has it
const STANDARD = new Set(['assault', 'heavy', 'pistol', 'close-quarters', 'torrent', 'twin-linked', 'lance', 'hazardous', 'precision', 'ignores-cover', 'indirect-fire', 'one-shot', 'psychic', 'extra-attacks', 'devastating-wounds', 'lethal-hits', 'rapid-fire', 'sustained-hits', 'melta', 'cleave', 'blast', 'anti']);
const kwNorm = (list) => JSON.stringify((list ?? []).filter(k => STANDARD.has(k.keyword_id))
  .map(k => [k.keyword_id === 'pistol' ? 'close-quarters' : k.keyword_id, k.parameters ? Object.entries(k.parameters).map(([a, b]) => [a, JSON.stringify(b).toUpperCase()]).sort() : []])   // 24.27: [PISTOL] is [CLOSE-QUARTERS]
  .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
const weap = {};
const wrep = { units: 0, profiles: 0, matched: 0, same: 0, changed: 0, fields: { range: 0, A: 0, skill: 0, S: 0, AP: 0, D: 0, abilities: 0 }, appOnly: 0, officialOnly: 0 };
for (const u of units) {
  const key = `${u.faction_id}::${u.id}`;
  if (!out[key]) continue;
  const l = offW.get(`${u.faction_id}::${loose(u.name)}`) ?? offW.get(`${u.faction_id}::${loose(u.name.replace(/s$/i, ''))}`) ?? offW.get(`${u.faction_id}::${loose(u.name)}S`);
  const d = l ? [...l].sort((a, b) => rank(a) - rank(b))[0] : null;
  if (!d) continue;
  wrep.units++;
  const used = new Set();
  const byName = new Map();
  for (const r of d.rows) if (!byName.has(loose(r.name))) byName.set(loose(r.name), r);
  for (const wid of u.weapon_ids ?? []) {
    const w = conv.wres.resolve(u.faction_id, wid);
    if (!w) continue;
    w.profiles.forEach((prof, pi) => {
      wrep.profiles++;
      const full = w.profiles.length > 1 ? `${w.name} ${prof.name}` : w.name;
      const o = byName.get(loose(full)) ?? (w.profiles.length === 1 ? byName.get(loose(prof.name)) : null);
      if (!o) { wrep.appOnly++; return; }
      used.add(loose(o.name));
      wrep.matched++;
      const melee = prof.range === 'Melee';
      const cur = { range: melee ? 'Melee' : wnum(prof.range), A: wnum(prof.stats.A), skill: wnum(melee ? prof.stats.WS : prof.stats.BS), S: wnum(prof.stats.S), AP: Number(prof.stats.AP) || 0, D: wnum(prof.stats.D) };
      const off = { range: /melee/i.test(o.type) || /melee/i.test(o.range) ? 'Melee' : wnum(o.range), A: wnum(o.A), skill: wnum(o.skill), S: wnum(o.S), AP: Number(wnum(o.AP)) || 0, D: wnum(o.D) };
      if (off.skill === 'N/A') off.skill = null;
      if (cur.skill === 'N/A') cur.skill = null;
      const okw = parseWeaponKeywords(o.abilities);
      const diff = Object.keys(off).filter(k => String(cur[k]) !== String(off[k]));
      const kwDiff = kwNorm(prof.keywords) !== kwNorm(okw);
      if (!diff.length && !kwDiff) { wrep.same++; return; }
      wrep.changed++;
      for (const k of diff) wrep.fields[k]++;
      if (kwDiff) wrep.fields.abilities++;
      // the printed abilities, with what the rules data alone carries (a Hunter profile, a faction's own weapon rule)
      const kws = kwDiff ? [...okw.filter(k => STANDARD.has(k.keyword_id)), ...(prof.keywords ?? []).filter(k => !STANDARD.has(k.keyword_id))] : null;
      ((weap[key] ??= {})[wid] ??= {})[pi] = [off.range, off.A, off.skill, off.S, off.AP, off.D, ...(kws ? [kws] : [])];
    });
  }
  wrep.officialOnly += [...byName.keys()].filter(k => !used.has(k)).length;
}

const body = `// GENERATED by tools/gen-calc-abilities.mjs - do not edit.
// The printed 11th-edition abilities of the app's datasheets, from Wahapedia's CSV export of ${asOf}
// (https://wahapedia.ru/wh40k11ed/the-rules/data-export/). units: 'faction::unit id' -> { s: the printing (source),
// c: core abilities, f: army rules, a: [[name, kind (u datasheet, w wargear, p one of a choice, y psychic), index into texts]] }.
export const ABILITIES_11E_ASOF = ${JSON.stringify(asOf)};
export const ABILITIES_11E_TEXTS = ${JSON.stringify(texts)};
export const ABILITIES_11E_UNITS = ${JSON.stringify(out)};
// detachments: 'faction::detachment id' -> { r: [[rule name, index into texts]], e: { enhancement id: index into texts }, p: detachment points };
// army rules: faction id -> [[name, index into texts]]
export const DETACHMENTS_11E = ${JSON.stringify(dets)};
export const ARMY_RULES_11E = ${JSON.stringify(army)};
// stat lines: 'faction::unit id' -> { l: [[the app's profile name, M, T, Sv, invulnerable save (0 none), its kind
// (a all attacks, r ranged attacks only, m melee attacks only, ? see the datasheet), W, Ld, OC]], k: keywords,
// f: faction keywords, d: Damaged threshold (wounds), c: the models that are CHARACTER when not all are }
export const STATLINES_11E = ${JSON.stringify(stat)};
// weapon profiles that are printed otherwise than the rules data has them: 'faction::unit id' -> { weapon id:
// { profile index: [range, A, BS / WS (null: none), S, AP, D, abilities (when they differ)] } }
export const WEAPONS_11E = ${JSON.stringify(weap)};
`;
writeFileSync(OUT, body);
console.log(`${report.matched} of ${units.length} datasheets matched (${report.unmatched.length} not); ${report.abilities} abilities, ${texts.length} distinct texts -> ${OUT} (${(body.length / 1024).toFixed(0)} KB)`);
console.log(`core abilities: ${report.coreSame} datasheets the same, ${report.coreDiff.length} differ`);
console.log(`app unit/wargear abilities by name: ${report.named.same} found in the printed datasheet, ${report.named.appOnly} not there; printed abilities the app lacks: ${report.named.officialOnly}`);
console.log(`of the app abilities that had a text of their own: ${report.hadText.same} the same as printed, ${report.hadText.differs} differ`);
console.log(`stat lines: ${srep.units} datasheets, ${srep.lines} model lines matched (${srep.unmatchedLines} not); they differ from the rules data in ${Object.entries(srep.changed).map(([k, n]) => `${k} ${n}`).join(', ')}; keywords differ on ${srep.kwUnits} datasheets; ${srep.damaged} have a Damaged threshold`);
console.log(`weapons: ${wrep.profiles} profiles on ${wrep.units} datasheets, ${wrep.matched} found in the printed datasheet (${wrep.appOnly} not; ${wrep.officialOnly} printed profiles the rules data lacks); ${wrep.same} the same, ${wrep.changed} differ (${Object.entries(wrep.fields).map(([k, n]) => `${k} ${n}`).join(', ')})`);
console.log(`detachments: ${drep.detachments} of ${(dc.RAW_DATA.detachments ?? []).length} in the export (${drep.detUnmatched} not), ${drep.rules} rules, ${drep.enh} enhancements (${drep.enhUnmatched} of theirs not found), detachment points differ on ${drep.dp}; ${drep.armyRules} army rules`);
if (flag('--report')) writeFileSync(opt('--report-out') ?? '/dev/stdout', JSON.stringify(report, null, 1));

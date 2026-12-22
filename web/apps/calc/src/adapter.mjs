// Army adapter for the combat calculator: pasted list text -> combat units
// (attached Leaders/Support merged into their Bodyguard), attacker weapon
// rows and defender profiles/rules for engine.mjs.
//
// Reuses the Army Builder's importer and patched 40kdc dataset (store.js /
// importers.js), so every list format the builder accepts works here too.

import { wahapediaLink } from './wahapedia.mjs';
import { conv, factionName, dc, ds, unitData, unitBasePoints, countsOf } from '@w40k/builder-core/store';
import { CODEX_OVERLAY_FACTIONS } from '@w40k/builder-core/data-patches';
import { ERRATA } from './data/errata-data.mjs';
import { MFM } from './data/mfm-points-data.mjs';
import { importText, importGameObject } from '@w40k/builder-core/importers';
import { gameArmyText } from './gamelists.mjs';
import { normName, looseName, pointsFor } from '@w40k/builder-core/dckit';
import { mergeMods } from './engine.mjs';
import { solveCounts, quickStat } from './choose.mjs';
import { footprint } from '@w40k/geometry/board';
import { BASE_SIZE_OVERRIDES } from '@w40k/builder-core/gameformat';
import { STRATAGEMS } from './data/stratagems-11e.mjs';
import { ABILITIES_11E_UNITS, ABILITIES_11E_TEXTS, ABILITIES_11E_ASOF, DETACHMENTS_11E, ARMY_RULES_11E, STATLINES_11E, WEAPONS_11E } from './data/abilities-11e.mjs';
import {
  parseOffensive, parseDefensiveText, unitPhraseFits, parseConditions, conditionsMet, describeConditions,
  stratagemRole, stratagemPhases, stratagemEligible, phraseInKeywords, parseWeaponBullets, weaponNamed,
} from './rules.mjs';
export { describeConditions };

export const DATASET_VERSION = dc.DATASET_VERSION;

// ---------------------------------------------------------------------------
// Points and weapon profiles of a newer 40kdc release, for the calculator only.
//
// The dataset bundle is shared with the Army Builder and is one release behind
// (a newer release re-keys abilities and stratagems, so the bundle cannot simply
// be swapped). errata-data.mjs (scripts/40kdc/gen_calc_errata.mjs) holds what
// keeps its key and shape in the newer release: unit points and weapon profiles
// of the factions this project has no codex import for. They are put on the
// records here, in place, when the calculator loads — the Army Builder and the
// game never import this module.

const errataStable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x));
/** The hash scripts/40kdc/gen_calc_errata.mjs writes as "was" (FNV-1a of the value's stable JSON). */
export function errataHash(v) {
  const str = errataStable(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const ERRATA_DONE = new WeakMap();   // raw data -> result (applied once)
/**
 * Put the newer points and weapon profiles on the dataset records. An entry is
 * applied only to a record that is still the bundle's own (no codex import,
 * same value as when the entry was made). Returns what was done.
 */
export function applyErrata(raw = dc.RAW_DATA, errata = ERRATA, bundleVersion = dc.DATASET_VERSION) {
  if (ERRATA_DONE.has(raw)) return ERRATA_DONE.get(raw);
  const res = { from: errata?.from ?? null, date: errata?.dataslate?.date ?? null, points: 0, weapons: 0, units: 0, skipped: [], why: null };
  ERRATA_DONE.set(raw, res);
  if (!errata) { res.why = 'no refresh data'; return res; }
  if (bundleVersion !== errata.base) { res.why = `made for bundle ${errata.base}, the bundle is ${bundleVersion}`; return res; }
  const keep = new Set(errata.skipped ?? []);
  const stamp = `40kdc-${errata.from}@${errata.dataslate.date}`;
  const units = new Map(raw.units.map(u => [`${u.faction_id}::${u.id}`, u]));
  for (const [key, e] of Object.entries(errata.points ?? {})) {
    const u = units.get(key);
    if (!u || u.source || keep.has(u.faction_id) || errataHash(u.points) !== e.was) { res.skipped.push(`points ${key}`); continue; }
    u.points = e.now;
    res.points++;
  }
  const weapons = new Map(raw.weapons.map(w => [`${w.faction_id ?? ''}::${w.id}`, w]));
  for (const [key, e] of Object.entries(errata.weapons ?? {})) {
    const w = weapons.get(key);
    if (!w || w.source || keep.has(w.faction_id) || errataHash(w.profiles) !== e.was) { res.skipped.push(`weapon ${key}`); continue; }
    w.profiles = e.now;
    res.weapons++;
  }
  // the datasheets whose points and weapon profiles were compared with the newer release
  for (const [faction, ids] of Object.entries(errata.checked ?? {})) {
    for (const id of ids) { const u = units.get(`${faction}::${id}`); if (u && !u.source) { u.errata = stamp; res.units++; } }
  }
  console.log(`[calc] rules data: points of ${res.points} units and profiles of ${res.weapons} weapons from 40kdc ${errata.from} (${errata.dataslate.date})${res.skipped.length ? `; ${res.skipped.length} entries not applied` : ''}`);
  return res;
}
export const ERRATA_RESULT = applyErrata();

const PRINTED_DONE = new WeakMap();
/**
 * Put the printed stat lines, keywords and Damaged thresholds (abilities-11e.mjs STATLINES_11E, from Wahapedia's
 * export) on the datasheet records: the rules data's own were made before the faction packs changed them (rules
 * audit, December 2026: Toughness of 109 model lines, Move of 36, Wounds of 10). A profile is changed only where the
 * printed datasheet has a line of its name. An invulnerable save "against ranged attacks only" goes to
 * invuln_sv_ranged ("melee": invuln_sv_melee); one with another note (one model only) is left as it is.
 * Returns what was changed.
 */
export function applyPrintedStatlines(raw = dc.RAW_DATA, printed = STATLINES_11E) {
  if (PRINTED_DONE.has(raw)) return PRINTED_DONE.get(raw);
  const res = { units: 0, lines: 0, changed: { M: 0, T: 0, Sv: 0, W: 0, Ld: 0, OC: 0, InSv: 0 }, keywords: 0, damaged: 0, list: [] };
  PRINTED_DONE.set(raw, res);
  const key = (k) => String(k ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  for (const u of raw.units ?? []) {
    const p = printed?.[`${u.faction_id}::${u.id}`];
    if (!p) continue;
    res.units++;
    for (const [name, M, T, Sv, inv, kind, W, Ld, OC] of p.l) {
      const prof = (u.profiles ?? []).find(x => x.name === name);
      if (!prof) continue;
      res.lines++;
      const set = (f, v) => { if (v > 0 && Number(prof[f] ?? 0) !== v) { res.list.push(`${u.faction_id}::${u.id} ${name}: ${f} ${prof[f] ?? '-'} -> ${v}`); prof[f] = v; res.changed[f]++; } };
      set('M', M); set('T', T); set('Sv', Sv); set('W', W); set('Ld', Ld); set('OC', OC);
      const was = [prof.invuln_sv ?? 0, prof.invuln_sv_ranged ?? 0, prof.invuln_sv_melee ?? 0].join('/');
      if (kind === 'a') { prof.invuln_sv = inv; delete prof.invuln_sv_ranged; delete prof.invuln_sv_melee; }
      else if (kind === 'r') { prof.invuln_sv = null; prof.invuln_sv_ranged = inv; delete prof.invuln_sv_melee; }
      else if (kind === 'm') { prof.invuln_sv = null; prof.invuln_sv_melee = inv; delete prof.invuln_sv_ranged; }
      else if (kind === '') { prof.invuln_sv = null; delete prof.invuln_sv_ranged; delete prof.invuln_sv_melee; }
      const now = [prof.invuln_sv ?? 0, prof.invuln_sv_ranged ?? 0, prof.invuln_sv_melee ?? 0].join('/');
      if (was !== now) { res.changed.InSv++; res.list.push(`${u.faction_id}::${u.id} ${name}: invulnerable save (all/ranged/melee) ${was} -> ${now}`); }
    }
    // keywords as printed; the datasheet's name is a keyword too (02.01.01)
    if (p.k?.length) {
      const before = [...(u.keywords ?? []), ...(u.faction_keywords ?? [])].map(key).sort().join('|');
      const kws = [...p.k];
      if (!kws.some(k => key(k) === key(u.name))) kws.push(u.name);
      u.keywords = kws;
      if (p.f?.length) u.faction_keywords = [...p.f];
      if ([...u.keywords, ...(u.faction_keywords ?? [])].map(key).sort().join('|') !== before) res.keywords++;
    }
    if (p.d) { u.damaged_at = p.d; res.damaged++; }
    if (p.c?.length) u.character_models = [...p.c];
  }
  // detachment points as printed
  res.detachmentPoints = 0;
  for (const d of raw.detachments ?? []) {
    const dp = DETACHMENTS_11E[`${d.faction_id}::${d.id}`]?.p;
    if (printed === STATLINES_11E && dp > 0 && Number(d.detachment_points) !== dp) { res.list.push(`${d.faction_id}::${d.id}: detachment points ${d.detachment_points} -> ${dp}`); d.detachment_points = dp; res.detachmentPoints++; }
  }
  console.log(`[calc] printed datasheets (${ABILITIES_11E_ASOF.slice(0, 10)}): stat lines of ${res.lines} model lines checked, changed M ${res.changed.M}, T ${res.changed.T}, Sv ${res.changed.Sv}, W ${res.changed.W}, Ld ${res.changed.Ld}, OC ${res.changed.OC}, invulnerable save ${res.changed.InSv}; keywords of ${res.keywords} datasheets; ${res.damaged} Damaged thresholds`);
  return res;
}
export const PRINTED_RESULT = applyPrintedStatlines();

// ---------------------------------------------------------------------------
// The official points: Games Workshop's Munitorum Field Manual (mfm-points-data.mjs, made by
// scripts/40kdc/gen_calc_mfm_points.mjs from 40k-rules.warhammer-community.com). Newer than every other source of
// points in the rules data, so it is put on every datasheet, detachment and enhancement it names (matched by name
// within the page's factions), codex datasheets included. Applied last, in place; the Army Builder and the game
// never import this module.

/** "Augury Uplink (one per army) (Upgrade)" / "GRAV‑TANK" -> the name key the overlay matches on. */
export const mfmKey = (s) => looseName(String(s ?? '').replace(/[‐-―]/g, '-').replace(/\s*\([^)]*\)/g, ' '));

/**
 * GW's price steps as the rules data's points tiers: [[1st copy, last copy, [[models, pts]]]] ->
 * [{ models, cost, unit_count_min, unit_count_max }]. A size the data priced as a range ("6-10 models") keeps its
 * range when GW prices its top size ("10 models"), so a 7-model unit is still priced as before.
 */
export function mfmTiers(steps, old = []) {
  const out = [];
  for (const [lo, hi, sizes] of steps) {
    for (const [models, cost] of sizes) {
      const range = (old ?? []).find(t => t.models_max === models && t.models < models);
      out.push({ models: range ? range.models : models, ...(range ? { models_max: models } : {}), cost, unit_count_min: lo, unit_count_max: hi });
    }
  }
  return out;
}

/** Whether two tier lists price any size of any copy (1st..4th) differently. */
export function mfmPriceChanged(was, now) {
  const sizes = new Set([...(was ?? []), ...(now ?? [])].flatMap(t => [t.models, t.models_max ?? t.models]));
  for (let ord = 1; ord <= 4; ord++) for (const n of sizes) if (pointsFor({ points: was ?? [] }, n, ord) !== pointsFor({ points: now }, n, ord)) return true;
  return false;
}

const MFM_DONE = new WeakMap();
/**
 * Put the Munitorum Field Manual's points on the rules data. Every datasheet of a page's own faction(s) with the
 * same name gets the page's price steps (and its priced wargear); a datasheet no page names keeps the points it had.
 * Detachments of the same name get their Detachment Points, and their enhancements (same name, parentheses ignored)
 * their points. Returns what was done.
 */
export function applyMfmPoints(raw = dc.RAW_DATA, mfm = MFM) {
  if (MFM_DONE.has(raw)) return MFM_DONE.get(raw);
  const res = { version: mfm?.version ?? null, date: mfm?.date ?? null, units: 0, changed: 0, wargear: 0, detachments: 0, enhancements: 0, unmatched: [], elsewhere: [], list: [] };
  MFM_DONE.set(raw, res);
  if (!mfm?.factions) return res;
  const stamp = `${mfm.version}@${mfm.date}`;
  const byKey = new Map();   // faction::name key -> [unit records]
  for (const u of raw.units ?? []) {
    const k = `${u.faction_id}::${mfmKey(u.name)}`;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(u);
  }
  const done = new Set();
  // pass 1: each page prices its own factions' datasheets; pass 2: a name a page's own factions lack may match a
  // datasheet of its fallback factions (a chapter page's Space Marine datasheets) that no page priced in pass 1
  const pending = [];
  for (const pass of [1, 2]) for (const [slug, f] of Object.entries(mfm.factions)) {
    if (pass === 2 && !f.fb) continue;
    for (const [name, steps, wargear] of f.u) {
      const key = mfmKey(name);
      if (pass === 2 && !pending.includes(`${slug}: ${name}`)) continue;
      const recs = (pass === 1 ? f.ids : f.fb).flatMap(id => byKey.get(`${id}::${key}`) ?? []).filter(u => !done.has(u));
      if (!recs.length) {
        if (pass === 1 && f.fb) pending.push(`${slug}: ${name}`);
        // a datasheet of another faction (a chapter's Space Marine datasheets, a god's daemons) is priced by its own page
        else if ([...byKey.keys()].some(k => k.endsWith(`::${key}`))) res.elsewhere.push(`${slug}: ${name}`);
        else res.unmatched.push(`${slug}: ${name}`);
        continue;
      }
      for (const u of recs) {
        done.add(u);
        const tiers = mfmTiers(steps, u.points);
        if (mfmPriceChanged(u.points, tiers)) { res.changed++; res.list.push(`${u.faction_id}::${u.id}`); }
        u.points = tiers;
        // priced wargear: one entry per item (GW prices it "per" item)
        for (const [item, cost] of wargear ?? []) {
          const wk = mfmKey(item);
          const rest = (u.wargear_points ?? []).filter(w => mfmKey(w.name) !== wk);
          u.wargear_points = [...rest, { name: item, cost }];
          res.wargear++;
        }
        u.mfm = stamp;
        res.units++;
      }
    }
    if (pass === 2) continue;
    for (const [name, dp, enhs] of f.d) {
      const key = mfmKey(name);
      for (const d of (raw.detachments ?? []).filter(x => f.ids.includes(x.faction_id) && mfmKey(x.name) === key)) {
        if (dp > 0) d.detachment_points = dp;
        res.detachments++;
        const ids = new Set(d.enhancement_ids ?? []);
        const mine = (raw.enhancements ?? []).filter(e => ids.has(e.id) || e.detachment_id === d.id);
        for (const [en, cost] of enhs) {
          const e = mine.find(x => mfmKey(x.name) === mfmKey(en));
          if (!e) { res.unmatched.push(`${slug}: ${name} / ${en}`); continue; }
          e.cost = cost;
          e.mfm = stamp;
          res.enhancements++;
        }
      }
    }
  }
  console.log(`[calc] points: Munitorum Field Manual ${res.version} (${res.date}) on ${res.units} datasheets (${res.changed} with new prices), ${res.wargear} wargear prices, ${res.detachments} detachments, ${res.enhancements} enhancements; ${res.elsewhere.length} names priced by another faction's page, ${res.unmatched.length} not in the rules data`);
  return res;
}
export const MFM_RESULT = applyMfmPoints();

// ---------------------------------------------------------------------------
// How current is the rules data?
//
// Every datasheet record says where it comes from: the 40kdc dataset (its
// game_version names a rules snapshot with a date) or a codex datasheet this
// project brought in from Wahapedia (source "wahapedia-11e@<date>"). The app
// shows that date, and checks the points in the pasted list against the
// data: points change with the rules, so other points mean the datasheet
// may have changed since the data was made.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** 2026-10-21 -> "21 Oct 2026" */
export function fmtDataDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : 'date not known';
}
const SLATE_LABEL = { launch: '11th edition launch data', 'pre-launch-provisional': 'provisional data from before the 11th edition launch' };

/** Where a datasheet record comes from, and from when. */
export function recordStamp(dcUnit) {
  // the datasheet as printed (abilities-11e.mjs): its stat lines, keywords, abilities and weapon profiles are read
  // from Wahapedia's export, whatever the record's own origin
  const printed = printedAbilities(dcUnit) ? { printed: PRINTED_ABILITIES_ASOF, note: `stat lines, abilities and weapon profiles as printed: Wahapedia export of ${fmtDataDate(PRINTED_ABILITIES_ASOF)}` } : null;
  const src = /@(\d{4}-\d{2}-\d{2})$/.exec(dcUnit?.source ?? '');
  if (src) {
    // a Warhammer Legends datasheet (data-patches.mjs applyLegendsDatasheets) is not in the codex
    if (dcUnit.is_legend) return { kind: 'codex', date: src[1], label: 'Warhammer Legends (Wahapedia)', ...printed };
    const codex =CODEX_OVERLAY_FACTIONS[dcUnit.faction_id]?.codex?.replace(/\s*\(11th edition\)/, '') ?? 'Codex datasheet';
    return { kind: 'codex', date: src[1], label: `${codex} (Wahapedia)`, ...printed };
  }
  const slate = dcUnit?.game_version?.dataslate ?? null;
  const gv = (dc.RAW_DATA.gameVersions ?? []).find(g => g.dataslate === slate);
  // points and weapon profiles from a newer release (applyErrata); the abilities are the bundle's unless printed ones are known
  const err = /^40kdc-([\d.]+)@(\d{4}-\d{2}-\d{2})$/.exec(dcUnit?.errata ?? '');
  if (err) return { kind: 'errata', date: err[2], label: `40kdc ${err[1]} points${printed ? '' : ' and weapon profiles'}`, note: `abilities: 40kdc ${dc.DATASET_VERSION}, ${fmtDataDate(gv?.effective_date)}`, ...printed };
  return { kind: 'base', date: gv?.effective_date ?? null, label: `40kdc ${dc.DATASET_VERSION}: ${SLATE_LABEL[slate] ?? gv?.label ?? 'dataset'}`, ...printed };
}

/** The newest date in the whole rules data (dataset snapshots and codex datasheets). */
export function dataNewest() {
  const dates = [...(dc.RAW_DATA.gameVersions ?? []).map(g => g.effective_date)];
  for (const u of dc.RAW_DATA.units ?? []) { const m = /@(\d{4}-\d{2}-\d{2})$/.exec(u.source ?? u.errata ?? ''); if (m) dates.push(m[1]); }
  return dates.filter(Boolean).sort().pop() ?? null;
}

/** Provenance and points check of an army, worked out once per set of units. */
const DATA_CACHE = new WeakMap();   // army.units (replaced when attachments change) -> { prov, pts }
export function armyData(army) {
  let d = DATA_CACHE.get(army.units);
  if (!d) { d = { prov: dataProvenance(army), pts: pointsCheck(army) }; DATA_CACHE.set(army.units, d); }
  return d;
}

/** The rules data behind an army: per datasheet, and grouped (newest first). */
export function dataProvenance(army) {
  const units = [];
  for (const cu of army.units) for (const m of cu.members) units.push({ unit: cu.key, name: m.dcUnit.name, ...recordStamp(m.dcUnit) });
  const by = new Map();
  for (const u of units) {
    const k = `${u.label}|${u.date}`;
    if (!by.has(k)) by.set(k, { kind: u.kind, label: u.label, date: u.date, note: u.note ?? null, count: 0, names: [] });
    const g = by.get(k); g.count++; g.names.push(u.name);
  }
  const groups = [...by.values()].sort((a, b) => String(b.date ?? '').localeCompare(String(a.date ?? '')));
  const dates = units.map(u => u.date).filter(Boolean).sort();
  return { dataset: dc.DATASET_VERSION, units, groups, oldest: dates[0] ?? null, newest: dates[dates.length - 1] ?? null };
}

/**
 * What the list says a unit costs, its enhancement included. Importers differ: the GW app's unit header already
 * includes the enhancement (enhancement_points null), the New Recruit / WTC text gives the unit price and the
 * enhancement apart ("Telemon Heavy Dreadnought (310 pts)" + "Enhancement: Augury Uplink (+30 pts)" is stored as
 * 280 + 30), as the list builder does (store.js: points + enhancement_points).
 */
export const listedPoints = (ru) => (ru.points == null ? null : ru.points + (ru.enhancement_points ?? 0));

/**
 * The points in the pasted list against the rules data: the datasheet at its
 * size (any of its price steps for a 1st, 2nd, 3rd... copy), its priced
 * wargear and its enhancement. A unit with no points in the list, or with an
 * enhancement the data does not know, is not checked.
 */
/**
 * A list's prices against the rules data today (after a points update): each unit's listed price and what it costs
 * now (its copy of the datasheet counted in list order, its wargear and its enhancement), the totals, and the limit.
 * -> { listed, now, limit, over, changed: [{ name, list, now }], unknown: n (units the data cannot price) }
 */
export function listPointsNow(army) {
  const out = { listed: 0, now: 0, limit: army.roster.points?.declared_limit ?? null, changed: [], unknown: 0 };
  const copies = new Map();
  for (const ru of army.roster.units ?? []) {
    const listed = listedPoints(ru);
    out.listed += listed ?? 0;
    const id = ru.ref?.id, data = id ? unitData(id, ru._unit_faction_id ?? army.roster.faction_id) : null;
    const ord = (copies.get(id) ?? 0) + 1;
    copies.set(id, ord);
    let now = NaN;
    if (data) { try { now = unitBasePoints(data, ru.model_count ?? 1, countsOf(ru), ord); } catch { /* no price for this size */ } }
    const enhId = ru.enhancement?.id ?? ru.enhancement?.ref?.id ?? null;
    const enh = enhId ? (dc.RAW_DATA.enhancements ?? []).find(e => e.id === enhId) : null;
    if (!Number.isFinite(now) || (ru.enhancement && !Number.isFinite(enh?.cost))) { out.unknown++; out.now += listed ?? 0; continue; }
    now += enh?.cost ?? 0;
    out.now += now;
    if (listed != null && listed !== now) out.changed.push({ name: ru.ref?.raw_name ?? id, list: listed, now });
  }
  out.over = out.limit != null && out.now > out.limit;
  return out;
}

export function pointsCheck(army) {
  const out = { checked: 0, mismatches: [] };
  for (const cu of army.units) for (const m of cu.members) {
    const ru = m.ru;
    if (ru.points == null) continue;
    const data = unitData(m.dcUnit.id, m.factionId ?? army.roster.faction_id);
    if (!data) continue;
    const enhId = ru.enhancement?.id ?? ru.enhancement?.ref?.id ?? null;
    const enh = enhId ? (dc.RAW_DATA.enhancements ?? []).find(e => e.id === enhId) : null;
    if (ru.enhancement && (!enh || !Number.isFinite(enh.cost))) continue;
    const want = new Set();
    for (let ordinal = 1; ordinal <= 4; ordinal++) {
      let pts = NaN;
      try { pts = unitBasePoints(data, ru.model_count ?? 1, countsOf(ru), ordinal); } catch { /* no price for this size */ }
      if (Number.isFinite(pts) && pts > 0) want.add(pts + (enh?.cost ?? 0));
    }
    if (!want.size) continue;
    out.checked++;
    if (!want.has(listedPoints(ru))) {
      out.mismatches.push({ unit: cu.key, name: m.dcUnit.name, models: ru.model_count ?? 1, list: listedPoints(ru), data: [...want].sort((a, b) => a - b),
        enhancement: enh ? { name: enh.name, cost: enh.cost } : null, ...recordStamp(m.dcUnit) });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Import

/**
 * A list from the game's army store (a game army file) as list text for importArmy. Two ways, the better one kept:
 * the Army Builder's converter (game file -> roster -> WTC text: exact when it knows every datasheet, it keeps the
 * loadout per model), and the file written out line by line (gamelists.gameArmyText: for the units the builder's
 * converter cannot place, e.g. the Space Wolves datasheets). Better = more units recognised, then more units whose
 * points match the rules data, then fewer import notes. -> { text, how, units, recognised, pointsOk, checked }
 */
export function gameArmyToText(json, name = '') {
  const tries = [];
  try {
    const { roster } = importGameObject(json, { name });
    // the converter prices each unit again (a second copy at the first copy's price): keep the file's price
    const metas = Object.values(json?.units ?? {}).map(u => u?.meta).filter(m => m?.name);
    if (metas.length === roster.units.length) {
      roster.units.forEach((ru, k) => {
        const p = Number(metas[k].points);
        if (Number.isFinite(p) && p > 0 && looseName(metas[k].name) === looseName(ru.ref?.raw_name ?? metas[k].name)) ru.points = p - (ru.enhancement_points ?? 0);
      });
    }
    const t = dc.exportRoster(roster, 'newrecruit-wtc-full', ds);
    tries.push({ how: 'builder', text: typeof t === 'string' ? t : String(t?.text ?? t) });
  } catch (e) { console.log('[calc] game list: the builder\'s converter failed:', e.message); }
  try { tries.push({ how: 'lines', text: gameArmyText(json, name) }); } catch (e) { console.log('[calc] game list: line by line failed:', e.message); }
  // the file's enhancements, to count how many each way keeps (the points check alone cannot tell once the points
  // have changed since the file was written: a way that drops an enhancement can then match the data by chance)
  const fileEnh = Object.values(json?.units ?? {}).flatMap(u => (u?.meta?.enhancements ?? []).map(e => looseName(typeof e === 'string' ? e : e?.name ?? '')));
  let best = null;
  for (const t of tries) {
    let army;
    try { army = importArmy(t.text); } catch { continue; }
    const pc = pointsCheck(army);
    const left = [...fileEnh];
    for (const u of army.roster.units) { const i = left.indexOf(looseName(u.enhancement?.raw_name ?? u.enhancement?.name ?? '')); if (i >= 0) left.splice(i, 1); }
    const r = { ...t, units: army.roster.units.length, recognised: army.roster.units.filter(u => u.ref?.id).length, enhancements: fileEnh.length - left.length, pointsOk: pc.checked - pc.mismatches.length, checked: pc.checked, notes: army.warnings.length };
    const better = (a, b) => (a.recognised - b.recognised) || (a.enhancements - b.enhancements) || (a.pointsOk - b.pointsOk) || (b.notes - a.notes);
    if (!best || better(r, best) > 0) best = r;
  }
  if (!best) throw new Error('This army could not be read.');
  console.log(`[calc] game list "${name}": ${best.how}, ${best.recognised}/${best.units} units recognised, points ${best.pointsOk}/${best.checked}`);
  return best;
}

/** An army read in the calculator as a game army file (the Army Builder's converter, as its "Save to cloud"). */
export function armyToGame(army, today = new Date()) {
  const createdDate = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  const { army: game, warnings } = conv.rosterToGame(army.roster, { createdDate });
  return { game, warnings: warnings ?? [] };
}

export function importArmy(text) {
  const { roster, report } = importText(text);
  const attachments = defaultAttachments(roster);
  const units = combatUnits(roster, attachments);
  const unresolved = (roster.units ?? []).filter(u => !u.ref?.id).map(u => u.ref?.raw_name ?? '?');
  return {
    roster,
    faction: roster.faction_id ? factionName(roster.faction_id) : 'Unknown faction',
    name: roster.name || 'Army',
    defaultAttachments: attachments,
    attachments,
    units,
    warnings: [...(report?.warnings ?? []), ...unresolved.map(n => `unit not recognised: ${n}`)],
  };
}

// ---- Practice deployment: no opponent. The other side of the table is an army with no units, so the Board,
// its layouts and missions and the saved plans library open with one list only. Its "list" is this line.
export const PRACTICE_TEXT = '# Practice: no opponent';
export const isPracticeText = (text) => String(text ?? '').trim() === PRACTICE_TEXT;
/** The empty stand-in opponent of a practice deployment (no units; its Force Disposition is picked on the Board). */
export function practiceArmy() {
  const roster = { name: 'Practice', faction_id: null, units: [] };
  return { roster, faction: 'No opponent', name: 'Practice', practice: true, defaultAttachments: {}, attachments: {}, units: [], warnings: [] };
}

/** Re-derive the combat units after the player changes who is attached to whom. */
export function setAttachments(army, attachments) {
  army.attachments = attachments;
  army.units = combatUnits(army.roster, attachments);
  return army;
}

function resolveUnit(roster, ru) {
  if (!ru.ref?.id) return null;
  const found = conv.findUnitById(roster.faction_id, ru.ref.id);
  return found ? { dcUnit: found.unit, factionId: found.factionId } : null;
}

function isCharacter(dcUnit) {
  return (dcUnit.keywords ?? []).some(k => /^character$/i.test(k));
}
/** Is this model of a CHARACTER datasheet a CHARACTER model? (All of them, unless the datasheet prints the keyword for some: character_models.) */
function isCharacterModel(dcUnit, modelName) {
  const only = dcUnit?.character_models;
  if (!only?.length) return true;
  const key = (x) => String(x ?? '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
  const n = key(modelName);
  return only.some(c => { const k = key(c); return k === n || k.includes(n) || n.includes(k); });
}

function rosterParts(roster) {
  const parts = [];
  (roster.units ?? []).forEach((ru, i) => {
    const r = resolveUnit(roster, ru);
    if (r) parts.push({ index: i, ru, ...r });
  });
  return parts;
}

/** 'leader' | 'support' for a character that can be attached, else null. */
export function attachRole(part) {
  if (eligibleBodyguardIds(part).size === 0) return null;
  // the printed datasheet says which it is (24.34 Support, 24.23 Leader)
  const core = printedAbilities(part.dcUnit)?.c ?? [];
  const printed = core.includes('Support') && !core.includes('Leader') ? 'support' : core.includes('Leader') ? 'leader' : null;
  if (part.ru.leader_attachment?.role === 'support') return 'support';
  return printed ?? (part.dcUnit.attachment_role === 'support' ? 'support' : 'leader');
}

/** Datasheet ids this character may join (Leader list + enhancement grants). */
function eligibleBodyguardIds(part) {
  const la = (dc.RAW_DATA.leaderAttachments ?? []).filter(x => x.leader_id === part.dcUnit.id);
  const ids = new Set(la.flatMap(x => x.eligible_bodyguard_ids ?? []));
  const enhId = part.ru.enhancement?.id ?? part.ru.enhancement?.ref?.id;
  if (enhId) for (const b of (dc.RAW_DATA.enhancements ?? []).find(x => x.id === enhId)?.attachment_bodyguard_ids ?? []) ids.add(b);
  return ids;
}

/**
 * Attachments as listed in the imported army: { [characterRosterIndex]: bodyguardRosterIndex }.
 * (GW app "Attached as" blocks; other formats usually carry none.)
 */
export function defaultAttachments(roster) {
  const parts = rosterParts(roster);
  const out = {};
  const used = new Map(); // bodyguard index -> Set(roles)
  for (const p of parts) {
    const bgId = p.ru.leader_attachment?.bodyguard_ref?.id;
    if (!bgId) continue;
    const role = p.ru.leader_attachment?.role === 'support' ? 'support' : 'leader';
    const bg = parts.find(q => q.ru.ref.id === bgId && q !== p && !q.ru.leader_attachment && !used.get(q.index)?.has(role));
    if (!bg) continue;
    if (!used.has(bg.index)) used.set(bg.index, new Set());
    used.get(bg.index).add(role);
    out[p.index] = bg.index;
  }
  return out;
}

/**
 * What an enhancement gives the bearer's whole unit, from wording like Wolf-Touched:
 * "This unit has: • Wulfen. • +2" M."  -> { keywords: ['WULFEN'], move: 2 }
 * (only the plain "This unit has:" form: one that starts with a condition is left alone)
 */
export function enhancementGrants(ru) {
  const out = { keywords: [], move: 0, name: null };
  const eid = ru?.enhancement?.id ?? ru?.enhancement?.ref?.id;
  const e = eid ? (dc.RAW_DATA.enhancements ?? []).find(x => x.id === eid) : null;
  const m = String(enhancementText(e).text ?? '').replace(/\s+/g, ' ').match(/(?:^|\. )This unit has:\s*•(.*)$/);
  if (!m) return out;
  out.name = e.name;
  for (const b of m[1].split('•').map(s => s.trim().replace(/\.$/, ''))) {
    const mv = b.match(/^\+(\d+)" M$/);
    if (mv) out.move += Number(mv[1]);
    else if (/^[A-Z][A-Za-z’' -]{2,30}$/.test(b) && !/\b(has|have|can|when|if|strike|operative|stealth|scouts|infiltrators)\b/i.test(b)) out.keywords.push(b.toUpperCase());
  }
  return out;
}

/**
 * Attachments to suggest when a list does not say who leads which unit: every character that is not attached yet
 * goes to a unit on its Leader list with that slot (Leader / Support) free. The characters with the fewest
 * possible units go first; a Leader prefers a unit with no character yet, a Support one that already has a
 * Leader (the GW pairing: Logan Grimnar + Ancient in Terminator Armour with the Terminators); then the unit
 * with the most points. Keeps the attachments already made. -> { [characterIndex]: bodyguardIndex }
 */
export function suggestAttachments(army) {
  const parts = rosterParts(army.roster);
  const att = { ...(army.attachments ?? {}) };
  const roleOf = new Map(parts.map(p => [p.index, attachRole(p)]));
  const bodyguards = parts.filter(p => !roleOf.get(p.index) && !isCharacter(p.dcUnit));
  const chars = parts.filter(p => roleOf.get(p.index) && att[p.index] == null)
    .map(p => ({ p, role: roleOf.get(p.index), ids: eligibleBodyguardIds(p) }))
    .map(c => ({ ...c, n: bodyguards.filter(b => c.ids.has(b.dcUnit.id)).length }))
    .filter(c => c.n > 0)
    // leaders before supports (a support goes where a leader is), then the least choice first
    .sort((a, b) => (a.role === 'support') - (b.role === 'support') || a.n - b.n || a.p.index - b.p.index);
  const on = (bi) => Object.entries(att).filter(([, x]) => x === bi).map(([ci]) => roleOf.get(Number(ci)));
  const pts = (p) => listedPoints(p.ru) ?? 0;
  for (const c of chars) {
    const free = bodyguards.filter(b => c.ids.has(b.dcUnit.id) && !on(b.index).includes(c.role));
    if (!free.length) continue;
    const score = (b) => {
      const here = on(b.index);
      return [c.role === 'leader' ? (here.length ? 0 : 1) : (here.includes('leader') ? 1 : 0), pts(b)];
    };
    free.sort((a, b) => { const x = score(a), y = score(b); return (y[0] - x[0]) || (y[1] - x[1]) || (a.index - b.index); });
    att[c.p.index] = free[0].index;
  }
  return att;
}

// ---- transports: who can embark, and how many spaces they take (rules data: transport_capacity)
const kwSet = (dcUnit) => new Set([...(dcUnit.keywords ?? []), ...(dcUnit.faction_keywords ?? [])].map(k => String(k).toUpperCase()));
/** Does a unit with these keywords have every keyword in the phrase? ("Adeptus Astartes Infantry": ADEPTUS ASTARTES + INFANTRY) */
function hasAllKeywords(kws, phrase) {
  let rest = ` ${String(phrase).toUpperCase().replace(/\s+/g, ' ').trim()} `;
  for (const k of [...kws].sort((a, b) => b.length - a.length)) while (rest.includes(` ${k} `)) rest = rest.replace(` ${k} `, ' ');
  return rest.trim() === '';
}
/**
 * The transport in a combat unit, or null: { name, capacity, phrase (who may embark, from the datasheet text; null =
 * not given: Infantry of the same army is assumed), exclude: [keyword phrases], multipliers: [{ keyword, spaces }] }.
 */
export function transportOf(cu) {
  const m = cu?.members?.find(x => x.dcUnit.transport_capacity?.capacity);
  if (!m) return null;
  const tc = m.dcUnit.transport_capacity, text = tc.rules_text ?? '';
  const phrase = /transport capacity of \d+ (.+?) models?\b/i.exec(text)?.[1] ?? null;
  const cannot = /cannot transport ([^.]+?) models?\b/i.exec(text)?.[1]?.split(/\s*\/\s*|\s*,\s*|\s+or\s+/) ?? [];
  return { name: m.dcUnit.name, capacity: tc.capacity, phrase, exclude: [...new Set([...(tc.exclusion_keywords ?? []), ...cannot].filter(Boolean))],
    multipliers: tc.multipliers ?? [], faction: m.dcUnit.faction_id, text };
}
/** Can combat unit `cu` embark in transport `tr` (transportOf)? -> { ok, spaces, why } */
export function passengerCheck(tr, cu) {
  if (!tr || !cu) return { ok: false, spaces: 0, why: 'not a transport' };
  let spaces = 0;
  for (const m of cu.members) {
    const kws = kwSet(m.dcUnit);
    if (kws.has('VEHICLE') || kws.has('MONSTER')) return { ok: false, spaces: 0, why: `${m.dcUnit.name} is a ${kws.has('VEHICLE') ? 'Vehicle' : 'Monster'}` };
    const ex = tr.exclude.find(e => hasAllKeywords(kws, e));
    if (ex) return { ok: false, spaces: 0, why: `${tr.name} cannot transport ${ex} models` };
    if (tr.phrase ? !hasAllKeywords(kws, tr.phrase) : !(kws.has('INFANTRY') && m.dcUnit.faction_id === tr.faction))
      return { ok: false, spaces: 0, why: tr.phrase ? `only ${tr.phrase} models` : 'only Infantry of this army (the rules data names no other)' };
    const mult = Math.max(1, ...tr.multipliers.filter(x => hasAllKeywords(kws, x.keyword)).map(x => x.spaces));
    spaces += (m.ru.model_count ?? 1) * mult;
  }
  return { ok: true, spaces, why: null };
}

/** Roster -> combat units. A bodyguard and the characters attached to it are one unit. */
export function combatUnits(roster, attachments = defaultAttachments(roster)) {
  const parts = rosterParts(roster);
  const byIndex = new Map(parts.map(p => [p.index, p]));
  const taken = new Set();
  const attachedTo = new Map(); // bodyguard index -> [character parts]
  for (const [ci, bi] of Object.entries(attachments ?? {})) {
    const c = byIndex.get(Number(ci)), b = byIndex.get(Number(bi));
    if (!c || !b || c === b) continue;
    if (!attachedTo.has(b.index)) attachedTo.set(b.index, []);
    attachedTo.get(b.index).push(c);
    taken.add(c.index);
  }
  const seen = new Map();
  const out = [];
  for (const p of parts) {
    if (taken.has(p.index)) continue;
    const leaders = attachedTo.get(p.index) ?? [];
    const members = [
      ...leaders.map(l => ({ ...l, role: 'leader', attachRole: attachRole(l) ?? 'leader' })),
      { ...p, role: leaders.length ? 'bodyguard' : 'single' },
    ];
    const baseName = [...leaders.map(l => l.dcUnit.name), p.dcUnit.name].join(' + ');
    const n = (seen.get(baseName) ?? 0) + 1;
    seen.set(baseName, n);
    const keywords = new Set();
    for (const m of members) for (const k of [...(m.dcUnit.keywords ?? []), ...(m.dcUnit.faction_keywords ?? []), ...enhancementGrants(m.ru).keywords]) keywords.add(k.toUpperCase());
    out.push({
      key: `u${p.index}`,
      index: p.index,
      baseName,
      name: baseName + (n > 1 ? ` (${n})` : ''),
      members,
      keywords: [...keywords],
      models: members.reduce((s, m) => s + (m.ru.model_count ?? 1), 0),
      points: members.reduce((s, m) => s + (listedPoints(m.ru) ?? 0), 0),
      // a lone character that could join a unit
      canJoin: !leaders.length && attachRole(p) != null,
      // a non-character unit that characters can join
      canHost: !isCharacter(p.dcUnit),
    });
  }
  // label duplicates "(1)" too once a "(2)" exists
  for (const u of out) if (seen.get(u.name) > 1) u.name += ' (1)';
  return out;
}

/** Short display name of a roster unit, numbered when the army has several. */
export function rosterUnitLabel(army, index) {
  const parts = rosterParts(army.roster);
  const p = parts.find(x => x.index === index);
  if (!p) return '?';
  const same = parts.filter(x => x.dcUnit.id === p.dcUnit.id);
  return same.length > 1 ? `${p.dcUnit.name} (${same.indexOf(p) + 1})` : p.dcUnit.name;
}

/**
 * Characters that could join bodyguard roster unit `bodyguardIndex`:
 * [{index, name, role, eligible, attachedTo (roster index|null), replaces (index|null)}]
 * Eligible ones first. Ineligible characters are listed too (the dataset's
 * Leader lists can lag a new codex) — the player decides.
 */
export function attachCandidates(army, bodyguardIndex) {
  const parts = rosterParts(army.roster);
  const bg = parts.find(p => p.index === bodyguardIndex);
  if (!bg) return [];
  const att = army.attachments ?? {};
  const out = [];
  for (const p of parts) {
    const role = attachRole(p);
    if (!role || p.index === bodyguardIndex) continue;
    const cur = att[p.index] ?? null;
    if (cur === bodyguardIndex) continue; // already here
    const replaces = Object.entries(att).find(([ci, bi]) => bi === bodyguardIndex &&
      attachRole(parts.find(x => x.index === Number(ci))) === role)?.[0];
    out.push({
      index: p.index,
      name: rosterUnitLabel(army, p.index),
      role,
      eligible: eligibleBodyguardIds(p).has(bg.dcUnit.id),
      attachedTo: cur,
      replaces: replaces != null ? Number(replaces) : null,
    });
  }
  return out.sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

/** Units a lone character could join: [{index, name, eligible, replaces}]. */
export function joinCandidates(army, characterIndex) {
  const parts = rosterParts(army.roster);
  const c = parts.find(p => p.index === characterIndex);
  const role = c ? attachRole(c) : null;
  if (!role) return [];
  const ids = eligibleBodyguardIds(c);
  const att = army.attachments ?? {};
  return parts.filter(p => p.index !== characterIndex && !isCharacter(p.dcUnit) && att[characterIndex] !== p.index)
    .map(p => {
      const replaces = Object.entries(att).find(([ci, bi]) => bi === p.index && Number(ci) !== characterIndex &&
        attachRole(parts.find(x => x.index === Number(ci))) === role)?.[0];
      return { index: p.index, name: rosterUnitLabel(army, p.index), eligible: ids.has(p.dcUnit.id), replaces: replaces != null ? Number(replaces) : null };
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || a.name.localeCompare(b.name));
}

/**
 * New attachments map with `characterIndex` joined to `bodyguardIndex`
 * (null = detach). 11e: one Leader and one Support per bodyguard — a
 * character of the same role already there is detached.
 */
export function withAttachment(army, characterIndex, bodyguardIndex) {
  const parts = rosterParts(army.roster);
  const att = { ...(army.attachments ?? {}) };
  delete att[characterIndex];
  if (bodyguardIndex != null) {
    const role = attachRole(parts.find(p => p.index === characterIndex)) ?? 'leader';
    for (const [ci, bi] of Object.entries(att)) {
      if (bi === bodyguardIndex && (attachRole(parts.find(p => p.index === Number(ci))) ?? 'leader') === role) delete att[ci];
    }
    att[characterIndex] = bodyguardIndex;
  }
  return att;
}

// ---------------------------------------------------------------------------
// Model groups (per member): [{modelName, count, profile, wargear: [{id, perModel}]}]

function profileFor(dcUnit, modelName) {
  const key = normName(modelName ?? '');
  return dcUnit.profiles.find(p => normName(p.name) === key) ??
    dcUnit.profiles.find(p => key.includes(normName(p.name)) || normName(p.name).includes(key)) ??
    dcUnit.profiles[0];
}

function modelGroups(member) {
  const { ru, dcUnit } = member;
  if ((ru.loadout_groups ?? []).length) {
    return ru.loadout_groups.map(g => ({
      modelName: g.model_name,
      count: g.count,
      profile: profileFor(dcUnit, g.model_name),
      wargear: (g.wargear ?? []).filter(w => w.ref?.id).map(w => ({ id: w.ref.id, perModel: w.count ?? 1 })),
    }));
  }
  const n = ru.model_count ?? 1;
  return [{
    modelName: dcUnit.name,
    count: n,
    profile: dcUnit.profiles[0],
    // unit-wide counts: spread as "count across the unit" (perModel = total / n)
    wargear: (ru.wargear ?? []).filter(w => w.ref?.id).map(w => ({ id: w.ref.id, perModel: (w.count ?? 1) / n })),
  }];
}

// ---------------------------------------------------------------------------
// Weapons

const SUPPORTED_KW = new Set([
  'torrent', 'lethal-hits', 'sustained-hits', 'devastating-wounds', 'twin-linked', 'blast', 'cleave',
  'rapid-fire', 'melta', 'heavy', 'lance', 'ignores-cover', 'indirect-fire', 'precision', 'hazardous',
  'psychic', 'anti', 'hunter', 'pistol', 'close-quarters', 'extra-attacks', 'one-shot', 'assault',
]);

/**
 * [ANTI-non-MONSTER/VEHICLE 2+]: critical wounds on 2+ against a unit that is NEITHER (24.03 with a "non-" keyword).
 * The rules data has it in two shapes, neither of them usable as it stands: an anti with no keyword and
 * excluded_target_keywords (40kdc 1.5.1), or - cut at the slash by the import - "Anti Non-Monster 2+" followed by
 * "Anti Vehicle 2+". Both become one entry { keyword_id: 'anti', parameters: { threshold, not: [...] } }.
 */
function antiNon(keywords) {
  const out = [];
  for (let i = 0; i < keywords.length; i++) {
    const k = keywords[i];
    const p = k.parameters ?? {};
    if (k.keyword_id !== 'anti') { out.push(k); continue; }
    if (!p.target_keyword && p.excluded_target_keywords?.length) { out.push({ keyword_id: 'anti', parameters: { threshold: p.threshold, not: [...p.excluded_target_keywords] } }); continue; }
    if (/^non-/i.test(String(p.target_keyword ?? ''))) {
      const not = [String(p.target_keyword).replace(/^non-/i, '')];
      // the rest of the list the slash cut off: the anti entries that follow with the same value
      while (keywords[i + 1]?.keyword_id === 'anti' && keywords[i + 1].parameters?.threshold === p.threshold && !/^non-/i.test(String(keywords[i + 1].parameters?.target_keyword ?? ''))
        && (keywords[i + 1].parameters?.required_target_keywords_any ?? []).length <= 1) { not.push(String(keywords[i + 1].parameters.target_keyword)); i++; }
      out.push({ keyword_id: 'anti', parameters: { threshold: p.threshold, not } });
      continue;
    }
    out.push(k);
  }
  return out;
}

export function weaponKw(keywords) {
  const kw = { anti: [] };
  const tags = [];
  const unsupported = [];
  // 04.01.03: a Hunter profile "can only target units with the specified keywords". A profile
  // can name several (e.g. Monster and Vehicle): the target needs one of them.
  const hunters = [];
  // 24.01: an ability written with keywords ("[Lethal Hits: non-Monster/Vehicle]") "only applies if the
  // target unit has one or more of those keywords". limits: [{ field, any, not, label }] - field is the
  // kw field it switches (or 'anti:<KEYWORD>').
  const limits = [];
  for (const k of antiNon(keywords ?? [])) {
    const p = k.parameters ?? {};
    const id = k.keyword_id;
    const any = (p.required_target_keywords_any ?? []).map(x => String(x).toUpperCase());
    const not = (p.excluded_target_keywords ?? []).map(x => String(x).toUpperCase());
    // [ANTI-non-MONSTER/VEHICLE 2+] (antiNon): the keywords are the ability's own, not a limit beside it
    const antiNot = id === 'anti' && Array.isArray(p.not) ? p.not.map(x => String(x).toUpperCase()) : null;
    const limited = !antiNot && (any.length > 0 || not.length > 0);
    const field = { 'lethal-hits': 'lethal', 'sustained-hits': 'sustained', 'devastating-wounds': 'dev', 'twin-linked': 'twin', lance: 'lance', precision: 'precision', 'ignores-cover': 'ignoresCover', anti: `anti:${String(p.target_keyword ?? '').toUpperCase()}` }[id];
    switch (id) {
      case 'torrent': kw.torrent = true; break;
      case 'lethal-hits': kw.lethal = true; break;
      case 'sustained-hits': {
        const v = p.value ?? 1;
        if (typeof v === 'string' && /^d\d+$/i.test(v)) { kw.sustained = parseInt(v.slice(1), 10); kw.sustainedDice = true; }
        else kw.sustained = Number(v) || 1;
        break;
      }
      case 'devastating-wounds': kw.dev = true; break;
      case 'twin-linked': kw.twin = true; break;
      case 'blast': kw.blast = Number(p.value ?? 1) || 1; break;
      case 'cleave': kw.cleave = Number(p.value ?? 1) || 1; break;
      // X can be dice ("[RAPID FIRE D3]", "[RAPID FIRE D6+3]"): the engine rolls them (24.30)
      case 'rapid-fire': kw.rapidFire = typeof p.value === 'string' && /d/i.test(p.value) ? p.value.toUpperCase() : (Number(p.value ?? 1) || 1); break;
      case 'melta': kw.melta = Number(p.value ?? 2) || 2; break;
      case 'heavy': kw.heavy = true; break;
      case 'lance': kw.lance = true; break;
      case 'ignores-cover': kw.ignoresCover = true; break;
      case 'indirect-fire': kw.indirect = true; break;
      case 'precision': kw.precision = true; break;
      case 'hazardous': kw.hazardous = true; break;
      case 'psychic': kw.psychic = true; break;
      case 'anti':
        if (antiNot) kw.anti.push({ not: antiNot, threshold: Number(p.threshold ?? 4) });
        else kw.anti.push({ keyword: String(p.target_keyword ?? '').toUpperCase(), threshold: Number(p.threshold ?? 4) });
        break;
      case 'hunter': { const h = String(p.target_keyword ?? '').toUpperCase(); if (h && !hunters.includes(h)) hunters.push(h); break; }
      case 'assault': kw.assault = true; break;
      case 'pistol': kw.pistol = true; break;
      case 'close-quarters': kw.cq = true; break;
      case 'extra-attacks': kw.extraAttacks = true; break;
      case 'one-shot': kw.oneShot = true; break;
      default: break;
    }
    const words = (xs) => xs.map(x => x.charAt(0) + x.slice(1).toLowerCase()).join('/');
    const label = (antiNot ? `Anti-non-${antiNot.map(x => x.toLowerCase()).join('/')} ${p.threshold ?? 4}+`
      : id === 'anti' ? `Anti-${String(p.target_keyword ?? '').toLowerCase()} ${p.threshold ?? 4}+`
      : id.replace(/-/g, ' ') + (p.value != null ? ` ${p.value}` : '') + (id === 'hunter' && p.target_keyword ? ` (${p.target_keyword})` : ''))
      + (limited ? `: ${any.length ? `${words(any)} only` : `not ${words(not)}`}` : '');
    tags.push(label);
    if (limited && field) limits.push({ field, any, not, label });
    if (!SUPPORTED_KW.has(id) || (limited && !field)) unsupported.push(label);
  }
  return { kw, tags, unsupported, hunters, hunter: hunters[0] ?? null, limits };
}

/**
 * A weapon's abilities against one target: those limited to other targets are switched off (24.01).
 * -> { kw, off: [labels of the abilities that do not apply] }
 */
export function limitKw(kw, limits, targetKeywords) {
  if (!limits?.length || !targetKeywords) return { kw, off: [] };
  const has = (k) => targetKeywords.has(k);
  const out = { ...kw, anti: [...(kw.anti ?? [])] };
  const off = [];
  for (const l of limits) {
    if ((!l.any.length || l.any.some(has)) && !l.not.some(has)) continue;
    off.push(l.label);
    if (l.field.startsWith('anti:')) out.anti = out.anti.filter(a => String(a.keyword).toUpperCase() !== l.field.slice(5));
    else if (l.field === 'sustained') { out.sustained = 0; out.sustainedDice = false; }
    else out[l.field] = false;
  }
  return { kw: out, off };
}

/**
 * The profiles of one weapon of a datasheet. A weapon record of the rules data is shared by the datasheets that
 * carry it; where a datasheet prints the weapon otherwise (abilities-11e.mjs WEAPONS_11E: its range, A, BS / WS, S,
 * AP, D, abilities as printed now), that datasheet's numbers are used.
 */
function weaponProfiles(factionId, weaponId, dcUnit = null) {
  const w = conv.wres.resolve(factionId, weaponId);
  if (!w) return [];
  const printed = dcUnit ? WEAPONS_11E[`${dcUnit.faction_id}::${dcUnit.id}`]?.[weaponId] : null;
  return w.profiles.map((prof, pi) => {
    const o = printed?.[pi] ?? null;
    const melee = prof.range === 'Melee';
    const { kw, tags, unsupported, hunters, limits } = weaponKw(o?.[6] ?? prof.keywords);
    const skill = o ? o[2] : melee ? prof.stats.WS : prof.stats.BS;
    const range = o ? o[0] : prof.range;
    return {
      weaponId,
      profileIndex: pi,
      profileCount: w.profiles.length,
      name: w.profiles.length > 1 ? `${w.name} – ${prof.name}` : w.name,
      melee,
      range: melee ? 'Melee' : `${range}"`,
      A: String(o ? o[1] : prof.stats.A),
      skill: skill == null || skill === 'N/A' ? null : Number(skill),
      S: Number(o ? o[3] : prof.stats.S),
      AP: Number(o ? o[4] : prof.stats.AP) || 0,
      D: String(o ? o[5] : prof.stats.D),
      kw, tags, unsupported, hunters, limits,
      ...(o ? { printed: true } : {}),
    };
  });
}

function profileLine(p) {
  const sk = p.skill == null ? '' : ` ${p.melee ? 'WS' : 'BS'}${p.skill}+`; // torrent: no BS (auto-hits)
  return `A${p.A}${sk} S${p.S} AP${p.AP} D${p.D}`;
}

const upperKw = (k) => String(k ?? '').toUpperCase();
const orWords = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} or ${xs[xs.length - 1]}` : String(xs[0] ?? ''));
const titleWord = (s) => s.charAt(0) + s.slice(1).toLowerCase();

/**
 * Weapon rows for an attacking combat unit in `phase` ('shooting' | 'fight').
 * Each row is one weapon profile of one datasheet in the unit:
 *   { id, label, member, stats, range, ...profile, max, count, blocked, usable,
 *     wkey, extra, cq, parts: [{ g, n }] }
 * `max` is the number of those weapons in the unit; `count` the number that
 * attack. The array also carries `groups` ([{ id, count, vm }]: the groups of
 * identical models) and `shooting` (the shooting type), which choose.mjs needs.
 *
 * What can attack (the rules are quoted in choose.mjs):
 *  - fight: per model, every EXTRA ATTACKS weapon plus ONE other melee weapon;
 *  - shooting: every ranged weapon, but a model that is not a MONSTER / VEHICLE
 *    shoots its CLOSE-QUARTERS / PISTOL weapons or its other weapons;
 *  - a weapon with several profiles uses one of them; a Hunter profile only
 *    against a unit with one of its keywords;
 *  - opts.shooting 'assault' (the unit advanced): only ASSAULT weapons;
 *    'cq' (the unit is engaged, 10.06): only CLOSE-QUARTERS weapons, MONSTER / VEHICLE
 *    models excepted; no BLAST weapon at a unit it is engaged with. opts.cqOther:
 *    it shoots at a unit it is NOT engaged with - only MONSTER / VEHICLE models may;
 *  - opts.targetEngaged (an engaged MONSTER / VEHICLE): no BLAST weapons (17.03);
 *  - an ability limited to targets with (or without) a keyword is off against
 *    other targets (24.01): row.kw is what applies, row.tagsOff what does not.
 *
 * `count` here is the first guess from the quick analytic value (no engine):
 * right whenever there is nothing to choose. With a target and its set-up the
 * page and the worker choose with the engine (choiceProblem + choose.mjs).
 */
export function attackerRows(cu, phase, target = null, opts = {}) {
  const rows = new Map();
  const groups = [];
  const tgtKeywords = target ? new Set((target.keywords ?? []).map(upperKw)) : null;
  const fight = phase !== 'shooting';
  const shooting = fight ? 'normal' : (opts.shooting ?? 'normal');
  const blockedWhy = (p, vm) => {
    if (p.hunters.length && tgtKeywords && !p.hunters.some(h => tgtKeywords.has(h))) return `Hunter profile: only targets ${orWords(p.hunters.map(titleWord))} units`;
    if (!fight && shooting === 'assault' && !p.kw.assault) return 'After an advance only Assault weapons shoot';
    if (!fight && shooting === 'cq' && !vm && opts.cqOther) return 'Engaged: it can only shoot a unit it is engaged with';
    if (!fight && shooting === 'cq' && !vm && !(p.kw.cq || p.kw.pistol)) return 'Engaged: only Close-quarters weapons shoot';
    if (!fight && shooting === 'cq' && !opts.cqOther && p.kw.blast) return 'Blast weapons cannot target a unit this unit is engaged with';
    if (!fight && opts.targetEngaged && p.kw.blast) return 'Blast weapons cannot target an engaged unit';
    return null;
  };
  const multi = cu.members.length > 1;
  for (const member of cu.members) {
    const vm = (member.dcUnit.keywords ?? []).some(k => /^(monster|vehicle)$/i.test(k));
    modelGroups(member).forEach((g, gi) => {
      const gid = `${member.index}.${gi}`;
      let any = false;
      for (const wg of g.wargear) {
        const n = Math.round(wg.perModel * g.count);
        if (n <= 0) continue;
        for (const p of weaponProfiles(member.factionId, wg.id, member.dcUnit)) {
          if (p.melee !== fight) continue;
          any = true;
          const key = `${member.index}:${p.weaponId}:${p.profileIndex}`;
          let row = rows.get(key);
          if (!row) {
            const blocked = blockedWhy(p, vm);
            const lim = limitKw(p.kw, p.limits, tgtKeywords);
            row = {
              id: key,
              member: member.dcUnit.name,
              label: (multi && member.role === 'leader' ? `${member.dcUnit.name}: ` : '') + p.name,
              stats: profileLine(p),
              range: p.range,
              ...p,
              kw: lim.kw, tagsOff: lim.off,
              wkey: `${member.index}:${p.weaponId}`,
              lead: member.role === 'leader',        // an attached character's weapon
              extra: !!p.kw.extraAttacks,
              cq: !!(p.kw.cq || p.kw.pistol),
              vm,                                    // a MONSTER / VEHICLE model's weapon (10.06)
              max: 0, count: 0,
              blocked,
              // a Hunter profile is never the first guess while the target is not known
              usable: !blocked && !(p.hunters.length && !tgtKeywords),
              parts: [],
            };
            rows.set(key, row);
          }
          row.max += n;
          const part = row.parts.find(x => x.g === gid);
          if (part) part.n += n; else row.parts.push({ g: gid, n });
        }
      }
      if (any) groups.push({ id: gid, count: g.count, vm });
    });
  }
  const out = [...rows.values()].filter(r => r.max > 0);
  const counts = solveCounts({ phase: fight ? 'fight' : 'shooting', shooting, groups, rows: out }, (r) => quickStat(r, target ?? {}));
  for (const r of out) r.count = r.usable ? (counts[r.id] ?? 0) : 0;
  out.groups = groups;
  out.shooting = shooting;
  return out;
}

/** Weapon row -> engine weapon. */
export function engineWeapon(row) {
  return {
    name: row.label, count: row.count, melee: row.melee,
    A: row.A, skill: row.skill, S: row.S, AP: row.AP, D: row.D,
    kw: row.kw,
    ...(row.lead ? { lead: true } : {}),
    ...(row.vm ? { vm: true } : {}),
  };
}

/**
 * Battle-shock after an attack (08.03, 01.06, 01.07): the unit's best Leadership, its starting strength
 * (attached leaders included, 01.02.01) and the wounds of a single-model unit.
 * -> { ld, start, single: W of the one model or 0 }
 */
export function shockFacts(cu) {
  const lds = cu.members.flatMap(m => (m.dcUnit.profiles ?? []).map(p => parseInt(p.Ld, 10))).filter(n => n > 0);
  const single = cu.models === 1 ? parseInt(cu.members[0].dcUnit.profiles?.[0]?.W, 10) || 0 : 0;
  return { ld: lds.length ? Math.min(...lds) : 7, start: cu.models, single };
}

export function allVehicleMonster(cu) {
  return cu.members.every(m => (m.dcUnit.keywords ?? []).some(k => /^(monster|vehicle)$/i.test(k)));
}

// ---------------------------------------------------------------------------
// Abilities (display) and defender rules (auto-detected, toggleable)

// ---------------------------------------------------------------------------
// The abilities as printed (abilities-11e.mjs, tools/gen-calc-abilities.mjs).
// The rules data carries most unit abilities as structured records made before the 11th edition was out, and
// their text is put together from that structure - it is not the rule. Where the datasheet is in Wahapedia's
// export, its printed core abilities and datasheet / wargear abilities replace the rules data's.

/** The printed abilities of a datasheet: { s (the printing), c [core], f [army rules], a [[name, kind, text index]] } | null. */
export function printedAbilities(dcUnit) {
  return dcUnit ? ABILITIES_11E_UNITS[`${dcUnit.faction_id}::${dcUnit.id}`] ?? null : null;
}
export const PRINTED_ABILITIES_ASOF = ABILITIES_11E_ASOF.slice(0, 10);
/** The id the rules data gives a core ability: "Feel No Pain 5+" -> feel-no-pain-5, 'Scouts 6"' -> scouts-6, "Deadly Demise D6+2" -> deadly-demise-d6-2. */
export const coreAbilityId = (name) => String(name ?? '').toLowerCase().replace(/\(.*?\)/g, '').replace(/["+]+(?=\s|$)/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const abilityKey = (name) => String(name ?? '').replace(/\(.*?\)/g, '').toUpperCase().normalize('NFD').replace(/[^A-Z0-9]+/g, '');

/** The printed rules of a detachment: { r: [[name, text index]], e: { enhancement id: text index } } | null. */
function printedDetachment(rec) {
  return rec ? DETACHMENTS_11E[`${rec.faction_id}::${rec.id}`] ?? null : null;
}
/** An enhancement's text: as printed where the export has its detachment, else the rules data's. */
function enhancementText(e) {
  const det = e ? (dc.RAW_DATA.detachments ?? []).find(d => d.id === e.detachment_id) : null;
  const ti = printedDetachment(det)?.e?.[e?.id];
  return ti != null ? { text: ABILITIES_11E_TEXTS[ti] ?? '', official: true } : { text: e?.rules_text ?? '', official: false };
}
/** An army rule's printed text, by its name ("Oath of Moment", "Waaagh!"), for a faction (or its parent). */
function printedArmyRule(factionId, name) {
  const facs = dc.RAW_DATA.factions ?? [];
  const parent = facs.find(x => x.id === factionId)?.parent_faction_id;
  for (const f of [factionId, parent]) {
    const hit = (ARMY_RULES_11E[f] ?? []).find(([n]) => abilityKey(n) === abilityKey(name));
    if (hit) return ABILITIES_11E_TEXTS[hit[1]] ?? null;
  }
  return null;
}

/** The ids of a datasheet's abilities, the core ones as printed. */
function abilityIdsOf(dcUnit, factionId = dcUnit?.faction_id) {
  const ids = (dcUnit?.ability_ids ?? []).map(String);
  const p = printedAbilities(dcUnit);
  if (!p) return ids;
  return [...ids.filter(id => conv.ares.resolve(factionId, id)?.ability_type !== 'core'), ...printedCore(dcUnit).map(coreAbilityId)];
}
/** The printed core abilities of a datasheet, with its Damaged threshold ("Damaged 4": the datasheet's "Damaged: 1-4 wounds remaining"). */
function printedCore(dcUnit) {
  const c = [...(printedAbilities(dcUnit)?.c ?? [])];
  if (dcUnit?.damaged_at && !c.some(x => /^Damaged\b/i.test(x))) c.push(`Damaged ${dcUnit.damaged_at}`);
  return c;
}

function abilityRecords(member) {
  const out = [];
  const p = printedAbilities(member.dcUnit);
  const own = [];
  for (const aid of member.dcUnit.ability_ids ?? []) {
    const a = conv.ares.resolve(member.factionId, aid);
    if (!a) continue;
    if (p && (a.ability_type === 'core' || a.ability_type === 'unit' || a.ability_type === 'wargear')) { own.push({ id: aid, a }); continue; }
    // the army rule as printed
    const army = a.ability_type === 'faction' ? printedArmyRule(member.dcUnit.faction_id, a.name) : null;
    out.push({ id: aid, name: a.name, type: a.ability_type, text: army ?? conv.safeDescribe(a), record: a, ...(army || a.rules_text ? { official: true } : {}) });
  }
  if (p) {
    for (const name of printedCore(member.dcUnit)) {
      const id = coreAbilityId(name);
      const a = conv.ares.resolve(member.factionId, id);
      out.push({ id, name, type: 'core', text: a ? conv.safeDescribe(a) : name, record: a ?? { ability_id: id, name, ability_type: 'core' }, official: true });
    }
    const taken = new Set();
    for (const [printedName, kind, ti] of p.a) {
      // "Teleport Homer (Once per battle, per unit)": the limit printed beside the name is kept apart from it
      const lim = printedName.match(/\s*\(((?:once|twice|first|three times)\b[^)]*)\)\s*$/i);
      const name = lim ? printedName.slice(0, lim.index).trim() : printedName;
      const limit = lim ? lim[1] : null;
      // the rules data's id is kept where it has the ability under the same name (saved choices refer to it)
      const same = own.find(x => x.a.ability_type !== 'core' && !taken.has(x.id) && abilityKey(x.a.name) === abilityKey(name));
      if (same) taken.add(same.id);
      const id = same?.id ?? `p11-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
      out.push({ id, name, type: kind === 'w' ? 'wargear' : 'unit', text: ABILITIES_11E_TEXTS[ti] ?? '', record: { ability_id: id, name, ability_type: kind === 'w' ? 'wargear' : 'unit', rules_text: ABILITIES_11E_TEXTS[ti] ?? '' },
        official: true, ...(limit ? { limit } : {}), ...(kind === 'p' ? { choice: true } : {}), ...(kind === 'y' || /\(psychic\b/i.test(name) ? { psychic: true } : {}) });
    }
  }
  const eid = member.ru.enhancement?.id ?? member.ru.enhancement?.ref?.id;
  if (eid) {
    const e = (dc.RAW_DATA.enhancements ?? []).find(x => x.id === eid);
    if (e) { const t = enhancementText(e); out.push({ id: eid, name: `${e.name} (enhancement)`, type: 'enhancement', text: t.text, record: e, ...(t.official || e.rules_text ? { official: true } : {}) }); }
  }
  return out;
}

export function abilitiesOf(cu) {
  const out = [];
  for (const m of cu.members) {
    for (const a of abilityRecords(m)) {
      if (a.type === 'detachment' || /^leader$/i.test(a.name)) continue;
      out.push({ member: m.dcUnit.name, name: a.name, type: a.type, text: a.text, ...(a.official ? { official: true } : {}), ...(a.limit ? { limit: a.limit } : {}) });
    }
  }
  return out;
}

// Core abilities the phase sheet writes itself, with the rule in a line (phasesheet.mjs coreEntries);
// Leader and Support are choices made when the list is written.
const CORE_ON_SHEET = /^(leader|support|deep-strike|infiltrators|scouts-\d|lone-operative|stealth|fights-first|firing-deck-\d|damaged-\d|deadly-demise-|feel-no-pain-\d)/;
let PHASE_MAP = null;
/** The rules data's phase mapping by id ("provisional", 40kdc community): Map 'type:id' -> phases. */
function phaseMap() {
  if (!PHASE_MAP) {
    PHASE_MAP = new Map();
    for (const m of dc.RAW_DATA.phaseMappings ?? []) PHASE_MAP.set(`${m.source_type}:${m.source_id}`, m.phases ?? []);
  }
  return PHASE_MAP;
}

/**
 * What phasesheet.mjs needs to sort an army's rules by phase: every unit's abilities (with the model that has
 * them), its core abilities, the detachment rules, the stratagems, and the phase mapping of the rules data.
 */
export function phaseSheetInput(army) {
  const pm = phaseMap();
  const rules = armyRules(army);
  const atArmyLevel = new Set([...rules, ...detachmentRules(army)].map(r => r.id));
  const units = army.units.map(cu => {
    const abilities = [];
    let fnp = 0;
    cu.members.forEach((m, mi) => {
      for (const a of abilityRecords(m)) {
        if (atArmyLevel.has(a.id)) continue;                         // the army rule and the detachment rules: listed once
        if (a.type === 'core') {
          const x = /^feel-no-pain-(\d)/.exec(String(a.id));
          if (x) fnp = fnp ? Math.min(fnp, Number(x[1])) : Number(x[1]);
          if (CORE_ON_SHEET.test(String(a.id))) continue;
        }
        // a rule of another detachment on a datasheet ("units with this ability"): an army-wide rule
        abilities.push({ id: a.id, name: a.name, text: a.text, ...(a.limit ? { limit: a.limit } : {}), type: a.type === 'detachment' ? 'faction' : a.type, owner: { id: `${cu.key}:${mi}`, name: m.dcUnit.name, unit: cu.name } });
      }
    });
    return { id: cu.key, name: cu.name, flags: { ...coreFlags(cu), fnp }, abilities };
  });
  return {
    units,
    armyRules: rules,
    detachmentRules: detachmentRules(army),
    stratagems: armyStratagems(army),
    mapped: (id, type = 'ability') => pm.get(`${type}:${id}`) ?? null,
  };
}

/**
 * The army rule(s) of the list's faction (Combat Doctrines, Waaagh!, Martial Ka'tah): [{ id, name, text }].
 * From the faction record's faction_rule_ids; a chapter without its own takes its parent faction's.
 */
export function armyRules(army) {
  const facs = dc.RAW_DATA.factions ?? [];
  const f = facs.find(x => x.id === army.roster.faction_id);
  const ids = f?.faction_rule_ids?.length ? f.faction_rule_ids : facs.find(x => x.id === f?.parent_faction_id)?.faction_rule_ids ?? [];
  const out = [];
  for (const id of ids) {
    const a = (dc.RAW_DATA.abilities ?? []).find(x => x.ability_id === id);
    const printed = a ? printedArmyRule(army.roster.faction_id, a.name) : null;
    if (a) out.push({ id, name: a.name, text: printed ?? conv.safeDescribe(a), ...(printed ? { official: true } : {}) });
  }
  return out;
}

// Activated / situational wording: detected but OFF by default.
const ACTIVATED_RE = /\b(you can|at the start of|until the end of|until the start of|when an enemy unit|when this unit|select|once per battle|first time|psychic roll|while this unit is within|while this model is within|within range of an objective|if this unit made|if this model made|battle-shocked|in your|in the (fight|shooting|movement|command) phase)\b/i;

function parseStructured(a) {
  const e = a?.effect;
  if (!e || a.rules_text) return null;
  const permanent = (a.scope?.duration ?? 'permanent') === 'permanent';
  const out = [];
  const mod = e.modifier ?? {};
  const phases = mod.attack_type === 'ranged' ? ['shooting'] : mod.attack_type === 'melee' ? ['fight'] : ['shooting', 'fight'];
  if (e.type === 'feel-no-pain' && mod.threshold) {
    const v = Number(mod.threshold);
    const sc = String(mod.scope ?? mod.against_attack_type ?? '');
    if (sc === 'mortal') out.push({ label: `FNP ${v}+ vs mortal wounds`, apply: { fnpMortal: v }, phases });
    else if (sc === 'psychic') out.push({ label: `FNP ${v}+ vs psychic attacks`, apply: { fnpPsychic: v }, phases });
    else if (sc === 'psychic-and-mortal') out.push({ label: `FNP ${v}+ vs psychic & mortal`, apply: { fnpMortal: v, fnpPsychic: v }, phases });
    else if (!mod.applies_to_keywords) out.push({ label: `Feel No Pain ${v}+`, apply: { fnp: v }, phases });
  } else if (e.type === 'damage-reduction') {
    const r = mod.reduction ?? mod.value ?? mod.amount;
    if (r === 1 || r === 'half') out.push({ label: r === 'half' ? 'Halve Damage' : '-1 Damage', apply: { dr: r }, phases });
  } else if (e.type === 'invulnerable-save' && mod.invuln_sv) {
    out.push({ label: `${mod.invuln_sv}+ invulnerable save`, apply: { InSv: Number(mod.invuln_sv) }, phases });
  } else if (e.type === 'roll-modifier' && e.target === 'attacker' && mod.operation === 'subtract') {
    if (mod.roll === 'hit') out.push({ label: '-1 to hit', apply: { hitMod: -1 }, phases });
    if (mod.roll === 'wound') out.push({ label: '-1 to wound', apply: { woundMod: -1 }, phases });
  }
  return out.length ? { effects: out, permanent } : null;
}

// what a rule changes on the models themselves (the rest are modifiers of the whole unit)
const GROUP_FIELDS = new Set(['InSv', 'dr', 'drAtk', 'fnp', 'W', 'Wset', 'T', 'Sv']);

/**
 * Defender profile: model groups + detected rules.
 * groups: [{key, name, member, count, W, Sv, InSv, T, character}]
 * rules:  [{id, source, label, text, auto, phases, apply, scope: 'unit'|'member', member, groupKeys}]
 */
export function defenderProfile(cu, army = null) {
  const groups = [];
  const rules = [];
  for (const m of cu.members) {
    const char = isCharacter(m.dcUnit);
    const mg = modelGroups(m);
    mg.forEach((g, gi) => {
      const p = g.profile;
      groups.push({
        key: `${m.index}:${gi}`,
        name: g.modelName,
        member: m.index,
        count: g.count,
        W: p.W, Sv: p.Sv, InSv: p.invuln_sv ?? 0, T: p.T,
        // an invulnerable save printed "against ranged attacks only" / "against melee attacks only"
        ...(p.invuln_sv_ranged ? { InSvRanged: p.invuln_sv_ranged } : {}), ...(p.invuln_sv_melee ? { InSvMelee: p.invuln_sv_melee } : {}),
        // CHARACTER is a keyword of models: on a datasheet that prints it for some only ("Character: SAINT CELESTINE"),
        // the others (Geminae Superia, Cenobyte Servitors) are not CHARACTER models - they are no allocation group
        // of their own kind (05.03) and Precision cannot pick them (24.28); as models of the leader's unit they are
        // not bodyguard models either (19.02: `retinue`)
        character: char && m.role !== 'bodyguard' && isCharacterModel(m.dcUnit, g.modelName),
        ...(char && m.role === 'leader' && !isCharacterModel(m.dcUnit, g.modelName) ? { retinue: true } : {}),
        ptsPerModel: (listedPoints(m.ru) ?? 0) / Math.max(1, m.ru.model_count ?? 1),
        wargearNames: g.wargear.map(w => looseName(conv.wres.resolve(m.factionId, w.id)?.name ?? w.id.replace(/-/g, ' '))),
      });
    });
  }
  // the keywords of one member, with its datasheet name ("While a Cybernetica Datasmith model is leading this unit")
  const kwOf = (m) => [...(m.dcUnit.keywords ?? []), ...(m.dcUnit.faction_keywords ?? []), m.dcUnit.name ?? ''].map(k => String(k).toUpperCase());
  const fitsMember = (phrase, m) => !phrase || unitPhraseFits(phrase, null, kwOf(m)) || unitPhraseFits(String(phrase).replace(/s$/i, ''), null, kwOf(m));
  const leaders = cu.members.filter(x => x.role === 'leader');
  const bodyguards = cu.members.filter(x => x.role !== 'leader');
  for (const m of cu.members) {
    const memberGroups = groups.filter(g => g.member === m.index);
    for (const a of abilityRecords(m)) {
      if (a.type === 'detachment') continue;
      // core abilities by id
      const idFnp = String(a.id).match(/^feel-no-pain-(\d)$/);
      let effects = [];
      let activated = false;
      // one datasheet's core ability is its models' own (24.33: Stealth needs every model of the unit to have it)
      if (idFnp) effects = [{ label: `Feel No Pain ${idFnp[1]}+`, apply: { fnp: Number(idFnp[1]) }, phases: ['shooting', 'fight'], who: 'self', model: true }];
      else if (/^stealth$/i.test(a.name)) effects = [{ label: 'Stealth (cover vs ranged)', apply: { cover: true }, phases: ['shooting'], who: 'self', model: true }];
      else {
        const st = parseStructured(a.record);
        if (st) { effects = st.effects.map(e => ({ who: 'self', ...e })); activated = !st.permanent; }
        else {
          effects = parseDefensiveText(a.text);
          // a text put together from the structured data, not the printed rule: the whole text is searched for an activation
          if (!a.official) activated = ACTIVATED_RE.test(a.text);
        }
        // "Moment Shackle (Once per battle, per army)": a rule to be used, not one that is always there
        if (a.limit || /\bonce per (?:battle|turn|battle round|phase|army)\b/i.test(a.name)) activated = true;
        // one of several to choose from in play (Canticles, Temple Relics, a Primarch's abilities)
        if (a.choice) activated = true;
      }
      if (!effects.length) continue;
      // 22.04: a wargear ability belongs to the models that carry the wargear. When the list names no carrier
      // (the wargear is not in it) the rule is shown, switched off: no model gets it by default.
      let carriers = memberGroups;
      let carried = true;
      if (a.type === 'wargear') {
        const name = looseName(a.name);
        const has = memberGroups.filter(g => g.wargearNames.includes(name));
        carried = has.length > 0;
        if (carried) carriers = has;
      }
      effects.forEach((ef, k) => {
        // WHO the rule protects (rules.mjs parseDefensiveText) -> the model groups it covers, and whether it holds here
        let groupKeys = null;          // null: every model of the (attached) unit - 19.04
        // a characteristic of the model ("This model has +1 W") holds whatever else the text activates
        let on = carried && !ef.situational && (!activated || !!ef.always);
        const unitLevel = Object.keys(ef.apply).some(key => !GROUP_FIELDS.has(key));
        if (ef.who === 'aura' || ef.who === 'army') {
          // an aura covers its own model too when it has the keywords (22.01); it is no rule of a unit without them
          if (!unitPhraseFits(ef.phrase, ef.except, cu.keywords)) return;
        } else if (ef.who === 'characters') {
          // 19.04: a rule for one model applies to that model alone
          const targets = cu.members.filter(x => x.role === 'leader' && (!ef.others || x.index !== m.index) && (!ef.phrase || /^characters?$/i.test(ef.phrase) || fitsMember(ef.phrase, x)));
          const keys = groups.filter(g => g.character && targets.some(x => x.index === g.member)).map(g => g.key);
          if (!keys.length) return;
          groupKeys = keys;
          if (unitLevel) on = false;
        } else if (ef.who === 'led') {
          // "While this model is leading a unit, models in that unit have ..."
          const leads = m.role === 'leader' && bodyguards.length > 0;
          if (!leads || (ef.ledKw && !bodyguards.some(b => fitsMember(ef.ledKw, b)))) on = false;
          if (ef.model) { groupKeys = memberGroups.map(g => g.key); if (unitLevel && ef.apply.cover !== true) on = false; }
        } else {
          if (ef.needsLeader && !leaders.some(l => /^characters?$/i.test(ef.needsLeader) || fitsMember(ef.needsLeader, l))) on = false;
          if (ef.attached && cu.members.length < 2) on = false;
          if (ef.selfKw && !unitPhraseFits(ef.selfKw, null, cu.keywords)) on = false;
          if (ef.model || (a.type === 'wargear' && !carried)) {
            groupKeys = carriers.map(g => g.key);
            // a unit-wide effect (a hit or wound modifier) worded for one model: only where that model is the unit
            if (unitLevel && ef.apply.cover !== true && groupKeys.length < groups.length) on = false;
          }
        }
        rules.push({
          id: `${m.index}:${a.id}:${k}`,
          source: a.name,
          member: m.dcUnit.name,
          label: ef.label,
          text: a.text,
          auto: on,
          notCarried: !carried,
          phases: ef.phases,
          apply: ef.apply,
          groupKeys,
        });
      });
    }
  }
  // 24.33 / 13.08: Stealth gives the benefit of cover only "if every model in a unit has this ability"
  const stealth = rules.filter(r => /^Stealth\b/.test(r.label));
  if (stealth.length) {
    const covered = new Set();
    for (const r of stealth.filter(x => x.auto)) for (const g of groups) if (!r.groupKeys || r.groupKeys.includes(g.key)) covered.add(g.key);
    if (covered.size < groups.length) for (const r of stealth) { if (r.auto) r.label = 'Stealth (not every model has it: no cover, 24.33)'; r.auto = false; }
  }
  // detachment rules (always-on ones auto) and defensive stratagems (off: they cost CP)
  const stratText = [];
  if (army) {
    for (const d of detachmentRules(army)) {
      const effects = parseDefensiveText(d.text);
      const activated = !d.official && (ACTIVATED_RE.test(d.text) || /\b(if|while)\b/i.test(d.text));
      effects.forEach((ef, k) => {
        // a rule of the army is for the units it names: "Friendly HARLEQUINS units have Stealth", "SHADOW LEGION TZEENTCH units only."
        if ((ef.who === 'army' || ef.who === 'aura') && !unitPhraseFits(ef.phrase, ef.except, cu.keywords)) return;
        // "Friendly TECH-PRIEST models have ...": the models of the datasheets with the keywords, not the unit they
        // lead; "that CHARACTER model has ...": the leaders named
        let groupKeys = null;
        if (ef.who === 'army' && ef.models) {
          const ms = cu.members.filter(x => unitPhraseFits(ef.phrase, ef.except, kwOf(x)));
          if (!ms.length) return;
          if (ms.length < cu.members.length) groupKeys = groups.filter(g => ms.some(x => x.index === g.member)).map(g => g.key);
        } else if (ef.who === 'characters') {
          const ms = cu.members.filter(x => x.role === 'leader' && (!ef.phrase || /^characters?$/i.test(ef.phrase) || fitsMember(ef.phrase, x)));
          if (!ms.length) return;
          groupKeys = groups.filter(g => g.character && ms.some(x => x.index === g.member)).map(g => g.key);
        }
        if (ef.only && !unitPhraseFits(ef.only.phrase, ef.only.except, cu.keywords)) return;
        const narrow = ef.who === 'aura' || ef.who === 'led' || ef.who === 'characters' || ef.needsLeader || ef.attached || ef.selfKw;
        rules.push({
          id: `det:${d.id}:${k}`, source: d.name, member: 'Detachment', label: ef.label, text: d.text,
          auto: !activated && !ef.situational && !narrow, phases: ef.phases, apply: ef.apply, groupKeys, kind: 'detachment',
        });
      });
    }
    for (const st of armyStratagems(army)) {
      // Command Re-roll (15.02) can re-roll a save: one failed save, once in the phase
      if (st.detachment === 'Core' && /^COMMAND RE-?ROLL$/i.test(st.name) && !st.missing) {
        rules.push({ id: `strat:${st.id}:save`, source: `${st.name} (${st.cp}CP)`, member: 'Stratagem', label: 'Re-roll one save',
          text: stratagemText(st), auto: false, phases: ['shooting', 'fight'], apply: { rerollOneSave: true }, groupKeys: null, kind: 'stratagem', cp: st.cp });
        continue;
      }
      const handDef = st.missing ? null : HAND_DEFEND[String(st.name ?? '').trim().toUpperCase()];
      if ((handDef ? 'defend' : stratagemRole(st)) !== 'defend' || !stratagemEligible(st, cu.keywords)) continue;
      const effects = st.missing ? [] : handDef ?? parseDefensiveText(st.effect);
      if (!effects.length) { stratText.push(st); continue; }
      effects.forEach((ef, k) => rules.push({
        id: `strat:${st.id}:${k}`, source: `${st.name} (${st.cp}CP)`, member: 'Stratagem', label: ef.label,
        text: stratagemText(st), auto: false, phases: ef.phases.filter(p => attackStratPhases(st).includes(p)),
        apply: ef.apply, groupKeys: null, kind: 'stratagem', cp: st.cp,
      }));
    }
  }
  // leaders' groups listed after bodyguards
  groups.sort((x, y) => Number(x.character) - Number(y.character));
  return { name: cu.name, keywords: cu.keywords, groups, rules, stratText };
}

/** Summary stats for the target card / weapon defaults. */
export function defenderSummary(profile) {
  const bg = profile.groups.filter(g => !g.character);
  const main = bg.length ? bg : profile.groups;
  return {
    T: Math.max(...main.map(g => g.T)),
    Sv: Math.min(...main.map(g => g.Sv)),
    InSv: main.map(g => g.InSv).filter(Boolean).reduce((a, b) => Math.min(a, b), 7) % 7, // 0 = none
    W: [...main].sort((a, b) => b.count - a.count)[0]?.W ?? 1, // the bulk of the unit
    models: profile.groups.reduce((s, g) => s + g.count, 0),
    keywords: profile.keywords,
  };
}



/**
 * Engine defender for the chosen phase.
 * enabled: Set of rule ids switched on; manual: defender-side manual mods
 * (they win over / combine with the detected ones); overrides: per group key
 * {count, woundsLeftFirst}.
 */
export function buildDefender(profile, enabled, phase, manual = {}, overrides = {}) {
  const mods = {};
  const groups = profile.groups.map(g => ({ ...g, ...(overrides[g.key] ?? {}) }));
  for (const g of groups) {
    const ps = phase === 'shooting' ? g.InSvRanged : g.InSvMelee;
    if (ps) g.InSv = g.InSv ? Math.min(g.InSv, ps) : ps;
  }
  const byKey = new Map(groups.map(g => [g.key, g]));
  for (const r of profile.rules) {
    if (!enabled.has(r.id) || !r.phases.includes(phase)) continue;
    for (const [k, v] of Object.entries(r.apply)) {
      const targets = r.groupKeys ? r.groupKeys.map(key => byKey.get(key)).filter(Boolean) : groups;
      if (GROUP_FIELDS.has(k)) {
        for (const g of targets) {
          if (k === 'W') g.W += v;          // "+1 W" on the models that carry it
          else if (k === 'Wset') g.W = v;   // "a Wounds characteristic of 5"
          else if (k === 'T') g.T += v;
          else if (k === 'Sv') g.Sv = Math.min(g.Sv, v);
          else if (k === 'InSv') g.InSv = g.InSv ? Math.min(g.InSv, v) : v;
          else if (k === 'fnp') g.fnp = g.fnp ? Math.min(g.fnp, v) : v;
          // damage modifiers are cumulative (02.02.01): -1s add up, a halving is kept apart (it is applied first).
          // dr: when an attack is allocated to the model; drAtk: on the attack itself (see engine.mjs rollDamage)
          else if (k === 'dr' || k === 'drAtk') { if (v === 'half') g[`${k}Half`] = true; else g[k] = (typeof g[k] === 'number' ? g[k] : 0) + v; }
        }
      } else if (k === 'fnpMortal' || k === 'fnpPsychic') {
        mods[k] = mods[k] ? Math.min(mods[k], v) : v;
      } else if (k === 'cover') {
        mods.cover = true;
      } else if (k === 'rerollOneSave') {
        mods.rerollOneSave = true;
      } else {
        mods[k] = (mods[k] ?? 0) + v;
      }
    }
  }
  // manual defender modifiers
  const out = { ...mods };
  for (const [k, v] of Object.entries(manual ?? {})) {
    if (v == null || v === 0 || v === false || v === '') continue;
    if (k === 'cover') out.cover = true;
    // 17.03: only an engaged MONSTER / VEHICLE can be shot at all (with -1 to hit)
    else if (k === 'engaged') { if ((profile.keywords ?? []).some(x => /^(MONSTER|VEHICLE)$/i.test(x))) out.engagedMV = true; }
    else if (k === 'fnp' || k === 'fnpMortal' || k === 'invuln') out[k] = out[k] ? Math.min(out[k], v) : v;
    else if (k === 'damageReduction') out.damageReduction = v;
    else out[k] = (out[k] ?? 0) + v;
  }
  // 05.03: one allocation group per CHARACTER model; every other model with
  // the same W / Sv / InSv shares a group (T, DR and FNP kept in the key so
  // per-model rules stay exact).
  const merged = [];
  const index = new Map();
  for (const g of groups) {
    if (!(g.count > 0)) continue;
    const eg = {
      name: g.name, count: g.count, W: g.W, Sv: g.Sv, InSv: g.InSv || 0, T: g.T,
      character: g.character, ...(g.retinue ? { retinue: true } : {}), woundsLeftFirst: g.woundsLeftFirst ?? null,
      dr: typeof g.dr === 'number' ? g.dr : 0, drHalf: !!g.drHalf || g.dr === 'half', drAtk: typeof g.drAtk === 'number' ? g.drAtk : 0, drAtkHalf: !!g.drAtkHalf,
      fnp: g.fnp || 0, ptsPerModel: g.ptsPerModel || 0,
    };
    const key = g.character ? null : [eg.W, eg.Sv, eg.InSv, eg.T, eg.dr, eg.drHalf, eg.drAtk, eg.drAtkHalf, eg.fnp, eg.ptsPerModel, !!eg.retinue].join('|');
    const prev = key ? index.get(key) : null;
    if (prev && (prev.woundsLeftFirst == null || eg.woundsLeftFirst == null)) {
      prev.count += eg.count;
      if (eg.woundsLeftFirst != null) prev.woundsLeftFirst = eg.woundsLeftFirst;
      if (!prev.name.includes(eg.name)) prev.name += ` / ${eg.name}`;
      continue;
    }
    merged.push(eg);
    if (key) index.set(key, eg);
  }
  return { name: profile.name, keywords: profile.keywords, groups: merged, mods: out };
}

// ---------------------------------------------------------------------------
// Detachment rules and stratagems of an army

function armyDetachmentRecords(army) {
  const out = [];
  for (const rd of army.roster.detachments ?? []) {
    const id = rd?.ref?.id;
    const rec = (dc.RAW_DATA.detachments ?? []).find(d => d.id === id) ??
      (dc.RAW_DATA.detachments ?? []).find(d => normName(d.name) === normName(rd?.ref?.raw_name ?? ''));
    out.push({ id: id ?? normName(rd?.ref?.raw_name ?? ''), name: rec?.name ?? rd?.ref?.raw_name ?? '', record: rec });
  }
  return out;
}

/**
 * Detachment rule abilities: [{id, name, text, detachment}].
 * The rules of a detachment are the abilities of type 'detachment' that name it
 * (ability.detachment_id). The codex imports are linked that way only: their
 * detachment record has no detachment_rule_id, or still points to the
 * provisional rule from before the codex. So: the codex records (they carry a
 * `source`) when there are any, else what detachment_rule_id(s) point to.
 */
export function detachmentRules(army) {
  const out = [];
  const all = dc.RAW_DATA.abilities ?? [];
  for (const d of armyDetachmentRecords(army)) {
    if (!d.record) continue;
    const linked = all.filter(a => a.ability_type === 'detachment' && a.detachment_id === d.record.id);
    // the rules as printed, where the export has the detachment (the rules data's id is kept for a rule of the same name)
    const p = printedDetachment(d.record);
    if (p?.r?.length) {
      for (const [name, ti] of p.r) {
        const same = linked.find(a => abilityKey(a.name) === abilityKey(name)) ?? (p.r.length === 1 && linked.length === 1 ? linked[0] : null);
        out.push({ id: same?.ability_id ?? `p11-${d.record.id}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: `${name} (${d.name})`, text: ABILITIES_11E_TEXTS[ti] ?? '', detachment: d.name, official: true });
      }
      continue;
    }
    const codex = linked.filter(a => a.source);
    const pointed = [d.record.detachment_rule_id, ...(d.record.detachment_rule_ids ?? [])].filter(Boolean)
      .map(id => all.find(a => a.ability_id === id)).filter(Boolean);
    const use = codex.length ? codex : [...new Map([...pointed, ...linked].map(a => [a.ability_id, a])).values()];
    for (const a of use) out.push({ id: a.ability_id, name: `${a.name} (${d.name})`, text: conv.safeDescribe(a), detachment: d.name, ...(a.rules_text ? { official: true } : {}) });
  }
  return out;
}

/** A stratagem's text as shown beside its rule: WHEN, EFFECT and, where it has them, RESTRICTIONS. */
const stratagemText = (st) => `WHEN: ${st.when}\nEFFECT: ${st.effect}${st.restrictions ? `\nRESTRICTIONS: ${st.restrictions}` : ''}`;

/** The army's detachment stratagems (Wahapedia 11e import), deduplicated. */
export function armyStratagems(army) {
  const dets = armyDetachmentRecords(army);
  const ids = new Set(dets.map(d => d.id));
  const names = new Set(dets.map(d => normName(d.name)));
  const seen = new Set();
  return STRATAGEMS.filter(st => (ids.has(st.detachmentId) || names.has(normName(st.detachment)) || st.detachment === 'Core') &&
    !seen.has(st.id) && seen.add(st.id));
}

// ---------------------------------------------------------------------------
// Attacker rules: unit / leader / enhancement abilities, detachment rules and
// detachment stratagems that modify this unit's attacks.

/**
 * [{id, kind: 'ability'|'detachment'|'stratagem', source, member (roster index|null),
 *   memberName, effects, apply, phases, scope, conds, text, cp, partial}]
 * plus `stratText`: the army's attack stratagems the parser could not model.
 */
// Rules whose printed wording the parser cannot read, read by hand (1.216.0): by the rule's or stratagem's name, the
// parsed form parseOffensive would give - (unit keywords) -> parsed. Checked against the text in tests/calc-assume.
const C0 = () => ({ targetKw: [], targetNotKw: [], selfKw: [], selfAny: [], unknown: false });
const RR = { hit: ['Re-roll one hit', { rerollOneHit: true }], wound: ['Re-roll one wound', { rerollOneWound: true }], damage: ['Re-roll one damage roll', { rerollOneDamage: true }] };
const rr = (...ks) => ks.map(k => ({ label: RR[k][0], apply: RR[k][1] }));
export const HAND_READ = {
  // Medusa's Wrath (Iron Hands): "Each time a friendly ADEPTUS ASTARTES unit is selected to shoot or fight ... If that
  // unit is within 6" of a friendly Cannok Var/Iron Father Feirros unit you can: re-roll one hit roll, one wound roll,
  // one damage roll. Otherwise: re-roll one hit roll, or one wound roll, or one damage roll." The re-roll of a hit is
  // on of itself; the other two are chosen in play, and all three need Feirros or Cannok Var near (the "Assume"
  // setting's + Stratagem takes them).
  // (a unit with Feirros or Cannok Var in it - the character, or a unit he leads - is within 6" of him: all three, always)
  'ARMOURED WRATH': (kw) => {
    const base = (effects, unknown) => ({ effects, phases: ['shooting', 'fight'], scope: 'unit', partial: false, conds: { ...C0(), selfAny: ['ADEPTUS ASTARTES'], unknown } });
    const near = kw.has('IRON FATHER FEIRROS') || kw.has('CANNOK VAR');
    return { ...base(rr('hit'), false), alternatives: [base(rr('wound'), true), base(rr('damage'), true), { ...base(rr('hit', 'wound', 'damage'), !near), near: near ? 'Feirros / Cannok Var is in this unit' : 'within 6" of Feirros / Cannok Var' }], more: [] };
  },
  // Medusa's Wrath stratagem: "Your unit's attacks have [SUSTAINED HITS 1]. SECONDARY EFFECT: If your unit is a VEHICLE
  // unit, have +1 to wound rolls." (the parser reads the first part only)
  // Command phase, a DREADNOUGHT: "+1" M / +1 T / +1 Ld / +1 OC / +1 to hit rolls" until your next Command phase
  'ANCIENT FURY': () => ({ effects: [{ label: '+1 to hit', apply: { hitMod: 1 } }], phases: ['shooting', 'fight'], scope: 'unit', partial: true,
    conds: C0(), alternatives: [], more: [] }),
  'METHODICAL BRUTALITY': (kw) => ({ effects: [{ label: 'Sustained Hits 1', apply: { sustained: 1 } }, ...(kw.has('VEHICLE') ? [{ label: '+1 to wound', apply: { woundMod: 1 } }] : [])],
    phases: ['shooting', 'fight'], scope: 'unit', partial: false, conds: C0(), alternatives: [], more: [] }),
};
// The target's side of a stratagem read by hand (its attacks are in HAND_READ)
const HAND_DEFEND = {
  // Ancient Fury: "+1 T" until your next Command phase - on the DREADNOUGHT as a target too (both players' turns)
  'ANCIENT FURY': [{ label: '+1 T', apply: { T: 1 }, phases: ['shooting', 'fight'] }],
};
// A Command-phase stratagem that lasts ("Until the end of the turn", "Until the start of your next Command phase")
// changes the unit's attacks in the phases after it: Shooting and Fight.
const LASTING = /^\s*until the (end of the (turn|battle round)|start of your next (command phase|turn))\b/i;
export const attackStratPhases = (st) => {
  const p = stratagemPhases(st);
  return p.length || !/command/i.test(st.phase ?? '') || !LASTING.test(st.effect ?? '') ? p : ['shooting', 'fight'];
};
const handRead = (name, kw) => HAND_READ[String(name ?? '').replace(/\s*\(.*$/, '').trim().toUpperCase()]?.(kw) ?? null;
const RULES_CACHE = new WeakMap();   // combat unit -> Map(army -> { rules, stratText }); units are rebuilt when a list or its attachments change
export function attackerRules(cu, army) {
  let byArmy = RULES_CACHE.get(cu);
  if (!byArmy) RULES_CACHE.set(cu, byArmy = new Map());
  if (!byArmy.has(army)) byArmy.set(army, attackerRulesBuild(cu, army));
  return byArmy.get(army);
}
function attackerRulesBuild(cu, army) {
  const rules = [];
  const one = (base, p, extra = {}) => ({
    ...base,
    effects: p.effects,
    apply: p.effects.reduce((acc, e) => mergeMods(acc, e.apply), {}),
    label: `${p.weapon ? `${p.weapon.replace(/\b\w/g, ch => ch.toUpperCase())}: ` : ''}${p.effects.map(e => e.label).join(', ')}`,
    phases: p.phases,
    scope: p.scope,
    conds: p.conds,
    partial: p.partial,
    // a rule for one named weapon of the unit (rules.mjs parseOffensive)
    ...(p.weapon ? { weapon: p.weapon, others: null, named: [p.weapon] } : {}),
    ...(p.bearerOnly ? { bearerOnly: true } : {}),
    ...extra,
  });
  // one text can hold several rules (rules.mjs parseOffensive: `more`), each with its own conditions; `keep` drops
  // those that are not this unit's, `mark` adjusts a rule before it is listed
  const push = (base, parsed, keep = () => true, mark = null) => {
    if (!parsed) return false;
    let n = 0;
    [parsed, ...(parsed.more ?? [])].forEach((p, ci) => {
      if (!keep(p)) return;
      const b = ci ? { ...base, id: `${base.id}:c${ci}` } : base;
      if (mark) mark(p);
      const alts = p.alternatives ?? [];
      // a choice rule ("X, or Y"): one rule per option, sharing a group so only one is on
      rules.push(one(b, p, alts.length ? { group: b.id, option: 1 } : {}));
      alts.forEach((a, i) => { if (mark) mark(a); rules.push(one({ ...b, id: `${b.id}:alt${i + 1}` }, a,
        { group: b.id, option: i + 2, label: `or: ${a.effects.map(e => e.label).join(', ')}${a.near ? ` (${a.near})` : ''}` })); });
      n++;
    });
    return n > 0;
  };
  for (const m of cu.members) {
    for (const a of abilityRecords(m)) {
      // a core ability (Leader, Deadly Demise, Scouts ...) is no rule of the unit's attacks: Deadly Demise has its own
      // place in the turn chain (24.08), not a chip among the attack rules
      if (/^leader$/i.test(a.name) || a.type === 'core') continue;
      // rules for named weapons of the unit ("this unit's: • Thunder Hammer weapons have ... • Other melee weapons have ...")
      const bullets = parseWeaponBullets(a.text);
      if (bullets) {
        const named = bullets.map(b => b.weapon).filter(Boolean);
        bullets.forEach((b, i) => rules.push({
          id: `${m.index}:${a.id}:w${i}`, kind: 'ability', source: a.name, member: m.index, memberName: m.dcUnit.name, memberRole: m.role, text: a.text,
          effects: b.effects, apply: b.effects.reduce((acc, e) => mergeMods(acc, e.apply), {}),
          label: `${b.weapon ? b.weapon.replace(/\b\w/g, ch => ch.toUpperCase()) : `Other ${b.others === 'any' ? '' : `${b.others} `}weapons`}: ${b.effects.map(e => e.label).join(', ')}`,
          phases: b.phases, scope: 'weapon', conds: b.conds, partial: false,
          weapon: b.weapon, others: b.others, named,
        }));
        continue;
      }
      // a rule to be used ("(Once per battle)"), or one of a choice made in play: never on of its own accord
      const activated = !!a.choice || !!a.limit || /\bonce per (?:battle|turn|battle round|phase|army)\b/i.test(a.name);
      // 22.04: the ability of an item of wargear is there when a model carries the item. The list names no carrier
      // (optional wargear that was not taken): the rule is shown, switched off. A rule for the bearer's own weapons
      // ("weapons equipped by the bearer") in a unit where not every model carries it cannot be given to the bearer
      // alone here: shown, switched off, marked "bearer only".
      let notCarried = false, bearerOnly = false;
      if (a.type === 'wargear') {
        const name = looseName(a.name);
        const mg = modelGroups(m);
        const has = mg.filter(g => g.wargear.some(w => looseName(conv.wres.resolve(m.factionId, w.id)?.name ?? w.id.replace(/-/g, ' ')) === name));
        notCarried = has.length === 0;
        bearerOnly = !notCarried && has.reduce((n, g) => n + g.count, 0) < mg.reduce((n, g) => n + g.count, 0);
      }
      const off = (p) => { p.conds = { ...p.conds, unknown: true }; };
      const mark = (p) => {
        if (activated || notCarried) off(p);
        else if (bearerOnly && p.scope === 'model') { off(p); p.bearerOnly = true; }
      };
      push({ id: `${m.index}:${a.id}`, kind: a.type === 'detachment' ? 'detachment' : 'ability', source: a.name,
        member: m.index, memberName: m.dcUnit.name, memberRole: m.role, text: a.text, ...(notCarried ? { notCarried: true } : {}) }, parseOffensive(a.text),
        () => true, activated || notCarried || bearerOnly ? mark : null);
    }
  }
  const ownKw = new Set(cu.keywords.map(k => String(k).toUpperCase()));
  for (const d of detachmentRules(army)) {
    const parsed = handRead(d.name, ownKw) ?? parseOffensive(d.text);
    // a detachment rule for other units ("Attacks made by friendly Wulfen units ...", "SHADOW LEGION KHORNE units only.")
    // is not this unit's rule
    push({ id: `det:${d.id}`, kind: 'detachment', source: d.name, member: null, memberName: 'Detachment', text: d.text }, parsed,
      (p) => !(p.conds?.selfAny?.length && !p.conds.selfAny.some(ph => phraseInKeywords(ph, ownKw))) && !(p.only && !unitPhraseFits(p.only.phrase, p.only.except, cu.keywords)));
  }
  const stratText = [];
  for (const st of armyStratagems(army)) {
    if (st.detachment === 'Core' && /^COMMAND RE-?ROLL$/i.test(st.name) && !st.missing) {
      // "If you are rolling more than one dice together, select one of those dice to re-roll"
      const base = { kind: 'stratagem', source: `${st.name} (${st.cp}CP)`, member: null, memberName: 'Stratagem',
        text: stratagemText(st), cp: st.cp, scope: 'unit', conds: parseConditions(''), phases: ['shooting', 'fight'], partial: false };
      const opts = [['rerollOneHit', 'Re-roll one hit'], ['rerollOneWound', 'Re-roll one wound'], ['rerollOneDamage', 'Re-roll one damage roll']];
      opts.forEach(([k, label], i) => rules.push({ ...base, id: `strat:${st.id}${i ? `:alt${i}` : ''}`, group: `strat:${st.id}`, option: i + 1,
        effects: [{ label, apply: { [k]: true } }], apply: { [k]: true }, label: i ? `or: ${label}` : label }));
      continue;
    }
    const hand = st.missing ? null : handRead(st.name, ownKw);
    if ((hand ? 'attack' : stratagemRole(st)) !== 'attack' || !stratagemEligible(st, cu.keywords)) continue;
    const parsed = st.missing ? null : hand ?? parseOffensive(st.effect);
    const ok = push({ id: `strat:${st.id}`, kind: 'stratagem', source: `${st.name} (${st.cp}CP)`, member: null,
      memberName: 'Stratagem', text: stratagemText(st), cp: st.cp, stratPhases: attackStratPhases(st) }, parsed);
    if (ok) {
      const wc = parseConditions(st.when);
      for (const r of rules.filter(x => x.id === `strat:${st.id}` || x.id.startsWith(`strat:${st.id}:`) || x.group === `strat:${st.id}`)) {
        r.phases = r.phases.filter(p => r.stratPhases.includes(p));
        // a stratagem's own WHEN conditions ("...that made a charge move this turn") still gate it
        r.conds.charged ||= wc.charged;
      }
    } else stratText.push(st);
  }
  return { rules, stratText };
}

/**
 * Is attacker rule `r` on? Stratagems only when the player switched them on;
 * abilities / detachment rules follow their conditions unless overridden.
 */
export function attackerRuleOn(r, override, ctx) {
  if (override === true) return true;
  if (override === false) return false;
  // (a stratagem is never on of its own accord: the "Assume" setting's best stratagem is picked by the worker)
  if (r.kind === 'stratagem') return false;
  // wargear the list does not take, or a rule for the bearer alone: off whatever is assumed
  const assume = r.notCarried || r.bearerOnly ? null : ctx.assume;
  return conditionsMet(r.conds, { ...ctx, assume, leading: r.memberRole === 'leader' });
}

/**
 * Engine attacker for one attacking combat unit: manual mods + enabled rules
 * (unit-scoped rules into the unit's mods, model-scoped ones only onto that
 * member's weapons).
 */
export function buildAttacker(cu, rows, manualMods, rules, enabledIds, phase) {
  const { unitMods, perMember, perWeapon } = attackerMods(cu, manualMods, rules, enabledIds, phase);
  return {
    name: cu.name,
    mods: unitMods,
    weapons: rows.filter(r => r.count > 0).map(row => {
      const w = engineWeapon(row);
      const wm = weaponMods(row, perMember, perWeapon);
      if (wm) w.mods = wm;
      return w;
    }),
    allVehicleMonster: allVehicleMonster(cu),
  };
}

/** The modifiers of one weapon row: its datasheet's (a leader's own rules) plus the rules for weapons of its name. */
function weaponMods(row, perMember, perWeapon) {
  const mi = Number(String(row.id).split(':')[0]);
  let mods = perMember.get(mi) ?? null;
  for (const r of perWeapon) {
    const hit = r.weapon ? weaponNamed(row.label, r.weapon)
      : (r.others === 'any' || (r.others === 'melee') === !!row.melee) && !r.named.some(n => weaponNamed(row.label, n));
    if (hit) mods = mergeMods(mods ?? {}, r.apply);
  }
  return mods;
}

/**
 * The weapon choice of one attacking unit against one target, for choose.mjs:
 * every weapon row with its engine weapon (the unit's rules and modifiers
 * applied), the groups of models, and the engine attacker and defender.
 */
export function choiceProblem(cu, rows, manualMods, rules, enabledIds, phase, defender, target = null) {
  const { unitMods, perMember, perWeapon } = attackerMods(cu, manualMods, rules, enabledIds, phase);
  return {
    phase,
    shooting: rows.shooting ?? 'normal',
    groups: rows.groups ?? [],
    target: target ? { T: target.T, Sv: target.Sv, InSv: target.InSv } : undefined,
    attacker: { name: cu.name, mods: unitMods, allVehicleMonster: allVehicleMonster(cu) },
    defender,
    rows: rows.map(r => {
      const { count, ...w } = engineWeapon(r);
      const wm = weaponMods(r, perMember, perWeapon);
      if (wm) w.mods = wm;
      return { id: r.id, wkey: r.wkey, extra: r.extra, cq: r.cq, usable: r.usable, max: r.max, parts: r.parts, w };
    }),
  };
}

/** Unit-wide and per-datasheet modifiers of an attacking unit: manual ones plus the enabled rules. */
function attackerMods(cu, manualMods, rules, enabledIds, phase) {
  let unitMods = { ...(manualMods ?? {}) };
  const perMember = new Map();
  const perWeapon = [];        // rules for weapons of a given name (or "other melee weapons") of this unit
  // a model-scoped stratagem ("Select one CHARACTER model ... that model's melee weapons") goes to the characters
  const charMembers = cu.members.filter(m => m.role === 'leader' || (cu.members.length === 1 && (m.dcUnit.keywords ?? []).some(k => /^character$/i.test(k))));
  for (const r of rules) {
    if (!enabledIds.has(r.id) || !r.phases.includes(phase)) continue;
    const { mortals, ...apply } = r.apply;
    if (mortals?.length) unitMods = mergeMods(unitMods, { mortals });
    if (r.scope === 'weapon') perWeapon.push({ weapon: r.weapon, others: r.others, named: r.named ?? [], apply });
    else if (r.scope === 'model' && r.member != null) perMember.set(r.member, mergeMods(perMember.get(r.member) ?? {}, apply));
    else if (r.scope === 'model' && r.member == null && charMembers.length) for (const m of charMembers) perMember.set(m.index, mergeMods(perMember.get(m.index) ?? {}, apply));
    else unitMods = mergeMods(unitMods, apply);
  }
  // mortal-wound dice counted "per T" / "per model" resolve against this unit
  if (unitMods.mortals?.length) {
    const maxT = Math.max(...cu.members.flatMap(m => (m.dcUnit.profiles ?? []).map(p => p.T || 0)), 1);
    unitMods.mortals = unitMods.mortals.map(src => ({
      ...src, dice: src.dice === 'T' ? maxT : src.dice === 'models' ? cu.models : src.dice,
    }));
  }
  return { unitMods, perMember, perWeapon };
}

// ---------------------------------------------------------------------------
// Enemy cheat sheet

/**
 * Everything a player wants to know about a combat unit at a glance:
 * per-datasheet stat lines, weapons (both phases), abilities, and the rules
 * the calculator detects (defensive + offensive).
 */
export function unitIntel(cu, army) {
  const profiles = [];
  for (const m of cu.members) {
    for (const p of m.dcUnit.profiles ?? []) {
      profiles.push({
        member: m.dcUnit.name, name: p.name, role: m.role,
        M: p.M, T: p.T, Sv: p.Sv, InSv: p.invuln_sv ?? null, W: p.W, Ld: p.Ld, OC: p.OC,
      });
    }
  }
  // collapse identical lines (Sergeant / trooper with the same stats)
  const seenLine = new Set();
  const stats = profiles.filter(p => {
    const k = [p.member, p.M, p.T, p.Sv, p.InSv, p.W, p.Ld, p.OC].join('|');
    return !seenLine.has(k) && seenLine.add(k);
  });
  const weapons = [...attackerRows(cu, 'shooting', null), ...attackerRows(cu, 'fight', null)]
    .map(r => ({ label: r.label, range: r.range, stats: r.stats, tags: r.tags, count: r.max, melee: r.melee,
      A: r.A, skill: r.skill ?? null, S: r.S, AP: r.AP, D: r.D }));   // the profile, column by column (📜 Rules' weapon tables)
  const def = defenderProfile(cu, army);
  const off = attackerRules(cu, army).rules.filter(r => r.kind !== 'stratagem');
  const fnp = Math.min(...def.rules.filter(r => r.auto && r.apply.fnp).map(r => r.apply.fnp), 7);
  return {
    name: cu.name,
    models: cu.models,
    points: cu.points,
    keywords: cu.keywords,
    stats,
    fnp: fnp < 7 ? fnp : null,
    weapons,
    abilities: abilitiesOf(cu),
    defensive: def.rules.filter(r => r.kind !== 'stratagem' && r.kind !== 'detachment')
      .map(r => ({ label: r.label, source: r.source, auto: r.auto })),
    offensive: off.map(r => ({ label: r.label, source: r.source, when: describeConditions(r.conds), phases: r.phases })),
    wahapedia: wahapediaLinks(cu),
  };
}

/** Each datasheet in the unit (a leader and its bodyguard are two) with its Wahapedia 11e page: [{ name, url, exact }]. */
export function wahapediaLinks(cu) {
  const out = [];
  for (const m of cu?.members ?? []) {
    const d = m.dcUnit;
    if (!d?.name || out.some(x => x.name === d.name)) continue;
    const parent = (dc.RAW_DATA.factions ?? []).find(f => f.id === d.faction_id)?.parent_faction_id ?? null;
    const link = wahapediaLink(d.name, d.faction_id, parent);
    if (link) out.push({ name: d.name, ...link });
  }
  return out;
}

/** An enhancement's name as the cards print it: "Augury Uplink (one per army)" -> "Augury Uplink". */
export const enhancementName = (n) => String(n ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();
/**
 * What tells one unit from another of the same datasheet on the table (1.209.0): the enhancements in it
 * ([{ who, name, text }]: the model that has it, its name, its rules text) and who in it is the Warlord.
 */
export function unitBadges(cu) {
  const enh = [], warlord = [];
  for (const m of cu?.members ?? []) {
    const e = m.ru?.enhancement;
    if (e) {
      const id = e.id ?? e.ref?.id ?? null;
      const rec = id ? (dc.RAW_DATA.enhancements ?? []).find(x => x.id === id) : null;
      const name = enhancementName(rec?.name ?? e.name ?? e.raw_name ?? e.ref?.raw_name);
      if (name) enh.push({ who: m.dcUnit?.name ?? '', name, text: rec ? String(enhancementText(rec).text ?? '') : '' });
    }
    if (m.ru?.is_warlord) warlord.push(m.dcUnit?.name ?? '');
  }
  return { enh, warlord };
}

/** Army-level intel: detachment rules and every stratagem, grouped by phase. */
export function armyIntel(army) {
  const strats = armyStratagems(army).map(st => ({
    name: st.name, cp: st.cp, phase: st.phase, detachment: st.detachment, turn: st.turn,
    when: st.when, target: st.target, effect: st.effect, missing: st.missing, role: stratagemRole(st),
  }));
  return {
    faction: army.faction,
    detachments: armyDetachmentRecords(army).map(d => d.name).filter(Boolean),
    armyRules: armyRules(army),
    detachmentRules: detachmentRules(army),
    stratagems: strats,
  };
}

// ---------------------------------------------------------------------------
// Board planner

/**
 * Core abilities that decide where a unit can be and who can see it (board, brief):
 * { deepStrike, infiltrators, scouts (inches), loneOperative (inches, 0 = no), stealth, fightsFirst,
 *   damaged (X of "Damaged X", 0 = no), deadlyDemise ('D3', '1', ... or null), firingDeck (models) }
 * Deep Strike, Infiltrators, Scouts, Stealth and Fights First need every model of the unit to have them
 * (24.09 "if every model in this unit has this ability"); Lone Operative does not work in an attached
 * unit (24.24).
 */
/**
 * X of "Deadly Demise X" (24.08) as a dice expression: 'D3', '1', 'D6+2', '2D6'. From the printed core ability where
 * the datasheet has one ("Deadly Demise D6+2"); else from the rules data's id, whose "+" is lost in the slug
 * ('deadly-demise-d6-2', 'd62', 'd6-plus-2' all mean D6+2 - read as "D6-2" before December 2026).
 */
export function deadlyDemiseOf(cu) {
  for (const m of cu.members) {
    const name = printedCore(m.dcUnit).find(x => /^Deadly Demise\b/i.test(x));
    if (name) return name.replace(/^Deadly Demise\s*/i, '').replace(/\(.*?\)/g, '').replace(/\s+/g, '').toUpperCase() || null;
  }
  for (const m of cu.members) for (const id of abilityIdsOf(m.dcUnit, m.factionId)) {
    const x = String(id).match(/^deadly-demise-(.+)$/);
    if (!x) continue;
    const v = x[1].replace(/-plus-/, '+').match(/^(\d*d\d+|\d+)(?:\+?-?(\d+))?/i);   // d6-2 / d62 / d6+2 -> D6 and 2
    if (!v) return null;
    const dice = v[1].toUpperCase();
    // 'd62': the slug of "D6+2" with the plus dropped
    const stuck = !v[2] && /^D(\d)(\d)$/.exec(dice);
    return stuck ? `D${stuck[1]}+${stuck[2]}` : `${dice}${v[2] ? `+${v[2]}` : ''}`;
  }
  return null;
}

export function coreFlags(cu) {
  const idsOf = (m) => abilityIdsOf(m.dcUnit, m.factionId);
  const every = (re) => cu.members.every(m => idsOf(m).some(id => re.test(id)));
  const first = (re) => { for (const m of cu.members) for (const id of idsOf(m)) { const x = id.match(re); if (x) return x; } return null; };
  const sc = cu.members.map(m => Number(idsOf(m).map(id => id.match(/^scouts-(\d+)/)).find(Boolean)?.[1] ?? 0));
  const lone = cu.members.length === 1 ? first(/^lone-operative(?:-(\d+))?/) : null;
  return {
    deepStrike: every(/^deep-strike/), infiltrators: every(/^infiltrators/),
    scouts: sc.every(n => n > 0) ? Math.min(...sc) : 0,
    loneOperative: lone ? Number(lone[1] ?? 12) : 0,
    stealth: every(/^stealth/), fightsFirst: every(/^fights-first/),
    damaged: Number(first(/^damaged-(\d+)/)?.[1] ?? 0),      // Damaged X: -1 to hit at X wounds or fewer (24.39)
    deadlyDemise: deadlyDemiseOf(cu),
    firingDeck: Number(first(/^firing-deck-(\d+)/)?.[1] ?? 0),
  };
}

/**
 * A rule that lets one unit a turn arrive from reserves as if the battle round were one higher (High King of
 * Fenris: "when that unit makes an ingress move, treat the current battle round number as being one higher than
 * it actually is"). November 2026 update, 20.03: such a unit can make an ingress move in the first turn.
 * -> { name, owner } | null
 */
export function earlyArrival(army) {
  for (const cu of army?.units ?? []) for (const m of cu.members) for (const a of abilityRecords(m)) {
    if (/treat the (current )?battle round number as being one higher/i.test(a.text ?? '')) return { name: a.name, owner: m.dcUnit.name };
  }
  return null;
}

/**
 * What an army has that changes how you deploy and move against it (the matchup brief): only what the list
 * really has. -> [{ id, name, units: ['Scout Squad ×2', ...], note }]
 * Rules read in the core rules text: 24.09 Deep Strike, 24.20 Infiltrators, 24.32 Scout move, 24.24 Lone
 * Operative, 12.04 Fights First, 24.37 Torrent + 15.09 snap shooting, 10.07 indirect shooting.
 */
export function armyTricks(army) {
  const by = { deepStrike: [], infiltrators: [], scouts: [], lone: [], fightsFirst: [], torrent: [], indirect: [] };
  for (const cu of army.units) {
    const f = coreFlags(cu);
    const name = cu.name.replace(/ \(\d+\)$/, '');
    if (f.deepStrike) by.deepStrike.push(name);
    if (f.infiltrators) by.infiltrators.push(name);
    if (f.scouts) by.scouts.push(`${name} ${f.scouts}"`);
    if (f.loneOperative) by.lone.push(`${name} ${f.loneOperative}"`);
    // the ability itself, or a rule of the unit that gives it ("... has the Fights First ability")
    const ff = f.fightsFirst ? null : abilitiesOf(cu).find(x => /\bfights first\b/i.test(`${x.name} ${x.text}`));
    if (f.fightsFirst) by.fightsFirst.push(name); else if (ff) by.fightsFirst.push(`${name} (${ff.name})`);
    const guns = attackerRows(cu, 'shooting', null);
    const list = (rows) => [...new Set(rows.map(r => `${r.label} ${r.range}`))].join(', ');
    const tor = guns.filter(r => r.kw?.torrent), ind = guns.filter(r => r.kw?.indirect);
    if (tor.length) by.torrent.push(`${name} (${list(tor)})`);
    if (ind.length) by.indirect.push(`${name} (${list(ind)})`);
  }
  const tally = (l) => { const n = new Map(); for (const x of l) n.set(x, (n.get(x) ?? 0) + 1); return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)); };
  const rows = [
    ['deepStrike', 'Deep Strike', 'From battle round 2 they can arrive anywhere more than 8" from your units, inside your deployment zone too (24.09).'],
    ['infiltrators', 'Infiltrators', 'They deploy anywhere more than 8" from your deployment zone and your units (24.20): expect them on the middle objectives.'],
    ['scouts', 'Scouts', 'Before the first turn they move this far, and end more than 8" from your units (24.32).'],
    ['lone', 'Lone Operative', 'Not visible to your models from further away than this (24.24): you have to get that close to shoot it.'],
    ['fightsFirst', 'Fights First', 'Fights in the Fights First step without charging (12.04): in your turn it strikes after your first charging unit, before your others.'],
    ['torrent', 'Torrent in overwatch', 'Torrent attacks hit automatically (24.37), while other weapons hit only on a 6 in Fire Overwatch (15.09). Counted at full effect here: stay out of the range shown, or charge something else first.'],
    ['indirect', 'Indirect Fire', 'Can shoot units it cannot see (10.07): it then hits only on a 6, or on a 4+ if it stood still and another of their units sees the target; the target has cover.'],
  ];
  return rows.filter(([id]) => by[id].length).map(([id, name, note]) => ({ id, name, units: tally(by[id]), note }));
}

/**
 * What the board needs to draw / reason about a combat unit:
 * { members: [{ count, fp, label, leader }], move, ranges: [inches...], assaultRanges: [inches of ASSAULT weapons], melee: bool }
 */
/**
 * Extra Move from a detachment rule for the units it names, e.g. Stormlance Task Force:
 * "Friendly Adeptus Astartes Mounted/Speeder units have +2" M."  -> { bonus, source } (bonus 0 = none)
 */
export function detachmentMoveBonus(cu, army) {
  let best = { bonus: 0, source: null };
  if (!army) return best;
  const own = new Set(cu.keywords.map(upperKw));
  for (const d of detachmentRules(army)) {
    const m = String(d.text ?? '').match(/^\s*friendly ([A-Za-z’' /-]+?) units have \+(\d+)" M\b/i);
    if (!m) continue;
    // "Adeptus Astartes Mounted/Speeder": Adeptus Astartes Mounted, or (Adeptus Astartes) Speeder
    const parts = m[1].split('/').map(s => s.trim().toUpperCase()).filter(Boolean);
    const lead = parts[0].split(/\s+/).slice(0, -1).join(' ');
    const phrases = [parts[0], ...parts.slice(1).flatMap(p => (lead ? [p, `${lead} ${p}`] : [p]))];
    if (phrases.some(ph => phraseInKeywords(ph, own)) && Number(m[2]) > best.bonus) best = { bonus: Number(m[2]), source: d.name };
  }
  return best;
}

/**
 * The sergeant-type models of a datasheet with `count` models (Sergeant, Pack Leader, Kaptin, Boss Nob...): the
 * models the unit composition marks is_leader_model, as many as the composition tier for that unit size has.
 * [{ name, n }] (a few units have two kinds: Paragon and Paladin Ancient). A one-model unit has none.
 */
const SGT_NAME = /\b(sergeant|pack leader|leader|kaptin|nob|boss|champion|exarch|superior|alpha|prime|aspiring|paragon|shas'ui|sybarite|hekatrix|princeps|huntmaster|krootmaster|bosspole)\b/i;
export function sergeantsOf(dcUnit, count) {
  if (!dcUnit || !(count > 1)) return [];
  const all = (dc.RAW_DATA.unitCompositions ?? []).filter(c => c.unit_id === dcUnit.id);
  const comp = all.find(c => c.faction_id === dcUnit.faction_id) ?? all[0];
  const ms = comp?.models ?? [];
  let kinds = ms.filter(m => m.is_leader_model);
  // (the codex data patches leave out is_leader_model: then the one or two models named as a squad's leader, in a
  // unit that also has rank and file — not a unit of single heroes such as Company Heroes)
  if (!kinds.length && ms.some(m => (m.max ?? m.min ?? 0) > 1 && !SGT_NAME.test(m.name ?? ''))) kinds = ms.filter(m => (m.max ?? m.min ?? 1) <= 2 && SGT_NAME.test(m.name ?? ''));
  if (!kinds.length) return [];
  // the tier for this many models (its minimum to maximum models), else the composition's own minimums
  const tier = (comp.tiers ?? []).find(t => { const lo = t.models.reduce((a, m) => a + (m.min ?? 0), 0), hi = t.models.reduce((a, m) => a + (m.max ?? m.min ?? 0), 0); return count >= lo && count <= hi; });
  const out = [];
  let left = count - 1;     // at least one model of the unit is not a sergeant
  for (const k of kinds) {
    const n = Math.min(left, tier?.models.find(m => m.name === k.name)?.min ?? k.min ?? 0);
    if (n > 0) { out.push({ name: k.name, n }); left -= n; }
  }
  return out;
}

/**
 * What a unit's own always-on rules do for an Advance (10.05), read from its datasheet abilities, its leader's
 * ("while this model is leading a unit"), its enhancements and its army's detachment rules (only those for every
 * friendly unit, or the unit's own keywords):
 *   bonus   +N to Advance rolls ("+1 to advance rolls", "Add 1 to Advance rolls")
 *   six     it can change the Advance roll to a 6
 *   reroll  it can re-roll the Advance roll
 *   shootAll it can shoot every ranged weapon after an Advance ("ranged attacks have [ASSAULT]", "eligible to shoot in
 *           a turn in which it Advanced", "if it Advanced ... weapons gain [ASSAULT]")
 *   from    the rules that gave each, for the board's note
 * Rules that only last a turn or a phase, need a stratagem, a choice, a psychic roll or a doctrine, work as an
 * aura on other units, or hang on another condition ("while riled up") are not counted: the board plans for what
 * the unit can always do.
 * -> { bonus, six, reroll, shootAll, from: [{ name, what }] }
 */
const ADV_CONDITION = /until the (end|start)|if you do|riled up|select one|choose one|doctrine|psychic|stratagem|once per|spend|battle focus|within \d+(\.\d+)?"|battle-?shocked|below (its|half)|starting strength|at the start|disposition|if (this|the|that) unit (is|has)\b(?! advanced)|if within|target|enemy|each time|instead of/i;
export function advanceClauses(text) {
  // each bullet / arrow / sentence with the condition it hangs under (the last "...:" before it)
  const out = [];
  let ctxTxt = '';
  const segs = String(text ?? '').replace(/\s+/g, ' ').split(/\s*(?:•|->|→)\s*/);
  for (const [i, seg] of segs.entries()) {
    const t = seg.trim();
    if (!t) continue;
    const sentences = t.split(/(?<=\.)\s+/);
    const head = i === 0 ? '' : ctxTxt;
    for (const sn of sentences) out.push({ text: sn, cond: head });
    if (/:\s*$/.test(t)) ctxTxt = sentences[sentences.length - 1];
  }
  return out;
}
function advanceFromText(name, text, res, { leaderOk = true } = {}) {
  for (const c of advanceClauses(text)) {
    const s = c.text, whole = `${c.cond} ${s}`;
    if (ADV_CONDITION.test(whole)) continue;
    if (!leaderOk && /leading|leads a unit/i.test(whole)) continue;
    const b = s.match(/(?:\+|add )(\d)\s*(?:to (?:its |the |this unit'?s |that unit'?s )?advance rolls?)/i) ?? s.match(/\+(\d) to advance (?:rolls? )?and/i);
    if (b) { res.bonus += Number(b[1]); res.from.push({ name, what: `+${b[1]} to Advance rolls` }); }
    if (/change (?:that |the |its )?advance rolls? to (?:a )?6/i.test(s)) { res.six = true; res.from.push({ name, what: 'Advance roll of 6' }); }
    if (/re-?roll (?:the |its |that )?advance rolls?/i.test(s) || /re-?roll advance rolls/i.test(s)) { res.reroll = true; res.from.push({ name, what: 're-roll the Advance roll' }); }
    if (/ranged (?:attacks|weapons)[^.]*(?:have|gain) \[?assault\]?/i.test(s) || /eligible to shoot[^.]*in a turn in which it advanced/i.test(s)
      || (/advanced/i.test(s) && /weapons[^.]*gain \[?assault\]?/i.test(s))) { res.shootAll = true; res.from.push({ name, what: 'shoots every gun after an Advance' }); }
  }
}
export function advanceRules(cu, army = null) {
  const res = { bonus: 0, six: false, reroll: false, shootAll: false, from: [] };
  const own = new Set([...(cu.keywords ?? []), ...(cu.members ?? []).flatMap(m => [...(m.dcUnit.keywords ?? []), ...(m.dcUnit.faction_keywords ?? [])])].map(upperKw));
  for (const m of cu.members ?? []) {
    for (const a of abilityRecords(m)) {
      if (a.type === 'stratagem' || a.type === 'core') continue;
      // a leader's "while this model is leading a unit" counts only when it leads one here
      advanceFromText(a.name, a.text, res, { leaderOk: (cu.members.length > 1) });
    }
  }
  for (const d of army ? detachmentRules(army) : []) {
    const t = String(d.text ?? '');
    // detachment rules: only those for every friendly unit (of the army's faction), or for this unit's keywords
    const who = t.match(/friendly ([A-Za-z’' /-]+?) units?\b/i);
    if (who && !phraseInKeywords(who[1].toUpperCase(), own)) continue;
    advanceFromText(d.name, t, res);
  }
  // the same rule read twice (two leaders with one ability) counts once
  const seen = new Set();
  res.from = res.from.filter(f => { const k = `${f.name}|${f.what}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return res;
}

export function boardUnit(cu, army = null) {
  const members = cu.members.map(m => {
    const kw = [...(m.dcUnit.keywords ?? []), ...(m.dcUnit.faction_keywords ?? [])];
    const base = BASE_SIZE_OVERRIDES[m.dcUnit.id] ?? m.dcUnit.base_size_mm;
    // oc: the Objective Control of ONE model (14.02 counts the models within range, not the unit)
    return { count: m.ru.model_count ?? 1, fp: footprint(base, kw), label: m.dcUnit.name, leader: m.role === 'leader', oc: parseInt(m.dcUnit.profiles?.[0]?.OC, 10) || 0 };
  });
  // Move bonuses add up (02.02.01): a detachment rule for the unit's keywords, an enhancement for its unit
  const det = detachmentMoveBonus(cu, army);
  const enh = cu.members.map(m => enhancementGrants(m.ru)).filter(g => g.move > 0);
  const mv = { bonus: det.bonus + enh.reduce((a, g) => a + g.move, 0), source: [det.source?.replace(/\s*\(.*$/, ''), ...enh.map(g => g.name)].filter(Boolean).join(' + ') || null };
  const move = Math.min(...cu.members.map(m => Number(m.dcUnit.profiles?.[0]?.M) || 6)) + mv.bonus;
  const ranged = attackerRows(cu, 'shooting', null);
  const ranges = [...new Set(ranged.map(r => parseFloat(r.range)).filter(n => n > 0))].sort((a, b) => a - b);
  const rfMelta = [...new Set(ranged.filter(r => r.kw.rapidFire || r.kw.melta).map(r => parseFloat(r.range)).filter(n => n > 0))];
  // ASSAULT weapons: the only ones a unit can shoot after it Advanced (10.05)
  // a rule that lets it shoot every gun after an Advance makes all of them count (advanceRules)
  const advance = advanceRules(cu, army);
  const assaultRanges = advance.shootAll ? ranges.slice() : [...new Set(ranged.filter(r => r.kw.assault).map(r => parseFloat(r.range)).filter(n => n > 0))].sort((a, b) => a - b);
  // the share of the unit's shooting that each range carries (a rough value against a T4, 3+ target): a unit
  // with one long gun does not shoot with everything from afar (nextturn.rangeShare)
  const dmg = new Map();
  for (const r of ranged) { const rg = parseFloat(r.range), v = (r.count ?? 0) * quickStat(r).v; if (rg > 0 && v > 0) dmg.set(rg, (dmg.get(rg) ?? 0) + v); }
  const sum = [...dmg.values()].reduce((x, y) => x + y, 0);
  const bands = sum > 0 ? [...dmg].sort((x, y) => x[0] - y[0]).map(([range, v]) => ({ range, share: v / sum })) : [];
  // Leadership: a battle-shock roll succeeds against "one or more of the unit's Ld characteristics" (01.07): the best one
  const lds = cu.members.flatMap(m => (m.dcUnit.profiles ?? []).map(q => parseInt(q.Ld, 10))).filter(n => n > 0);
  return { members, move, moveBonus: mv.bonus, moveBonusFrom: mv.source, ranges, assaultRanges, advance, bands, ld: lds.length ? Math.min(...lds) : null, halfRangeWeapons: rfMelta, melee: attackerRows(cu, 'fight', null).length > 0, flags: coreFlags(cu) };
}

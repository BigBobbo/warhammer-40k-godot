// Roster state for the army builder.
//
// The working model IS the 40kdc `Roster` (the same shape the package's
// importers emit and checkRoster validates), so import, legality checking,
// share/export serializers, and the game-format converter all operate on the
// state directly. Loadouts live on each unit as unit-wide weapon counts
// (ru.wargear = [{ref, count}]), edited through the package's loadout maths
// (baseLoadout / weaponBounds / clampWeaponCount / validateLoadout).

import * as DC from '@w40k/data/40kdc';
import { GAME_NAME_CANON_ENTRIES } from '@w40k/data/canon';
import { createConverter, ALLIED_FACTIONS, FACTION_DISPLAY_OVERRIDES } from './gameformat.mjs';
import { applyDataPatches, bearerKeywords, CODEX_OVERLAY_BASE_VERSION } from './data-patches.mjs';
import { canBear, maxHolders, isUpgrade } from './enhancement-rules.mjs';
import * as DR from './detachment-rules.mjs';
import { exceedsOptions, nearestAllowed } from './loadout-options.mjs';

// Inject local dataset corrections (the Wahapedia codex datasheets for
// Adeptus Custodes / Orks — WP-W3 — and the codex detachments/enhancements)
// into RAW_DATA before anything reads it. createConverter below and the
// package importer both hold these arrays by reference, so the in-place patch
// reaches every consumer.
applyDataPatches(DC.RAW_DATA);
if (CODEX_OVERLAY_BASE_VERSION && DC.DATASET_VERSION !== CODEX_OVERLAY_BASE_VERSION) {
  // The overlay is a diff against one bundle release; re-run
  // scripts/40kdc/gen_codex_builder_patch.mjs after re-bundling.
  console.warn(`[builder] codex overlay was generated against 40kdc ${CODEX_OVERLAY_BASE_VERSION}, ` +
    `bundle is ${DC.DATASET_VERSION}`);
}

export const dc = DC; // the full engine, re-exported for views/dialogs

export const conv = createConverter({
  rawData: DC.RAW_DATA,
  describeAbility: DC.describeAbility,
  canonEntries: GAME_NAME_CANON_ENTRIES,
});

// The package's own `DC.dataset` is built when the bundle loads — BEFORE the
// patch above — so it would check and import against pre-codex records.
// Rebuild it over the patched RAW_DATA (legality checks, the list importer,
// dataset-backed export formats all take it), with the same loadout rows the
// editor uses (conv.loadoutModels: a default Praesidium Shield is part of the
// base loadout), so the legality checker and the loadout editor agree.
function buildLoadoutDataset() {
  const unitCompositions = DC.RAW_DATA.unitCompositions.map(c => {
    const u = conv.unitById.get(`${c.faction_id}::${c.unit_id}`);
    const models = u ? conv.loadoutModels(u, c.faction_id, c) : c.models;
    // 40kdc 1.4.5 ships the Ork Boyz / Nobz compositions with stale `tiers`
    // naming a "Boss Nob" row the composition no longer has (Codex: Orks
    // "Nob"); the package's legality checker then flags every Boyz loadout
    // ("slugga: 9 below min 10"). A tier list that names rows the composition
    // does not have cannot describe it: check against the rows instead. (The
    // game never reads `tiers`; its data is left as is.)
    const staleTiers = (c.tiers ?? []).some(t => (t.models ?? []).some(tm => !c.models.some(m => m.name === tm.name)));
    if (models === c.models && !staleTiers) return c;
    const out = { ...c, models };
    if (staleTiers) delete out.tiers;
    return out;
  });
  return new DC.Dataset({ ...DC.RAW_DATA, unitCompositions });
}
export const ds = buildLoadoutDataset();

// Factions with full in-game rule automation (FactionAbilityManager tables).
export const FULLY_SUPPORTED_FACTIONS = new Set([
  'orks', 'adeptus-custodes', 'adeptus-astartes', 'agents-of-the-imperium',
]);

export const ROLE_ORDER = [
  'epic-hero', 'character', 'battleline', 'infantry', 'mounted', 'beast',
  'swarm', 'monster', 'vehicle', 'dedicated-transport', 'fortification',
];

export function roleLabel(role) {
  const labels = {
    'epic-hero': 'Epic Heroes',
    'character': 'Characters',
    'battleline': 'Battleline',
    'infantry': 'Infantry',
    'mounted': 'Mounted',
    'beast': 'Beasts',
    'swarm': 'Swarms',
    'monster': 'Monsters',
    'vehicle': 'Vehicles',
    'dedicated-transport': 'Dedicated Transports',
    'fortification': 'Fortifications',
  };
  return labels[role] ?? 'Other';
}

// ---------------------------------------------------------------------------
// State

const DRAFT_KEY = 'w40k_builder_draft';

export const state = {
  roster: newRoster(),
  selectedUnit: -1,      // index into roster.units
  cloudName: null,       // army name this roster was loaded from / saved to
  importReport: null,    // {title, warnings: [...]} from the last import
  status: null,          // {kind: 'ok'|'err'|'info', text} transient toast
  listeners: new Set(),
};

export function newRoster() {
  return {
    name: 'New Army',
    source: { format: 'roster-json', generated_by: 'w40k-army-builder' },
    faction_id: null,
    detachments: [],
    battle_size: 'strike-force',
    force_disposition: null,
    points: { declared_limit: 2000, detachment_cap: 3, total_reported: null, total_computed: 0 },
    units: [],
    game_version: { edition: '11th', dataslate: 'launch' },
    diagnostics: {
      resolved_units: 0, unresolved_units: 0,
      resolved_weapons: 0, unresolved_weapons: 0, warnings: [],
    },
  };
}

export function subscribe(fn) {
  state.listeners.add(fn);
  return () => state.listeners.delete(fn);
}

let notifyScheduled = false;
export function notify() {
  saveDraft();
  if (notifyScheduled) return;
  notifyScheduled = true;
  queueMicrotask(() => {
    notifyScheduled = false;
    for (const fn of state.listeners) fn();
  });
}

export function setStatus(kind, text, ttlMs = 4000) {
  state.status = { kind, text };
  notify();
  if (ttlMs) {
    setTimeout(() => {
      if (state.status && state.status.text === text) {
        state.status = null;
        notify();
      }
    }, ttlMs);
  }
}

// ---------------------------------------------------------------------------
// Dataset lookups

export function factionList() {
  const seen = new Set();
  const out = [];
  for (const u of DC.RAW_DATA.units) {
    if (!seen.has(u.faction_id)) { seen.add(u.faction_id); }
  }
  for (const f of DC.RAW_DATA.factions) {
    // Factions without units aren't buildable — except the Space Marine
    // chapters (Space Wolves, Blood Angels, ...), which build from their
    // parent's datasheets (chapterUnitAllowed). Leaving them out made an
    // imported Space Wolves list show the first faction in the dropdown.
    if (!seen.has(f.id) && !seen.has(f.parent_faction_id)) continue;
    out.push({
      id: f.id,
      name: FACTION_DISPLAY_OVERRIDES[f.id] ?? f.name,
      logo_url: f.logo_url ?? null,
      supported: FULLY_SUPPORTED_FACTIONS.has(f.id),
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

export function factionName(fid) {
  return FACTION_DISPLAY_OVERRIDES[fid] ??
    DC.RAW_DATA.factions.find(f => f.id === fid)?.name ?? fid ?? '';
}

export function detachmentList(fid) {
  // Pre-codex detachments a codex superseded are kept for importing old
  // lists but not offered (WP-C46: Shield Host, Talons of the Emperor, ...).
  return conv.detachmentsOf(fid)
    .filter(d => !d.superseded_by_codex)
    .slice()
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Parent faction of a chapter faction (space-wolves -> adeptus-astartes), else null. */
export function parentFactionId(fid) {
  return DC.RAW_DATA.factions.find(f => f.id === fid)?.parent_faction_id ?? null;
}

/**
 * May a chapter-faction army (fid has a parent) take this parent datasheet?
 * Yes when every faction keyword it carries is the parent's or this
 * chapter's: Space Wolves take Intercessors and Grey Hunters, not Death
 * Company Marines.
 */
export function chapterUnitAllowed(fid, raw) {
  const f = DC.RAW_DATA.factions.find(x => x.id === fid);
  const parent = f?.parent_faction_id ? DC.RAW_DATA.factions.find(x => x.id === f.parent_faction_id) : null;
  if (!parent) return true;
  const ok = new Set([...(parent.keywords ?? []), ...(f.keywords ?? []), parent.name, f.name]
    .map(k => String(k).toLowerCase()));
  const chapters = new Set(DC.RAW_DATA.factions.filter(x => x.parent_faction_id === parent.id)
    .map(x => x.name.toLowerCase()));
  return (raw.faction_keywords ?? []).every(k => ok.has(String(k).toLowerCase()) || !chapters.has(String(k).toLowerCase()));
}

/** Every Force Disposition; `allowed` = given by a selected detachment. */
export function forceDispositions() {
  const fds = DC.RAW_DATA.forceDispositions ?? [];
  const allowed = allowedDispositionIds();
  return fds.map(fd => ({ id: fd.id, name: fd.name ?? fd.id, allowed: !allowed.length || allowed.includes(fd.id) }));
}

/** Raw 40kdc unit + composition + wargear options for a roster unit.
 * `comp.models` are the loadout rows (conv.loadoutModels: default weapons +
 * default non-weapon wargear such as the Shield-Captain's Praesidium Shield),
 * the shape every DC loadout call below takes. */
export function unitData(unitId, unitFactionId) {
  const found = conv.findUnitById(unitFactionId ?? state.roster.faction_id, unitId);
  if (!found) return null;
  const raw = found.unit;
  const rawComp = conv.compByUnit.get(`${found.factionId}::${raw.id}`) ?? null;
  const comp = rawComp ? { ...rawComp, models: conv.loadoutModels(raw, found.factionId, rawComp) } : null;
  const options = (DC.RAW_DATA.wargearOptions ?? []).filter(
    o => o.unit_id === raw.id && o.faction_id === found.factionId);
  return { raw, comp, options, factionId: found.factionId };
}

/** Display name of a loadout id: a weapon, or a non-weapon wargear item. */
export function loadoutItemName(raw, factionId, id) {
  return conv.wres.resolve(factionId, id)?.name ??
    conv.wargearItems(raw, factionId).get(id)?.name ?? id;
}

/** Points of a roster unit's datasheet at its size + priced wargear
 * (codex wargear_points, e.g. +25 per Praesidium Shield), for its ordinal. */
export function unitBasePoints(data, modelCount, counts, ordinal = 1) {
  return DC.baseUnitPoints(data.raw, modelCount, ordinal) +
    conv.wargearPointsFor(data.raw, data.factionId, counts);
}

/** Buildable squad sizes for a unit: every model count a point tier covers
 * (a range tier `models`..`models_max` covers each count in it, as in
 * generate-armies.mjs). */
export function sizeChoices(raw) {
  const all = new Set();
  for (const t of raw.points ?? []) {
    for (let n = t.models; n <= (t.models_max ?? t.models); n++) all.add(n);
  }
  const sizes = [...all].sort((a, b) => a - b);
  if (sizes.length) return sizes;
  const min = raw.model_count?.min ?? 1;
  const max = raw.model_count?.max ?? min;
  return min === max ? [min] : [min, max];
}

/**
 * Battlefield-role classification. Only characters / epic heroes / battleline
 * / dedicated transports carry an explicit role in the dataset; everything
 * else is classified from its keywords.
 */
export function classifyUnit(raw) {
  if (raw.role) return raw.role;
  const kws = new Set((raw.keywords ?? []).map(k => k.toLowerCase()));
  for (const k of ['fortification', 'vehicle', 'monster', 'mounted', 'beast', 'swarm', 'infantry']) {
    if (kws.has(k)) return k;
  }
  return 'other';
}

/** Units addable for the current faction, grouped by role, plus allies. */
export function unitBrowserGroups(query = '') {
  const fid = state.roster.faction_id;
  if (!fid) return [];
  const q = DC.normalizeName ? DC.normalizeName(query) : query.toLowerCase();
  const groups = new Map();
  const push = (raw, alliedFrom = null) => {
    // Pre-codex datasheets a codex superseded (Custodian Guard -> Custodian
    // Guard Sodality, ...) stay in the data for old lists but are not offered
    // as new picks (decision D1, WP-W3).
    if (raw.superseded_by_codex) return;
    if (q && !(DC.normalizeName?.(raw.name) ?? raw.name.toLowerCase()).includes(q)) return;
    const key = alliedFrom ? `allied:${alliedFrom}` : classifyUnit(raw);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(raw);
  };
  // A chapter (Space Wolves) builds from its parent's datasheets (40kdc keeps
  // every Space Marine datasheet under adeptus-astartes).
  const parent = parentFactionId(fid);
  for (const u of DC.RAW_DATA.units) {
    if (u.faction_id === fid) push(u);
    else if (parent && u.faction_id === parent && chapterUnitAllowed(fid, u)) push(u);
  }
  for (const af of ALLIED_FACTIONS[fid] ?? ALLIED_FACTIONS[parent] ?? []) {
    for (const u of DC.RAW_DATA.units) {
      if (u.faction_id === af) push(u, af);
    }
  }
  const ordered = [];
  for (const role of ROLE_ORDER) {
    if (groups.has(role)) ordered.push({ key: role, label: roleLabel(role), units: sortUnits(groups.get(role)) });
    groups.delete(role);
  }
  for (const [key, units] of groups) {
    const label = key.startsWith('allied:')
      ? `Allied — ${factionName(key.slice(7))}`
      : roleLabel(key);
    ordered.push({ key, label, units: sortUnits(units) });
  }
  return ordered;
}

function sortUnits(units) {
  return units.sort((a, b) => a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// Loadout helpers (thin wrappers over the package's loadout maths)

export function countsOf(ru) {
  const counts = new Map();
  for (const wg of ru.wargear ?? []) {
    if (wg.ref?.id) counts.set(wg.ref.id, (counts.get(wg.ref.id) ?? 0) + wg.count);
  }
  return counts;
}

export function writeCounts(ru, counts, unitFactionId) {
  ru.wargear = [];
  const data = unitData(ru.ref?.id, unitFactionId);
  for (const [wid, count] of counts) {
    if (count <= 0) continue;
    const name = data ? loadoutItemName(data.raw, data.factionId, wid)
      : (conv.wres.resolve(unitFactionId, wid)?.name ?? wid);
    ru.wargear.push({ ref: { id: wid, raw_name: name, resolved: true, candidates: [] }, count });
  }
}

export function loadoutBounds(ru) {
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return new Map();
  return DC.weaponBounds(data.raw, ru.model_count, data.options, data.comp?.models);
}

export function loadoutViolations(ru) {
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return [];
  return [
    ...DC.validateLoadout(data.raw, ru.model_count, data.options, countsOf(ru), data.comp?.models),
    ...unreplacedRemovals(data, ru.model_count, countsOf(ru)),
    ...overOptions(data, ru.model_count, countsOf(ru)),
  ];
}

/** More wargear than the datasheet's options give together (loadout-options.mjs): 'exceeds-options'. */
export function overOptions(data, modelCount, counts) {
  const base = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models).counts;
  if (!exceedsOptions(data, modelCount, base, counts)) return [];
  const gained = [...counts].filter(([id, n]) => n > (base.get(id) ?? 0));
  const names = gained.map(([id, n]) => `${n} ${loadoutItemName(data.raw, data.factionId, id)}`);
  return [{ id: gained[0][0], code: 'exceeds-options', message: `More than the datasheet's wargear options allow together: ${names.join(', ')}` }];
}

// Wargear ids of a datasheet's options and of its loadout are not always spelled alike
// ("kustom-choppa" in an option, "kustom-choppa-boyz" in the loadout): an id matches the
// other when equal or when one is the other plus a "-suffix".
const sameItem = (a, b) => a === b || a.startsWith(`${b}-`) || b.startsWith(`${a}-`);

/**
 * The datasheet's wargear options are swaps: "replace X with Y" lets X go only when Y comes in
 * (core rules, Wargear Options). A default item the loadout has fewer of than the datasheet's
 * default must be covered by an option that replaces it, through the replacement (or one of
 * its replacement_choice branches; a bundled branch counts once per complete bundle) the
 * loadout gained over the default. An option that replaces X with nothing lets X go freely.
 * Otherwise a model is left without its weapon (e.g. a Custodian Wardens squad whose Guardian
 * Spears were stepped down to 0 without taking Castellan Axes): a loadout violation.
 * Deliberately narrow: only a loadout that gained nothing over the default is checked (a
 * replacement taken anywhere in the unit passes), so it never refuses a loadout the builder's
 * own swap balancing produces, whatever shape the data gives an option.
 */
export function unreplacedRemovals(data, modelCount, counts) {
  const base = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models).counts;
  const keys = new Set([...base.keys(), ...counts.keys()]);
  const gained = (id) => {
    let n = 0;
    for (const k of keys) if (sameItem(k, id)) n += (counts.get(k) ?? 0) - (base.get(k) ?? 0);
    return n;
  };
  // Lenient on the data's swap shapes (an option replacing two items with one, bundles, ids the
  // options spell differently, the builder's own swap balancing): an uncovered drop is only a
  // violation while the loadout gained nothing at all over the default, i.e. an item was stepped
  // down with no replacement taken.
  for (const k of keys) if ((counts.get(k) ?? 0) > (base.get(k) ?? 0)) return [];
  const out = [];
  for (const [id, had] of base) {
    const deficit = had - (counts.get(id) ?? 0);
    if (deficit <= 0) continue;
    let cover = 0;
    for (const o of data.options ?? []) {
      if (!(o.replaces ?? []).some(r => sameItem(r, id))) continue;
      const branches = (o.replacement ?? []).length ? [o.replacement] : (o.replacement_choice ?? []).filter(b => b.length);
      if (!branches.length) { cover = Infinity; break; }
      for (const b of branches) cover += Math.max(0, Math.min(...b.map(gained)));
    }
    if (cover >= deficit) continue;
    const name = loadoutItemName(data.raw, data.factionId, id);
    const missing = deficit - cover;
    out.push({
      id,
      code: 'removed-without-replacement',
      message: `${name}: ${missing} removed without a replacement (the datasheet only lets it go when the wargear that replaces it is taken)`,
    });
  }
  return out;
}

/**
 * Weapon rows for the loadout editor: every id that may appear in this unit's
 * loadout (union of current counts and the bounds' ids), with its display
 * name, profile summary, current count, and legal range.
 */
export function loadoutRows(ru) {
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return [];
  const counts = countsOf(ru);
  const bounds = DC.weaponBounds(data.raw, ru.model_count, data.options, data.comp?.models);
  const ids = new Set([...bounds.keys()]);
  for (const id of counts.keys()) ids.add(id);
  const rows = [];
  for (const id of ids) {
    const w = conv.wres.resolve(data.factionId, id);
    rows.push({
      id,
      name: w?.name ?? loadoutItemName(data.raw, data.factionId, id),
      profiles: w?.profiles ?? [],
      count: counts.get(id) ?? 0,
      min: bounds.get(id)?.min ?? 0,
      max: bounds.get(id)?.max ?? ru.model_count,
    });
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  return rows;
}

/**
 * The wargear option (if any) that introduces `weaponId` as a replacement,
 * used to auto-balance swaps when a stepper changes.
 */
function optionAdding(options, weaponId) {
  for (const o of options) {
    if ((o.replacement ?? []).includes(weaponId)) return { option: o, branch: o.replacement };
    for (const branch of o.replacement_choice ?? []) {
      if (branch.includes(weaponId)) return { option: o, branch };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Roster mutations

export function loadRoster(roster, { cloudName = null, report = null } = {}) {
  state.roster = roster;
  state.selectedUnit = roster.units.length ? 0 : -1;
  state.cloudName = cloudName;
  state.importReport = report;
  repriceAll();
  notify();
}

export function resetRoster() {
  state.roster = newRoster();
  state.selectedUnit = -1;
  state.cloudName = null;
  state.importReport = null;
  notify();
}

export function setName(name) {
  state.roster.name = name;
  saveDraft();
}

export function setFaction(fid) {
  const r = state.roster;
  r.faction_id = fid;
  r.units = [];
  state.selectedUnit = -1;
  const dets = detachmentList(fid);
  r.detachments = dets.length ? [detachmentEntry(dets[0])] : [];
  r.force_disposition = null;
  syncForceDisposition();
  repriceAll();
  notify();
}

function detachmentEntry(det) {
  return { ref: { id: det.id, raw_name: det.name, resolved: true, candidates: [] }, dp_cost: det.detachment_points ?? 1 };
}

/** 11e: an army may take several detachments while their Detachment Points
 * total stays within the pool (lib/detachment-rules.mjs). */
export function detachmentPointsUsed() {
  return state.roster.detachments.reduce((s, d) => s + (d.dp_cost ?? 1), 0);
}

export function detachmentPointsCap() {
  const r = state.roster;
  return r.points.detachment_cap ?? DR.dpCap(r.points.declared_limit);
}

/** Selected detachment records (resolved ones only). */
export function selectedDetachments() {
  const r = state.roster;
  return r.detachments
    .map(d => d.ref?.id ? conv.findDetachment(r.faction_id, d.ref.id) : null)
    .filter(Boolean);
}

/** DP / tag rules the current selection breaks ([] when legal). */
export function detachmentProblems() {
  return DR.selectionProblems(selectedDetachments(), state.roster.points.declared_limit);
}

/** A lone 3 DP detachment at Incursion — legal over the 2 DP pool. */
export function detachmentLoneException() {
  const dets = selectedDetachments();
  return DR.isLoneIncursionException(dets, state.roster.points.declared_limit) && DR.dpUsed(dets) > detachmentPointsCap();
}

// Enhancements belong to a detachment — drop ones no selected detachment has.
function dropOrphanEnhancements(contextName) {
  const r = state.roster;
  const valid = new Set(selectedDetachments().flatMap(d => d.enhancement_ids ?? []));
  let dropped = 0;
  for (const ru of r.units) {
    const eid = ru.enhancement?.id ?? ru.enhancement?.ref?.id;
    if (eid && !valid.has(eid)) { ru.enhancement = null; ru.enhancement_points = null; dropped++; }
  }
  if (dropped) setStatus('info', `${dropped} enhancement(s) removed — not in ${contextName}`);
}

/** Force Dispositions the selected detachments give (all when none resolve). */
export function allowedDispositionIds() {
  return DR.allowedDispositions(selectedDetachments());
}

// The army's Force Disposition must be one its detachments give: keep the
// current pick while it still is, otherwise default to the primary's.
function syncForceDisposition() {
  const r = state.roster;
  const allowed = allowedDispositionIds();
  if (!allowed.length) return;
  if (r.force_disposition && allowed.includes(r.force_disposition)) return;
  const before = r.force_disposition;
  r.force_disposition = allowed[0];
  console.log(`[builder] force disposition ${before ?? '(none)'} -> ${r.force_disposition} (allowed: ${allowed.join(', ')})`);
}

// After the selection changes: enhancements, disposition, prices, redraw.
function afterDetachmentChange(contextName) {
  dropOrphanEnhancements(contextName);
  syncForceDisposition();
  repriceAll();
  notify();
}

/** Set the primary detachment (the first). Additional detachments are kept
 * while they can still join it (DP pool, tags). */
export function setDetachment(detId) {
  const r = state.roster;
  const det = conv.findDetachment(r.faction_id, detId);
  if (!det) {
    r.detachments = [];
  } else {
    const kept = [det];
    const dropped = [];
    for (const rd of r.detachments.slice(1)) {
      const x = rd.ref?.id ? conv.findDetachment(r.faction_id, rd.ref.id) : null;
      if (x && x.id !== det.id && !DR.addProblem(kept, x, r.points.declared_limit)) kept.push(x);
      else if (x && x.id !== det.id) dropped.push(x.name);
    }
    if (dropped.length) setStatus('info', `Removed ${dropped.join(', ')} — can't be combined with ${det.name}`);
    r.detachments = kept.map(detachmentEntry);
  }
  console.log(`[builder] primary detachment: ${det?.name ?? '(none)'} — ${detachmentPointsUsed()}/${detachmentPointsCap()} DP`);
  afterDetachmentChange(det?.name ?? 'the new detachment');
}

/** Add a detachment if it can join the selection. Returns true on add. */
export function addDetachment(detId) {
  const r = state.roster;
  const det = conv.findDetachment(r.faction_id, detId);
  if (!det) return false;
  const problem = DR.addProblem(selectedDetachments(), det, r.points.declared_limit);
  if (problem) {
    setStatus('err', `Can't add ${det.name}: ${problem}`);
    return false;
  }
  r.detachments.push(detachmentEntry(det));
  console.log(`[builder] detachment added: ${det.name} (${DR.dpOf(det)} DP) — ${detachmentPointsUsed()}/${detachmentPointsCap()} DP`);
  afterDetachmentChange(det.name);
  return true;
}

/** Remove an additional detachment (the primary is changed, not removed). */
export function removeDetachment(detId) {
  const r = state.roster;
  const idx = r.detachments.findIndex(d => d.ref?.id === detId);
  if (idx < 1) return false;
  const [gone] = r.detachments.splice(idx, 1);
  console.log(`[builder] detachment removed: ${gone.ref?.raw_name} — ${detachmentPointsUsed()}/${detachmentPointsCap()} DP`);
  afterDetachmentChange('the remaining detachments');
  return true;
}

/** Every other detachment, each with `fits` and the `reason` it can't join. */
export function addableDetachments() {
  const r = state.roster;
  if (!r.faction_id) return [];
  const sel = selectedDetachments();
  const have = new Set(r.detachments.map(d => d.ref?.id));
  return detachmentList(r.faction_id)
    .filter(d => !have.has(d.id))
    .map(d => {
      const reason = DR.addProblem(sel, d, r.points.declared_limit);
      return { ...d, fits: !reason, reason: reason ?? '' };
    });
}

export function setPointsLimit(points) {
  const r = state.roster;
  r.points.declared_limit = points;
  r.battle_size = points <= 1000 ? 'incursion' : 'strike-force';
  r.points.detachment_cap = DR.dpCap(points);
  // A smaller pool keeps detachments in selection order while they still fit
  // (a lone 3 DP detachment stays — legal at Incursion).
  const sel = selectedDetachments();
  if (sel.length > 1) {
    const kept = [sel[0]];
    for (const d of sel.slice(1)) if (!DR.addProblem(kept, d, points)) kept.push(d);
    if (kept.length < sel.length) {
      r.detachments = kept.map(detachmentEntry);
      setStatus('info', `Detachments trimmed to fit ${r.points.detachment_cap} DP`);
      afterDetachmentChange('the detachments that fit the DP pool');
      return;
    }
  }
  notify();
}

export function setForceDisposition(id) {
  const allowed = allowedDispositionIds();
  if (id && allowed.length && !allowed.includes(id)) {
    setStatus('err', 'That Force Disposition is not given by any of your detachments');
    return;
  }
  state.roster.force_disposition = id || null;
  notify();
}

export function addUnit(unitId, unitFactionId = null) {
  const r = state.roster;
  const data = unitData(unitId, unitFactionId);
  if (!data) return;
  const sizes = sizeChoices(data.raw);
  const modelCount = sizes[0] ?? 1;
  const base = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models);
  const ru = {
    ref: { id: data.raw.id, raw_name: data.raw.name, resolved: true, candidates: [] },
    model_count: modelCount,
    points: 0,
    is_warlord: false,
    enhancement: null,
    enhancement_points: null,
    wargear: [],
    leader_attachment: null,
  };
  if (data.factionId !== r.faction_id) ru._unit_faction_id = data.factionId;
  writeCounts(ru, base.counts, data.factionId);
  r.units.push(ru);
  state.selectedUnit = r.units.length - 1;
  repriceAll();
  notify();
}

export function removeUnit(i) {
  const r = state.roster;
  const removed = r.units[i];
  r.units.splice(i, 1);
  // Leaders attached to a removed bodyguard detach (refs point by unit id;
  // only clear when no other copy of that unit remains).
  if (removed) {
    const stillThere = new Set(r.units.map(u => u.ref.id));
    for (const u of r.units) {
      if (u.leader_attachment && !stillThere.has(u.leader_attachment.bodyguard_ref?.id)) {
        u.leader_attachment = null;
      }
    }
  }
  if (state.selectedUnit >= r.units.length) state.selectedUnit = r.units.length - 1;
  repriceAll();
  notify();
}

export function duplicateUnit(i) {
  const r = state.roster;
  const copy = JSON.parse(JSON.stringify(r.units[i]));
  copy.is_warlord = false;
  copy.leader_attachment = null;
  r.units.splice(i + 1, 0, copy);
  state.selectedUnit = i + 1;
  repriceAll();
  notify();
}

export function selectUnit(i) {
  state.selectedUnit = i;
  notify();
}

/**
 * Replace an unresolved (imported) unit with a real datasheet, keeping its
 * army-level choices (warlord flag, size where legal).
 */
export function resolveUnitTo(i, unitId) {
  const r = state.roster;
  const old = r.units[i];
  const data = unitData(unitId, null);
  if (!data) return;
  const sizes = sizeChoices(data.raw);
  const modelCount = sizes.includes(old.model_count) ? old.model_count : sizes[0];
  const ru = {
    ref: { id: data.raw.id, raw_name: data.raw.name, resolved: true, candidates: [] },
    model_count: modelCount,
    points: 0,
    is_warlord: !!old.is_warlord,
    enhancement: null,
    enhancement_points: null,
    wargear: [],
    leader_attachment: null,
  };
  if (data.factionId !== r.faction_id) ru._unit_faction_id = data.factionId;
  const base = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models);
  writeCounts(ru, base.counts, data.factionId);
  r.units[i] = ru;
  repriceAll();
  notify();
}

export function setModelCount(i, modelCount) {
  const ru = state.roster.units[i];
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return;
  // Preserve the player's swaps across the resize: diff current counts vs the
  // old base loadout, re-apply the delta onto the new base, clamp to bounds.
  const oldBase = DC.baseLoadout(data.raw, ru.model_count, data.options, data.comp?.models);
  const current = countsOf(ru);
  const delta = new Map();
  for (const [id, n] of current) delta.set(id, n - (oldBase.counts.get(id) ?? 0));
  for (const [id, n] of oldBase.counts) if (!current.has(id)) delta.set(id, -n);

  ru.model_count = modelCount;
  const newBase = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models);
  const bounds = DC.weaponBounds(data.raw, modelCount, data.options, data.comp?.models);
  const next = new Map(newBase.counts);
  for (const [id, d] of delta) {
    if (!d) continue;
    const want = (next.get(id) ?? 0) + d;
    next.set(id, DC.clampWeaponCount(bounds, id, want));
  }
  writeCounts(ru, next, data.factionId);
  repriceAll();
  notify();
}

/**
 * Set `weaponId` to `requested` in `counts` (clamped to legal bounds) and
 * auto-balance the swap: taking a replacement weapon hands back the weapons it
 * replaces (and vice versa), and bundled choice-branch partners move in step.
 * Mutates `counts`; returns the applied delta.
 */
export function applyWeaponDelta(data, modelCount, counts, weaponId, requested) {
  const bounds = DC.weaponBounds(data.raw, modelCount, data.options, data.comp?.models);
  const before = counts.get(weaponId) ?? 0;
  const after = DC.clampWeaponCount(bounds, weaponId, requested);
  if (after === before) return 0;
  const was = new Map(counts);
  counts.set(weaponId, after);
  const swap = optionAdding(data.options, weaponId);
  if (swap) {
    const steps = after - before;
    for (const rid of swap.option.replaces ?? []) {
      const cur = counts.get(rid) ?? 0;
      counts.set(rid, DC.clampWeaponCount(bounds, rid, cur - steps));
    }
    // A choice branch may bundle several ids (e.g. "slugga AND choppa") — keep
    // the bundled partners in step with the edited weapon.
    for (const bid of swap.branch ?? []) {
      if (bid === weaponId) continue;
      const cur = counts.get(bid) ?? 0;
      counts.set(bid, DC.clampWeaponCount(bounds, bid, cur + steps));
    }
  }
  // Swapping one item at a time does not know that options exclude each other: another alternative of the same swap, or
  // a default weapon taken back, has to hand back what it was swapped for. Where the result is more than the options
  // allow, the nearest loadout they do allow is taken instead.
  const base = DC.baseLoadout(data.raw, modelCount, data.options, data.comp?.models).counts;
  if (exceedsOptions(data, modelCount, base, counts) && !exceedsOptions(data, modelCount, base, was)) {
    const near = nearestAllowed(data, modelCount, base, was, weaponId, after) ?? was;
    counts.clear();
    for (const [id, n] of near) if (n > 0) counts.set(id, n);
    return (counts.get(weaponId) ?? 0) - before;
  }
  return after - before;
}

/** Clamp every weapon count into its legal range for the unit's size. */
export function clampLoadoutToBounds(data, modelCount, counts) {
  const bounds = DC.weaponBounds(data.raw, modelCount, data.options, data.comp?.models);
  for (const [id] of bounds) {
    const cur = counts.get(id) ?? 0;
    const clamped = DC.clampWeaponCount(bounds, id, cur);
    if (clamped !== cur) counts.set(id, clamped);
  }
  return counts;
}

export function setWeaponCount(i, weaponId, requested) {
  const ru = state.roster.units[i];
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return;
  const counts = countsOf(ru);
  applyWeaponDelta(data, ru.model_count, counts, weaponId, requested);
  writeCounts(ru, counts, data.factionId);
  repriceAll(); // priced wargear (+25 per Praesidium Shield) follows the loadout
  notify();
}

export function resetLoadout(i) {
  const ru = state.roster.units[i];
  const data = unitData(ru.ref.id, ru._unit_faction_id);
  if (!data) return;
  const base = DC.baseLoadout(data.raw, ru.model_count, data.options, data.comp?.models);
  writeCounts(ru, base.counts, data.factionId);
  repriceAll();
  notify();
}

export function setEnhancement(i, enhId) {
  const ru = state.roster.units[i];
  if (!enhId) {
    ru.enhancement = null;
    ru.enhancement_points = null;
  } else {
    const e = (DC.RAW_DATA.enhancements ?? []).find(x => x.id === enhId);
    if (!e) return;
    ru.enhancement = { id: e.id, raw_name: e.name, resolved: true, candidates: [] };
    ru.enhancement_points = e.cost ?? 0;
  }
  repriceAll();
  notify();
}

export function setWarlord(i) {
  const r = state.roster;
  r.units.forEach((u, idx) => { u.is_warlord = idx === i; });
  notify();
}

export function setLeaderAttachment(i, bodyguardUnitId) {
  const ru = state.roster.units[i];
  if (!bodyguardUnitId) {
    ru.leader_attachment = null;
  } else {
    const target = state.roster.units.find(u => u.ref.id === bodyguardUnitId);
    ru.leader_attachment = {
      bodyguard_ref: {
        id: bodyguardUnitId,
        raw_name: target?.ref.raw_name ?? bodyguardUnitId,
        resolved: !!target,
        candidates: [],
      },
      role: unitData(ru.ref.id, ru._unit_faction_id)?.raw.attachment_role === 'support' ? 'support' : 'leader',
      provisional: false,
    };
  }
  notify();
}

/** Eligible bodyguard squads (in this roster) for a leader roster-unit. */
export function eligibleBodyguards(ru) {
  const la = (DC.RAW_DATA.leaderAttachments ?? []).find(x => x.leader_id === ru.ref.id);
  // An enhancement can add Leader targets ("LEADER: Wulfen with Storm
  // Shields" on Wolf-Touched), as the package's legality check allows.
  const enhId = ru.enhancement?.id ?? ru.enhancement?.ref?.id;
  const granted = enhId ? (DC.RAW_DATA.enhancements ?? []).find(x => x.id === enhId)?.attachment_bodyguard_ids ?? [] : [];
  if (!la && !granted.length) return [];
  const eligible = new Set([...(la?.eligible_bodyguard_ids ?? []), ...granted]);
  const seen = new Set();
  const out = [];
  for (const u of state.roster.units) {
    if (u.ref.id && eligible.has(u.ref.id) && !seen.has(u.ref.id)) {
      seen.add(u.ref.id);
      out.push({ id: u.ref.id, name: u.ref.raw_name });
    }
  }
  return out;
}

/** Detachment enhancements + who holds each (one per enhancement army-wide;
 * an Upgrade on up to three units, "(one per army)" Upgrades on one).
 * With a roster index, each choice also says whether THAT unit may bear it
 * (printed restriction from rules_text, CHARACTER vs Upgrade — WP-C46). */
export function enhancementChoices(forIndex = null) {
  const dets = selectedDetachments();
  if (!dets.length) return [];
  const taken = new Map();
  const holders = new Map();
  state.roster.units.forEach((u, idx) => {
    const eid = u.enhancement?.id ?? u.enhancement?.ref?.id;
    if (eid) {
      taken.set(eid, idx);
      if (!holders.has(eid)) holders.set(eid, []);
      holders.get(eid).push(idx);
    }
  });
  const ru = forIndex === null ? null : state.roster.units[forIndex];
  const rawUnit = ru ? unitData(ru.ref.id, ru._unit_faction_id)?.raw : null;
  return dets.flatMap(d => (d.enhancement_ids ?? []).map(eid => ({ eid, det: d })))
    .map(({ eid, det }) => ({ e: (DC.RAW_DATA.enhancements ?? []).find(x => x.id === eid), det }))
    .filter(x => x.e)
    .map(({ e, det }) => {
      const hs = holders.get(e.id) ?? [];
      const others = forIndex === null ? hs : hs.filter(i => i !== forIndex);
      const full = others.length >= maxHolders(e);
      const bear = rawUnit ? canBear(e, { name: rawUnit.name, keywords: bearerKeywords(rawUnit) }) : { ok: true, reason: '' };
      return {
        id: e.id,
        name: e.name,
        cost: e.cost ?? 0,
        upgrade: isUpgrade(e),
        keyword_restrictions: e.keyword_restrictions ?? [],
        rules_text: e.rules_text ?? '',
        detachment: det.name,
        takenBy: full ? (others[0] ?? null) : null,
        holders: hs,
        eligible: bear.ok,
        reason: bear.reason,
      };
    });
}

// ---------------------------------------------------------------------------
// Pricing + legality

export function repriceAll() {
  const r = state.roster;
  const ordinals = new Map();
  let total = 0;
  for (const ru of r.units) {
    if (ru.ref?.id) {
      const ordinal = (ordinals.get(ru.ref.id) ?? 0) + 1;
      ordinals.set(ru.ref.id, ordinal);
      const data = unitData(ru.ref.id, ru._unit_faction_id);
      if (data) {
        ru.points = unitBasePoints(data, ru.model_count, countsOf(ru), ordinal);
        ru._tier_missing = DC.pointsTierMissing(data.raw, ru.model_count, ordinal);
      }
    }
    // Enhancement cost is re-derived from the dataset here, like ru.points
    // above — import paths resolve the enhancement by name but don't price
    // it (an imported Kustom Shokk Box showed up costing 0 instead of +10).
    const enhId = ru.enhancement?.id ?? ru.enhancement?.ref?.id;
    if (enhId) {
      const e = (DC.RAW_DATA.enhancements ?? []).find(x => x.id === enhId);
      if (e) ru.enhancement_points = e.cost ?? 0;
    } else if (!ru.enhancement) {
      ru.enhancement_points = null;
    }
    total += (ru.points ?? 0) + (ru.enhancement_points ?? 0);
  }
  r.points.total_computed = total;
  r.diagnostics.resolved_units = r.units.filter(u => u.ref?.resolved).length;
  r.diagnostics.unresolved_units = r.units.length - r.diagnostics.resolved_units;
}

export function legality() {
  try {
    const res = DC.checkRoster(state.roster, ds);
    // Wargear swaps the package checker does not enforce (unreplacedRemovals).
    state.roster.units.forEach((ru, unitIndex) => {
      const data = unitData(ru.ref?.id, ru._unit_faction_id);
      const extra = data ? [...unreplacedRemovals(data, ru.model_count, countsOf(ru)), ...overOptions(data, ru.model_count, countsOf(ru))] : [];
      if (!extra.length) return;
      let ul = res.units.find(u => u.unitIndex === unitIndex);
      if (!ul) res.units.push(ul = { unitId: ru.ref.id, unitIndex, modelCount: ru.model_count, violations: [] });
      ul.violations.push(...extra);
    });
    // Core rules the package checker does not know (lib/detachment-rules.mjs):
    // a lone 3 DP detachment is legal at Incursion; detachments sharing a tag
    // ("Unique: Shield Host") cannot be combined.
    if (detachmentLoneException()) {
      res.army = res.army.filter(i => i.code !== 'detachment-points-over');
    }
    for (const msg of detachmentProblems().filter(m => /share the Unique/.test(m))) {
      res.army.push({ code: 'detachment-tag-shared', id: 'roster', message: msg, unitIndex: null, severity: 'error' });
    }
    return res;
  } catch (e) {
    return { units: [], army: [{ code: 'checker-error', id: 'roster', message: String(e), unitIndex: null, severity: 'warn' }] };
  }
}

export function totalPoints() {
  return state.roster.points.total_computed;
}

// ---------------------------------------------------------------------------
// Draft persistence

function saveDraft() {
  try {
    localStorage.setItem(DRAFT_KEY, JSON.stringify({
      roster: state.roster,
      cloudName: state.cloudName,
      savedAt: Date.now(),
    }));
  } catch (e) { /* storage full/blocked — drafts are best-effort */ }
}

export function loadDraft() {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return false;
    const draft = JSON.parse(raw);
    if (!draft?.roster) return false;
    state.roster = draft.roster;
    state.cloudName = draft.cloudName ?? null;
    state.selectedUnit = state.roster.units.length ? 0 : -1;
    repriceAll();
    return true;
  } catch (e) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Game JSON in/out

export function toGameJson() {
  const d = new Date();
  const createdDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return conv.rosterToGame(state.roster, { createdDate });
}

export function fromGameJson(json, { name = '', cloudName = null } = {}) {
  const { roster, warnings } = conv.gameToRoster(json, { name });
  loadRoster(roster, {
    cloudName,
    report: warnings.length ? { title: 'Imported from game JSON', warnings } : null,
  });
  return { roster, warnings };
}

// List import: pasted text (GW app, New Recruit, ListForge, rosterizer …) or
// game JSON, normalized into an editable Roster.
//
// Primary path is the package's own multi-format importer (tryImportRoster).
// When it can't make sense of the text, the legacy parser (js/parser.js — the
// loose "faction on line 1" format the old uploader page accepted) runs as a
// fallback and its output is resolved against the dataset here.
//
// Both paths end in normalizeImportedRoster(), which snaps squad sizes to real
// point tiers (GW text carries no model counts) and normalizes weapon counts
// into legal bounds, starting fresh units from their default loadout.

import {
  dc, ds, conv, unitData, sizeChoices, countsOf, writeCounts,
  applyWeaponDelta, clampLoadoutToBounds,
} from './store.js';
import { looseName, normName } from './dckit.mjs';
import { notIn11eWarning } from './not-in-11e.mjs';

/**
 * Typography the GW app / phones put into exported lists that breaks name
 * matching: the GW app writes "Contemptor‑Galatus Dreadnought" and
 * "Grav‑Tank" with U+2011 NON-BREAKING HYPHEN, so the datasheet name
 * "Contemptor-Galatus Dreadnought" never matched. Unicode hyphens become
 * "-", no-break / thin spaces become plain spaces, soft hyphens go.
 * (En / em dashes are left alone: they separate names from points/profiles.)
 */
export function normalizeListText(text) {
  return String(text ?? '')
    .replace(/[\u2010\u2011\u2043\uFE63\uFF0D]/g, '-')
    .replace(/[\u00A0\u2007\u202F]/g, ' ')
    .replace(/\u00AD/g, '');
}

// Collections answer find() with the record itself or a wrapper holding it in .raw.
const findIn = (coll, name) => { try { const x = coll?.find(name) ?? null; return x?.raw ?? x; } catch { return null; } };
const battleSizeOf = (pts) => pts <= 1000 ? 'Incursion' : pts <= 2000 ? 'Strike Force' : 'Onslaught';

/**
 * Best Coast Pairings exports put the whole army header on one line:
 *   "<list name> - Iron Hands - Purge the Foe - Medusa's Wrath, Phobos Shadow Force (2000 Points)"
 * (list name, faction, Force Disposition, detachments). The package's GW reader takes that whole line
 * as the list's name, so the faction fell back to a guess from the units and the detachments were lost.
 * Rewrite it into the GW app's own header (name, parent faction, faction, detachments, disposition,
 * battle size), but only when the pieces are a known faction and known detachments, read from the
 * right, so the list's own name may hold " - " too.
 */
export function bcpHeader(text) {
  const lines = String(text ?? '').split('\n');
  for (let i = 0; i < Math.min(lines.length, 12); i++) {
    const m = lines[i].match(/^(.*\S)\s*\((\d[\d,]*)\s*points?\)\s*$/i);
    if (!m || !m[1].includes(' - ')) continue;
    const parts = m[1].split(/\s+-\s+/);
    if (parts.length < 3) continue;
    // comma-separated; " and " splits a piece only when the piece is not itself a detachment's name
    const dets = parts[parts.length - 1].split(/\s*,\s*/).filter(Boolean)
      .flatMap(d => findIn(ds.detachments, d) ? [d] : d.split(/\s+and\s+/));
    const detNames = dets.map(d => findIn(ds.detachments, d)?.name ?? null);
    if (!dets.length || detNames.some(n => !n)) continue;
    let k = parts.length - 2;
    const disp = findIn(ds.forceDispositions, parts[k])?.name ?? null;
    if (disp) k--;
    const fac = k >= 0 ? findIn(ds.factions, parts[k]) : null;
    if (!fac) continue;
    // the GW app writes the parent faction as "Space Marines" (the record's name, "Adeptus Astartes", made the
    // package read the chapter line as a detachment when this header is the list's first line) (1.222.0)
    const parent = fac.parent_faction_id === 'adeptus-astartes' ? 'Space Marines'
      : fac.parent_faction_id ? findIn({ find: () => ds.factions.get(fac.parent_faction_id) })?.name : null;
    const pts = Number(m[2].replace(/,/g, ''));
    const name = parts.slice(0, k).join(' - ') || 'Army';
    const header = [`${name} (${pts} points)`, '', ...(parent ? [parent] : []), fac.name,
      detNames.join(detNames.length > 2 ? ', ' : ' and ').replace(/, ([^,]*)$/, ' and $1'),
      ...(disp ? [disp] : []), `${battleSizeOf(pts)} (${pts} points)`];
    console.log(`[import] Best Coast Pairings header read: ${fac.name} · ${detNames.join(', ')}${disp ? ` · ${disp}` : ''} · ${pts} pts`);
    lines.splice(i, 1, ...header);
    return lines.join('\n');
  }
  return text;
}

/**
 * Best Coast Pairings (and some players) give a model a nickname with its datasheet in brackets:
 * "Shugoki (Caanok Var) (110 pts)", "Iron Father Iron (Iron Father Feirros)(105 pts)". When the line
 * as written is not a datasheet but the name in brackets is, keep the datasheet's name.
 */
export function nicknamedUnits(text) {
  return String(text ?? '').split('\n').map(line => {
    const m = line.match(/^(\s*)(.+?)\s*\(([^()]+)\)\s*(\(\s*\d[\d,]*\s*(?:pts|points)\s*\))\s*$/i);
    if (!m || /^\d/.test(m[3].trim())) return line;
    if (findIn(ds.units, `${m[2]} (${m[3]})`) || findIn(ds.units, m[2]) || !findIn(ds.units, m[3].trim())) return line;
    console.log(`[import] nickname "${m[2]}" read as the datasheet ${m[3].trim()}`);
    return `${m[1]}${m[3].trim()} ${m[4]}`;
  }).join('\n');
}

/**
 * Import pasted list text. Returns { roster, report } or throws with a
 * readable message.
 */
export function importText(text, { factionOverride = null } = {}) {
  text = nicknamedUnits(bcpHeader(normalizeListText(text)));
  const notes = [];
  let roster = null;
  let source = null;
  // GW app exports (v2.8+) mark attached units with "• Attached as: Leader
  // (Character)" lines, which the package reads as wargear (and, inside a
  // squad, as an extra model). Take them out and re-apply them below.
  const gw = extractGwAttachments(text);
  text = gw.text;

  // Event exports the package misreads (1.222.0): "Adeptus Astartes (Blood Angels)" on one line.
  text = tidyEventFormats(text);

  // The text as pasted first; then, for a New Recruit unit body under a GW app
  // header (the package reads neither half alone), the header written the WTC way.
  for (const [how, t] of [['as pasted', text], ['GW header as WTC', gwHeaderAsWtc(text)]]) {
    if (roster || !t) continue;
    const res = dc.tryImportRoster(t, { dataset: ds }); // the patched dataset (store.js), not the pre-patch default
    if (res.ok && res.roster) {
      const r = res.roster;
      const fixes = [];
      dropGroupHeaders(r, fixes);
      resolveRenamedUnits(r, fixes);
      const resolvedUnits = (r.units ?? []).filter(u => u.ref?.id).length;
      const totalUnits = (r.units ?? []).length;
      const usable = r.faction_id && totalUnits > 0 && resolvedUnits >= Math.ceil(totalUnits / 2);
      if (usable) {
        roster = r;
        source = `package importer (${r.source?.format ?? '?'}${how === 'as pasted' ? '' : `, ${how}`})`;
        notes.push(...fixes);
        // the list's own name: ListForge's "List Name:" (the package takes its first group line), and the GW title
        // line the WTC header replaced
        const title = text.match(/^\s*List Name:\s*(.+?)\s*$/im)?.[1]
          ?? (how === 'as pasted' ? null : text.split(/\r?\n/).find(l => l.trim())?.replace(/\s*\(\s*[\d,]+\s*points?\s*\)\s*$/i, '').trim());
        if (title) roster.name = title.slice(0, 80);
        applyHeaderFacts(roster, text, notes);
        resolveRosterEnhancements(roster, notes);
        for (const w of r.diagnostics?.warnings ?? []) {
          notes.push(w.raw_name ? `${w.code}: ${w.raw_name}` : `${w.code}: ${w.message}`);
        }
      } else {
        notes.push(`package importer (${how}) matched ${resolvedUnits}/${totalUnits} units` +
          (r.faction_id ? '' : ' and no faction'));
      }
    } else if (res.reason) {
      notes.push(`package importer (${how}): ${res.reason}`);
    }
  }

  if (!roster) {
    roster = legacyParse(text, factionOverride, notes);
  }
  // A reader can take a layout it half understands (lines it does not know are skipped, quietly): when its units
  // come far short of the list's own total and the line-by-line reader comes closer, that one is right.
  const declared = declaredTotal(text);
  if (roster && declared && Math.abs(listedTotal(roster) - declared) > 50) {
    const loose = looseParse(text, factionOverride ?? roster.faction_id, []);
    if (loose && Math.abs(listedTotal(loose) - declared) < Math.abs(listedTotal(roster) - declared)) {
      notes.push(`${source ?? 'the importer'} read ${listedTotal(roster)} of the list's ${declared} pts — read line by line instead`);
      roster = loose;
      source = 'line-by-line reader';
    }
  }
  if (!roster) {
    roster = looseParse(text, factionOverride, notes);
    if (roster) source = 'line-by-line reader';
  }
  if (!roster) {
    throw new Error('Could not parse the list. Supported: GW app, New Recruit (text/JSON), ListForge, rosterizer, or the plain "Faction (points)" format.');
  }

  if (factionOverride && !roster.faction_id) {
    roster.faction_id = factionOverride;
    notes.push(`faction set manually: ${factionOverride}`);
  }

  resolveRosterEnhancements(roster, notes);
  applyGwAttachments(roster, gw.groups, notes);
  normalizeImportedRoster(roster, notes);
  return { roster, report: { title: `Imported via ${source ?? 'legacy parser'}`, warnings: notes } };
}

// ---------------------------------------------------------------------------
// GW app "Attached Units" blocks.
//
//   Attached Unit 1
//
//   Logan Grimnar (150 points)
//   •  Attached as: Leader (Character)
//     • Warlord
//     ...
//   Terminator Assault Squad (395 points)
//   •  Attached as: Bodyguard

const UNIT_HEADER_RE = /^(\S.*?)\s*\((\d+)\s*(?:points?|pts?)\)\s*$/i;
const ATTACHED_AS_RE = /^\s*[•·*-]?\s*Attached as:\s*(.+?)\s*$/i;
const ATTACHED_GROUP_RE = /^\s*Attached Unit\s+\d+\s*$/i;

/** Strip "Attached as:" lines; return the cleaned text and the attached
 * groups: [[{name, nth, role: 'leader'|'support'|'bodyguard'}]], where nth is
 * the 0-based occurrence of that unit name among the list's unit headers. */
export function extractGwAttachments(text) {
  // The GW app pads its bullets with invisible WORD JOINERs (U+2060) and
  // no-break spaces.
  const lines = String(text).replace(/[\u2060\u200B\uFEFF]/g, '').replace(/\u00A0/g, ' ').split(/\r?\n/);
  const out = [];
  const groups = [];
  const seen = new Map();
  let group = null;
  let last = null;
  for (const line of lines) {
    if (ATTACHED_GROUP_RE.test(line)) {
      group = [];
      groups.push(group);
      out.push(line);
      continue;
    }
    const hm = line.match(UNIT_HEADER_RE);
    if (hm) {
      const k = looseName(hm[1]);
      const nth = seen.get(k) ?? 0;
      seen.set(k, nth + 1);
      last = { name: hm[1].trim(), nth };
      out.push(line);
      continue;
    }
    const am = line.match(ATTACHED_AS_RE);
    if (am) {
      if (group && last) {
        const role = /bodyguard/i.test(am[1]) ? 'bodyguard' : (/support/i.test(am[1]) ? 'support' : 'leader');
        group.push({ ...last, role });
      }
      continue;
    }
    // A role-group heading ("BATTLELINE", "OTHER DATASHEETS") ends the
    // attached-units section.
    if (/^[A-Z][A-Z &/-]+$/.test(line.trim())) group = null;
    out.push(line);
  }
  return { text: out.join('\n'), groups: groups.filter(g => g.length) };
}

/** Point each group's Leader / Support characters at its Bodyguard unit. */
function applyGwAttachments(roster, groups, notes) {
  if (!groups.length) return;
  const units = roster.units ?? [];
  const pick = (entry) => {
    const k = looseName(entry.name);
    return units.filter(u => looseName(u.ref?.raw_name ?? '') === k)[entry.nth] ?? null;
  };
  for (const g of groups) {
    const bg = g.find(e => e.role === 'bodyguard');
    const bgUnit = bg ? pick(bg) : null;
    if (!bgUnit?.ref?.id) {
      notes.push(`attached unit (${g.map(e => e.name).join(' + ')}): bodyguard not found — attach it by hand`);
      continue;
    }
    for (const e of g) {
      if (e.role === 'bodyguard') continue;
      const ru = pick(e);
      if (!ru) continue;
      ru.leader_attachment = {
        bodyguard_ref: { id: bgUnit.ref.id, raw_name: bgUnit.ref.raw_name, resolved: true, candidates: [] },
        role: e.role,
        provisional: false,
      };
    }
  }
}

// ---------------------------------------------------------------------------
// Event list formats (1.222.0). Checked against every list of a 127-player
// event on Best Coast Pairings: GW app, New Recruit (WTC, simple, compact under
// a GW app header), ListForge (detailed, with "A + B (N pts)" groups) and the
// hand-written layouts players post.

const DISPOSITION_IDS = {
  'take and hold': 'take-and-hold', 'priority assets': 'priority-assets', 'purge the foe': 'purge-the-foe',
  reconnaissance: 'reconnaissance', disruption: 'disruption',
};
const DISP_NAMES_RE = 'take and hold|priority assets|purge the foe|reconnaissance|disruption';
// "Take and Hold", "Disposition: Reconnaissance", "+ FORCE DISPOSITION: Purge the Foe", "Mission: Purge the Foe"
const DISP_LINE_RE = new RegExp(`^\\s*(?:\\+\\s*)?(?:(?:force\\s+)?disposition|mission)?\\s*:?\\s*(${DISP_NAMES_RE})\\s*$`, 'i');
// "- Purge the Foe -" inside a one-line header ("Iron Hands - Purge the Foe - Medusa's Wrath, ... (2000 Points)")
const DISP_INLINE_RE = new RegExp(`(?:^|\\s[-–—·|]\\s)(${DISP_NAMES_RE})(?=\\s[-–—·|]\\s|\\s*$)`, 'i');
const UNIT_POINTS_RE = /\(\s*(\d{1,4})\s*(?:pts?|points?)\s*\)\s*$/i;

/**
 * The list's Force Disposition from its header: the first line that is a disposition, or names one.
 * -> 'take-and-hold' | ... | null
 */
export function headerDisposition(text) {
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = line.match(DISP_LINE_RE) ?? (/\(\s*[\d,]+\s*points?\s*\)\s*$/i.test(line) || / [-–—] /.test(line) ? line.match(DISP_INLINE_RE) : null);
    if (m) return DISPOSITION_IDS[m[1].toLowerCase()];
  }
  return null;
}

/** The detachment names a list's header gives, in the ways lists write them. -> string[] */
export function headerDetachmentNames(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const split = (s) => s.split(/\s*(?:,\s*and\s+|,\s*|\s+and\s+|\s+\+\s+|\s+·\s+)\s*/i).map(x => x.replace(/\s*\(\s*\d+\s*DP\s*\)\s*$/i, '').trim()).filter(Boolean);
  for (const line of lines) {
    let m = line.match(/^(.+?)\s*\(\s*\d+\s*Detachment Points?\s*\)\s*$/i);
    if (m) return split(m[1]);
    m = line.match(/^\s*\+?\s*Detachment(?:\(s\)|s)?\s*:\s*(.+)$/i);
    if (m) return split(m[1]);
    if (/\(\s*\d+\s*DP\s*\)/i.test(line)) return split(line);
  }
  return [];
}

/** Text clean-ups before any reader sees the list. */
export function tidyEventFormats(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // "Adeptus Astartes (Blood Angels)": the chapter on a line of its own, as the GW app writes it
    const ch = line.match(/^\s*(?:Adeptus Astartes|Space Marines)\s*\(\s*([^)]+?)\s*\)\s*$/i);
    if (ch && conv.factionIdForName(ch[1])) { out.push('Space Marines', ch[1]); continue; }
    out.push(line);
  }
  return out.join('\n');
}

/**
 * A GW app header ("Name (2,000 Points)" / faction / [chapter] / "A and B (3 Detachment Points)" / disposition /
 * "Strike Force (2,000 Points)") over a body the GW app does not write (New Recruit's "Char1: 1x Name (N pts): ..."),
 * with the header written the WTC way, which the package reads with that body. null when there is no such header.
 */
export function gwHeaderAsWtc(text) {
  const lines = String(text ?? '').split(/\r?\n/);
  const di = lines.findIndex(l => /\(\s*\d+\s*Detachment Points?\s*\)\s*$/i.test(l));
  if (di < 1 || di > 15) return null;
  // the line straight above the detachments: the chapter under "Space Marines", or the faction itself
  const factionName = [lines[di - 1], lines[di - 2]].map(l => String(l ?? '').trim()).find(l => l && conv.factionIdForName(l)) ?? null;
  if (!factionName) return null;
  const dets = headerDetachmentNames(lines[di]);
  const disp = headerDisposition(lines.slice(di + 1, di + 3).join('\n'));
  let end = di + 1;
  while (end < lines.length && end <= di + 3 && (!lines[end].trim() || DISP_LINE_RE.test(lines[end]) || /^(?:Combat Patrol|Incursion|Strike Force|Onslaught)\b/i.test(lines[end].trim()))) end++;
  const total = (lines.slice(0, di).join(' ').match(/\(\s*([\d,]+)\s*points?\s*\)/i)?.[1] ?? '').replace(/,/g, '');
  const head = [
    `+ FACTION KEYWORD: ${factionName}`,
    `+ DETACHMENT: ${dets.join(', ')}`,
    total ? `+ TOTAL ARMY POINTS: ${total}pts` : null,
    '+ BATTLE SIZE: Strike Force (2000 point limit)',
    disp ? `+ FORCE DISPOSITION: ${Object.keys(DISPOSITION_IDS).find(k => DISPOSITION_IDS[k] === disp).replace(/\b\w/g, c => c.toUpperCase()).replace(/ And /, ' and ').replace(/ The /, ' the ')}` : null,
    '',
  ].filter(l => l != null);
  // the WTC body gives every unit a count ("1x Mortarion (390 pts): ..."); hand-edited lists drop it
  const body = lines.slice(end).map(l => (/^[^\s\d].*?\(\s*\d+\s*pts?\s*\)\s*(?::.*)?$/i.test(l) && !/^(?:Char\d+:|Enhancement)/i.test(l) ? `1x ${l}` : l));
  return [...head, ...body].join('\n');
}

/** Disposition and detachments from the header when the package missed them (ListForge's "Disposition:", "Detachment(s): A, B"). */
function applyHeaderFacts(roster, text, notes) {
  const disp = headerDisposition(text);
  if (disp && roster.force_disposition !== disp) {
    if (roster.force_disposition) notes.push(`Force Disposition read from the list header: ${disp} (the importer read ${roster.force_disposition})`);
    roster.force_disposition = disp;
  }
  if (!roster.faction_id) return;
  const found = headerDetachmentNames(text).map(n => conv.findDetachment(roster.faction_id, n));
  const have = new Set((roster.detachments ?? []).map(d => d.ref?.id).filter(Boolean));
  if (found.length > have.size && found.every(Boolean)) {
    roster.detachments = found.map(d => ({ ref: { id: d.id, raw_name: d.name, resolved: true, candidates: [] }, dp_cost: d.detachment_points ?? 1 }));
    notes.push(`detachments read from the list header: ${found.map(d => d.name).join(', ')}`);
  }
}

/**
 * ListForge's attached units come as a group line over its units: "Abaddon the Despoiler + Chosen (430 pts)", then
 * "Abaddon the Despoiler (300 pts)" and "Chosen (130 pts)". The package reads the group line as one more (unknown)
 * unit, which counts its points twice: drop it when its parts are the units after it.
 */
function dropGroupHeaders(roster, notes) {
  const units = roster.units ?? [];
  for (let i = units.length - 1; i >= 0; i--) {
    const ru = units[i];
    if (ru.ref?.id) continue;
    const parts = String(ru.ref?.raw_name ?? '').split(/\s+\+\s+/).map(looseName);
    if (parts.length < 2) continue;
    const next = units.slice(i + 1, i + 1 + parts.length).map(u => looseName(u.ref?.raw_name ?? ''));
    if (!parts.every((p, k) => next[k] === p)) continue;
    units.splice(i, 1);
    if (roster.diagnostics) {
      roster.diagnostics.unresolved_units = Math.max(0, (roster.diagnostics.unresolved_units ?? 1) - 1);
      roster.diagnostics.warnings = (roster.diagnostics.warnings ?? []).filter(w => w.raw_name !== ru.ref.raw_name);
    }
    notes.push(`"${ru.ref.raw_name}" is a group of the units under it, not a unit`);
  }
}

/** A datasheet by name in the faction, else in its parent (a chapter's Space Marines datasheets). */
function findUnitInArmy(factionId, name, notes) {
  const found = conv.findUnitByName(factionId, name, notes, name);
  if (found) return found;
  const parent = dc.RAW_DATA.factions.find(f => f.id === factionId)?.parent_faction_id;
  return parent ? conv.findUnitByName(parent, name, notes, name) : null;
}

/** New Recruit's renamed units, "Shugoki (Caanok Var)": the datasheet is in the brackets. */
function resolveRenamedUnits(roster, notes) {
  if (!roster.faction_id) return;
  for (const ru of roster.units ?? []) {
    if (ru.ref?.id) continue;
    const inner = String(ru.ref?.raw_name ?? '').match(/\(([^()]+)\)\s*$/)?.[1];
    const found = inner ? findUnitInArmy(roster.faction_id, inner, notes) : null;
    if (!found) continue;
    notes.push(`"${ru.ref.raw_name}" read as ${found.unit.name}`);
    ru.ref = { id: found.unit.id, raw_name: found.unit.name, resolved: true, candidates: [] };
    if (found.factionId !== roster.faction_id) ru._unit_faction_id = found.factionId;
    if (roster.diagnostics) {
      roster.diagnostics.resolved_units = (roster.diagnostics.resolved_units ?? 0) + 1;
      roster.diagnostics.unresolved_units = Math.max(0, (roster.diagnostics.unresolved_units ?? 1) - 1);
      roster.diagnostics.warnings = (roster.diagnostics.warnings ?? []).filter(w => !(w.code === 'unit-unresolved' && w.raw_name === inner) && w.raw_name !== `${String(ru.ref.raw_name)}`);
    }
  }
}

/** Points of a roster's units as listed (enhancements included). */
function listedTotal(roster) {
  return (roster.units ?? []).reduce((n, u) => n + (u.points ?? 0) + (u.enhancement_points ?? 0), 0);
}

/** The army's total as the list states it: "(1,995 Points)" on the title, "1965/2000 pts", "Total: 1995 pts", "Army Points: 1995". */
export function declaredTotal(text) {
  const t = String(text ?? '');
  const num = (v) => Number(String(v ?? '').replace(/,/g, '')) || null;
  const m = t.match(/(?:^|\n)\s*(?:Total|Army Points|\+\s*TOTAL ARMY POINTS)\s*:\s*([\d,]{3,5})/i)
    ?? t.match(/(?:^|\n)\s*([\d,]{3,5})\s*\/\s*[\d,]{3,5}\s*(?:pts|points)\b/i)
    ?? t.match(/^[^\n]*\(\s*([\d,]{3,5})\s*points?\s*\)\s*$/im);
  const v = num(m?.[1]);
  return v && v >= 500 && v <= 3000 ? v : null;
}

/** Detachments named anywhere in the header lines, in whatever way they are written ("World Eaters · A · B"). */
function looseDetachments(text, factionId) {
  const strict = headerDetachmentNames(text).map(n => conv.findDetachment(factionId, n));
  if (strict.length && strict.every(Boolean)) return strict;
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/).slice(0, 60)) {
    if (/[[(]\s*\d+\s*(?:pts?|points?)\s*[\])]/i.test(line) && !/Detachment/i.test(line)) continue;
    for (const part of line.replace(/^[^:]*:\s*/, '').split(/\s*(?:[·|—–+]|\s-\s|,\s*and\s+|,|\s+and\s+)\s*/i)) {
      const d = conv.findDetachment(factionId, part.replace(/\s*\(.*?\)\s*$/, '').trim());
      if (d && !out.includes(d)) out.push(d);
    }
  }
  return out;
}

/**
 * The last resort for layouts no exporter writes: every line "[Char1:] [10x] Name (N pts)" or "Name [N pts]" whose
 * name is a datasheet of the army's faction is a unit; "Enhancement: X (+N pts)" under it is its enhancement;
 * "Warlord" on its line makes it the warlord. Wargear is not read (units start from their default loadout), and
 * squad sizes come from the points (normalizeImportedRoster). The faction is the first line, or part of a line,
 * that names one.
 */
function looseParse(text, factionOverride, notes) {
  const lines = String(text ?? '').split(/\r?\n/);
  let factionId = factionOverride ?? null;
  if (!factionId) {
    for (const line of lines.slice(0, 40)) {
      for (const part of line.split(/\s*(?:[·|—–]|\s-\s|,)\s*/)) {
        const id = conv.factionIdForName(part.replace(/^.*?:\s*/, '').trim());
        if (id) { factionId = id; break; }
      }
      if (factionId) break;
    }
  }
  if (!factionId) return null;
  const UNIT_RE = /^\s*(?:Char\d+:\s*)?(?:(\d+)\s*[x×]\s*)?(.+?)\s*[[(]\s*(\d{1,4})\s*(?:pts?|points?)\s*[\])]\s*(.*)$/i;
  const units = [];
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li];
    const en = line.match(/^\s*[•*-]?\s*Enhancements?:\s*(.+?)\s*\(\s*\+?\s*(\d+)\s*(?:pts?|points?)\s*\)/i);
    if (en && units.length) {
      const ru = units[units.length - 1];
      ru.enhancement = { id: null, raw_name: en[1].trim(), resolved: false, candidates: [] };
      ru.enhancement_points = Number(en[2]);
      continue;
    }
    const m = line.match(UNIT_RE);
    if (!m) continue;
    // "Commander Shadowsun [WARLORD] [100 pts]"
    const tagWarlord = /[[(]\s*warlord\s*[\])]/i.test(m[2]);
    const name = m[2].replace(/\s*[[(]\s*warlord\s*[\])]\s*/ig, ' ').replace(/\s*[:\-–]\s*$/, '').trim();
    // "Helbrute A", "Helbrute B": the player's own labels for two of a datasheet
    const inner = name.match(/\(([^()]+)\)\s*$/)?.[1];
    const found = findUnitInArmy(factionId, name, notes)
      ?? (/\s[A-Z1-9]$/.test(name) ? findUnitInArmy(factionId, name.slice(0, -2), notes) : null)
      ?? (inner ? findUnitInArmy(factionId, inner, notes) : null);
    if (!found) continue;
    const pts = Number(m[3]);
    // the models: "10x Name", "Name [180 pts] (10 models)", or the "2x Model" lines under it
    let under = 0;
    for (let k = li + 1; k < lines.length; k++) {
      const l = lines[k];
      if (!l.trim() || UNIT_RE.test(l)) break;
      const c = l.match(/^\s*(\d+)\s*[x×]\s+[A-Za-z]/);
      if (c) under += Number(c[1]);
    }
    const models = Number(m[1]) || Number(m[4].match(/\(\s*(\d+)\s*models?\s*\)/i)?.[1]) || under || null;
    const ru = {
      ref: { id: found.unit.id, raw_name: found.unit.name, resolved: true, candidates: [] },
      model_count: models ?? 1,
      points: pts,
      is_warlord: tagWarlord || /\bwarlord\b/i.test(m[4]),
      enhancement: null,
      enhancement_points: null,
      wargear: [],
      leader_attachment: null,
    };
    if (found.factionId !== factionId) ru._unit_faction_id = found.factionId;
    units.push(ru);
  }
  if (!units.length) return null;
  // the enhancement points were inside the unit's price where the list adds them in
  for (const ru of units) if (ru.enhancement_points && ru.points > ru.enhancement_points) ru.points -= ru.enhancement_points;
  const dets = looseDetachments(text, factionId);
  const declared = declaredTotal(text);
  notes.push(`read line by line: ${units.length} units (wargear not read — each unit starts from its default loadout)`);
  return {
    name: lines.find(l => l.trim() && !/^[+=─-]+$/.test(l.trim()))?.trim().replace(UNIT_POINTS_RE, '').slice(0, 80) || 'Imported list',
    source: { format: 'loose', generated_by: 'line-by-line' },
    faction_id: factionId,
    detachments: dets.map(d => ({ ref: { id: d.id, raw_name: d.name, resolved: true, candidates: [] }, dp_cost: d.detachment_points ?? 1 })),
    battle_size: 'strike-force',
    force_disposition: headerDisposition(text),
    points: { declared_limit: 2000, detachment_cap: 3, total_reported: declared, total_computed: 0 },
    units,
    game_version: { edition: '11th', dataslate: 'launch' },
    diagnostics: { resolved_units: units.length, unresolved_units: 0, resolved_weapons: 0, unresolved_weapons: 0, warnings: [] },
  };
}

/**
 * Re-resolve each enhancement against the roster's own detachments. The
 * package matches enhancement names faction-wide, so "Imperium's Sword" could
 * land on another detachment's record of the same name, and the GW app's
 * "Furious Assault (Upgrade)" suffix matched nothing.
 */
function resolveRosterEnhancements(roster, notes) {
  if (!roster.faction_id) return;
  const dets = (roster.detachments ?? [])
    .map(d => conv.findDetachment(roster.faction_id, d.ref?.id ?? d.ref?.raw_name ?? ''))
    .filter(Boolean);
  if (!dets.length) return;
  const ownIds = new Set(dets.flatMap(d => d.enhancement_ids ?? []));
  for (const ru of roster.units ?? []) {
    const enh = ru.enhancement;
    if (!enh || (enh.id && ownIds.has(enh.id))) continue;
    const name = String(enh.raw_name ?? '').replace(/\s*\((?:upgrade|aura|one per army)\)\s*$/i, '').trim();
    let hit = null;
    for (const d of dets) {
      const byName = conv.detachmentEnhancements(d);
      hit = byName.get(normName(name)) ?? [...byName.values()].find(e => looseName(e.name) === looseName(name)) ?? null;
      if (hit) break;
    }
    if (hit) {
      ru.enhancement = { id: hit.id, raw_name: hit.name, resolved: true, candidates: [] };
    } else if (notIn11eWarning('', name)) {
      // not 11e content (Razgit's Magik Map, not-in-11e.mjs): the unit loads without it
      notes.push(notIn11eWarning(ru.ref?.raw_name ?? '', name));
      ru.enhancement = null;
      ru.enhancement_points = null;
    } else {
      notes.push(`enhancement "${name}" is not from a detachment in this list`);
    }
  }
  // the package's own "enhancement-unresolved" notes for names resolved here
  roster.diagnostics.warnings = (roster.diagnostics?.warnings ?? []).filter(w =>
    w.code !== 'enhancement-unresolved' || !(roster.units ?? []).some(u => u.enhancement?.resolved &&
      looseName(String(w.raw_name ?? '').replace(/\s*\([^)]*\)\s*$/, '')) === looseName(u.enhancement.raw_name)));
}

// ---------------------------------------------------------------------------
// Legacy fallback (window.ArmyParser from js/parser.js, a non-module IIFE).

function legacyParse(text, factionOverride, notes) {
  const parser = globalThis.ArmyParser;
  if (!parser?.parse) return null;
  let parsed;
  try {
    parsed = parser.parse(text);
  } catch (e) {
    notes.push(`legacy parser: ${e.message}`);
    return null;
  }
  if (!parsed || !(parsed.units ?? []).length) return null;
  notes.push('parsed with the legacy text parser');

  const factionId = factionOverride ?? conv.factionIdForName(parsed.faction ?? '');
  if (!factionId) {
    notes.push(`faction "${parsed.faction ?? ''}" not recognized — pick one and re-import`);
  }

  const units = [];
  for (const pu of parsed.units ?? []) {
    const found = factionId ? conv.findUnitByName(factionId, pu.name, notes, pu.name) : null;
    if (!found) {
      units.push({
        ref: { id: null, raw_name: pu.name, resolved: false, candidates: candidatesFor(factionId, pu.name) },
        model_count: pu.modelCount ?? 1,
        points: pu.points ?? null,
        is_warlord: !!pu.isWarlord,
        enhancement: pu.enhancement
          ? { id: null, raw_name: pu.enhancement, resolved: false, candidates: [] }
          : null,
        enhancement_points: null,
        wargear: (pu.wargear ?? []).map(w => ({
          ref: { id: null, raw_name: String(w), resolved: false, candidates: [] }, count: 1,
        })),
        leader_attachment: null,
      });
      continue;
    }
    const ru = {
      ref: { id: found.unit.id, raw_name: pu.name, resolved: true, candidates: [] },
      model_count: pu.modelCount ?? 1,
      points: pu.points ?? null,
      is_warlord: !!pu.isWarlord,
      enhancement: resolveEnhancementByName(factionId, parsed.detachment, pu.enhancement, notes),
      enhancement_points: null,
      wargear: [],
      leader_attachment: null,
      _wargear_hints: (pu.wargear ?? []).map(String),
    };
    if (found.factionId !== factionId) ru._unit_faction_id = found.factionId;
    units.push(ru);
  }

  const det = factionId ? conv.findDetachment(factionId, parsed.detachment ?? '') : null;
  const declared = parsed.points ?? null;
  return {
    name: (parsed.faction ? `${parsed.faction} ${declared ?? ''}` : 'Imported list').trim(),
    source: { format: 'gw', generated_by: 'legacy-parser' },
    faction_id: factionId,
    detachments: det
      ? [{ ref: { id: det.id, raw_name: det.name, resolved: true, candidates: [] }, dp_cost: det.detachment_points ?? 1 }]
      : (parsed.detachment
        ? [{ ref: { id: null, raw_name: parsed.detachment, resolved: false, candidates: [] }, dp_cost: null }]
        : []),
    battle_size: declared == null ? null : (declared <= 1000 ? 'incursion' : 'strike-force'),
    force_disposition: null,
    points: {
      declared_limit: declared,
      detachment_cap: declared == null ? null : (declared <= 1000 ? 2 : 3),
      total_reported: declared,
      total_computed: 0,
    },
    units,
    game_version: { edition: '11th', dataslate: 'launch' },
    diagnostics: {
      resolved_units: units.filter(u => u.ref.resolved).length,
      unresolved_units: units.filter(u => !u.ref.resolved).length,
      resolved_weapons: 0,
      unresolved_weapons: 0,
      warnings: [],
    },
  };
}

function resolveEnhancementByName(factionId, detachmentName, name, notes) {
  if (!name) return null;
  const det = factionId ? conv.findDetachment(factionId, detachmentName ?? '') : null;
  const stripped = String(name).replace(/\s*\(\+?\d+\s*pts?\)\s*$/i, '');
  const e = det
    ? [...conv.detachmentEnhancements(det).values()].find(x => looseName(x.name) === looseName(stripped))
    : null;
  if (e) return { id: e.id, raw_name: e.name, resolved: true, candidates: [] };
  // not 11e content (Razgit's Magik Map, not-in-11e.mjs): the unit loads without it
  if (notIn11eWarning('', stripped)) { notes.push(notIn11eWarning('', stripped)); return null; }
  notes.push(`enhancement "${stripped}" not found${det ? ` in ${det.name}` : ''}`);
  return { id: null, raw_name: stripped, resolved: false, candidates: [] };
}

/** Up to 5 fuzzy datasheet suggestions for an unmatched unit name. */
export function candidatesFor(factionId, name) {
  if (!factionId) return [];
  const target = looseName(name);
  const words = new Set(target.split(' ').filter(Boolean));
  const scored = [];
  for (const u of dc.RAW_DATA.units) {
    if (u.faction_id !== factionId) continue;
    const un = looseName(u.name);
    if (un === target) return [{ id: u.id, name: u.name }];
    let score = 0;
    for (const w of un.split(' ')) if (words.has(w)) score++;
    if (un.includes(target) || target.includes(un)) score += 2;
    if (score > 0) scored.push({ score, id: u.id, name: u.name });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, 5).map(({ id, name: n }) => ({ id, name: n }));
}

// ---------------------------------------------------------------------------
// Post-import normalization (shared by every import path).

export function normalizeImportedRoster(roster, notes = []) {
  if (!roster.faction_id) return roster;
  // The store's datasheet lookups fall back to the Army Builder's open roster's faction, not this one's: a datasheet
  // id several factions share (World Eaters' and Emperor's Children's "chaos-terminators") then resolved to the other
  // faction's record, and a 10-model squad snapped to 5. Pin each unit to this roster's faction while normalizing.
  const pinned = (roster.units ?? []).filter(ru => ru.ref?.id && !ru._unit_faction_id);
  for (const ru of pinned) ru._unit_faction_id = roster.faction_id;
  try {
    normalizeUnits(roster, notes);
  } finally {
    for (const ru of pinned) if (ru._unit_faction_id === roster.faction_id) delete ru._unit_faction_id;
  }
  return roster;
}

function normalizeUnits(roster, notes) {
  for (const ru of roster.units ?? []) {
    if (!ru.ref?.id) continue;
    let data = unitData(ru.ref.id, ru._unit_faction_id);
    if (!data) continue;

    // --- a pre-codex datasheet the codex renamed (Custodian Guard ->
    // Custodian Guard Sodality): move the import to the codex datasheet, as
    // generate-armies.mjs does through UNIT_ALIASES (decision D1). The source
    // loadout does not carry over (the kit changed) — it restarts from the
    // codex default below.
    const next = data.raw.superseded_by ? unitData(data.raw.superseded_by, data.factionId) : null;
    if (next) {
      notes.push(`${ru.ref.raw_name}: pre-codex datasheet — imported as ${next.raw.name} (${data.raw.superseded_by_codex})`);
      ru.ref = { id: next.raw.id, raw_name: next.raw.name, resolved: true, candidates: [] };
      ru.wargear = [];
      delete ru._wargear_hints;
      data = next;
    } else if (data.raw.superseded_by_codex) {
      notes.push(`${ru.ref.raw_name}: pre-codex datasheet, not in ${data.raw.superseded_by_codex} — kept as imported`);
    }

    // --- squad size: sources without explicit model counts (GW text) arrive
    // at 1; snap to the tier whose cost matches the reported points, else the
    // smallest legal size.
    const sizes = sizeChoices(data.raw);
    if (!sizes.includes(ru.model_count)) {
      let snapped = null;
      if (ru.points != null) {
        for (const s of sizes) {
          if (dc.baseUnitPoints(data.raw, s, 1) === ru.points) { snapped = s; break; }
        }
      }
      const finalSize = snapped ?? sizes.reduce(
        (best, s) => (Math.abs(s - ru.model_count) < Math.abs(best - ru.model_count) ? s : best),
        sizes[0]);
      if (finalSize !== ru.model_count) {
        notes.push(`${ru.ref.raw_name}: squad size ${ru.model_count} → ${finalSize}` +
          (snapped ? ` (matches ${ru.points} pts)` : ' (nearest legal size)'));
        ru.model_count = finalSize;
      }
    }

    // --- loadout: start every unit from its default loadout, then apply the
    // source's optional-weapon picks as swaps, then clamp into legal bounds.
    remapForeignWeapons(data, ru, notes);
    const sourceCounts = countsOf(ru);
    const hints = ru._wargear_hints ?? [];
    delete ru._wargear_hints;
    const base = dc.baseLoadout(data.raw, ru.model_count, data.options, data.comp?.models);
    const counts = new Map(base.counts);

    if (sourceCounts.size) {
      for (const [wid, n] of sourceCounts) {
        const baseN = counts.get(wid) ?? 0;
        if (n > baseN) applyWeaponDelta(data, ru.model_count, counts, wid, n);
      }
    }
    for (const hint of hints) {
      const wid = weaponIdForName(data, hint);
      if (!wid) continue;
      if ((counts.get(wid) ?? 0) === 0) {
        applyWeaponDelta(data, ru.model_count, counts, wid, 1);
      }
    }
    clampLoadoutToBounds(data, ru.model_count, counts);
    writeCounts(ru, counts, data.factionId);
  }
  return roster;
}

/**
 * Move source weapons the datasheet does not list onto the datasheet's own
 * weapon of that name: the package resolves the GW app's "Chainsword" to the
 * generic `chainsword`, while the Outrider Squad / Grey Hunters carry
 * "Astartes chainsword" — the import then showed both.
 */
function remapForeignWeapons(data, ru, notes) {
  const own = new Set([...(data.raw.weapon_ids ?? []),
    ...conv.wargearItems(data.raw, data.factionId).keys(),
    ...DC_bounds(data, ru.model_count).keys()]);
  // Some per-datasheet ids have no weapon record ("thunder-hammer-captain-on-
  // bike"): name those from the id, minus the datasheet suffix.
  const nameOf = id => conv.wres.resolve(data.factionId, id)?.name ??
    id.replace(new RegExp(`-${data.raw.id}$`), '').replace(/-/g, ' ');
  const ownNamed = [...own].map(id => ({ id, n: looseName(nameOf(id)) }));
  const out = [];
  for (const wg of ru.wargear ?? []) {
    const id = wg.ref?.id;
    if (!id || own.has(id)) { out.push(wg); continue; }
    const n = looseName(wg.ref.raw_name ?? conv.wres.resolve(data.factionId, id)?.name ?? id);
    const hit = ownNamed.find(o => o.n === n) ?? ownNamed.find(o => o.n.endsWith(` ${n}`));
    if (hit) {
      out.push({ ...wg, ref: { ...wg.ref, id: hit.id, resolved: true } });
    } else {
      // The bundle's kit predates the codex (Ancient in Terminator Armour's
      // Master-crafted Power Weapon): keep the listed weapon.
      out.push(wg);
      notes.push(`${ru.ref.raw_name}: "${wg.ref.raw_name ?? id}" is not on the datasheet's kit — kept as listed`);
    }
  }
  ru.wargear = out;
}

function DC_bounds(data, modelCount) {
  return dc.weaponBounds(data.raw, modelCount, data.options, data.comp?.models);
}

function weaponIdForName(data, rawName) {
  const base = looseName(String(rawName).split(/\s+[–-]\s+/)[0].replace(/^\d+\s*x\s*/i, ''));
  for (const wid of data.raw.weapon_ids ?? []) {
    const w = conv.wres.resolve(data.factionId, wid);
    if (w && looseName(w.name) === base) return wid;
  }
  return null;
}

// ---------------------------------------------------------------------------
/** Import an already-parsed game army object (cloud load / .json upload). */
export function importGameObject(parsed, { name = '' } = {}) {
  const { roster, warnings } = conv.gameToRoster(parsed, { name });
  normalizeImportedRoster(roster, warnings);
  return { roster, report: { title: 'Imported game army JSON', warnings } };
}

/** Import a .json file: a game army (schema 1/2) or a 40kdc roster JSON. */
export function importJsonText(jsonText, { name = '' } = {}) {
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch (e) {
    throw new Error('Not valid JSON: ' + e.message);
  }
  // Game army files have a faction block + units dict.
  if (parsed?.faction && parsed?.units && !Array.isArray(parsed.units)) {
    return importGameObject(parsed, { name });
  }
  // Otherwise let the package try (New Recruit JSON, roster JSON, ListForge).
  return importText(jsonText);
}

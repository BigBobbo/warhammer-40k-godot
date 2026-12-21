// EnhancementRules11e (40k/scripts/codex/EnhancementRules11e.gd): the data-driven
// 11e enhancement army-construction checks over the 40kdc tables.
import { godotSortCustom } from '../../compat/sort.ts';
import { stripEdges, toLower, toUpper } from '../godot-string.ts';
import type { ArmyDataTables } from './data.ts';
import { WS, gdInt, gdStr, get, has, isArr, isDict, isStr, enhKey } from './godot.ts';
import type { Obj } from './godot.ts';

/** EnhancementRules11e.norm (:67). */
export const norm = enhKey;

const empty = (d: Obj): boolean => Object.keys(d).length === 0;

/** find_detachment (:77): by id or normalised name; codex records beat superseded ones. */
export function findDetachment(t: ArmyDataTables, nameOrId: string): Obj {
  const key = norm(nameOrId);
  let best: Obj = {};
  for (const d of t.detachments) {
    if (!isDict(d)) continue;
    if (gdStr(get(d, 'id', '')) === nameOrId || norm(gdStr(get(d, 'name', ''))) === key) {
      if (empty(best) || (has(best, 'superseded_by_codex') && !has(d, 'superseded_by_codex'))) best = d;
    }
  }
  return best;
}

/** find_enhancement (:93). */
export function findEnhancement(t: ArmyDataTables, detachmentName: string, enhName: string): Obj {
  const key = norm(enhName);
  const det = findDetachment(t, detachmentName);
  const detId = gdStr(get(det, 'id', ''));
  const listed: unknown[] = empty(det) ? [] : get(det, 'enhancement_ids', []);
  let fallback: Obj = {};
  for (const e of t.enhancements) {
    if (!isDict(e) || norm(gdStr(get(e, 'name', ''))) !== key) continue;
    if (detId !== '') {
      if (gdStr(get(e, 'detachment_id', '')) === detId && (listed.length === 0 || listed.includes(gdStr(get(e, 'id', ''))))) return e;
    } else if (gdStr(get(e, 'rules_text', '')) !== '' && empty(fallback)) {
      fallback = e;
    }
  }
  return fallback;
}

/** enhancement_exists (:112). */
export function enhancementExists(t: ArmyDataTables, enhName: string): boolean {
  const key = norm(enhName);
  return t.enhancements.some((e) => isDict(e) && norm(gdStr(get(e, 'name', ''))) === key);
}

const RESTRICTION_RE = new RegExp(`^(.+?)${WS}+(model|unit)s?${WS}+only(?:${WS}*\\(excluding${WS}+(.+?)${WS}+units?\\))?${WS}*\\.`);

/** parse_restriction (:123): {phrase, scope, excluding} or {}. */
export function parseRestriction(rec: Obj): Obj {
  const text = stripEdges(gdStr(get(rec, 'rules_text', '')).replaceAll('\u00a0', ' '));
  if (text === '') return {};
  const m = RESTRICTION_RE.exec(text);
  if (!m) return {};
  return { phrase: stripEdges(m[1]), scope: m[2], excluding: stripEdges(m[3] ?? '') };
}

/** _unit_terms (:137): keywords + datasheet names, upper case, longest first. */
function unitTerms(unit: Obj): string[] {
  const meta = get(unit, 'meta', {});
  const terms: string[] = [];
  for (const kw of get(meta, 'keywords', [])) {
    const t = toUpper(stripEdges(gdStr(kw).replaceAll('\u2019', "'")));
    if (t !== '' && !terms.includes(t)) terms.push(t);
  }
  for (const k of ['name', 'datasheet_name']) {
    const n = toUpper(stripEdges(gdStr(get(meta, k, '')).replaceAll('\u2019', "'")));
    if (n !== '' && !terms.includes(n)) terms.push(n);
  }
  // terms.sort_custom(func(a, b): return str(a).length() > str(b).length()):
  // Godot's unstable introsort, so equal-length terms land in Godot's order.
  // String.length() counts code points.
  const len = (s: string): number => [...s].length;
  return godotSortCustom(terms, (a, b) => len(a) > len(b));
}

/** _expand_alternatives (:159). */
export function expandAlternatives(phrase: string): string[] {
  let out: string[][] = [[]];
  for (const word of phrase.split(' ').filter((w) => w !== '')) {
    const alts = word.split('/').filter((w) => w !== '');
    const nxt: string[][] = [];
    for (const prefix of out) {
      for (let ai = 0; ai < alts.length; ai++) {
        nxt.push([...prefix, alts[ai]]);
        if (ai > 0) for (let d = 1; d <= prefix.length; d++) nxt.push([...prefix.slice(d), alts[ai]]);
      }
    }
    out = nxt;
  }
  const phrases: string[] = [];
  for (const words of out) {
    const p = words.join(' ');
    if (!phrases.includes(p)) phrases.push(p);
  }
  return phrases;
}

/** _phrase_matches (:184). */
function phraseMatches(phrase: string, terms: string[]): boolean {
  let rest = toUpper(stripEdges(phrase.replaceAll('\u2019', "'")));
  while (rest !== '') {
    let hit = false;
    for (const ts of terms) {
      if (rest === ts || rest.startsWith(ts + ' ')) {
        rest = stripEdges(rest.slice(ts.length));
        hit = true;
        break;
      }
    }
    if (!hit) return false;
  }
  return true;
}

/** bearer_violation (:200). */
export function bearerViolation(rec: Obj, unit: Obj): string {
  const r = parseRestriction(rec);
  if (empty(r)) return '';
  const terms = unitTerms(unit);
  if (!expandAlternatives(r.phrase).some((alt) => phraseMatches(alt, terms))) return `${r.phrase} ${r.scope} only`;
  if (r.excluding !== '') {
    for (const alt of expandAlternatives(r.excluding)) if (phraseMatches(alt, terms)) return `excluding ${r.excluding} units`;
  }
  return '';
}

function hasKw(unit: Obj, kw: string): boolean {
  for (const k of get(get(unit, 'meta', {}), 'keywords', [])) if (toUpper(gdStr(k)) === kw) return true;
  return false;
}

/** bearer_problem (:224). */
export function bearerProblem(rec: Obj, unit: Obj, upgrade: boolean): string {
  if (hasKw(unit, 'EPIC HERO')) return 'EPIC HERO models cannot be given enhancements';
  if (!upgrade && !hasKw(unit, 'CHARACTER')) return 'only CHARACTER units can be given (non-Upgrade) enhancements';
  if (!empty(rec)) {
    const why = bearerViolation(rec, unit);
    if (why !== '') return `bearer restriction: ${why}`;
  }
  return '';
}

export const isUpgrade = (rec: Obj): boolean => Boolean(get(rec, 'upgrade_tag', false));
export const onePerArmy = (rec: Obj): boolean => toLower(gdStr(get(rec, 'name', ''))).includes('(one per army)');

const enhName = (enh: unknown): string => (isStr(enh) ? enh : isDict(enh) ? gdStr(get(enh, 'name', '')) : '');

/** army_detachment_names (:261). */
export function armyDetachmentNames(army: Obj): string[] {
  const out: string[] = [];
  const faction = get(army, 'faction', {});
  const raw: unknown[] = [];
  if (isDict(faction)) {
    raw.push(get(faction, 'detachment', ''));
    const fd = get(faction, 'detachments', []);
    if (isArr(fd)) raw.push(...fd);
  }
  const top = get(army, 'detachments', []);
  if (isArr(top)) for (const d of top) raw.push(isDict(d) ? get(d, 'name', '') : d);
  const seen = new Set<string>();
  for (const n of raw) {
    const nm = stripEdges(gdStr(n));
    if (nm === '' || seen.has(norm(nm))) continue;
    seen.add(norm(nm));
    out.push(nm);
  }
  return out;
}

/** validate_army (:287): {errors, warnings} (violations are warnings). */
export function validateArmyEnhancements(t: ArmyDataTables, army: Obj): { errors: string[]; warnings: string[] } {
  const out = { errors: [] as string[], warnings: [] as string[] };
  const faction = get(army, 'faction', {});
  if (!isDict(faction)) return out;
  const detNames = armyDetachmentNames(army);
  const pointsLimit = gdInt(get(faction, 'points', 2000));
  const units = get(army, 'units', {});
  if (!isDict(units)) return out;
  const choices = new Map<string, number>();
  const holders = new Map<string, { name: string; units: string[]; upgrade: boolean; one_per_army: boolean }>();
  for (const unitId of Object.keys(units)) {
    const unit = units[unitId];
    if (!isDict(unit)) continue;
    const enhList = get(get(unit, 'meta', {}), 'enhancements', []);
    if (!isArr(enhList) || enhList.length === 0) continue;
    let enhCount = 0;
    for (const enh of enhList) {
      const name = enhName(enh);
      if (name === '') continue;
      let rec: Obj = {};
      let anyKnownDet = false;
      for (const dn of detNames) {
        if (!empty(findDetachment(t, dn))) anyKnownDet = true;
        rec = findEnhancement(t, dn, name);
        if (!empty(rec)) break;
      }
      if (detNames.length === 0) rec = findEnhancement(t, '', name);
      const known = !empty(rec);
      const upgrade = known ? isUpgrade(rec) : isDict(enh) && Boolean(get(enh, 'upgrade', false));
      if (!known && anyKnownDet && enhancementExists(t, name)) {
        out.warnings.push(`11e: enhancement '${name}' on ${unitId} is not a ${detNames.join(' / ')} enhancement`);
      }
      const problem = bearerProblem(rec, unit, upgrade);
      if (problem !== '') out.warnings.push(`11e: ${upgrade ? 'Upgrade ' : ''}enhancement '${name}' on ${unitId} — ${problem}`);
      enhCount++;
      const key = norm(name);
      if (!holders.has(key)) holders.set(key, { name, units: [], upgrade, one_per_army: known ? onePerArmy(rec) : false });
      holders.get(key)!.units.push(unitId);
    }
    if (enhCount > 1) out.warnings.push(`11e: ${unitId} carries ${enhCount} enhancements (each enhancement goes to a different unit)`);
  }
  for (const [key, h] of holders) {
    const n = h.units.length;
    if (h.upgrade) {
      choices.set(key, 1);
      const cap = h.one_per_army ? 1 : 3;
      if (n > cap) out.warnings.push(`11e: Upgrade enhancement '${h.name}' on ${n} units (max ${cap})`);
    } else {
      choices.set(key, n);
      if (n > 1) out.warnings.push(`11e: enhancement '${h.name}' taken ${n} times (once per army): ${h.units.join(', ')}`);
    }
  }
  let total = 0;
  for (const c of choices.values()) total += c;
  const maxEnh = Math.floor(pointsLimit / 1000.0) * 2;
  if (maxEnh > 0 && total > maxEnh) out.warnings.push(`11e: ${total} enhancement choices exceed the cap of ${maxEnh} at ${pointsLimit} pts`);
  return out;
}

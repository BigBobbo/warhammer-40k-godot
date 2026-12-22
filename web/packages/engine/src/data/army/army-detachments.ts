// ArmyDetachments11e (40k/scripts/codex/ArmyDetachments11e.gd): 11e
// multi-detachment armies — detachment names, DP pool, tags, Force Disposition.
// Pure functions over the army JSON / a faction block (the GameState fallbacks
// of faction_of() take the factions map as an argument instead).
import { stripEdges, toLower, toUpper } from '../godot-string.ts';
import type { ArmyDataTables } from './data.ts';
import { findDetachment } from './enhancement-rules.ts';
import { detKey, gdInt, gdStr, get, isArr, isDict } from './godot.ts';
import type { Obj } from './godot.ts';

/** det_key (:25). */
export { detKey };

function dedupe(raw: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of raw) {
    const nm = stripEdges(gdStr(n));
    if (nm === '' || seen.has(detKey(nm))) continue;
    seen.add(detKey(nm));
    out.push(nm);
  }
  return out;
}

/** names_from_faction (:46). */
export function namesFromFaction(faction: Obj): string[] {
  return memoFor(faction).names.slice();
}

// names_from_faction is a pure function of faction.detachment / faction.detachments, called
// per model by the codex OC hooks (Custodes detachment checks): memoised (names and their
// det_keys) when both are plain strings.
const NAMES_MEMO = new Map<string, { names: string[]; keys: string[] }>();

function memoFor(faction: Obj): { names: string[]; keys: string[] } {
  const d = get(faction, 'detachment', '');
  const ds = get(faction, 'detachments', []);
  const build = (): { names: string[]; keys: string[] } => {
    const names = namesFromFactionUncached(faction);
    return { names, keys: names.map((n) => detKey(n)) };
  };
  if (typeof d !== 'string' || !isArr(ds) || !ds.every((x) => typeof x === 'string')) return build();
  const sig = d + '\u0001' + (ds as string[]).join('\u0002');
  let hit = NAMES_MEMO.get(sig);
  if (hit === undefined) {
    hit = build();
    if (NAMES_MEMO.size >= 1000) NAMES_MEMO.clear();
    NAMES_MEMO.set(sig, hit);
  }
  return hit;
}

function namesFromFactionUncached(faction: Obj): string[] {
  const primary = stripEdges(gdStr(get(faction, 'detachment', '')));
  const raw: unknown[] = [primary];
  const fd = get(faction, 'detachments', []);
  if (isArr(fd) && fd.length) {
    const rest = fd.slice();
    if (primary !== '' && detKey(gdStr(rest[0])) !== detKey(primary)) rest.splice(0, 1);
    raw.push(...rest);
  }
  return dedupe(raw);
}

/** names_from_army (:29): every detachment name, primary first, deduped. */
export function namesFromArmy(army: Obj): string[] {
  const raw: unknown[] = [];
  const faction = get(army, 'faction', {});
  if (isDict(faction)) raw.push(...namesFromFaction(faction));
  const top = get(army, 'detachments', []);
  if (isArr(top)) for (const d of top) raw.push(isDict(d) ? get(d, 'name', '') : d);
  return dedupe(raw);
}

/** faction_of (:76) over an explicit factions map (state.factions). */
export function factionOf(player: number, factions: Obj): Obj {
  const f = isDict(factions) ? get(factions, String(player), {}) : {};
  return isDict(f) ? f : {};
}

/** player_detachments (:84). */
export function playerDetachments(player: number, factions: Obj): string[] {
  return player <= 0 ? [] : namesFromFaction(factionOf(player, factions));
}

/** player_detachment_keys (:91). */
export function playerDetachmentKeys(player: number, factions: Obj): string[] {
  if (player <= 0) return [];
  // Memoized on the faction block's detachment fields (the only inputs of names_from_faction);
  // not on object identity, as diffs mutate state.factions in place. A fresh array per call.
  const f = factionOf(player, factions);
  const fp = JSON.stringify([get(f, 'detachment', ''), get(f, 'detachments', [])]) ?? '';
  let keys = DET_KEY_LISTS.get(fp);
  if (keys === undefined) {
    keys = playerDetachments(player, factions).map((n) => detKey(n));
    if (DET_KEY_LISTS.size >= 1024) DET_KEY_LISTS.clear();
    DET_KEY_LISTS.set(fp, keys);
  }
  return keys.slice();
}
const DET_KEY_LISTS = new Map<string, string[]>();

/** player_has (:99). */
export function playerHas(player: number, detName: string, factions: Obj): boolean {
  return playerDetachmentKeys(player, factions).includes(detKey(detName));
}

/** dp_pool (:107). */
export const dpPool = (pointsLimit: number): number => (pointsLimit <= 1000 ? 2 : 3);

/** records (:112). */
export function records(t: ArmyDataTables, names: string[]): Obj[] {
  const out: Obj[] = [];
  for (const n of names) {
    const rec = findDetachment(t, n);
    if (Object.keys(rec).length) out.push(rec);
  }
  return out;
}

function dpCosts(t: ArmyDataTables, army: Obj, names: string[]): number[] {
  const declared = new Map<string, number>();
  const top = get(army, 'detachments', []);
  if (isArr(top)) {
    for (const d of top) if (isDict(d) && 'dp_cost' in d) declared.set(detKey(gdStr(get(d, 'name', ''))), gdInt(get(d, 'dp_cost', 1)));
  }
  return names.map((n) => {
    const k = detKey(n);
    if (declared.has(k)) return declared.get(k)!;
    const rec = findDetachment(t, n);
    return Object.keys(rec).length ? gdInt(get(rec, 'detachment_points', 1)) : 1;
  });
}

/** String.capitalize() for lower-case ASCII words (all the dataset's tags). */
function capitalize(s: string): string {
  return stripEdges(s)
    .split(' ')
    .filter((w) => w !== '')
    .map((w) => toUpper(w.slice(0, 1)) + toLower(w.slice(1)))
    .join(' ');
}

/** construction_problems (:138). */
export function constructionProblems(t: ArmyDataTables, army: Obj): string[] {
  const out: string[] = [];
  const names = namesFromArmy(army);
  if (names.length === 0) return out;
  const faction = get(army, 'faction', {});
  const pointsLimit = isDict(faction) ? gdInt(get(faction, 'points', 2000)) : 2000;
  const pool = dpPool(pointsLimit);
  let used = 0;
  for (const c of dpCosts(t, army, names)) used += c;
  const loneOk = names.length === 1 && used <= 3;
  if (used > pool && !loneOk) out.push(`detachments cost ${used} DP, pool is ${pool} at ${pointsLimit} pts`);
  const recs = records(t, names);
  for (let i = 0; i < recs.length; i++) {
    for (const tg of get(recs[i], 'tags', [])) {
      for (let j = 0; j < i; j++) {
        if ((get(recs[j], 'tags', []) as unknown[]).includes(tg)) {
          out.push(`${gdStr(get(recs[j], 'name', ''))} and ${gdStr(get(recs[i], 'name', ''))} share the Unique: ${capitalize(gdStr(tg).replaceAll('-', ' '))} tag`);
        }
      }
    }
  }
  return out;
}

/** allowed_dispositions_for (:170). */
export function allowedDispositionsFor(t: ArmyDataTables, names: string[]): string[] {
  const out: string[] = [];
  for (const rec of records(t, names)) {
    for (const fd of get(rec, 'force_dispositions', [])) {
      const id = gdStr(fd).replaceAll('-', '_');
      if (!out.includes(id)) out.push(id);
    }
  }
  return out;
}

/** allowed_dispositions (:166). */
export const allowedDispositions = (t: ArmyDataTables, army: Obj): string[] => allowedDispositionsFor(t, namesFromArmy(army));

/** declared_disposition (:181). */
export function declaredDisposition(army: Obj): string {
  const faction = get(army, 'faction', {});
  if (!isDict(faction)) return '';
  return gdStr(get(faction, 'force_disposition', '')).replaceAll('-', '_');
}

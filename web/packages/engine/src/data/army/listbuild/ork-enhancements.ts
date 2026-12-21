// OrkEnhancements11e.gd list-build half + army validation
// (40k/scripts/codex/orks/OrkEnhancements11e.gd:76-145, 164-210, 305-460, 480-605):
// 'Ardboyz, It Came from da Drops, Flyboss, Warphead, enhancement weapons;
// owns_army_validation / validate_army (the codex Ork enhancement checks).
import { stripEdges, toLower, toUpper } from '../../godot-string.ts';
import type { ArmyDataTables } from '../data.ts';
import { namesFromArmy } from '../army-detachments.ts';
import { detKey, enhancementNames, foldOrk, gdInt, gdStr, get, has, hasKeyword, isArr, isDict, isStr } from '../godot.ts';
import type { Obj } from '../godot.ts';

/** NAMES (:76): slug -> folded printed name. */
export const NAMES: { readonly [slug: string]: string } = {
  headwoppas_killchoppa: 'headwoppas killchoppa', da_boss_is_watchin: 'da boss is watchin',
  kunnin_but_brutal: 'kunnin but brutal', follow_me_ladz: 'follow me ladz', glory_hog: 'glory hog',
  it_came_from_da_drops: 'it came from da drops', smoky_gubbinz: 'smoky gubbinz',
  competitive_streak: 'competitive streak', cybork_boosta: 'cybork boosta', dreadherder: 'dreadherder',
  ferocious_show_off: 'ferocious show off', ardboyz: 'ardboyz', wimp_kickaz: 'wimp kickaz',
  tellyporta_boss: 'tellyporta boss', kill_kommanda: 'kill kommanda', throat_slittas: 'throat slittas',
  targetin_gizmos: 'targetin gizmos', boss_boomer: 'boss boomer', kaptins_hat: 'kaptins hat',
  supa_snazz_dakka: 'supa snazz dakka', extra_sneaky: 'extra sneaky', minefield_detail: 'minefield detail',
  supa_glowy_fing: 'supa glowy fing', targetin_squigs: 'targetin squigs', mekwaaagh_mastermind: 'mekwaaagh mastermind',
  temperamental_shokka: 'temperamental shokka', enhanced_runt_maw: 'enhanced runt maw',
  surly_as_a_squiggoth: 'surly as a squiggoth', brutal_but_kunnin: 'brutal but kunnin', blitzboss: 'blitzboss',
  proper_killy: 'proper killy', morgogs_finkin_cap: 'morgogs finkin cap', da_gobshot_thunderbuss: 'da gobshot thunderbuss',
  flyboss: 'flyboss', impulsive_recon: 'impulsive recon', da_krunch: 'da krunch', eadbanger: 'eadbanger', warphead: 'warphead',
};

/** DETACHMENT (:106): slug -> detachment key. */
export const DETACHMENT: { readonly [slug: string]: string } = {
  headwoppas_killchoppa: 'war horde', da_boss_is_watchin: 'war horde', kunnin_but_brutal: 'war horde', follow_me_ladz: 'war horde',
  glory_hog: 'da big hunt', it_came_from_da_drops: 'da big hunt', smoky_gubbinz: 'kult of speed', competitive_streak: 'kult of speed',
  cybork_boosta: 'dread mob', dreadherder: 'dread mob', ferocious_show_off: 'green tide', ardboyz: 'green tide',
  wimp_kickaz: 'bully boyz', tellyporta_boss: 'bully boyz', kill_kommanda: 'taktikal brigade', throat_slittas: 'taktikal brigade',
  targetin_gizmos: 'blitz brigade', boss_boomer: 'blitz brigade', kaptins_hat: 'wreckas', supa_snazz_dakka: 'wreckas',
  extra_sneaky: 'runt swarm', minefield_detail: 'runt swarm', supa_glowy_fing: 'shoota boyz', targetin_squigs: 'shoota boyz',
  mekwaaagh_mastermind: 'madcap meks', temperamental_shokka: 'madcap meks', enhanced_runt_maw: 'madcap meks',
  surly_as_a_squiggoth: 'brute bosses', brutal_but_kunnin: 'brute bosses', blitzboss: 'brute bosses', proper_killy: 'brute bosses',
  morgogs_finkin_cap: 'brute bosses', da_gobshot_thunderbuss: 'brute bosses', flyboss: 'flyboyz', impulsive_recon: 'flyboyz',
  da_krunch: 'wurrband', eadbanger: 'wurrband', warphead: 'wurrband',
};

/** DISPLAY (:125). */
export const DISPLAY: { readonly [slug: string]: string } = {
  headwoppas_killchoppa: "Headwoppa's Killchoppa", da_boss_is_watchin: "Da Boss is Watchin'", kunnin_but_brutal: "Kunnin' But Brutal",
  follow_me_ladz: 'Follow Me Ladz', glory_hog: 'Glory Hog', it_came_from_da_drops: 'It Came from da Drops', smoky_gubbinz: 'Smoky Gubbinz',
  competitive_streak: 'Competitive Streak', cybork_boosta: 'Cybork Boosta', dreadherder: 'Dreadherder', ferocious_show_off: 'Ferocious Show-off',
  ardboyz: "'Ardboyz", wimp_kickaz: 'Wimp-kickaz', tellyporta_boss: 'Tellyporta Boss', kill_kommanda: 'Kill Kommanda',
  throat_slittas: 'Throat-slittas', targetin_gizmos: "Targetin' Gizmos", boss_boomer: 'Boss Boomer', kaptins_hat: "Kaptin's Hat",
  supa_snazz_dakka: 'Supa-snazz Dakka', extra_sneaky: 'Extra Sneaky', minefield_detail: 'Minefield Detail', supa_glowy_fing: 'Supa-glowy Fing',
  targetin_squigs: "Targetin' Squigs", mekwaaagh_mastermind: 'Mekwaaagh! Mastermind', temperamental_shokka: 'Temperamental Shokka',
  enhanced_runt_maw: 'Enhanced Runt-maw', surly_as_a_squiggoth: 'Surly as a Squiggoth', brutal_but_kunnin: "Brutal But Kunnin'",
  blitzboss: 'Blitzboss', proper_killy: 'Proper Killy', morgogs_finkin_cap: "Morgog's Finkin' Cap", da_gobshot_thunderbuss: 'Da Gobshot Thunderbuss',
  flyboss: 'Flyboss', impulsive_recon: 'Impulsive Recon', da_krunch: 'Da Krunch', eadbanger: "'Eadbanger", warphead: 'Warphead',
};

export const F_LIST_BUILD = 'ork11e_enh_list_build';
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** display (:173) (every slug used here has a DISPLAY row). */
export const display = (slug: string): string => (own(DISPLAY, slug) ? DISPLAY[slug] : slug);

/** codex_records (:305): {det_key: [codex enhancement records]} for the Orks. Cached per tables object. */
const recordsCache = new WeakMap<ArmyDataTables, Map<string, Obj[]>>();
export function codexRecords(t: ArmyDataTables): Map<string, Obj[]> {
  const hit = recordsCache.get(t);
  if (hit) return hit;
  const out = new Map<string, Obj[]>();
  const byId = new Map<string, Obj>();
  for (const e of t.enhancements) if (isDict(e)) byId.set(gdStr(get(e, 'id', '')), e);
  for (const d of t.detachments) {
    if (!isDict(d) || gdStr(get(d, 'faction_id', '')) !== 'orks' || has(d, 'superseded_by_codex')) continue;
    const recs: Obj[] = [];
    for (const eid of get(d, 'enhancement_ids', [])) {
      const r = byId.get(gdStr(eid));
      if (isDict(r) && !has(r, 'superseded_by_codex')) recs.push(r);
    }
    out.set(detKey(gdStr(get(d, 'name', ''))), recs);
  }
  recordsCache.set(t, out);
  return out;
}

/** record (:342). */
export function record(t: ArmyDataTables, det: string, enhName: string): Obj {
  const want = foldOrk(enhName);
  for (const r of codexRecords(t).get(detKey(det)) ?? []) if (foldOrk(gdStr(get(r, 'name', ''))) === want) return r;
  return {};
}

/** has (:198) with an explicit detachment list (the list-build / validation form). */
export function hasEnh(u: Obj, slug: string, dets: string[]): boolean {
  if (Object.keys(u).length === 0 || !own(NAMES, slug)) return false;
  if (!enhancementNames(u).map(foldOrk).includes(NAMES[slug])) return false;
  if (!hasKeyword(u, 'ORKS')) return false;
  return dets.map((d) => detKey(d)).includes(DETACHMENT[slug]);
}

/** weapon_from_record (:450). */
export function weaponFromRecord(gw: Obj): Obj {
  const abilities: Obj[] = [];
  const rules: string[] = [];
  for (const kw of get(gw, 'keywords', [])) {
    const k = stripEdges(gdStr(kw));
    const lk = toLower(k);
    if (lk.startsWith('lethal hits:')) continue;
    const mm = /^(.*?)[ \t\n\x0B\f\r]+(\d+)\+?$/.exec(lk);
    if (mm) abilities.push({ id: mm[1].replaceAll(' ', '_').replaceAll('-', '_'), x: gdInt(mm[2]) });
    else abilities.push({ id: lk.replaceAll(' ', '_').replaceAll('-', '_') });
    rules.push(lk);
  }
  return {
    name: gdStr(get(gw, 'name', '')),
    type: gdStr(get(gw, 'type', 'Ranged')),
    range: gdStr(get(gw, 'range', '')).replaceAll('"', '').replaceAll('\u201d', ''),
    attacks: gdStr(get(gw, 'A', '1')),
    ballistic_skill: gdStr(get(gw, 'BS_WS', '4')).replaceAll('+', ''),
    strength: gdStr(get(gw, 'S', '4')),
    ap: gdStr(get(gw, 'AP', '0')),
    damage: gdStr(get(gw, 'D', '1')),
    special_rules: rules.join(', '),
    abilities,
    source: 'enhancement',
  };
}

function grantDeadlyDemiseD6(meta: Obj): void {
  const kept: unknown[] = [];
  for (const ab of get(meta, 'abilities', [])) {
    const n = isStr(ab) ? ab : isDict(ab) ? gdStr(get(ab, 'name', '')) : '';
    if (toLower(n).startsWith('deadly demise')) continue;
    kept.push(ab);
  }
  kept.push({ name: 'Deadly Demise D6', type: 'Core', description: 'Warphead (enhancement): this model has Deadly Demise D6.' });
  meta.abilities = kept;
}

function grantWeapon(t: ArmyDataTables, meta: Obj, slug: string): void {
  const rec = record(t, DETACHMENT[slug], display(slug));
  const gw: Obj = get(rec, 'granted_weapon', {});
  if (Object.keys(gw).length === 0) return; // Godot logs an error and adds nothing
  const w = weaponFromRecord(gw);
  const weapons: Obj[] = get(meta, 'weapons', []);
  for (const x of weapons) if (gdStr(get(x, 'name', '')) === w.name) return;
  weapons.push(w);
  meta.weapons = weapons;
  const wargear: unknown[] = get(meta, 'wargear', []);
  const line = `1x ${w.name}`;
  if (!wargear.includes(line)) {
    wargear.push(line);
    meta.wargear = wargear;
  }
}

const LIST_BUILD_SLUGS = ['ardboyz', 'it_came_from_da_drops', 'flyboss', 'warphead', 'da_krunch', 'eadbanger', 'da_gobshot_thunderbuss'];

/** apply_list_build (:369): `dets` = every detachment the army took. Returns the applied slugs. */
export function applyListBuild(t: ArmyDataTables, unitId: string, unit: Obj, dets: string[]): string[] {
  const applied: string[] = [];
  if (Object.keys(unit).length === 0 || !has(unit, 'meta')) return applied;
  const meta: Obj = unit.meta;
  const done: string[] = get(meta, F_LIST_BUILD, []);
  const probe: Obj = { ...unit, id: unitId };
  for (const slug of LIST_BUILD_SLUGS) {
    if (done.includes(slug) || !hasEnh(probe, slug, dets)) continue;
    const stats: Obj = get(meta, 'stats', {});
    if (slug === 'ardboyz') {
      if (gdInt(get(stats, 'save', 6)) > 4) stats.save = 4;
    } else if (slug === 'it_came_from_da_drops') {
      stats.toughness = gdInt(get(stats, 'toughness', 0)) + 1;
    } else if (slug === 'flyboss') {
      const kws: unknown[] = get(meta, 'keywords', []);
      if (!kws.includes('CHARACTER')) {
        kws.push('CHARACTER');
        meta.keywords = kws;
      }
    } else if (slug === 'warphead') {
      grantDeadlyDemiseD6(meta);
    } else {
      grantWeapon(t, meta, slug);
    }
    meta.stats = stats;
    done.push(slug);
    applied.push(slug);
  }
  if (applied.length) meta[F_LIST_BUILD] = done;
  return applied;
}

/** owns_army_validation (:480). */
export function ownsArmyValidation(t: ArmyDataTables, army: Obj): boolean {
  const fac = get(army, 'faction', null);
  if (!isDict(fac)) return false;
  if (detKey(gdStr(get(fac, 'name', ''))) !== 'orks') return false;
  const recs = codexRecords(t);
  return namesFromArmy(army).some((d) => recs.has(detKey(d)));
}

function unitKwSet(u: Obj): string[] {
  const out = (get(get(u, 'meta', {}), 'keywords', []) as unknown[]).map((kw) => toUpper(gdStr(kw)));
  out.push(toUpper(gdStr(get(get(u, 'meta', {}), 'name', ''))));
  return out;
}

/** bearer_problem (:499). */
export function bearerProblem(rec: Obj, u: Obj): string {
  const kws = unitKwSet(u);
  let groups: unknown[][] = get(rec, 'keyword_restriction_groups', []);
  if (groups.length === 0 && isArr(get(rec, 'keyword_restrictions', null))) groups = [rec.keyword_restrictions];
  if (groups.length) {
    const ok = groups.some((g) => g.every((k) => kws.includes(toUpper(gdStr(k)))));
    if (!ok) return `${groups.map((g) => g.map((x) => toUpper(gdStr(x))).join(' ')).join('/')} only`;
  }
  for (const ex of get(rec, 'exclusion_keywords', [])) if (kws.includes(toUpper(gdStr(ex)))) return `excluding ${toUpper(gdStr(ex))}`;
  return '';
}

/** validate_army (:527). */
export function validateArmy(t: ArmyDataTables, army: Obj): { errors: string[]; warnings: string[]; choices: number } {
  const res = { errors: [] as string[], warnings: [] as string[], choices: 0 };
  if (!ownsArmyValidation(t, army)) return res;
  const fac: Obj = army.faction;
  const detNames = namesFromArmy(army);
  const det = detNames.join(' / ');
  const points = gdInt(get(fac, 'points', 2000));
  const units: Obj = get(army, 'units', {});
  const counts = new Map<string, number>();
  const upgrade = new Map<string, boolean>();
  for (const unitId of Object.keys(units)) {
    const u: Obj = units[unitId];
    const meta: Obj = get(u, 'meta', {});
    const names = enhancementNames(u);
    if (names.length === 0) continue;
    const uname = gdStr(get(meta, 'name', unitId));
    const kws = unitKwSet(u);
    if (names.length > 1) res.warnings.push(`11e Codex: Orks — ${uname} (${unitId}) carries ${names.length} enhancements; each enhancement goes on a different unit`);
    for (const n of names) {
      let rec: Obj = {};
      for (const dn of detNames) {
        rec = record(t, dn, n);
        if (Object.keys(rec).length) break;
      }
      if (Object.keys(rec).length === 0) {
        res.warnings.push(`11e Codex: Orks — enhancement '${n}' on ${uname} (${unitId}) is not one of ${det}'s enhancements`);
        continue;
      }
      const key = foldOrk(n);
      counts.set(key, (counts.get(key) ?? 0) + 1);
      const isUpg = Boolean(get(rec, 'upgrade_tag', false));
      upgrade.set(key, isUpg);
      const rname = gdStr(get(rec, 'name', n));
      if (kws.includes('EPIC HERO')) {
        res.warnings.push(`11e Codex: Orks — ${uname} (${unitId}) is an EPIC HERO and cannot be given '${rname}'`);
        continue;
      }
      if (!isUpg && !kws.includes('CHARACTER')) {
        res.warnings.push(`11e Codex: Orks — '${rname}' on ${uname} (${unitId}): only CHARACTER units can be given enhancements (it is not an Upgrade)`);
      }
      const why = bearerProblem(rec, u);
      if (why !== '') res.warnings.push(`11e Codex: Orks — '${rname}' on ${uname} (${unitId}): ${why}`);
    }
  }
  let choices = 0;
  for (const [key, c] of counts) {
    if (upgrade.get(key)) {
      choices += 1;
      if (c > 3) res.warnings.push(`11e Codex: Orks — Upgrade '${key}' is taken ${c} times (up to three of the same Upgrade)`);
    } else {
      choices += c;
      if (c > 1) res.warnings.push(`11e Codex: Orks — enhancement '${key}' is taken ${c} times (one of each per army)`);
    }
  }
  res.choices = choices;
  const cap = Math.floor(points / 1000.0) * 2;
  if (cap > 0 && choices > cap) res.warnings.push(`11e Codex: Orks — ${choices} enhancement choices exceed the cap of ${cap} at ${points} pts`);
  return res;
}

// SMDetachmentsA.gd list-build half (40k/scripts/codex/space_marines/SMDetachmentsA.gd:67-119,
// 285-310, 347-403): Standard of the Emperor Ascendant, Artificer Armour,
// Redoubtable Machine Spirit.
import { detKey, enhKey, enhancementNames, gdInt, get, has, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';

const GLADIUS = 'gladius task force';
const IRONSTORM = 'ironstorm spearhead';
const STORMLANCE = 'stormlance task force';
const GAUNTLET = 'gauntlet task force';
const SHADOW = 'phobos shadow force';
const TACTICUS = 'tacticus attack force';
const SHOCK = 'phobos shock force';

const STANDARD = 'standard of the emperor ascendant';
const ARTIFICER = 'artificer armour';
const REDOUBTABLE = 'redoubtable machine spirit';
const F_LISTBUILD_PREFIX = 'sm11e_listbuild_';

/** ENHANCEMENTS (:103). */
export const ENHANCEMENTS: { readonly [k: string]: { readonly name: string; readonly dets: readonly string[] } } = {
  [STANDARD]: { name: 'Standard of the Emperor Ascendant', dets: [GLADIUS] },
  'laurels of triumph': { name: 'Laurels of Triumph', dets: [GLADIUS] },
  'adept of the codex': { name: 'Adept of the Codex', dets: [GLADIUS] },
  [ARTIFICER]: { name: 'Artificer Armour', dets: [GLADIUS] },
  [REDOUBTABLE]: { name: 'Redoubtable Machine Spirit', dets: [IRONSTORM] },
  'gunnery honours': { name: 'Gunnery Honours', dets: [IRONSTORM] },
  'supercharged engines': { name: 'Supercharged Engines', dets: [STORMLANCE] },
  'auspex triangulation shrines': { name: 'Auspex Triangulation Shrines', dets: [STORMLANCE] },
  'linebreaker onslaught': { name: 'Linebreaker Onslaught', dets: [GAUNTLET] },
  'damocles-class uplink': { name: 'Damocles-class Uplink', dets: [GAUNTLET] },
  'venator omni-auspex': { name: 'Venator Omni-auspex', dets: [SHADOW, SHOCK] },
  'execute and redeploy': { name: 'Execute and Redeploy', dets: [SHADOW] },
  'martial paragon': { name: 'Martial Paragon', dets: [TACTICUS] },
  'spearpoint war leader': { name: 'Spearpoint War Leader', dets: [TACTICUS] },
  'seal of shrouding': { name: 'Seal of Shrouding', dets: [SHOCK] },
};

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
export const displayName = (key: string): string => (own(ENHANCEMENTS, key) ? ENHANCEMENTS[key].name : key);

/** apply_list_build (:347). Note: gives EVERY unit with meta a flags dict and a meta.stats dict. */
export function applyListBuild(unitId: string, unit: Obj, detachmentNames: string[] = []): string[] {
  const lines: string[] = [];
  if (!has(unit, 'meta')) return lines;
  const dets = detachmentNames.map((n) => detKey(n));
  if (!has(unit, 'flags') || !isDict(unit.flags)) unit.flags = {};
  const meta = unit.meta;
  if (!has(meta, 'stats') || !isDict(meta.stats)) meta.stats = {};
  const st: Obj = meta.stats;
  for (const key of enhancementNames(unit).map(enhKey)) {
    if (![STANDARD, ARTIFICER, REDOUBTABLE].includes(key)) continue;
    let detOk = dets.length === 0;
    for (const d of ENHANCEMENTS[key].dets) if (dets.includes(d)) detOk = true;
    if (!detOk) {
      lines.push(`${displayName(key)} on ${unitId}: not applied — the army did not take ${'[' + ENHANCEMENTS[key].dets.map((d) => `"${d}"`).join(', ') + ']'}`);
      continue;
    }
    const done = F_LISTBUILD_PREFIX + key.replaceAll(' ', '_').replaceAll("'", '').replaceAll('-', '_');
    if (Boolean(get(unit.flags, done, false))) continue;
    if (key === STANDARD) {
      st.objective_control = gdInt(get(st, 'objective_control', 0)) + 1;
      st.leadership = Math.max(2, gdInt(get(st, 'leadership', 7)) - 1);
      if (gdInt(get(st, 'fnp', 0)) <= 0 || gdInt(get(st, 'fnp', 0)) > 5) st.fnp = 5;
      lines.push(`Standard of the Emperor Ascendant on ${unitId}: OC ${gdInt(st.objective_control)}, Ld ${gdInt(st.leadership)}+, Feel No Pain 5+`);
    } else if (key === ARTIFICER) {
      if (gdInt(get(st, 'save', 7)) > 2) st.save = 2;
      if (gdInt(get(st, 'fnp', 0)) <= 0 || gdInt(get(st, 'fnp', 0)) > 5) st.fnp = 5;
      lines.push(`Artificer Armour on ${unitId}: Sv 2+, Feel No Pain 5+`);
    } else if (key === REDOUBTABLE) {
      if (gdInt(get(st, 'invuln', 0)) <= 0 || gdInt(get(st, 'invuln', 0)) > 5) st.invuln = 5;
      for (const m of get(unit, 'models', [])) if (gdInt(get(m, 'invuln', 0)) <= 0 || gdInt(get(m, 'invuln', 0)) > 5) m.invuln = 5;
      lines.push(`Redoubtable Machine Spirit on ${unitId}: 5+ invulnerable save`);
    }
    unit.flags[done] = true;
  }
  return lines;
}

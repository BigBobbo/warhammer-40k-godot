// SWEnhancements11e.gd list-build half (40k/scripts/codex/space_wolves/SWEnhancements11e.gd:17-60,
// 163-209): A Giant Amongst Giants +2 W, Wolf-Touched WULFEN keyword.
import { detKey, enhKey, enhancementNames, gdInt, get, has, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';

/** ENHANCEMENTS (:30). */
export const ENHANCEMENTS: { readonly [k: string]: { readonly detachment: string; readonly name: string } } = {
  preyslayer: { detachment: 'champions of fenris', name: 'Preyslayer' },
  'a giant amongst giants': { detachment: 'champions of fenris', name: 'A Giant Amongst Giants' },
  "hunter's guile": { detachment: 'saga of the beastslayer', name: "Hunter's Guile" },
  'wolf-touched': { detachment: 'saga of the beastslayer', name: 'Wolf-Touched' },
  howlmaw: { detachment: 'saga of the great wolf', name: 'Howlmaw' },
  "grimnar's mark": { detachment: 'saga of the great wolf', name: "Grimnar's Mark" },
  'chariots of the storm': { detachment: 'saga of the great wolf', name: 'Chariots of the Storm' },
  "skjald's foretelling": { detachment: 'saga of the great wolf', name: "Skjald's Foretelling" },
};

const GIANT = 'a giant amongst giants';
const WOLF_TOUCHED = 'wolf-touched';
const GIANT_WOUNDS = 2;
const F_LISTBUILD_PREFIX = 'sw11e_listbuild_';

const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
export const displayName = (key: string): string => (own(ENHANCEMENTS, key) ? ENHANCEMENTS[key].name : key);

/** apply_list_build (:163). */
export function applyListBuild(unitId: string, unit: Obj, detachmentNames: string[] = []): string[] {
  const lines: string[] = [];
  if (!has(unit, 'meta')) return lines;
  const dets = detachmentNames.map((n) => detKey(n));
  if (!has(unit, 'flags') || !isDict(unit.flags)) unit.flags = {};
  for (const key of enhancementNames(unit).map(enhKey)) {
    if (!own(ENHANCEMENTS, key)) continue;
    if (dets.length && !dets.includes(ENHANCEMENTS[key].detachment)) {
      lines.push(`${displayName(key)} on ${unitId}: not applied — the army did not take ${ENHANCEMENTS[key].detachment}`);
      continue;
    }
    const done = F_LISTBUILD_PREFIX + key.replaceAll(' ', '_').replaceAll("'", '').replaceAll('-', '_');
    if (Boolean(get(unit.flags, done, false))) continue;
    if (key === GIANT) {
      const meta = unit.meta;
      if (has(meta, 'stats') && has(meta.stats, 'wounds')) meta.stats.wounds = gdInt(meta.stats.wounds) + GIANT_WOUNDS;
      for (const m of get(unit, 'models', [])) {
        const oldW = gdInt(get(m, 'wounds', 1));
        const full = gdInt(get(m, 'current_wounds', oldW)) >= oldW;
        m.wounds = oldW + GIANT_WOUNDS;
        if (full) m.current_wounds = m.wounds;
      }
      unit.flags[done] = true;
      lines.push(`A Giant Amongst Giants on ${unitId}: wounds +${GIANT_WOUNDS}`);
    } else if (key === WOLF_TOUCHED) {
      const kws: unknown[] = get(unit.meta, 'keywords', []);
      if (!kws.includes('WULFEN')) {
        kws.push('WULFEN');
        unit.meta.keywords = kws;
      }
      unit.flags[done] = true;
      lines.push(`Wolf-Touched on ${unitId}: has the WULFEN keyword (+2" M at runtime)`);
    }
  }
  return lines;
}

// Space Wolves army-construction checks ArmyListManager._sw11e_army_problems
// runs at load: SWArmyRules11e.validate_army (Sons of Russ,
// 40k/scripts/codex/space_wolves/SWArmyRules11e.gd:536-566) and
// SWDetachments11e.validate_army (Saga of the Great Wolf, SWDetachments11e.gd:405-422).
import { detKey, gdStr, get, hasKeyword, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';
import { namesFromArmy } from '../army-detachments.ts';
import { stripEdges, toLower } from '../../godot-string.ts';

const KW_APOTHECARY = 'APOTHECARY';
const OTHER_CHAPTERS = ['BLOOD ANGELS', 'DARK ANGELS', 'BLACK TEMPLARS', 'DEATHWATCH', 'ULTRAMARINES',
  'IMPERIAL FISTS', 'WHITE SCARS', 'RAVEN GUARD', 'SALAMANDERS', 'IRON HANDS', 'CRIMSON FISTS'];
const GREAT_WOLF = 'saga of the great wolf';

/** SWCommon.norm_name (:105). */
const normName = (n: string): string => toLower(stripEdges(n.replaceAll('\u2019', "'").replaceAll('\u2018', "'")));

/** SWArmyRules11e.army_is_sw (:536). */
export function armyIsSw(army: Obj): boolean {
  const fac = get(army, 'faction', {});
  if (isDict(fac) && normName(gdStr(get(fac, 'name', ''))) === 'space wolves') return true;
  const units = get(army, 'units', {});
  for (const uid of Object.keys(units)) if (isDict(units[uid]) && hasKeyword(units[uid], 'SPACE WOLVES')) return true;
  return false;
}

/** SWArmyRules11e.other_chapter_keyword (:548). */
export function otherChapterKeyword(u: Obj): string {
  if (!hasKeyword(u, 'ADEPTUS ASTARTES')) return '';
  for (const kw of OTHER_CHAPTERS) if (hasKeyword(u, kw)) return kw;
  return '';
}

/** SWArmyRules11e.validate_army (:558). */
export function swArmyRulesValidate(army: Obj): { errors: string[]; warnings: string[] } {
  const out = { errors: [] as string[], warnings: [] as string[] };
  if (!armyIsSw(army)) return out;
  const units = get(army, 'units', {});
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (isDict(u) && hasKeyword(u, KW_APOTHECARY)) {
      out.errors.push(`Sons of Russ: a Space Wolves army cannot include APOTHECARY units — ${gdStr(get(get(u, 'meta', {}), 'name', uid))} (${uid})`);
    }
  }
  return out;
}

/** SWDetachments11e.validate_army (:405). */
export function swDetachmentsValidate(army: Obj): { errors: string[]; warnings: string[] } {
  const out = { errors: [] as string[], warnings: [] as string[] };
  if (!namesFromArmy(army).map((n) => detKey(n)).includes(GREAT_WOLF)) return out;
  const units = get(army, 'units', {});
  for (const uid of Object.keys(units)) {
    const u = units[uid];
    if (!isDict(u)) continue;
    const ch = otherChapterKeyword(u);
    if (ch !== '') {
      out.errors.push(`Master of Wolves (Saga of the Great Wolf): the army cannot include ADEPTUS ASTARTES units of another Chapter — ${gdStr(get(get(u, 'meta', {}), 'name', uid))} (${uid}) is ${ch}`);
    }
  }
  return out;
}

/** ArmyListManager._sw11e_army_problems (ArmyListManager.gd:1860). */
export function sw11eArmyProblems(army: Obj): string[] {
  return [...swArmyRulesValidate(army).errors, ...swDetachmentsValidate(army).errors];
}

// SWAbilities11e.gd list-build half (40k/scripts/codex/space_wolves/SWAbilities11e.gd:938-1013):
// Storm Shield / Blizzard Shield at army load.
import { toLower } from '../../godot-string.ts';
import { stripEdges } from '../../godot-string.ts';
import { WS, abilityName, foldSm, gdInt, gdStr, get, hasKeyword, isDict } from '../godot.ts';
import type { Obj } from '../godot.ts';

export const KW_SW = 'SPACE WOLVES';
export const M_SHIELD = 'sw11e_shield';

const COUNT_RE = new RegExp(`^(\\d+)${WS}*x${WS}*(.+)$`);

/** wargear_count (:938): "4x Storm Shield" entries (no comma split). */
export function wargearCount(unit: Obj, item: string): number {
  let n = 0;
  const want = foldSm(item);
  for (const w of get(get(unit, 'meta', {}), 'wargear', [])) {
    let s = stripEdges(gdStr(w));
    let cnt = 1;
    const m = COUNT_RE.exec(s);
    if (m) {
      cnt = gdInt(m[1]);
      s = m[2];
    }
    if (foldSm(s) === want) n += cnt;
  }
  return n;
}

/** apply_list_build (:958). */
export function applyListBuild(_unitId: string, unit: Obj): void {
  if (Object.keys(unit).length === 0 || !hasKeyword(unit, KW_SW)) return;
  const meta = get(unit, 'meta', {});
  const abilities: unknown[] = get(meta, 'abilities', []);
  let shieldText = '';
  let blizzard = false;
  for (const ab of abilities) {
    const f = foldSm(abilityName(ab));
    if (f === 'storm shield') shieldText = isDict(ab) ? gdStr(get(ab, 'description', '')) : '';
    else if (f === 'blizzard shield') blizzard = true;
  }
  const models: unknown[] = get(unit, 'models', []);
  if (shieldText !== '') {
    const plusW = toLower(shieldText).includes('+1 w');
    let count = wargearCount(unit, 'Storm Shield');
    if (count <= 0 && models.length === 1) count = 1;
    let given = 0;
    for (const m of models) {
      if (given >= count) break;
      if (!isDict(m)) continue;
      if (hasKeyword(unit, 'WOLF GUARD HEADTAKERS') && gdInt(get(m, 'wounds', 1)) <= 1) continue;
      given++;
      if (Boolean(get(m, M_SHIELD, false))) continue;
      m[M_SHIELD] = true;
      if (plusW) {
        m.wounds = gdInt(get(m, 'wounds', 1)) + 1;
        m.current_wounds = gdInt(get(m, 'current_wounds', gdInt(get(m, 'wounds', 1)) - 1)) + 1;
      } else {
        const cur = gdInt(get(m, 'invuln', 0));
        if (cur === 0 || cur > 4) m.invuln = 4;
      }
    }
  }
  if (blizzard) {
    for (const m of models) {
      if (!isDict(m) || Boolean(get(m, M_SHIELD, false))) continue;
      m[M_SHIELD] = true;
      const cur = gdInt(get(m, 'invuln', 0));
      if (cur === 0 || cur > 4) m.invuln = 4;
    }
  }
}

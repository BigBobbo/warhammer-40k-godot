// How many of one gun a model carries, and the assignments that fire them all.
// 11e 04.01: "For each model in the attacking unit, select which weapons that model will make attacks with" — "You can
// select one or more ranged weapons that model has." 04.02: "For each weapon selected: … Select one enemy unit to be the
// target of that weapon." A datasheet gives a model "4 big shootas": four weapons, each selected and aimed on its own.
//
// The count is in the army list only: meta.wargear holds the unit's totals ("4x Big shoota"), a model's weapon list names
// each gun once. One model: the total. Several models: total / models when every model carries the gun and it divides
// (a squad's count is per model, not per name); anything else counts as one.
//
// In a SHOOT's assignments a model named once for a gun fires every copy. Named more often (split between targets), each
// naming is one copy. `counted: true` says the model_ids already list every gun that fires, one id per gun.
import { str, gdFormat } from '../compat/format.ts';
import { get } from '../effects/variant.ts';
import { godotDefectOn } from '../engine/defects.ts';
import { getModelWeaponIds, generateWeaponId } from '../data/loadout/stamping.ts';
import { baseName, slug } from '../data/loadout/names.ts';
export { baseName as gunName };
import { splitCount } from '../data/loadout/resolver.ts';
import { getWeaponProfile, isOneShotProfile } from '../weapons/catalog.ts';

type Dict = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine state is plain JSON

/** The gun a weapon id is a profile of ("Kannon – Frag" -> "Kannon"). */
export function gunOf(weaponId: string, board: Dict): string {
  return baseName(str(get(getWeaponProfile(weaponId, board), 'name', weaponId)));
}

/** The unit whose model `modelId` is (an attached character's model is "<unit>:<model>"). */
export function bearerUnitOf(modelId: string, actor: Dict, board: Dict): Dict {
  return modelId.includes(':') ? (get(get(board, 'units', {}), modelId.split(':')[0]!, actor) as Dict) : actor;
}

/** How many of `gun` each model of `unit` that carries it has. */
export function gunCopies(unit: Dict, modelId: string, gun: string): number {
  if (modelId.includes('@fd')) return 1; // a gun borrowed through the Firing Deck is one gun
  let total = 0;
  for (const item of get(get(unit, 'meta', {}), 'wargear', []) as unknown[]) {
    for (const part of str(item).split(',')) {
      const c = splitCount(part.trim());
      if (c !== null && slug(c[1]) === slug(gun)) total += c[0];
    }
  }
  const models = (get(unit, 'models', []) ?? []) as Dict[];
  if (models.length <= 1) return Math.max(1, total);
  if (total < 2 * models.length || total % models.length !== 0) return 1;
  const ids = new Set((get(get(unit, 'meta', {}), 'weapons', []) as Dict[]).filter((w) => baseName(str(w.name)) === gun).map((w) => generateWeaponId(str(w.name), str(w.type))));
  return models.every((m) => getModelWeaponIds(unit, m, 'Ranged').some((id) => ids.has(id))) ? total / models.length : 1;
}

const firedCopies = (actor: Dict, modelId: string, weaponId: string): number => Number((actor.flags?.one_shot_copies as Dict | undefined)?.[modelId]?.[weaponId] ?? 0);

/** The copies of `weaponId` the model can fire now (24.26.01: a fired [ONE SHOT] copy is gone for the battle). */
export function gunsLeft(board: Dict, actorUnitId: string, modelId: string, weaponId: string): number {
  if (godotDefectOn(board, 'GUN-COPIES')) return 1; // GODOT DEFECT GUN-COPIES (copied): a model fires one of each gun
  const actor = get(get(board, 'units', {}), actorUnitId, {}) as Dict;
  const copies = gunCopies(bearerUnitOf(modelId, actor, board), modelId, gunOf(weaponId, board));
  if (copies === 1) return 1;
  return isOneShotProfile(getWeaponProfile(weaponId, board)) ? Math.max(0, copies - firedCopies(actor, modelId, weaponId)) : copies;
}

/** `modelIds`, each repeated for every copy it can fire. */
export function gunList(board: Dict, actorUnitId: string, weaponId: string, modelIds: readonly string[]): string[] {
  return modelIds.flatMap((m) => Array<string>(Math.max(1, gunsLeft(board, actorUnitId, m, weaponId))).fill(m));
}

/**
 * The assignments with one model id per gun that fires. The same objects when no model carries a second copy (so nothing
 * changes for such a game), otherwise copies marked `counted`.
 */
export function expandGunCopies(assignments: readonly Dict[], actorUnitId: string, board: Dict): Dict[] {
  // GODOT DEFECT GUN-COPIES (copied): a model fires one of each gun however many it carries. Fixed (04.01 / 04.02).
  if (godotDefectOn(board, 'GUN-COPIES')) return [...assignments];
  const namings = new Map<string, number>();
  const counted = new Map<string, number>();
  const key = (modelId: string, weaponId: string): string => `${modelId}|${gunOf(weaponId, board)}`;
  for (const a of assignments) {
    const into = a.counted ? counted : namings;
    for (const m of (a.model_ids ?? []) as unknown[]) {
      const k = key(str(m), str(a.weapon_id));
      into.set(k, (into.get(k) ?? 0) + 1);
    }
  }
  return assignments.map((a) => {
    const ids = ((a.model_ids ?? []) as unknown[]).map(str);
    const weaponId = str(a.weapon_id);
    if (a.counted || ids.every((m) => gunsLeft(board, actorUnitId, m, weaponId) <= 1)) return a;
    const out = ids.flatMap((m) => {
      const k = key(m, weaponId);
      const n = namings.get(k) === 1 ? Math.max(1, gunsLeft(board, actorUnitId, m, weaponId) - (counted.get(k) ?? 0)) : 1;
      return Array<string>(n).fill(m);
    });
    return { ...a, model_ids: out, counted: true };
  });
}

/** For logs and buttons: "m1×4". */
export function countedIds(ids: readonly string[]): string {
  const n = new Map<string, number>();
  for (const id of ids) n.set(id, (n.get(id) ?? 0) + 1);
  return [...n].map(([id, k]) => (k > 1 ? gdFormat('%s×%d', [id, k]) : id)).join(', ');
}

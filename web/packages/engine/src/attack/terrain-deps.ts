// TerrainManager as the attack paths read it (moved out of ranged.ts so save-data.ts can use it without an
// import cycle; ranged.ts re-exports it).
import { get, isDict } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { TerrainDeps } from '../rules/modifier-stack.ts';
import { plungingFireApplies } from '../rules/modifier-stack.ts';
import { geomModel } from '../rules/targeting-geometry.ts';
import { unitHasCover11e } from '../geometry/terrain.ts';
import { terrainOf } from '../rules/visibility.ts';
import { unitHas } from '../rules/unit-abilities.ts';
import type { AttackEnv } from './env.ts';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;

/** TerrainManager as the attack paths read it (always present in the live game). */
export function terrainDeps(env: AttackEnv, board: Dict): TerrainDeps {
  return {
    unitHasCover11e: (unit: Dict, attackerModel: Dict) =>
      unitHasCover11e({ ...unit, models: ((get(unit, 'models', []) ?? []) as Dict[]).map(geomModel) } as any, isEmpty(attackerModel) ? null : geomModel(attackerModel), terrainOf(board, env.targeting.memo), {
        // TerrainManager.unit_has_cover_11e's ability short-circuits, on the state unit / model.
        grantsCover: () =>
          unitHas(unit, 'stealth') || env.ctx.codex.any('grants_stealth', env, unit) || env.ctx.codex.any('smoky_gubbinz_cover', env, unit, attackerModel),
      }),
    plungingFireApplies: (m: Dict, a: Dict, t: Dict) => plungingFireApplies(m, a, t),
  };
}

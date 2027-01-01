// What a volley from where the unit stands is expected to do, with the answers the game itself gives for these models, this
// gun and this target: who sees the target in cover (13.08), the -1 of close quarters (10.06) and of a MONSTER or VEHICLE in
// a fight (17.03), [HEAVY], plunging fire, indirect fire (10.07). Only the shooting expert reads this. The cards of the
// trained nets go on reading damageOf and the rough cover of threat.ts, so their numbers stay what they were.
import { isPsychicWeapon, PREVIEW_COVER_SAMPLE_MAX, profileOf, terrainDeps } from '@w40k/engine/attack';
import type { AttackEnv } from '@w40k/engine/attack';
import { attackIgnoresCover, collectHitContext11e, indirectHitFailBand11e, resolveBearerModel, unitHas } from '@w40k/engine/rules';
import { fromWeapon } from '@w40k/engine/weapons';
import type { Dict } from '../position.ts';
import { addDamage, damageOf } from './attack.ts';
import type { Damage, Target, Weapon } from './attack.ts';

/** For one unit that is about to shoot; `seen` keeps which models see which unit in cover. */
export function aimer(env: AttackEnv, shooterId: string): (targetId: string, w: Weapon, models: readonly string[], t: Target, half: boolean) => Damage {
  const board = env.state as Dict;
  const shooter = board.units[shooterId] as Dict;
  const codex = env.ctx.codex;
  const terrain = terrainDeps(env, board);
  const seen = new Map<string, boolean>();
  return (targetId, w, models, t, half) => {
    if (w.skill === null) return damageOf(w, models.length, t, { half }); // [TORRENT] always hits
    const target = board.units[targetId] as Dict;
    const profile = profileOf(env, w.id, board) as Dict;
    const firing = models.map((m) => [m, resolveBearerModel(shooter, m, board) as Dict] as const);
    const stack = collectHitContext11e(shooter, target, profile, board, { fromWeapon, unitHas, terrain, engagement: env.targeting }, { attacker_models: firing.map(([, m]) => m), per_attack_cover: true });
    codex.concat('salvus_filter_stack', env, shooter, stack as never);
    codex.concat('filter_hit_stack', env, shooter, stack as never, false);
    const steady = isPsychicWeapon(env, w.id, board) || codex.any('salvus_active', env, shooter); // nothing makes it worse
    const [bs, hit] = [stack.net('bs'), stack.net('hit_roll')];
    const blind = w.indirect && !env.targeting.hasLosToTargetUnit(shooterId, targetId, board);
    const how = { half, hit: steady ? Math.max(0, hit) : hit, ...(blind ? { failTo: indirectHitFailBand11e(shooterId, targetId, board, env.targeting) } : {}) };
    const gun = { ...w, skill: w.skill + (steady ? Math.min(0, bs) : bs) };
    const covered = (): number => {
      if (steady || codex.any('ignores_bs_worsening', env, shooter, false) || attackIgnoresCover(shooter, profile, { fromWeapon })) return 0;
      if (blind || target.flags?.stratagem_cover) return 1;
      // a few models speak for all of them, as in the game's own forecast
      const ask = Math.min(firing.length, PREVIEW_COVER_SAMPLE_MAX);
      let n = 0;
      for (let i = 0; i < ask; i++) {
        const [id, m] = firing[Math.floor((i * firing.length) / ask)]!;
        const key = `${targetId}|${id}`;
        if (!seen.has(key)) seen.set(key, terrain.unitHasCover11e(target, m));
        if (seen.get(key)) n++;
      }
      return n / ask;
    };
    const part = covered();
    return addDamage(damageOf(gun, models.length * (1 - part), t, how), damageOf(gun, models.length * part, t, { ...how, cover: true }));
  };
}

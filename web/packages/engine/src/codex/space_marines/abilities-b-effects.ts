// SMAbilitiesB.gd (WP-M4b): the effects shared by the passive hooks
// (abilities-b.ts) and the activated cards (abilities-b-cards.ts): granted
// invulnerable saves, the Teleport Homer token, the Tactical Fluidity
// fall-back move. See abilities-b-core.ts for the layout.

import { cloneValue } from '../../core/diff.ts';
import type { Change } from '../../core/diff.ts';
import { add, divS, mulS, normalized, sub, vec, ZERO } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { checkUnitsInEngagementRange } from '../../rules/engagement.ts';
import { modelDistancePxState } from '../../rules/state-geometry.ts';
import { modelOverlapsAnyWall, modelsOverlapPx } from '../../phases/setup/placement.ts';
import { godotDefect } from '../../engine/defects.ts';
import type { HookEnv } from '../hooks.ts';
import { gint, isAlive, unit } from '../common.ts';
import type { Dict } from '../common.ts';
import { engagedEnemyIds, objectiveLabel, objectives, pos } from '../astartes/common.ts';
import { F_HOMER, F_INSV, M_INSV, PX_PER_INCH, group, modelRadiusPx } from './abilities-b-core.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

/** SMAbilitiesB._grant_insv_diffs (:1009): an invulnerable save for every model (keeps a better one), with a backup. */
export function grantInsvDiffs(env: HookEnv, unitIds: readonly string[], value: number, slug: string, player: number, until: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of unitIds) {
    const u = unit(env.state, gid);
    const models: Dict[] = u.models ?? [];
    for (let i = 0; i < models.length; i++) {
      const m = models[i];
      const cur = gint(m.invuln, 0);
      const backup: Dict = isDict(m[M_INSV]) ? { ...m[M_INSV] } : {};
      if (!Object.hasOwn(backup, slug)) backup[slug] = cur;
      diffs.push({ op: 'set', path: `units.${gid}.models.${i}.${M_INSV}`, value: backup } as Change);
      if (cur === 0 || cur > value) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.invuln`, value } as Change);
    }
    const flagInsv = dictOr(u.flags)[F_INSV];
    const insv: Dict = isDict(flagInsv) ? { ...flagInsv } : {};
    insv[slug] = { player, until, value };
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_INSV}`, value: insv } as Change);
  }
  return diffs;
}

/** The unit's live token {x, y, label} (px) or {}. */
export function homerToken(env: HookEnv, unitId: string): Dict {
  const h = dictOr(unit(env.state, unitId).flags)[F_HOMER];
  return isDict(h) ? h : {};
}

/** SMAbilitiesB.homer_spots (:1062): every objective marker is a token spot. */
export function homerSpots(env: HookEnv): Dict[] {
  const out: Dict[] = [];
  for (const obj of objectives(env.state)) {
    const p = dictOr(obj).position;
    if (!isDict(p)) continue;
    const v = vec(Number(p.x ?? 0), Number(p.y ?? 0));
    const oid = String(obj.id ?? '');
    out.push({ id: `obj:${oid}`, label: `On objective ${objectiveLabel(env.state, oid)}`, x: v.x, y: v.y });
  }
  return out;
}

/**
 * SMAbilitiesB._auto_fall_back_diffs (:1190): the fall-back move straight
 * away from the engaged enemy units, in 0.5" steps down from max_in, until no
 * model is off the board, engaged or overlapping. Float32 Vector2 maths as Godot.
 */
export function autoFallBackDiffs(env: HookEnv, unitId: string, maxIn: number): { diffs: Change[]; moved: number } {
  const out: { diffs: Change[]; moved: number } = { diffs: [], moved: 0.0 };
  const s = env.state;
  const ids = group(env, unitId);
  const enemies = engagedEnemyIds(s, unitId);
  if (enemies.length === 0) return out;
  let myC: V = ZERO;
  let n = 0;
  for (const gid of ids) {
    for (const m of unit(s, gid).models ?? []) {
      if ((m.alive ?? true) && m.position !== null && m.position !== undefined) {
        myC = add(myC, vec(pos(m).x, pos(m).y));
        n += 1;
      }
    }
  }
  let enC: V = ZERO;
  let k = 0;
  for (const eid of enemies) {
    for (const m of unit(s, eid).models ?? []) {
      if ((m.alive ?? true) && m.position !== null && m.position !== undefined) {
        enC = add(enC, vec(pos(m).x, pos(m).y));
        k += 1;
      }
    }
  }
  if (n === 0 || k === 0) return out;
  myC = divS(myC, n);
  enC = divS(enC, k);
  let dir = normalized(sub(myC, enC));
  if (dir.x === 0 && dir.y === 0) dir = vec(0, 1);
  const size = dictOr(dictOr(s.board).size);
  const wPx = Number(size.width ?? 44.0) * PX_PER_INCH;
  const hPx = Number(size.height ?? 60.0) * PX_PER_INCH;
  const owner = gint(unit(s, unitId).owner, 0);
  let step = maxIn;
  while (step >= 0.5) {
    const shift = mulS(dir, step * PX_PER_INCH);
    let ok = true;
    const board = cloneValue(s) as Dict;
    for (const gid of ids) {
      const bu = dictOr(dictOr(board.units)[gid]);
      for (const m of bu.models ?? []) {
        if (!(m.alive ?? true) || m.position === null || m.position === undefined) continue;
        const np = add(vec(pos(m).x, pos(m).y), shift);
        const r = modelRadiusPx(m);
        if (np.x - r < 0 || np.y - r < 0 || np.x + r > wPx || np.y + r > hPx) ok = false;
        m.position = { x: np.x, y: np.y };
      }
    }
    if (ok) {
      for (const gid of ids) {
        for (const eid of Object.keys(board.units)) {
          const eu = board.units[eid];
          if (gint(eu.owner, 0) === owner || !isAlive(eu)) continue;
          if (checkUnitsInEngagementRange(board.units[gid], eu, board)) ok = false;
        }
        // no overlap with any other model
        // GODOT DEFECT RULE-MOVE-END (copied): the distance between two models is never below zero, so this never says no, and nobody asks
        // about walls. Fixed: a move may not end on a model (03.01) or in a wall (13.06.01).
        const fixed = !godotDefect(env.ctx, 'RULE-MOVE-END');
        if (fixed) for (const m of board.units[gid].models ?? []) if ((m.alive ?? true) && m.position && modelOverlapsAnyWall(env.ctx, s as never, m, m.position, Number(m.rotation ?? 0), [])) ok = false;
        if (ok) {
          for (const m of board.units[gid].models ?? []) {
            if (!(m.alive ?? true) || m.position === null || m.position === undefined) continue;
            for (const oid of Object.keys(board.units)) {
              if (ids.includes(oid)) continue;
              for (const om of board.units[oid].models ?? []) {
                if ((om.alive ?? true) && om.position !== null && om.position !== undefined && (fixed ? modelsOverlapPx(m, om) : modelDistancePxState(m, om) / PX_PER_INCH < 0.0)) ok = false;
              }
            }
          }
        }
      }
    }
    if (ok) {
      for (const gid of ids) {
        const models: Dict[] = unit(s, gid).models ?? [];
        for (let i = 0; i < models.length; i++) {
          if (!(models[i].alive ?? true) || models[i].position === null || models[i].position === undefined) continue;
          const np2 = add(vec(pos(models[i]).x, pos(models[i]).y), shift);
          out.diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: { x: np2.x, y: np2.y } } as Change);
        }
      }
      out.moved = step;
      return out;
    }
    step -= 0.5;
  }
  return out;
}

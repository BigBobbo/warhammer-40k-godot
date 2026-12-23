// SWCodexMovement.gd (scripts/codex/space_wolves, 328 lines): the Codex:
// Space Marines (11e) SPACE WOLVES stratagems that MOVE units (WP-S3).
// Dispatcher: SWCodex11e (codex.ts).
//
//   IMPETUOSITY         (Saga of the Beastslayer)  enemy_has_shot: follow-up surge_move (D6 rolled by ShootingPhase)
//   BATTLE INSTINCTS    (Saga of the Great Wolf)   enemy_has_shot: D3+3" follow-up reactive_normal_move (D3 rolled here)
//   FENRISIAN FEROCITY  (Saga of the Great Wolf)   unit_selected_to_move / unit_declares_charge: MOBILE this phase (ork11e_mobile)
//   CO-ORDINATED STRIKE (Saga of the Beastslayer)  fight_phase_end (opponent's): follow-up strategic_reserves
//
// The "enemy unit that targeted …" is ctx.targeted_unit_ids of the
// enemy_has_shot window, falling back to hit_unit_ids. Dice come from
// env.ctx.seeds (RulesEngine.make_rng()); Godot's in-place clear is a diff
// list; the Game Log line (Common.game_log, UI) is kept only as the logger line.

import { gameLog } from '../../core/game-log.ts';
import type { Change } from '../../core/diff.ts';
import { vec } from '../../compat/f32.ts';
import type { V } from '../../compat/f32.ts';
import { canMoveThrough11e } from '../../geometry/terrain.ts';
import { modelGapToObjectiveRangePx } from '../../missions/objectiveRange.ts';
import { stateTerrainPieces } from '../../missions/util.ts';
import { terrainFeatures } from '../../phases/setup/placement.ts';
import type { HookEnv } from '../hooks.ts';
import type { CodexStratagemGroup } from '../dispatcher.ts';
import { PX_PER_INCH, activePlayer, attachedGroupIds, battleRound, codexRollDice, gbool, gint, gstr, groupLabel, groupTargetEntry, headId, inPlaceDiffs, setFlagDiffs, unit } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  enemyHeads,
  friendlyHeads,
  groupDistanceInches,
  groupEdgeDistanceInches,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupIn,
  groupInRangeOfAnyObjective,
  groupUnion,
  isEngaged,
  isOnBattlefield,
  logInfo,
  nearestEnemyInches,
  objectives,
  pos,
} from '../astartes/common.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});

export const CSV_IMPETUOSITY = 'impetuosity-saga-of-the-beastslayer';
export const CSV_INSTINCTS = 'battle-instincts-saga-of-the-great-wolf';
export const CSV_FEROCITY = 'fenrisian-ferocity-saga-of-the-great-wolf';
export const CSV_STRIKE = 'co-ordinated-strike-saga-of-the-beastslayer';

export const W_ENEMY_HAS_SHOT = 'enemy_has_shot';
export const W_SELECTED_TO_MOVE = 'unit_selected_to_move';
export const W_DECLARES_CHARGE = 'unit_declares_charge';
export const W_FIGHT_END = 'fight_phase_end';

/** The engine's MOBILE grant (13.06 terrain checks). */
export const FLAG_MOBILE = 'ork11e_mobile';
/** Marker: this stratagem wrote the grant. */
export const FLAG_FEROCITY = 'sw11e_fenrisian_ferocity';
/** The unit already had the grant. */
export const FLAG_FEROCITY_HAD = 'sw11e_ferocity_had_mobile';

const KW_AA = 'ADEPTUS ASTARTES';
const BEAST_KWS = ['BLOOD CLAWS', 'THUNDERWOLF CAVALRY', 'WULFEN'];
export const STRIKE_EDGE_INCHES = 9.0;
const MOVE_TYPES = ['normal', 'advance', 'fall_back'];

type Check = { ok: boolean; reason: string };
const no = (reason: string): Check => ({ ok: false, reason });
const OK: Check = { ok: true, reason: '' };

/** SWCodexMovement._log (Common.log_info + Common.game_log): the debug line as before, and the Game Log entry (core gameLog). */
function log(env: HookEnv, player: number, msg: string): void {
  gameLog(env.ctx, player, msg, `SWCodexMovement: ${msg}`);
}

/** SWCodexMovement._name */
export function stratName(csv: string): string {
  switch (csv) {
    case CSV_IMPETUOSITY: return 'IMPETUOSITY';
    case CSV_INSTINCTS: return 'BATTLE INSTINCTS';
    case CSV_FEROCITY: return 'FENRISIAN FEROCITY';
    case CSV_STRIKE: return 'CO-ORDINATED STRIKE';
  }
  return csv;
}

/** SWCodexMovement._targeted_ids */
function targetedIds(ctx: Dict): unknown[] {
  let ids: unknown = ctx?.targeted_unit_ids ?? [];
  if (!Array.isArray(ids) || ids.length === 0) ids = ctx?.hit_unit_ids ?? [];
  return Array.isArray(ids) ? ids : [];
}

function candidates(state: Dict, csv: string, player: number, windowId: string, ctx: Dict): string[] {
  switch (csv) {
    case CSV_IMPETUOSITY:
    case CSV_INSTINCTS: {
      if (windowId !== W_ENEMY_HAS_SHOT) return [];
      const out: string[] = [];
      for (const tid of targetedIds(ctx)) {
        const h = headId(state, gstr(tid));
        if (h !== '' && !out.includes(h)) out.push(h);
      }
      return out;
    }
    case CSV_FEROCITY:
      if (windowId !== W_SELECTED_TO_MOVE && windowId !== W_DECLARES_CHARGE) return [];
      return [headId(state, gstr(ctx?.unit_id ?? ''))];
    case CSV_STRIKE:
      return windowId === W_FIGHT_END ? friendlyHeads(state, player) : [];
  }
  return [];
}

function check(state: Dict, csv: string, player: number, targetUnitId: string, windowId: string, ctx: Dict): Check {
  const sname = stratName(csv);
  const head = headId(state, targetUnitId);
  const u = unit(state, head);
  if (Object.keys(u).length === 0) return no(`${sname} needs a target unit`);
  if (gint(u.owner, 0) !== player) return no(`${sname} must target a unit from your army`);
  if (!isOnBattlefield(u)) return no(`${sname}: that unit is not on the battlefield`);
  switch (csv) {
    case CSV_IMPETUOSITY:
    case CSV_INSTINCTS:
      if (csv === CSV_IMPETUOSITY && !groupHasAnyKeyword(state, head, BEAST_KWS)) return no('IMPETUOSITY can only target a BLOOD CLAWS/THUNDERWOLF CAVALRY/WULFEN unit');
      if (csv === CSV_INSTINCTS && !(groupHasKeyword(state, head, KW_AA) && groupHasAnyKeyword(state, head, ['INFANTRY', 'MOUNTED']))) return no('BATTLE INSTINCTS can only target an ADEPTUS ASTARTES INFANTRY/MOUNTED unit');
      if (activePlayer(state) === player) return no(`${sname}: only in your opponent's Shooting phase`);
      if ((Object.hasOwn(ctx ?? {}, 'targeted_unit_ids') || Object.hasOwn(ctx ?? {}, 'hit_unit_ids')) && !groupIn(state, head, targetedIds(ctx))) return no(`${sname}: that unit was not targeted by the enemy unit that has shot`);
      if (isEngaged(state, head)) return no(`${sname}: the unit must be unengaged`);
      break;
    case CSV_FEROCITY: {
      if (!(groupHasKeyword(state, head, KW_AA) && groupHasAnyKeyword(state, head, ['MOUNTED', 'WALKER']))) return no('FENRISIAN FEROCITY can only target an ADEPTUS ASTARTES MOUNTED/WALKER unit');
      const selected = gstr(ctx?.unit_id ?? '');
      if (selected !== '' && headId(state, selected) !== head) return no('FENRISIAN FEROCITY must target the unit that was selected to move / declared a charge');
      if (windowId === W_SELECTED_TO_MOVE && Object.hasOwn(ctx ?? {}, 'move_type') && !MOVE_TYPES.includes(gstr(ctx.move_type ?? ''))) return no(`FENRISIAN FEROCITY: not for a ${gstr(ctx.move_type ?? '')} move`);
      break;
    }
    case CSV_STRIKE:
      if (!groupHasAnyKeyword(state, head, BEAST_KWS)) return no('CO-ORDINATED STRIKE can only target a BLOOD CLAWS/THUNDERWOLF CAVALRY/WULFEN unit');
      if (isEngaged(state, head)) return no('CO-ORDINATED STRIKE can only target an unengaged unit');
      if (groupEdgeDistanceInches(state, head) > STRIKE_EDGE_INCHES + 0.001) return no('CO-ORDINATED STRIKE: that unit is not within 9" of a battlefield edge');
      break;
  }
  return OK;
}

// ---------------------------------------------------------------------------
// AI helpers (SWCodexMovement.gd:258-328; the same bodies as SMCodexBAction's)
// ---------------------------------------------------------------------------

/** SWCodexMovement._objective_gap_inches: smallest distance a model must cover to be within range of an objective (0 = within; INF = none). */
export function objectiveGapInches(state: Dict, unitId: string): number {
  const features = stateTerrainPieces(state);
  let best = Infinity;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (!gbool(m.alive ?? true) || m.position === null || m.position === undefined) continue;
      for (const obj of objectives(state)) best = Math.min(best, modelGapToObjectiveRangePx(m, obj, features) / PX_PER_INCH);
    }
  }
  return best;
}

/** SWCodexMovement._centroid in float32 px (Vector2.INF → null when no model). */
function centroid(state: Dict, unitId: string): V | null {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const gid of attachedGroupIds(state, unitId)) {
    for (const m of unit(state, gid).models ?? []) {
      if (gbool(m.alive ?? true) && m.position !== null && m.position !== undefined) {
        const p = pos(m);
        const s = vec(sx + Math.fround(p.x), sy + Math.fround(p.y));
        sx = s.x;
        sy = s.y;
        n += 1;
      }
    }
  }
  return n > 0 ? vec(sx / n, sy / n) : null;
}

/** SWCodexMovement._mobile_helps: dense terrain blocks the straight line to the destination and MOBILE lets the unit through. */
export function mobileHelps(state: Dict, unitId: string, destUnitId: string): boolean {
  let dest = destUnitId;
  if (dest === '') {
    let best = Infinity;
    for (const eid of enemyHeads(state, gint(unit(state, unitId).owner, 0))) {
      const d = groupDistanceInches(state, unitId, eid);
      if (d < best) {
        best = d;
        dest = eid;
      }
    }
  }
  if (dest === '') return false;
  const a = centroid(state, unitId);
  const b = centroid(state, headId(state, dest));
  if (a === null || b === null) return false;
  const kws: string[] = (dictOr(unit(state, unitId).meta).keywords ?? []).map((k: unknown) => gstr(k));
  // TerrainManager.terrain_features with every field 13.06 reads (category, height): the
  // mission-geometry conversion (stateTerrainPieces) keeps only id / class / polygon.
  const features = terrainFeatures(state);
  const ain = { x: a.x / PX_PER_INCH, y: a.y / PX_PER_INCH };
  const bin = { x: b.x / PX_PER_INCH, y: b.y / PX_PER_INCH };
  if (canMoveThrough11e(kws, ain, bin, features).allowed) return false;
  return canMoveThrough11e(kws, ain, bin, features, ['MOBILE']).allowed;
}

// ---------------------------------------------------------------------------
// The group (handler API)
// ---------------------------------------------------------------------------

export const swCodexMovement: CodexStratagemGroup = {
  name: 'SWCodexMovement',
  ids: [CSV_IMPETUOSITY, CSV_INSTINCTS, CSV_FEROCITY, CSV_STRIKE],
  implemented: { [CSV_IMPETUOSITY]: true, [CSV_INSTINCTS]: true, [CSV_FEROCITY]: true, [CSV_STRIKE]: true },
  aiKind: { [CSV_IMPETUOSITY]: 'utility', [CSV_INSTINCTS]: 'utility', [CSV_FEROCITY]: 'utility', [CSV_STRIKE]: 'utility' },

  eligibleTargets(env, strat, player, windowId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    const out: Dict[] = [];
    for (const uid of candidates(env.state, csv, player, windowId, ctx)) if (check(env.state, csv, player, uid, windowId, ctx).ok) out.push(groupTargetEntry(env.state, uid));
    return out;
  },

  validate(_env, strat, player, targetUnitId, ctx) {
    const csv = gstr(strat?.csv_id ?? '');
    if (!(this.implemented[csv] ?? false)) return no(`${gstr(strat?.name ?? '?')} is not yet mechanically implemented`);
    if (targetUnitId === '') return no(`${gstr(strat?.name ?? '?')} needs a target unit`);
    return check(_env.state, csv, player, targetUnitId, gstr(ctx?.window_id ?? ''), ctx);
  },

  apply(env, strat, targetUnitId) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const head = headId(state, targetUnitId);
    const group = attachedGroupIds(state, head);
    const player = gint(unit(state, head).owner, 0);
    const label = groupLabel(state, head);
    switch (csv) {
      case CSV_IMPETUOSITY:
        log(env, player, `IMPETUOSITY: ${label} can make a surge move of up to D6"`);
        return { diffs: [], followup: { type: 'surge_move', unit_id: head, source: 'IMPETUOSITY' } };
      case CSV_INSTINCTS: {
        // SWCommon.roll_dice(1, 3): one make_rng(), D3 = ceil(D6 * 3 / 6).
        const d3 = codexRollDice(env.ctx.seeds.make(), 1, 3)[0];
        const inches = d3 + 3;
        log(env, player, `BATTLE INSTINCTS: ${label} rolls D3 = ${d3} — it can make a normal move of up to ${inches}"`);
        return { diffs: [], followup: { type: 'reactive_normal_move', unit_id: head, max_inches: inches, roll: d3, source: 'BATTLE INSTINCTS' } };
      }
      case CSV_FEROCITY: {
        const diffs: Change[] = [];
        for (const gid of group) diffs.push({ op: 'set', path: `units.${gid}.flags.${FLAG_FEROCITY_HAD}`, value: gbool(dictOr(unit(state, gid).flags)[FLAG_MOBILE] ?? false) } as Change);
        diffs.push(...setFlagDiffs(group, FLAG_MOBILE, true));
        diffs.push(...setFlagDiffs(group, FLAG_FEROCITY, true));
        log(env, player, `FENRISIAN FEROCITY: ${label} has MOBILE (moves through dense terrain) this phase`);
        return diffs;
      }
      case CSV_STRIKE:
        log(env, player, `CO-ORDINATED STRIKE: ${label} is placed in strategic reserves`);
        return { diffs: [], followup: { type: 'strategic_reserves', unit_id: head, source: 'CO-ORDINATED STRIKE' } };
    }
    env.ctx.logger.error(`SWCodexMovement: apply() called for unimplemented ${csv}`);
    return [];
  },

  clear(env, strat, unitId) {
    const csv = gstr(strat?.csv_id ?? '');
    // IMPETUOSITY / BATTLE INSTINCTS / CO-ORDINATED STRIKE leave no flag behind.
    if (csv !== CSV_FEROCITY) return [];
    const group = attachedGroupIds(env.state, unitId);
    const diffs = inPlaceDiffs(env.state, (work) => {
      for (const gid of group) {
        const f = dictOr(work.units?.[gid]).flags;
        if (!isDict(f)) continue;
        if (Object.hasOwn(f, FLAG_FEROCITY) && !gbool(f[FLAG_FEROCITY_HAD] ?? false)) delete f[FLAG_MOBILE];
        delete f[FLAG_FEROCITY];
        delete f[FLAG_FEROCITY_HAD];
      }
    });
    logInfo(env, `SWCodexMovement: FENRISIAN FEROCITY (MOBILE) expired on [${group.map((g) => `"${g}"`).join(', ')}]`);
    return diffs;
  },

  variantCpCost() {
    return -1;
  },
  variantLabel() {
    return '';
  },
  allowsBattleShockedTarget() {
    return false;
  },

  aiScore(env, strat, _player, targetUnitId, _windowId, ctx) {
    const state = env.state;
    const csv = gstr(strat?.csv_id ?? '');
    const uid = headId(state, targetUnitId);
    if (uid === '') return 0.0;
    switch (csv) {
      case CSV_IMPETUOSITY: {
        // A melee unit that can end engaged on an average roll.
        const near = nearestEnemyInches(state, groupUnion(state, uid));
        return near <= 6.0 && groupHasMeleeWeapons(env, state, uid) ? 2.5 : 0.0;
      }
      case CSV_INSTINCTS:
        // Only pay when the minimum roll (4") already reaches an objective it is not on.
        return objectiveGapInches(state, uid) > 0.0 && objectiveGapInches(state, uid) <= 4.0 ? 2.2 : 0.0;
      case CSV_FEROCITY: {
        const targets = ctx?.target_unit_ids;
        const dest = Array.isArray(targets) && targets.length > 0 ? gstr(targets[0]) : '';
        return mobileHelps(state, uid, dest) ? 2.2 : 0.0;
      }
      case CSV_STRIKE:
        // Redeploy a unit that is doing nothing: no enemy near, no objective held.
        if (battleRound(state) >= 5) return 0.0;
        if (nearestEnemyInches(state, groupUnion(state, uid)) <= 12.0) return 0.0;
        if (groupInRangeOfAnyObjective(state, uid)) return 0.0;
        return 2.1;
    }
    return 0.0;
  },
};

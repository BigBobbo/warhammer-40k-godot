// SMAbilitiesA.gd part 2 of 2 (:1428-2307): the activated datasheet
// abilities as ability cards in the stratagem-window framework
// (window_offers / can_use / use), phase_start_entries, heal / mortal-wound
// helpers and the AI scores.
//
// Godot's use() applied its diffs, the UnitAbilityManager once-per-battle
// marks and the extra-doctrine rebuild to GameState itself; here use()
// computes them on a working copy and returns every change in `diffs`
// (the caller applies them), with the re-offer check made on that copy.

import { heal } from '../heal.ts';
import { snapshotSharingStatic } from '../../core/shared-snapshot.ts';
import { applyStateChanges } from '../../core/index.ts';
import type { Change } from '../../core/diff.ts';
import { applyMortalWounds, applyMortalWoundsSpilling } from '../../damage/mortal-wounds.ts';
import { godotDefect } from '../../engine/defects.ts';
import { unitHasDeepStrike } from '../../phases/setup/queries.ts';
import { getAllWindowOffers, getWindowOffers } from '../../stratagems/offers.ts';
import type { HookEnv } from '../hooks.ts';
import { diffValues, gbool, gint, gstr, groupLabel, groupTargetEntry, hasKeyword, isAlive, setFlagDiffs, unit, unitDistanceInches, unitName, units } from '../common.ts';
import type { Dict } from '../common.ts';
import {
  DOCTRINES,
  DOCTRINE_LABELS,
  engagedEnemyIds,
  enemyHeads,
  friendlyHeads,
  groupHasAnyKeyword,
  groupHasKeyword,
  groupHasMeleeWeapons,
  groupHasRangedWeapons,
  groupIn,
  groupPoints,
  hasCombatDoctrines,
  isOnBattlefield,
  isSmArmy,
  objectiveLabel,
  objectives,
} from '../astartes/common.ts';
import {
  AUTHOR_RANGE_IN,
  BLESS_RANGE_IN,
  EVADE_RANGE_IN,
  F_AERIAL,
  F_ASSAULT_RAMP,
  F_AUTHOR,
  F_BLADEGUARD,
  F_BLESSED,
  F_BLESS_PHASE,
  F_CATECHISM,
  F_DETECTED,
  F_DRIVEN,
  F_FINEST_HOUR,
  F_HOMER,
  F_HOMER_DONE,
  F_MARK,
  F_MARK_DONE,
  F_MIGHT,
  F_SHROUDED,
  F_SOUL_SIGHT,
  F_THUNDEROUS,
  F_ACUMEN,
  F_UNIT_DOCTRINE,
  F_UNIT_DOCTRINE_EXPIRES,
  FK_PRIORITY,
  OMNI_RANGE_IN,
  PH_CHARGE,
  PH_COMMAND,
  PH_FIGHT,
  PH_MOVEMENT,
  PH_SHOOTING,
  PX_PER_INCH,
  SID_PREFIX,
  ST_IN_RESERVES,
  applyExtraDoctrinesInPlace,
  baseExtentOf,
  dist,
  display,
  embarkedUnits,
  engaged,
  eventLog,
  gflag,
  group,
  groupHolder,
  has,
  hasId,
  headId,
  holders,
  live,
  log,
  phaseKey,
  phaseUseDiff,
  psychicReady,
  psychicRoll,
  rollDice,
  sortedByDistance,
  stableSort,
  terrainPiecesUnitWithin,
  thunderousHelps,
  turnKey,
  turnUseDiff,
  usedInBattle,
  usedThisPhase,
  usedThisTurn,
  visible,
} from './abilities-a-core.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOr = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** GDScript roundi: half away from zero. */
const roundi = (v: number): number => (v < 0 ? -Math.round(-v) : Math.round(v));

/** SMAbilitiesA.gd:1433 WINDOW_ABILITIES. */
export const WINDOW_ABILITIES: { readonly [w: string]: readonly string[] } = {
  command_phase_main: ['strategic_acumen', 'priority_target_identified', 'helix_gauntlet'],
  phase_start: ['teleport_homer', 'forward_assault_warsuit', 'author_of_the_codex', 'thunderous_force', 'soul_sight', 'omni_scramblers', 'might_of_heroes'],
  unit_selected_to_move: ['master_of_the_forge', 'blessings_of_the_omnissiah'],
  unit_ended_normal_move: ['assault_ramp', 'aerial_assault', 'thunderhawk_cluster_bombs', 'master_of_the_forge', 'blessings_of_the_omnissiah'],
  unit_ended_advance_move: ['thunderhawk_cluster_bombs', 'master_of_the_forge', 'blessings_of_the_omnissiah'],
  unit_selected_to_shoot: ['thunderous_force', 'soul_sight', 'catechism_of_fire'],
  unit_has_shot: ['hailstrike', 'driven_from_cover'],
  enemy_ended_move: ['evade_and_survive'],
  enemy_targets_unit_shooting: ['shrouding'],
  enemy_targets_unit_fight: ['shrouding', 'bladeguard'],
  unit_selected_to_fight: ['bladeguard', 'finest_hour', 'might_of_heroes'],
  fight_phase_end: ['parabolic_jetleap'],
  sm11e_drop_pod_landed: ['drop_pod_assault'],
};

/** SMAbilitiesA.gd:1450 EFFECT_TEXT. */
export const EFFECT_TEXT: { readonly [slug: string]: string } = {
  strategic_acumen: 'Select one combat doctrine: it is active for this unit until the start of your next Command phase.',
  priority_target_identified: 'Once per battle: select one visible terrain feature — until the end of the turn, an enemy unit within it has +3" detection range.',
  helix_gauntlet: 'This unit heals D3 wounds.',
  teleport_homer: 'Once per battle: set up this unit\'s Teleport Homer token. Rapid Ingress on this unit can use it (-1 CP; set up within 3" of it, not within 8" of an enemy unit). An enemy unit ending a move within 1" removes it.',
  forward_assault_warsuit: 'Select one enemy unit to be this unit\'s mark: its attacks that target the mark re-roll wound rolls of 1. Re-selected each time the mark is destroyed.',
  author_of_the_codex: 'Select one visible friendly ADEPTUS ASTARTES unit within 12" and one combat doctrine: it is active for that unit in addition to its other doctrines until the start of your next Command phase.',
  thunderous_force: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). This unit\'s ranged attacks have +6" Range this phase.',
  soul_sight: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). Select one visible enemy unit: ranged attacks that target it have [IGNORES COVER] this phase.',
  omni_scramblers: 'Select one visible enemy unit within 18": it is detected (+3" detection range) this phase.',
  might_of_heroes: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). This unit\'s melee attacks have +2 S this phase.',
  master_of_the_forge: 'Select one friendly ADEPTUS ASTARTES VEHICLE model within 3": it heals 3 wounds and its attacks ignore modifiers to BS, hit rolls and wound rolls until the start of your next Movement phase.',
  blessings_of_the_omnissiah: 'Select one friendly ADEPTUS ASTARTES VEHICLE model within 3": it heals D3 wounds and its attacks ignore modifiers to hit rolls and wound rolls until the start of your next Movement phase.',
  assault_ramp: 'Units embarked within this unit can make an assault disembark move.',
  aerial_assault: 'Embarked units whose every model has Deep Strike can make an assault disembark move.',
  thunderhawk_cluster_bombs: 'Select one enemy unit this unit moved over and roll six D6: each 3+ inflicts 1 mortal wound.',
  catechism_of_fire: 'Select one visible enemy unit: this unit\'s ranged attacks that target it have [DEVASTATING WOUNDS].',
  hailstrike: 'Select one enemy unit hit by those attacks: friendly ADEPTUS ASTARTES units\' ranged attacks that target it have [IGNORES COVER] this phase.',
  driven_from_cover: 'Select one enemy unit hit by those attacks: friendly ADEPTUS ASTARTES units\' ranged attacks that target it have [IGNORES COVER] this phase.',
  evade_and_survive: 'Once per phase: that enemy unit ended a move within 8" — this unengaged unit can make a normal move of up to D3+3".',
  shrouding: 'Psychic (level 1): psychic roll (D6; on a 1 this unit is battle-shocked). Attacks that target this unit have -1 to hit until the end of the phase.',
  bladeguard: 'Once per turn: +1 to hit for this unit\'s melee attacks, or -1 to hit for attacks that target this unit, until the end of the phase.',
  finest_hour: 'Once per battle: this model\'s melee attacks have +3 A and [DEVASTATING WOUNDS] this phase.',
  parabolic_jetleap: 'This unit is unengaged: place it in strategic reserves.',
  drop_pod_assault: 'The Drop Pod is set up: every unit embarked within it must disembark (assault disembark move), set up more than 8" away from all enemy units.',
};

export const REOFFER_WINDOWS: readonly string[] = ['phase_start', 'command_phase_main'];
export const REOFFER_IF_ABILITY_LEFT: readonly string[] = ['unit_selected_to_move', 'unit_ended_normal_move', 'unit_ended_advance_move', 'unit_selected_to_shoot', 'unit_has_shot', 'unit_selected_to_fight', 'fight_phase_end'];

export function handlesId(sid: string): boolean {
  return gstr(sid).startsWith(SID_PREFIX);
}

export function slugOf(sid: string): string {
  return gstr(sid).slice(SID_PREFIX.length);
}

export function sidOf(slug: string): string {
  return SID_PREFIX + slug;
}

/**
 * SMAbilitiesA.offers_suppressed (:1498): the ScenarioRunner "sm_abilities_a" policy switch.
 * The engine reads it from ctx.settings.offersSuppressed (as SMAbilitiesC); this constant
 * is its default, kept for the existing export.
 */
export const OFFERS_SUPPRESSED = false;

/** SMAbilitiesA.window_offers (:1503). */
export function windowOffers(env: HookEnv, player: number, windowId: string, ctx: Dict): Dict[] {
  const offers: Dict[] = [];
  if (env.ctx.settings.offersSuppressed || !isSmArmy(env.state, player)) return offers;
  for (const slug of WINDOW_ABILITIES[windowId] ?? []) {
    const targets = targetsFor(env, slug, player, windowId, ctx);
    if (targets.length === 0) continue;
    offers.push({
      stratagem_id: sidOf(slug),
      name: display(slug),
      cp_cost: 0,
      cost_text: 'Ability',
      effect_text: EFFECT_TEXT[slug] ?? '',
      type: 'Datasheet ability',
      is_ability: true,
      targets,
    });
  }
  if (offers.length > 0) log(env, `window ${windowId} P${player} — ability offers [${offers.map((o) => `"${o.name}"`).join(', ')}]`);
  return offers;
}

/** SMAbilitiesA.phase_start_entries (:1526). Godot skips networked games (no network in the engine). */
export function phaseStartEntries(env: HookEnv, phase: number, existing: unknown[] = []): Dict[] {
  const out: Dict[] = [];
  if (env.ctx.settings.offersSuppressed || ![PH_COMMAND, PH_MOVEMENT, PH_SHOOTING, PH_CHARGE, PH_FIGHT].includes(phase)) return out;
  const active = gint(dictOr(env.state.meta).active_player, 1);
  const phaseName = ({ [PH_COMMAND]: 'command', [PH_MOVEMENT]: 'movement', [PH_SHOOTING]: 'shooting', [PH_CHARGE]: 'charge', [PH_FIGHT]: 'fight' } as { [k: number]: string })[phase];
  for (const p of [active, active === 1 ? 2 : 1]) {
    let dup = false;
    for (const e of existing) if (gint(dictOr(e).player, 0) === p && gstr(dictOr(e).window_id ?? '') === 'phase_start') dup = true;
    if (dup) continue;
    if (windowOffers(env, p, 'phase_start', { phase: phaseName, window_id: 'phase_start' }).length > 0) out.push({ player: p, window_id: 'phase_start', ctx: { phase: phaseName } });
  }
  return out;
}

function entry(state: Dict, unitId: string, extra: Dict = {}): Dict {
  return groupTargetEntry(state, unitId, extra);
}

function unitOptions(state: Dict, ids: readonly string[], prompt: string): Dict {
  return { kind: 'unit', prompt, options: ids.map((uid) => ({ id: uid, label: groupLabel(state, uid) })) };
}

/** SMAbilitiesA._all_enemy_heads (:1587): alive enemy heads, on the battlefield or not. */
function allEnemyHeads(state: Dict, player: number): string[] {
  const out: string[] = [];
  for (const uid of Object.keys(units(state))) {
    const eu = unit(state, uid);
    const o = gint(eu.owner, 0);
    if (o === player || o === 0 || !isAlive(eu) || headId(state, uid) !== uid) continue;
    out.push(uid);
  }
  return out;
}

function enemiesInRangeVisible(env: HookEnv, fromId: string, player: number, rangeIn: number, needVisible = true): string[] {
  const state = env.state;
  const out: string[] = [];
  for (const eid of enemyHeads(state, player)) {
    if (rangeIn < 999.0 && dist(state, fromId, eid) > rangeIn + 0.001) continue;
    if (needVisible && !visible(env, fromId, eid)) continue;
    out.push(eid);
  }
  return sortedByDistance(state, fromId, out);
}

function healable(state: Dict, unitId: string): boolean {
  for (const gid of group(state, unitId)) {
    for (const m of arrOr(unit(state, gid).models) as Dict[]) {
      if (!gbool(m.alive ?? true) || gint(m.current_wounds ?? m.wounds ?? 1) < gint(m.wounds ?? 1)) return true;
    }
  }
  return false;
}

function doctrineVariants(): Dict[] {
  return DOCTRINES.map((d) => ({ id: d, label: DOCTRINE_LABELS[d] }));
}

/** SMAbilitiesA._ai_doctrine (:1621). */
export function aiDoctrine(env: HookEnv, unitId: string): string {
  const state = env.state;
  const owner = gint(unit(state, unitId).owner, 0);
  let near = false;
  for (const eid of enemyHeads(state, owner)) if (dist(state, unitId, eid) <= 12.0) near = true;
  if (engaged(state, unitId)) return 'tactical';
  if (near && groupHasMeleeWeapons(env, state, unitId)) return 'assault';
  if (groupHasRangedWeapons(env, state, unitId)) return 'devastator';
  return 'tactical';
}

/** SMAbilitiesA.needs_mark (:1634). */
export function needsMark(state: Dict, holderId: string): boolean {
  const flags = dictOr(unit(state, holderId).flags);
  const mk = gstr(flags[F_MARK] ?? '');
  if (mk !== '') return !isAlive(unit(state, mk));
  return gint(dictOr(state.meta).battle_round, 1) === 1 && !gbool(flags[F_MARK_DONE] ?? false);
}

function threat(state: Dict, unitId: string): number {
  let s = 0.0;
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    s += Number(dictOr(u.meta).points ?? 0);
    if (hasKeyword(u, 'CHARACTER')) s += 50.0;
  }
  return s;
}

function blessingCandidates(state: Dict, player: number, holder: string): string[] {
  const cands: string[] = [];
  for (const vid of Object.keys(units(state))) {
    const v = unit(state, vid);
    if (gint(v.owner, 0) !== player || !hasKeyword(v, 'VEHICLE') || !hasKeyword(v, 'ADEPTUS ASTARTES') || !isOnBattlefield(v)) continue;
    if (gstr(dictOr(v.flags)[F_BLESS_PHASE] ?? '') === phaseKey(state)) continue;
    if (unitDistanceInches(unit(state, holder), v) <= BLESS_RANGE_IN + 0.001) cands.push(vid);
  }
  return cands;
}

/** A polygon as {x, y} px points (live [{x,y}] or a restored PackedVector2Array {data}). */
function polyPoints(v: unknown): Dict[] {
  if (Array.isArray(v)) return v as Dict[];
  if (isDict(v) && Array.isArray(v.data)) return v.data as Dict[];
  return [];
}

/** Godot String.capitalize(): words split on "_" / spaces / camelCase, each capitalised. */
function gdCapitalize(s: string): string {
  const spaced = s.replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return spaced.split(' ').filter((w) => w !== '').map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

/** SMAbilitiesA._terrain_options (:1667): every terrain feature, the ones with enemy units in them first. */
export function terrainOptions(state: Dict, player: number): Dict[] {
  const out: Dict[] = [];
  const counts: { [pid: string]: number } = {};
  for (const eid of enemyHeads(state, player)) for (const pid of terrainPiecesUnitWithin(state, eid)) counts[pid] = (counts[pid] ?? 0) + 1;
  for (const piece of arrOr(dictOr(state.board).terrain_features) as Dict[]) {
    const pid = gstr(piece.id ?? '');
    if (pid === '') continue;
    let cx = 0;
    let cy = 0;
    let n = 0;
    for (const v of polyPoints(piece.polygon)) {
      cx += Number(v.x);
      cy += Number(v.y);
      n += 1;
    }
    if (n > 0) {
      cx /= n;
      cy /= n;
    }
    const kind = gstr(piece.type ?? piece.name ?? 'terrain');
    const lbl = `${gdCapitalize(kind)} ${pid} at ${roundi(cx / PX_PER_INCH)}", ${roundi(cy / PX_PER_INCH)}"${pid in counts ? ` — ${counts[pid]} enemy unit(s) within` : ''}`;
    out.push({ id: pid, label: lbl, enemies: counts[pid] ?? 0 });
  }
  stableSort(out, (a, b) => gint(a.enemies) > gint(b.enemies));
  return out;
}

/** Geometry2D.get_closest_point_to_segment. */
function closestPointToSegment(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } {
  const px = b.x - a.x;
  const py = b.y - a.y;
  const l2 = px * px + py * py;
  if (l2 === 0) return a;
  let t = ((p.x - a.x) * px + (p.y - a.y) * py) / l2;
  t = Math.max(0, Math.min(1, t));
  return { x: a.x + px * t, y: a.y + py * t };
}

/** SMAbilitiesA.moved_over_enemies (:1700): enemy units the straight-line paths passed over. */
export function movedOverEnemies(state: Dict, unitId: string, fromPositions: Dict): string[] {
  const out: string[] = [];
  const u = unit(state, unitId);
  const owner = gint(u.owner, 0);
  const models = arrOr(u.models) as Dict[];
  for (let i = 0; i < models.length; i++) {
    const mm = models[i];
    if (!gbool(mm.alive ?? true) || mm.position === null || mm.position === undefined) continue;
    const key = gstr(mm.id ?? `m${i + 1}`);
    const fp = fromPositions[key] ?? fromPositions[String(i)] ?? null;
    if (fp === null || fp === undefined) continue;
    const a = { x: Number(fp.x), y: Number(fp.y) };
    const b = { x: Number(mm.position.x), y: Number(mm.position.y) };
    const r = baseExtentOf(mm);
    for (const eid of enemyHeads(state, owner)) {
      if (out.includes(eid)) continue;
      for (const gid of group(state, eid)) {
        for (const em of arrOr(unit(state, gid).models) as Dict[]) {
          if (!gbool(em.alive ?? true) || em.position === null || em.position === undefined) continue;
          const ep = { x: Number(em.position.x), y: Number(em.position.y) };
          const er = (Number(em.base_mm ?? 32) / 25.4 / 2.0) * PX_PER_INCH;
          const cp = closestPointToSegment(ep, a, b);
          if (Math.hypot(cp.x - ep.x, cp.y - ep.y) <= r + er && !out.includes(eid)) out.push(eid);
        }
      }
    }
  }
  return out;
}

/** SMAbilitiesA._targets (:1734). */
export function targetsFor(env: HookEnv, slug: string, player: number, windowId: string, ctx: Dict): Dict[] {
  const state = env.state;
  const out: Dict[] = [];
  const phase = gint(dictOr(state.meta).phase, -1);
  const ownTurn = gint(dictOr(state.meta).active_player, 1) === player;
  const round = gint(dictOr(state.meta).battle_round, 1);
  switch (slug) {
    case 'strategic_acumen':
      if (windowId !== 'command_phase_main' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid, require_variant: true, variants: doctrineVariants(), ai_variant: aiDoctrine(env, hid) }));
      }
      break;
    case 'priority_target_identified':
      if (windowId !== 'command_phase_main' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedInBattle(state, hid, slug)) continue;
        const opts = terrainOptions(state, player);
        if (opts.length === 0) continue;
        out.push(entry(state, headId(state, hid), {
          holder: hid,
          secondary: { kind: 'terrain', prompt: 'Priority Target Identified: select one visible terrain feature — enemy units within it have +3" detection range until the end of the turn', options: opts.map((o) => ({ id: o.id, label: o.label })) },
        }));
      }
      break;
    case 'helix_gauntlet':
      if (windowId !== 'command_phase_main' || phase !== PH_COMMAND || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug) || !healable(state, hid)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    case 'teleport_homer':
      if (windowId !== 'phase_start' || round !== 1) return out;
      for (const hid of holders(state, player, slug, false)) {
        const f = dictOr(unit(state, hid).flags);
        if (gbool(f[F_HOMER_DONE] ?? false) || usedInBattle(state, hid, slug)) continue;
        const spots = homerSpots(state, player);
        if (spots.length === 0) continue;
        out.push(entry(state, hid, {
          holder: hid,
          label: unitName(state, hid),
          secondary: { kind: 'spot', prompt: `Teleport Homer: where is ${unitName(state, hid)}'s Teleport Homer token set up?`, options: spots.map((s) => ({ id: s.id, label: s.label })) },
        }));
      }
      break;
    case 'forward_assault_warsuit':
      if (windowId !== 'phase_start') return out;
      for (const hid of holders(state, player, slug, false)) {
        if (!needsMark(state, hid)) continue;
        const cands = allEnemyHeads(state, player);
        if (cands.length === 0) continue;
        stableSort(cands, (a, b) => threat(state, a) > threat(state, b));
        out.push(entry(state, hid, { holder: hid, label: unitName(state, hid), secondary: unitOptions(state, cands, `Forward Assault Warsuit: select one enemy unit to be ${unitName(state, hid)}'s mark`) }));
      }
      break;
    case 'author_of_the_codex':
      if (windowId !== 'phase_start' || phase !== PH_MOVEMENT || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug)) continue;
        let cands: string[] = [];
        for (const fid of friendlyHeads(state, player)) {
          if (!groupHasKeyword(state, fid, 'ADEPTUS ASTARTES') || !hasCombatDoctrines(state, unit(state, fid))) continue;
          if (headId(state, fid) !== headId(state, hid) && (dist(state, hid, fid) > AUTHOR_RANGE_IN + 0.001 || !visible(env, hid, fid))) continue;
          cands.push(fid);
        }
        if (cands.length === 0) continue;
        cands = sortedByDistance(state, hid, cands);
        let aiPick = '';
        for (const c of cands) {
          if (headId(state, c) !== headId(state, hid)) {
            aiPick = c;
            break;
          }
        }
        if (aiPick === '') aiPick = cands[0];
        out.push(entry(state, hid, {
          holder: hid,
          label: unitName(state, hid),
          require_variant: true,
          variants: doctrineVariants(),
          ai_variant: aiDoctrine(env, aiPick),
          secondary: unitOptions(state, cands, 'Author of the Codex: select one visible friendly ADEPTUS ASTARTES unit within 12"'),
        }));
      }
      break;
    case 'thunderous_force':
    case 'soul_sight': {
      if (!ownTurn || phase !== PH_SHOOTING) return out;
      if (windowId === 'unit_selected_to_shoot') {
        const shooter = gstr(ctx.unit_id ?? '');
        if (shooter === '' || groupHolder(state, shooter, slug) === '') return out;
      }
      for (const hid of holders(state, player, slug)) {
        if (windowId === 'unit_selected_to_shoot' && headId(state, hid) !== headId(state, gstr(ctx.unit_id ?? ''))) continue;
        if (!psychicReady(state, hid, slug)) continue;
        if (slug === 'soul_sight') {
          const cands = enemiesInRangeVisible(env, hid, player, 9999.0);
          if (cands.length === 0) continue;
          stableSort(cands, (a, b) => threat(state, a) > threat(state, b));
          out.push(entry(state, headId(state, hid), { holder: hid, label: groupLabel(state, hid), secondary: unitOptions(state, cands, 'Soul Sight: select one visible enemy unit — ranged attacks that target it have [IGNORES COVER] this phase') }));
        } else {
          out.push(entry(state, headId(state, hid), { holder: hid, label: groupLabel(state, hid) }));
        }
      }
      break;
    }
    case 'omni_scramblers':
      if (windowId !== 'phase_start' || phase !== PH_SHOOTING || !ownTurn) return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug)) continue;
        const cands = enemiesInRangeVisible(env, hid, player, OMNI_RANGE_IN);
        if (cands.length === 0) continue;
        out.push(entry(state, headId(state, hid), { holder: hid, secondary: unitOptions(state, cands, 'Omni-scramblers: select one visible enemy unit within 18" — it is detected (+3" detection range)') }));
      }
      break;
    case 'might_of_heroes':
      if (phase !== PH_FIGHT) return out;
      if (windowId === 'unit_selected_to_fight') {
        const fighter = gstr(ctx.unit_id ?? '');
        if (fighter === '' || groupHolder(state, fighter, slug) === '') return out;
      }
      for (const hid of holders(state, player, slug)) {
        if (windowId === 'unit_selected_to_fight' && headId(state, hid) !== headId(state, gstr(ctx.unit_id ?? ''))) continue;
        if (!psychicReady(state, hid, slug)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid, label: groupLabel(state, hid) }));
      }
      break;
    case 'master_of_the_forge':
    case 'blessings_of_the_omnissiah': {
      if (!ownTurn || phase !== PH_MOVEMENT) return out;
      const mover = gstr(ctx.unit_id ?? '');
      const hid = mover !== '' ? groupHolder(state, mover, slug) : '';
      if (hid === '' || gint(unit(state, hid).owner, 0) !== player || usedThisPhase(state, hid, slug)) return out;
      const cands = blessingCandidates(state, player, hid);
      if (cands.length === 0) return out;
      out.push(entry(state, headId(state, mover), { holder: hid, secondary: unitOptions(state, cands, `${display(slug)}: select one friendly ADEPTUS ASTARTES VEHICLE model within 3" of ${unitName(state, hid)}`) }));
      break;
    }
    case 'assault_ramp':
    case 'aerial_assault': {
      if (windowId !== 'unit_ended_normal_move' || !ownTurn || phase !== PH_MOVEMENT) return out;
      const uid = gstr(ctx.unit_id ?? '');
      if (uid === '' || !hasId(state, uid, slug) || gint(unit(state, uid).owner, 0) !== player || usedThisPhase(state, uid, slug)) return out;
      let emb = embarkedUnits(state, uid);
      if (slug === 'aerial_assault') emb = emb.filter((e) => unitHasDeepStrike(env.ctx, state, e));
      if (emb.length === 0) return out;
      out.push(entry(state, uid, { holder: uid }));
      break;
    }
    case 'thunderhawk_cluster_bombs': {
      if (!['unit_ended_normal_move', 'unit_ended_advance_move'].includes(windowId) || !ownTurn || phase !== PH_MOVEMENT) return out;
      const uid2 = gstr(ctx.unit_id ?? '');
      if (uid2 === '' || !hasId(state, uid2, slug) || usedThisPhase(state, uid2, slug)) return out;
      const from = dictOr(ctx.sm11e_from_positions);
      const over = movedOverEnemies(state, uid2, from);
      if (over.length === 0) return out;
      stableSort(over, (a, b) => threat(state, a) > threat(state, b));
      out.push(entry(state, uid2, { holder: uid2, secondary: unitOptions(state, over, 'Thunderhawk Cluster Bombs: select one enemy unit this unit moved over') }));
      break;
    }
    case 'catechism_of_fire': {
      if (windowId !== 'unit_selected_to_shoot' || !ownTurn || phase !== PH_SHOOTING) return out;
      const shooter2 = gstr(ctx.unit_id ?? '');
      const hid2 = shooter2 !== '' ? groupHolder(state, shooter2, slug) : '';
      if (hid2 === '' || usedThisPhase(state, hid2, slug)) return out;
      const cands2 = enemiesInRangeVisible(env, hid2, player, 9999.0);
      if (cands2.length === 0) return out;
      const planned = arrOr(ctx.planned_target_unit_ids);
      stableSort(cands2, (a, b) => Number(planned.includes(headId(state, a))) > Number(planned.includes(headId(state, b))));
      out.push(entry(state, headId(state, shooter2), { holder: hid2, secondary: unitOptions(state, cands2, 'Catechism of Fire: select one visible enemy unit — this unit\'s ranged attacks that target it have [DEVASTATING WOUNDS]') }));
      break;
    }
    case 'hailstrike':
    case 'driven_from_cover': {
      if (windowId !== 'unit_has_shot' || !ownTurn || phase !== PH_SHOOTING) return out;
      const shooter3 = gstr(ctx.unit_id ?? '');
      const hid3 = shooter3 !== '' ? groupHolder(state, shooter3, slug) : '';
      if (hid3 === '' || usedThisPhase(state, hid3, slug)) return out;
      const cands3: string[] = [];
      for (const tid of arrOr(ctx.hit_unit_ids)) {
        const h = headId(state, gstr(tid));
        const hu = unit(state, h);
        if (gint(hu.owner, 0) === player || !isAlive(hu) || cands3.includes(h)) continue;
        cands3.push(h);
      }
      if (cands3.length === 0) return out;
      stableSort(cands3, (a, b) => threat(state, a) > threat(state, b));
      out.push(entry(state, headId(state, shooter3), { holder: hid3, secondary: unitOptions(state, cands3, `${display(slug)}: select one enemy unit hit by those attacks — friendly ADEPTUS ASTARTES ranged attacks that target it have [IGNORES COVER]`) }));
      break;
    }
    case 'evade_and_survive': {
      if (windowId !== 'enemy_ended_move' || ownTurn || phase !== PH_MOVEMENT) return out;
      const mover2 = gstr(ctx.enemy_unit_id ?? '');
      if (mover2 === '') return out;
      for (const hid of holders(state, player, slug)) {
        if (usedThisPhase(state, hid, slug) || engaged(state, hid)) continue;
        if (dist(state, hid, mover2) > EVADE_RANGE_IN + 0.001) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'shrouding': {
      if (ownTurn || !['enemy_targets_unit_shooting', 'enemy_targets_unit_fight'].includes(windowId)) return out;
      const targeted = arrOr(ctx.target_unit_ids);
      for (const hid of holders(state, player, slug)) {
        if (!groupIn(state, hid, targeted) && !targeted.includes(headId(state, hid))) continue;
        if (!psychicReady(state, hid, slug) || live(state, gflag(state, hid, F_SHROUDED))) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
    }
    case 'bladeguard': {
      if (phase !== PH_FIGHT) return out;
      let unitIds: unknown[] = [];
      if (windowId === 'unit_selected_to_fight') unitIds = [gstr(ctx.unit_id ?? '')];
      else if (windowId === 'enemy_targets_unit_fight') unitIds = arrOr(ctx.target_unit_ids);
      for (const tu of unitIds) {
        const hid4 = groupHolder(state, gstr(tu), slug);
        if (hid4 === '' || gint(unit(state, hid4).owner, 0) !== player || usedThisTurn(state, hid4, slug)) continue;
        if (out.some((e) => gstr(e.holder ?? '') === hid4)) continue;
        out.push(entry(state, headId(state, hid4), {
          holder: hid4,
          require_variant: true,
          variants: [{ id: 'attack', label: '+1 to hit (melee)' }, { id: 'defend', label: '-1 to hit against us' }],
          ai_variant: windowId === 'unit_selected_to_fight' ? 'attack' : 'defend',
        }));
      }
      break;
    }
    case 'finest_hour': {
      if (windowId !== 'unit_selected_to_fight' || phase !== PH_FIGHT) return out;
      const fighter2 = gstr(ctx.unit_id ?? '');
      for (const gid of group(state, fighter2)) {
        const g = unit(state, gid);
        if (gint(g.owner, 0) !== player || !has(state, g, slug) || usedInBattle(state, gid, slug)) continue;
        out.push(entry(state, headId(state, fighter2), { holder: gid, label: unitName(state, gid) }));
      }
      break;
    }
    case 'drop_pod_assault': {
      if (windowId !== 'sm11e_drop_pod_landed') return out;
      const pod = gstr(ctx.unit_id ?? '');
      if (pod === '' || !hasId(state, pod, slug) || gint(unit(state, pod).owner, 0) !== player || embarkedUnits(state, pod).length === 0) return out;
      out.push(entry(state, pod, { holder: pod, label: unitName(state, pod) }));
      break;
    }
    case 'parabolic_jetleap':
      if (windowId !== 'fight_phase_end' || ownTurn || phase !== PH_FIGHT) return out;
      for (const hid of holders(state, player, slug)) {
        if (engaged(state, hid) || usedThisPhase(state, hid, slug)) continue;
        out.push(entry(state, headId(state, hid), { holder: hid }));
      }
      break;
  }
  return out;
}

/** SMAbilitiesA.homer_spots (:1072): objective markers and every friendly unit's centre. [{id, label, x, y}] */
export function homerSpots(state: Dict, player: number): Dict[] {
  const out: Dict[] = [];
  for (const obj of objectives(state)) {
    const p = obj.position;
    if (p === null || p === undefined) continue;
    const v = isDict(p) ? { x: Number(p.x), y: Number(p.y) } : { x: 0, y: 0 };
    out.push({ id: `objective_${gstr(obj.id ?? '')}`, label: `On objective ${objectiveLabel(state, gstr(obj.id ?? ''))}`, x: v.x, y: v.y });
  }
  for (const fid of friendlyHeads(state, player)) {
    const c = unitCentrePx(state, fid);
    if (c === null) continue;
    out.push({ id: `unit_${fid}`, label: `Next to ${groupLabel(state, fid)} (${roundi(c.x / PX_PER_INCH)}", ${roundi(c.y / PX_PER_INCH)}")`, x: c.x, y: c.y });
  }
  return out;
}

function unitCentrePx(state: Dict, unitId: string): { x: number; y: number } | null {
  let sx = 0;
  let sy = 0;
  let n = 0;
  for (const gid of group(state, unitId)) {
    for (const mm of arrOr(unit(state, gid).models) as Dict[]) {
      if (gbool(mm.alive ?? true) && mm.position !== null && mm.position !== undefined) {
        sx += Number(mm.position.x);
        sy += Number(mm.position.y);
        n += 1;
      }
    }
  }
  return n > 0 ? { x: sx / n, y: sy / n } : null;
}

/** SMAbilitiesA.can_use (:1963). */
export function canUse(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const slug = slugOf(sid);
  for (const t of targetsFor(env, slug, player, gstr(context.window_id ?? ''), context)) if (gstr(t.unit_id ?? '') === targetUnitId) return { can_use: true, reason: '' };
  return { can_use: false, reason: `${display(slug)} cannot be used on ${unitName(env.state, targetUnitId)} now` };
}

/** UnitAbilityManager.mark_once_per_battle_used(holder, display(slug)) as diffs on `work` (applied to it too). */
function markBattleUseDiffs(work: Dict, holderId: string, slug: string): Change[] {
  const key = `${holderId}:${display(slug)}`;
  const uam = dictOr(work.unit_ability_manager);
  const used = { ...dictOr(uam.once_per_battle_used), [key]: true };
  const ledgers = dictOr(work.unit_ability_ledgers);
  const order = arrOr(ledgers.once_per_battle_order).filter((k) => k !== key);
  order.push(key);
  const diffs: Change[] = [];
  if (isDict(work.unit_ability_manager)) diffs.push({ op: 'set', path: 'unit_ability_manager.once_per_battle_used', value: used } as Change);
  else diffs.push({ op: 'set', path: 'unit_ability_manager', value: { once_per_battle_used: used } } as Change);
  if (isDict(work.unit_ability_ledgers)) diffs.push({ op: 'set', path: 'unit_ability_ledgers.once_per_battle_order', value: order } as Change);
  else diffs.push({ op: 'set', path: 'unit_ability_ledgers', value: { once_per_battle_order: order } } as Change);
  applyStateChanges(work, diffs);
  return diffs;
}

/** SMAbilitiesA.use (:1970). */
export function use(env: HookEnv, player: number, sid: string, targetUnitId: string, context: Dict): Dict {
  const state = env.state;
  const slug = slugOf(sid);
  const windowId = gstr(context.window_id ?? '');
  let ent: Dict = {};
  for (const t of targetsFor(env, slug, player, windowId, context)) if (gstr(t.unit_id ?? '') === targetUnitId) ent = t;
  if (Object.keys(ent).length === 0) return { success: false, error: `${display(slug)} cannot be used on ${unitName(state, targetUnitId)} now`, diffs: [] };
  const secondary = gstr(context.secondary_id ?? '');
  if ('secondary' in ent) {
    let ok = false;
    for (const o of arrOr(dictOr(ent.secondary).options)) if (gstr(dictOr(o).id ?? '') === secondary) ok = true;
    if (!ok) return { success: false, error: `${display(slug)} needs a valid selection`, diffs: [] };
  }
  const variant = gstr(context.variant_id ?? '');
  if (gbool(ent.require_variant ?? false)) {
    let vok = false;
    for (const v of arrOr(ent.variants)) if (gstr(dictOr(v).id ?? '') === variant) vok = true;
    if (!vok) return { success: false, error: `${display(slug)} needs an option (${arrOr(ent.variants).map((v) => gstr(dictOr(v).label ?? '')).join(', ')})`, diffs: [] };
  }
  const holder = gstr(ent.holder ?? targetUnitId);
  const work: Dict = snapshotSharingStatic(state); // history / board shared: never written here
  const workEnv: HookEnv = { ctx: env.ctx, state: work };
  const res = applyAbility(workEnv, slug, player, targetUnitId, holder, secondary, variant, context);
  const diffs: Change[] = [...res.battleUse, ...res.diffs];
  applyStateChanges(work, res.diffs);
  if (res.post === 'extra_doctrines') {
    const before = structuredClone(work.units);
    applyExtraDoctrinesInPlace(work);
    const extra: Change[] = [];
    for (const uid of Object.keys(work.units)) diffValues(before[uid], work.units[uid], `units.${uid}`, extra);
    diffs.push(...extra);
  }
  const logText = gstr(res.log ?? '');
  if (logText !== '') {
    log(env, logText);
    eventLog(env, player, logText);
  }
  const out: Dict = { success: true, diffs, stratagem_name: display(slug), cp_cost: 0 };
  let followup: Dict = dictOr(res.followup);
  if (Object.keys(followup).length === 0 && (REOFFER_WINDOWS.includes(windowId) || REOFFER_IF_ABILITY_LEFT.includes(windowId))) {
    const wctx: Dict = structuredClone(context);
    for (const k of ['secondary_id', 'variant_id', 'variant_label']) delete wctx[k];
    let left: Dict[] = windowOffers(workEnv, player, windowId, wctx);
    if (REOFFER_WINDOWS.includes(windowId) && left.length === 0) left = getAllWindowOffers(env.ctx, work, player, windowId, wctx) as Dict[];
    if (left.length > 0) followup = { type: 'ork11e_reoffer', player, window_id: windowId, ctx: wctx };
  }
  if (Object.keys(followup).length > 0) out.followup = followup;
  return out;
}

/** SMAbilitiesA._mortal_wounds (:2052): the bodyguard first, spilling to the characters; FNP via apply_mortal_wounds. */
// GODOT DEFECT Z5-A1 (copied): only the first component gets an RNG (FNP vs mortal wounds is
// skipped for the attached characters: apply_mortal_wounds skips FNP with a null rng), and the
// spill is `wounds_applied - pool` (post-FNP wounds minus the component's remaining wounds),
// not the wounds actually left over by the allocation.
export function mortalWounds(env: HookEnv, unitId: string, mw: number): { diffs: Change[]; casualties: number } {
  const state = env.state;
  const out = { diffs: [] as Change[], casualties: 0 };
  if (mw <= 0) return out;
  // GODOT DEFECT Z5-A1 fixed (!godotDefect): every component resolves the wounds it takes with its own FNP; the rest spill.
  if (!godotDefect(env.ctx, 'Z5-A1')) return applyMortalWoundsSpilling(env, group(state, headId(state, unitId)), mw, snapshotSharingStatic(state));
  let remaining = mw;
  let first = true;
  for (const gid of group(state, headId(state, unitId))) {
    if (remaining <= 0) break;
    const u = unit(state, gid);
    if (Object.keys(u).length === 0 || !isAlive(u)) continue;
    let pool = 0;
    for (const m of arrOr(u.models) as Dict[]) if (gbool(m.alive ?? true)) pool += gint(m.current_wounds ?? m.wounds ?? 1);
    // gs.create_snapshot(): a deep copy of the live state.
    const res = applyMortalWounds(env, gid, remaining, snapshotSharingStatic(state), first ? env.ctx.seeds.make() : null);
    first = false;
    out.diffs.push(...res.diffs);
    out.casualties += gint(res.casualties);
    const applied = gint(res.wounds_applied);
    remaining = Math.max(0, applied - pool);
  }
  return out;
}

/** SMAbilitiesA.heal_diffs (:2081): a wounded model first; else a destroyed (placed) model returns with 1 wound. */
export function healDiffs(state: Dict, unitId: string, amount: number): { diffs: Change[]; healed: number; revived: number } {
  const diffs: Change[] = [];
  let healed = 0;
  let revived = 0;
  const sim = new Map<string, { alive: boolean; cw: number }>();
  const comps = group(state, unitId);
  for (let n = 0; n < amount; n++) {
    let done = false;
    for (const gid of comps) {
      const models = arrOr(unit(state, gid).models) as Dict[];
      for (let idx = 0; idx < models.length; idx++) {
        const key = `${gid}:${idx}`;
        const m = models[idx];
        const st = sim.get(key) ?? { alive: gbool(m.alive ?? true), cw: gint(m.current_wounds ?? m.wounds ?? 1) };
        if (st.alive && st.cw < gint(m.wounds ?? 1)) {
          st.cw += 1;
          sim.set(key, st);
          healed += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (done) continue;
    for (const gid of comps) {
      const models2 = arrOr(unit(state, gid).models) as Dict[];
      for (let idx = 0; idx < models2.length; idx++) {
        const key2 = `${gid}:${idx}`;
        const m2 = models2[idx];
        const st2 = sim.get(key2) ?? { alive: gbool(m2.alive ?? true), cw: gint(m2.current_wounds ?? m2.wounds ?? 1) };
        if (!st2.alive && m2.position !== null && m2.position !== undefined) {
          st2.alive = true;
          st2.cw = 1;
          sim.set(key2, st2);
          revived += 1;
          done = true;
          break;
        }
      }
      if (done) break;
    }
    if (!done) break;
  }
  for (const [key, st3] of sim) {
    const cut = key.lastIndexOf(':');
    const uid = key.slice(0, cut);
    const idx = key.slice(cut + 1);
    diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.current_wounds`, value: st3.cw } as Change);
    diffs.push({ op: 'set', path: `units.${uid}.models.${idx}.alive`, value: st3.alive } as Change);
  }
  return { diffs, healed, revived };
}

function unitDoctrineDiffs(state: Dict, unitId: string, doctrine: string, player: number): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(state, unitId)) {
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_UNIT_DOCTRINE}`, value: doctrine } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_UNIT_DOCTRINE_EXPIRES}`, value: player } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.${F_ACUMEN}`, value: { player } } as Change);
  }
  return diffs;
}

interface ApplyRes {
  diffs: Change[];
  /** UnitAbilityManager.mark_once_per_battle_used writes (Godot: in place, inside _apply). */
  battleUse: Change[];
  log?: string;
  post?: string;
  followup?: Dict;
}

/** SMAbilitiesA._apply (:2134). `env.state` is the working copy (the once-per-battle mark is applied to it). */
function applyAbility(env: HookEnv, slug: string, player: number, uid: string, holder: string, secondary: string, variant: string, _ctx: Dict): ApplyRes {
  const state = env.state;
  const name = groupLabel(state, uid);
  const pk = phaseKey(state);
  const battleUse: Change[] = [];
  switch (slug) {
    case 'strategic_acumen': {
      const diffs = unitDoctrineDiffs(state, uid, variant, player);
      diffs.push(phaseUseDiff(state, holder, slug));
      return { diffs, battleUse, log: `Strategic Acumen (${unitName(state, holder)}): ${DOCTRINE_LABELS[variant] ?? variant} is active for ${name} until the start of your next Command phase` };
    }
    case 'priority_target_identified': {
      battleUse.push(...markBattleUseDiffs(state, holder, slug));
      const val = { feature_id: secondary, turn_key: turnKey(state), player };
      return { diffs: [{ op: 'set', path: `factions.${player}.${FK_PRIORITY}`, value: val } as Change], battleUse, log: `Priority Target Identified (once per battle): terrain feature ${secondary} is identified until the end of the turn — enemy units within it have +3" detection range` };
    }
    case 'helix_gauntlet': {
      const d3 = rollDice(env, 1, 3)[0];
      const h = heal(env, state, uid, d3, () => healDiffs(state, uid, d3));
      const diffs2 = h.diffs;
      diffs2.push(phaseUseDiff(state, holder, slug));
      return { diffs: diffs2, battleUse, log: `Helix Gauntlet: ${name} heals D3 = ${d3} wound(s) (${h.healed} restored, ${h.revived} model(s) returned)` };
    }
    case 'teleport_homer': {
      let spot: Dict = {};
      for (const s of homerSpots(state, player)) if (gstr(s.id) === secondary) spot = s;
      battleUse.push(...markBattleUseDiffs(state, holder, slug));
      const diffs3 = setFlagDiffs([holder], F_HOMER, { x: Number(spot.x ?? 0.0), y: Number(spot.y ?? 0.0), player, label: gstr(spot.label ?? '') });
      diffs3.push(...setFlagDiffs([holder], F_HOMER_DONE, true));
      return { diffs: diffs3, battleUse, log: `Teleport Homer: ${unitName(state, holder)}'s token is set up — ${gstr(spot.label ?? secondary)} (${roundi(Number(spot.x ?? 0.0) / PX_PER_INCH)}", ${roundi(Number(spot.y ?? 0.0) / PX_PER_INCH)}")` };
    }
    case 'forward_assault_warsuit': {
      const diffs4 = setFlagDiffs([holder], F_MARK, secondary);
      diffs4.push(...setFlagDiffs([holder], F_MARK_DONE, true));
      return { diffs: diffs4, battleUse, log: `Forward Assault Warsuit: ${groupLabel(state, secondary)} is ${unitName(state, holder)}'s mark — its attacks against it re-roll wound rolls of 1` };
    }
    case 'author_of_the_codex': {
      const diffs5: Change[] = [];
      for (const gid of group(state, secondary)) diffs5.push({ op: 'set', path: `units.${gid}.flags.${F_AUTHOR}`, value: { doctrine: variant, player } } as Change);
      diffs5.push(phaseUseDiff(state, holder, slug));
      return { diffs: diffs5, battleUse, post: 'extra_doctrines', log: `Author of the Codex: ${DOCTRINE_LABELS[variant] ?? variant} is active for ${groupLabel(state, secondary)} in addition to its other doctrines until the start of your next Command phase` };
    }
    case 'thunderous_force': {
      const pr = psychicRoll(env, state, holder, slug);
      const diffs6 = pr.diffs;
      diffs6.push(...setFlagDiffs(group(state, holder), F_THUNDEROUS, pk));
      return { diffs: diffs6, battleUse, log: `Thunderous Force (${unitName(state, holder)}): ${pr.note} — ${name}'s ranged attacks have +6" Range this phase` };
    }
    case 'soul_sight': {
      const pr2 = psychicRoll(env, state, holder, slug);
      const diffs7 = pr2.diffs;
      diffs7.push(...setFlagDiffs(group(state, secondary), F_SOUL_SIGHT, pk));
      return { diffs: diffs7, battleUse, log: `Soul Sight (${unitName(state, holder)}): ${pr2.note} — ranged attacks that target ${groupLabel(state, secondary)} have [IGNORES COVER] this phase` };
    }
    case 'omni_scramblers': {
      const diffs8 = setFlagDiffs(group(state, secondary), F_DETECTED, { player, phase_key: pk });
      diffs8.push(phaseUseDiff(state, holder, slug));
      return { diffs: diffs8, battleUse, log: `Omni-scramblers: ${groupLabel(state, secondary)} is detected (+3" detection range) until the end of the phase` };
    }
    case 'might_of_heroes': {
      const pr3 = psychicRoll(env, state, holder, slug);
      const diffs9 = pr3.diffs;
      diffs9.push(...setFlagDiffs(group(state, holder), F_MIGHT, pk));
      return { diffs: diffs9, battleUse, log: `Might of Heroes (${unitName(state, holder)}): ${pr3.note} — ${name}'s melee attacks have +2 S this phase` };
    }
    case 'master_of_the_forge':
    case 'blessings_of_the_omnissiah': {
      const amount = slug === 'master_of_the_forge' ? 3 : rollDice(env, 1, 3)[0];
      const h2 = heal(env, state, secondary, amount, () => healDiffs(state, secondary, amount));
      const diffs10 = h2.diffs;
      diffs10.push(phaseUseDiff(state, holder, slug));
      diffs10.push(...setFlagDiffs([secondary], F_BLESS_PHASE, pk));
      diffs10.push(...setFlagDiffs([secondary], F_BLESSED, { player, phase_key: pk, bs: slug === 'master_of_the_forge', source: display(slug) }));
      return {
        diffs: diffs10,
        battleUse,
        log: `${display(slug)} (${unitName(state, holder)}): ${unitName(state, secondary)} heals ${slug === 'master_of_the_forge' ? '' : 'D3 = '}${amount} (${h2.healed} wound(s) restored); its attacks ignore modifiers to ${slug === 'master_of_the_forge' ? 'BS, ' : ''}hit and wound rolls until the start of your next Movement phase`,
      };
    }
    case 'assault_ramp':
    case 'aerial_assault': {
      const flag = slug === 'assault_ramp' ? F_ASSAULT_RAMP : F_AERIAL;
      const diffs11 = setFlagDiffs([uid], flag, pk);
      diffs11.push(phaseUseDiff(state, uid, slug));
      return { diffs: diffs11, battleUse, followup: { type: 'assault_disembark', transport_id: uid, source: display(slug) }, log: `${display(slug)}: units embarked within ${unitName(state, uid)} can make an assault disembark move` };
    }
    case 'thunderhawk_cluster_bombs': {
      const rolls = rollDice(env, 6);
      let mw = 0;
      for (const r of rolls) if (r >= 3) mw += 1;
      const diffs12: Change[] = [phaseUseDiff(state, holder, slug)];
      const res = mortalWounds(env, secondary, mw);
      diffs12.push(...res.diffs);
      return { diffs: diffs12, battleUse, log: `Thunderhawk Cluster Bombs: six D6 [${rolls.join(', ')}] against ${groupLabel(state, secondary)} — ${mw} mortal wound(s) (${res.casualties} model(s) destroyed)` };
    }
    case 'catechism_of_fire': {
      const diffs13 = setFlagDiffs(group(state, holder), F_CATECHISM, { target: secondary, phase_key: pk });
      diffs13.push(phaseUseDiff(state, holder, slug));
      return { diffs: diffs13, battleUse, log: `Catechism of Fire: ${name}'s ranged attacks that target ${groupLabel(state, secondary)} have [DEVASTATING WOUNDS]` };
    }
    case 'hailstrike':
    case 'driven_from_cover': {
      const diffs14 = setFlagDiffs(group(state, secondary), F_DRIVEN, { player, phase_key: pk, source: display(slug) });
      diffs14.push(phaseUseDiff(state, holder, slug));
      return { diffs: diffs14, battleUse, log: `${display(slug)}: friendly ADEPTUS ASTARTES ranged attacks that target ${groupLabel(state, secondary)} have [IGNORES COVER] this phase` };
    }
    case 'evade_and_survive': {
      const r1 = rollDice(env, 1, 3)[0];
      const d = r1 + 3;
      return {
        diffs: [phaseUseDiff(state, holder, slug)],
        battleUse,
        followup: { type: 'reactive_normal_move', unit_id: headId(state, uid), max_inches: d, source: 'Evade and Survive' },
        log: `Evade and Survive: ${name} rolls D3+3 = ${r1}+3 = ${d} — normal move of up to ${d}"`,
      };
    }
    case 'shrouding': {
      const pr4 = psychicRoll(env, state, holder, slug);
      const diffs15 = pr4.diffs;
      diffs15.push(...setFlagDiffs(group(state, holder), F_SHROUDED, pk));
      return { diffs: diffs15, battleUse, log: `Shrouding (${unitName(state, holder)}): ${pr4.note} — attacks that target ${name} have -1 to hit until the end of the phase` };
    }
    case 'bladeguard': {
      const diffs16 = setFlagDiffs(group(state, holder), F_BLADEGUARD, { mode: variant, phase_key: pk });
      diffs16.push(turnUseDiff(state, holder, slug));
      return { diffs: diffs16, battleUse, log: `Bladeguard (once per turn): ${variant === 'attack' ? `${name}'s melee attacks have +1 to hit this phase` : `attacks that target ${name} have -1 to hit this phase`}` };
    }
    case 'finest_hour':
      battleUse.push(...markBattleUseDiffs(state, holder, slug));
      return { diffs: setFlagDiffs([holder], F_FINEST_HOUR, pk), battleUse, log: `Finest Hour (once per battle): ${unitName(state, holder)}'s melee attacks have +3 A and [DEVASTATING WOUNDS] this phase` };
    case 'drop_pod_assault':
      return {
        diffs: setFlagDiffs([uid], F_ASSAULT_RAMP, pk),
        battleUse,
        followup: { type: 'assault_disembark', transport_id: uid, source: 'Drop Pod Assault' },
        log: `Drop Pod Assault: the units embarked within ${unitName(state, uid)} disembark (assault disembark move, more than 8" from enemy units)`,
      };
    case 'parabolic_jetleap': {
      const diffs17: Change[] = [phaseUseDiff(state, holder, slug)];
      diffs17.push(...strategicReservesDiffs(state, uid));
      return { diffs: diffs17, battleUse, log: `Parabolic Jetleap: ${name} is placed in strategic reserves` };
    }
  }
  return { diffs: [], battleUse };
}

/** SMAbilitiesA.strategic_reserves_diffs (:2248): 20.02 every component into strategic reserves. */
export function strategicReservesDiffs(state: Dict, unitId: string): Change[] {
  const diffs: Change[] = [];
  for (const gid of group(state, unitId)) {
    const u = unit(state, gid);
    if (Object.keys(u).length === 0) continue;
    diffs.push({ op: 'set', path: `units.${gid}.status`, value: ST_IN_RESERVES } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.reserve_type`, value: 'strategic_reserves' } as Change);
    diffs.push({ op: 'set', path: `units.${gid}.flags.repositioned_to_reserves`, value: true } as Change);
    const models = arrOr(u.models);
    for (let i = 0; i < models.length; i++) diffs.push({ op: 'set', path: `units.${gid}.models.${i}.position`, value: null } as Change);
  }
  return diffs;
}

/** SMAbilitiesA.ai_score (:2271): synchronous scores (AIDecisionMaker threshold 1.0 for abilities). */
export function aiScore(env: HookEnv, player: number, sid: string, targetUnitId: string, _windowId: string, _ctx: Dict): number {
  const state = env.state;
  const slug = slugOf(sid);
  switch (slug) {
    case 'drop_pod_assault':
    case 'helix_gauntlet':
    case 'hailstrike':
    case 'driven_from_cover':
    case 'catechism_of_fire':
    case 'thunderhawk_cluster_bombs':
    case 'forward_assault_warsuit':
      return 3.0;
    case 'master_of_the_forge':
    case 'blessings_of_the_omnissiah':
    case 'bladeguard':
    case 'might_of_heroes':
      if (slug === 'might_of_heroes' && !engaged(state, targetUnitId)) return 0.0;
      return 2.0;
    case 'strategic_acumen':
    case 'author_of_the_codex':
    case 'omni_scramblers':
    case 'soul_sight':
    case 'shrouding':
      return 1.5;
    case 'thunderous_force':
      return thunderousHelps(env, targetUnitId, player) ? 1.5 : 0.0;
    case 'priority_target_identified': {
      const opts = terrainOptions(state, player);
      return opts.length > 0 && gint(opts[0].enemies) > 0 ? 1.5 : 0.0;
    }
    case 'finest_hour':
      for (const eid of engagedEnemyIds(state, targetUnitId)) if (groupHasAnyKeyword(state, eid, ['CHARACTER', 'MONSTER', 'VEHICLE']) || groupPoints(state, eid) >= 150) return 2.0;
      return 0.0;
    case 'assault_ramp':
    case 'aerial_assault':
      for (const eid of enemyHeads(state, player)) if (dist(state, targetUnitId, eid) <= 12.0) return 2.0;
      return 0.0;
    case 'teleport_homer':
    case 'evade_and_survive':
    case 'parabolic_jetleap':
      return 0.0;
  }
  return 0.0;
}

/** SMAbilitiesA.fire_overwatch_reoffer (:925): re-queue movement_phase_end when Sentinel Protocols leaves a FIRE OVERWATCH use. */
export function fireOverwatchReoffer(env: HookEnv, player: number, ctx: Dict): Dict {
  if (player <= 0 || holders(env.state, player, 'sentinel_protocols').length === 0) return {};
  for (const o of getWindowOffers(env.ctx, env.state, player, 'movement_phase_end', ctx) as Dict[]) {
    if (gstr(o.stratagem_id ?? '').startsWith('fire_overwatch') && arrOr(o.targets).length > 0) {
      log(env, `Sentinel Protocols — FIRE OVERWATCH can still be used this phase: movement_phase_end offered again to P${player}`);
      return { player, window_id: 'movement_phase_end', ctx };
    }
  }
  return {};
}


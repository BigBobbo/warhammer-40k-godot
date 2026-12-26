// The save_data builders of the interactive paths (checklist 2.6; session Q
// deferred them here): RulesEngine.prepare_save_resolution (ranged,
// RulesEngine.gd:15684) and prepare_melee_save_resolution (RulesEngine.gd:15912),
// with their AP modifier chains (each keeps Godot's own order — the ranged
// interactive chain applies Glowin' Dakka after Try Dat Button!, the melee one
// worsens AP FIRST), _get_save_allocation_requirements (:16092) and the 10e
// cover helpers prepare_save_resolution still calls (_check_model_has_cover ->
// check_benefit_of_cover, :6983/:7080: a display flag at 11e, saves ignore it).
// The save_data dict feeds src/damage (ALLOCATE_SAVES / resolve_allocation_batch_11e).

import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str } from '../compat/format.ts';
import { add, divS, vec } from '../compat/f32.ts';
import { isPointInPolygonPx, segmentIntersectsSegmentPx } from '../geometry/godot2d.ts';
import type { V } from '../compat/f32.ts';
import { calculateSaveNeeded } from '../rules/thresholds.ts';
import { getModelEffectiveInvuln, getModelEffectiveSave } from '../rules/model-stats.ts';
import { hasIgnoresCover } from '../weapons/keywords.ts';
import * as EP from '../effects/query.ts';
import { getUnitHalfDamage } from '../damage/fnp.ts';
import type { AttackEnv } from './env.ts';
import { improveAp, worsenAp, log } from './env.ts';
import * as F from './faction.ts';
import { terrainDeps } from './terrain-deps.ts';
import { godotDefect } from '../engine/defects.ts';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;
const flagsOf = (u: Dict): Dict => (isDict(get(u, 'flags', {})) ? get(u, 'flags', {}) : {});

/** _get_model_position: a {x,y} / Vector2 position as float32, Vector2.ZERO when absent. */
function modelPos(model: Dict): V {
  const p = get(model, 'position', null);
  if (p === null || p === undefined || typeof p !== 'object') return vec(0, 0);
  return vec(Number(get(p, 'x', 0)), Number(get(p, 'y', 0)));
}

const isZeroV = (v: V): boolean => v.x === 0 && v.y === 0;

function polyOf(poly: unknown): V[] | null {
  if (!Array.isArray(poly)) return null;
  const out: V[] = [];
  for (const vtx of poly) if (isDict(vtx)) out.push(vec(Number(get(vtx, 'x', 0)), Number(get(vtx, 'y', 0))));
  return out;
}

/** _segment_intersects_polygon (RulesEngine.gd:6918) */
function segmentIntersectsPolygon(a: V, b: V, poly: unknown): boolean {
  const p = polyOf(poly);
  if (p === null || p.length === 0) return false;
  for (let i = 0; i < p.length; i++) if (segmentIntersectsSegmentPx(a, b, p[i], p[(i + 1) % p.length]) !== null) return true;
  if (isPointInPolygonPx(a, p)) return true;
  if (isPointInPolygonPx(b, p)) return true;
  return false;
}

function pointInPolygon(pt: V, poly: unknown): boolean {
  const p = polyOf(poly);
  if (p === null) return false;
  return isPointInPolygonPx(pt, p);
}

const COVER_WITHIN_AND_BEHIND = ['ruins', 'obstacle', 'barricade'];
const COVER_WITHIN_ONLY = ['woods', 'crater', 'area_terrain', 'forest'];

/**
 * check_benefit_of_cover (RulesEngine.gd:6983): reads board.terrain_features (the passed board, not TerrainManager).
 * GODOT DEFECT X5 (suspected, copied): game states keep terrain under board.board, so this is false in a game.
 */
export function checkBenefitOfCover(targetPos: V, shooterPos: V, board: Dict): boolean {
  for (const piece of (get(board, 'terrain_features', []) ?? []) as Dict[]) {
    const type = str(get(piece, 'type', ''));
    const poly = get(piece, 'polygon', []);
    if (!Array.isArray(poly) || poly.length === 0) continue;
    if (COVER_WITHIN_AND_BEHIND.includes(type)) {
      if (pointInPolygon(targetPos, poly)) return true;
      if (segmentIntersectsPolygon(shooterPos, targetPos, poly) && !pointInPolygon(shooterPos, poly)) return true;
    } else if (COVER_WITHIN_ONLY.includes(type)) {
      if (pointInPolygon(targetPos, poly)) return true;
    }
  }
  return false;
}

/** _check_model_has_cover (RulesEngine.gd:7080): from the average position of the alive, positioned shooters. */
export function checkModelHasCover(model: Dict, shootingUnitId: string, board: Dict): boolean {
  const mp = modelPos(model);
  if (isZeroV(mp)) return false;
  const shooter = get(get(board, 'units', {}), shootingUnitId, {}) as Dict;
  if (isEmpty(shooter)) return false;
  const positions: V[] = [];
  for (const s of (get(shooter, 'models', []) ?? []) as Dict[]) {
    if (!truthy(get(s, 'alive', true))) continue;
    const p = modelPos(s);
    if (!isZeroV(p)) positions.push(p);
  }
  if (positions.length === 0) return false;
  let avg = vec(0, 0);
  for (const p of positions) avg = add(avg, p);
  avg = divS(avg, positions.length);
  return checkBenefitOfCover(mp, avg, board);
}

export interface AllocationInfo {
  models: Dict[];
  priority_model_ids: string[];
  character_model_ids: string[];
  bodyguard_alive: boolean;
}

/** _get_save_allocation_requirements (RulesEngine.gd:16092) */
export function getSaveAllocationRequirements(targetUnit: Dict, _shooterUnitId: string, board: Dict): AllocationInfo {
  const out: AllocationInfo = { models: [], priority_model_ids: [], character_model_ids: [], bodyguard_alive: false };
  const models = (get(targetUnit, 'models', []) ?? []) as Dict[];
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (!truthy(get(m, 'alive', true))) continue;
    const mid = get(m, 'id', `m${i}`);
    const cur = get(m, 'current_wounds', get(m, 'wounds', 1));
    const max = get(m, 'wounds', 1);
    const wounded = cur < max;
    out.models.push({ model_id: mid, model_index: i, model: m, is_wounded: wounded, is_character: false });
    out.bodyguard_alive = true;
    if (wounded) out.priority_model_ids.push(mid);
  }
  const units = get(board, 'units', {}) as Dict;
  for (const cidRaw of (get(get(targetUnit, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]) {
    const cid = cidRaw as string;
    const cu = get(units, cid, {}) as Dict;
    if (isEmpty(cu)) continue;
    const cms = (get(cu, 'models', []) ?? []) as Dict[];
    for (let j = 0; j < cms.length; j++) {
      const cm = cms[j];
      if (!truthy(get(cm, 'alive', true))) continue;
      const composite = `${str(cid)}:${str(get(cm, 'id', `m${j}`))}`;
      const cur = get(cm, 'current_wounds', get(cm, 'wounds', 1));
      const max = get(cm, 'wounds', 1);
      const wounded = cur < max;
      out.models.push({ model_id: composite, model_index: j, model: cm, is_wounded: wounded, is_character: true, source_unit_id: cid });
      out.character_model_ids.push(composite);
      if (wounded) out.priority_model_ids.push(composite);
    }
  }
  return out;
}

function profileIsPsychic(profile: Dict): boolean {
  if (str(get(profile, 'special_rules', '')).toLowerCase().includes('psychic')) return true;
  for (const kw of (get(profile, 'keywords', []) ?? []) as unknown[]) if (str(kw).toUpperCase() === 'PSYCHIC') return true;
  return false;
}

/** RulesEngine.prepare_save_resolution: everything the defender's interactive allocation needs (ranged). */
export function prepareSaveResolution(env: AttackEnv, woundsCaused: number, targetUnitId: string, shooterUnitId: string, profile: Dict, board: Dict, devData: Dict = {}, meltaData: Dict = {}, precisionData: Dict = {}): Dict {
  const units = get(board, 'units', {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(target)) return { success: false, error: 'Target unit not found' };
  let ap = gdIntOf(get(profile, 'ap', 0));
  const shooter = get(units, shooterUnitId, {}) as Dict;
  const ork6 = F.ork11eAbMods(env, shooter, target, profile, false, board);
  if (gdIntOf(get(ork6, 'ap', 0)) > 0) ap = improveAp(ap, gdIntOf(get(ork6, 'ap', 0)));
  const imp = EP.getEffectImproveApScoped(shooter, 'ranged');
  if (imp > 0) ap = improveAp(ap, imp);
  const ss = F.getSpeshulShellsApBonus(shooter, target);
  if (ss > 0) ap = improveAp(ap, ss);
  const prey = F.getPreyApBonus(env, shooter, target);
  if (prey > 0) ap = improveAp(ap, prey);
  if (truthy(get(flagsOf(shooter), 'effect_try_dat_ap2', false))) ap = improveAp(ap, 2);
  const glow = F.ork11eGlowinDakkaApBonus(shooter, target, board);
  if (glow > 0) ap = improveAp(ap, glow);
  ap = gdIntOf(env.ctx.codex.fold('modify_ap', env, ap, shooter, target));
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0 && ap !== 0) ap = worsenAp(ap, worsen);
  const damage = get(profile, 'damage', 1);
  const baseSave = get(get(get(target, 'meta', {}), 'stats', {}), 'save', 7);
  let damageRaw = str(get(profile, 'damage_raw', str(damage)));
  damageRaw = F.cus11eDamageRawPlus(damageRaw, gdIntOf(env.ctx.codex.sum('ranged_damage_bonus', env, shooter, profile)));

  let ignoresCover = hasIgnoresCover(str(get(profile, 'name', '')), board, env.tables);
  if (!ignoresCover) {
    for (const kw of (get(profile, 'keywords', []) ?? []) as unknown[]) {
      if (str(kw).toLowerCase().includes('ignores cover')) {
        ignoresCover = true;
        break;
      }
    }
    if (!ignoresCover && str(get(profile, 'special_rules', '')).toLowerCase().includes('ignores cover')) ignoresCover = true;
  }
  let isIndirect = false;
  if (!ignoresCover) {
    for (const kw of (get(profile, 'keywords', []) ?? []) as unknown[]) {
      if (str(kw).toUpperCase() === 'INDIRECT FIRE') {
        isIndirect = true;
        break;
      }
    }
    if (!isIndirect && str(get(profile, 'special_rules', '')).toLowerCase().includes('indirect fire')) isIndirect = true;
  }
  const alloc = getSaveAllocationRequirements(target, shooterUnitId, board);
  const effectCover = EP.hasEffectCover(target);
  let effectInvuln = EP.getEffectInvuln(target, env);
  let effectInvulnSource = EP.getEffectInvulnSource(target);
  const oInv = F.ork11eDetInvuln(env, get(units, shooterUnitId, {}) as Dict, target, effectInvuln);
  if (oInv !== effectInvuln) {
    effectInvuln = oInv;
    effectInvulnSource = "Unpredictable Genius — Dat's Weird";
  }
  const cInv = F.cus11eInvuln(env, target, false, effectInvuln, board);
  if (cInv !== effectInvuln) {
    effectInvuln = cInv;
    effectInvulnSource = 'Codex: Adeptus Custodes';
  }
  // GODOT DEFECT X5 (copied): has_cover is the 10e per-model check on board.terrain_features (absent in a game
  // state, so false in a game). Fixed (switch off): the 11e verdict (13.08: the target unit has the benefit of
  // cover against the shooter's first living model, TerrainManager.unit_has_cover_11e) or a cover effect.
  const fixedX5 = !godotDefect(env.ctx, 'X5');
  let unitCover11e = false;
  if (fixedX5 && !ignoresCover) {
    const firing = ((get(shooter, 'models', []) ?? []) as Dict[]).find((m) => truthy(get(m, 'alive', true))) ?? {};
    unitCover11e = effectCover || terrainDeps(env, board).unitHasCover11e(target, firing);
  }
  const profiles: Dict[] = [];
  for (const mi of alloc.models) {
    const model = mi.model as Dict;
    let hasCover = false;
    if (fixedX5) hasCover = unitCover11e;
    else if (!ignoresCover) hasCover = checkModelHasCover(model, shooterUnitId, board) || effectCover;
    const mSave = getModelEffectiveSave(model, target, baseSave);
    let mInv = getModelEffectiveInvuln(model, target, get(model, 'invuln', 0));
    let invSrc = mInv > 0 ? 'Native' : '';
    if (mInv !== get(model, 'invuln', 0) && mInv > 0) invSrc = 'Wargear';
    if (effectInvuln > 0 && (mInv === 0 || effectInvuln < mInv)) {
      mInv = effectInvuln;
      invSrc = effectInvulnSource !== '' ? effectInvulnSource : 'Ability';
    }
    const sr = calculateSaveNeeded(mSave, ap, hasCover, mInv, target);
    profiles.push({
      model_id: mi.model_id,
      model_index: mi.model_index,
      is_wounded: mi.is_wounded,
      is_character: get(mi, 'is_character', false),
      current_wounds: get(model, 'current_wounds', get(model, 'wounds', 1)),
      max_wounds: get(model, 'wounds', 1),
      has_cover: hasCover,
      save_needed: sr.use_invuln ? sr.inv : sr.armour,
      using_invuln: sr.use_invuln,
      invuln_value: sr.inv,
      invuln_source: invSrc,
      armour_value: sr.armour,
      model_type: get(model, 'model_type', ''),
    });
  }
  const hasDev = truthy(get(devData, 'has_devastating_wounds', false));
  const crit = get(devData, 'critical_wounds', 0);
  const regular = get(devData, 'regular_wounds', woundsCaused);
  const wtSave = hasDev ? regular : woundsCaused;
  const devCount = hasDev ? crit : 0;
  const tm = get(target, 'meta', {});
  return {
    success: true,
    wounds_to_save: wtSave,
    total_wounds: woundsCaused,
    target_unit_id: targetUnitId,
    target_unit_name: get(tm, 'display_name', get(tm, 'name', targetUnitId)),
    shooter_unit_id: shooterUnitId,
    weapon_name: get(profile, 'name', 'Unknown Weapon'),
    is_psychic: profileIsPsychic(profile),
    ap,
    damage,
    damage_raw: damageRaw,
    base_save: baseSave,
    model_save_profiles: profiles,
    allocation_priority: alloc.priority_model_ids,
    has_devastating_wounds: hasDev,
    devastating_wounds: devCount,
    devastating_damage: devCount * damage,
    ignores_cover: ignoresCover,
    indirect_fire: isIndirect,
    melta_bonus: get(meltaData, 'melta_value', 0),
    melta_models_in_half_range: get(meltaData, 'models_in_half_range', 0),
    melta_total_models: get(meltaData, 'total_models', 0),
    has_precision: get(precisionData, 'has_precision', false),
    precision_wounds: get(precisionData, 'precision_wounds', 0),
    precision_critical_hits: get(precisionData, 'critical_hits', 0),
    character_model_ids: alloc.character_model_ids,
    bodyguard_alive: alloc.bodyguard_alive,
  };
}

/** RulesEngine.prepare_melee_save_resolution: the melee save_data (no cover / indirect / melta; +D bonuses). */
export function prepareMeleeSaveResolution(env: AttackEnv, woundsCaused: number, targetUnitId: string, attackerUnitId: string, profile: Dict, board: Dict, devData: Dict = {}, precisionData: Dict = {}): Dict {
  const units = get(board, 'units', {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(target)) return { success: false, error: 'Target unit not found' };
  let ap = gdIntOf(get(profile, 'ap', 0));
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0 && ap !== 0) ap = worsenAp(ap, worsen);
  const attacker = get(units, attackerUnitId, {}) as Dict;
  const prey = F.getPreyApBonus(env, attacker, target);
  if (prey > 0) ap = improveAp(ap, prey);
  if (truthy(get(flagsOf(attacker), 'effect_try_dat_ap2', false))) ap = improveAp(ap, 2);
  const imp = EP.getEffectImproveApScoped(attacker, 'melee');
  if (imp > 0) ap = improveAp(ap, imp);
  const o6ap = gdIntOf(get(F.ork11eAbMods(env, attacker, target, profile, true, board), 'ap', 0));
  if (o6ap > 0) ap = improveAp(ap, o6ap);
  ap = gdIntOf(env.ctx.codex.fold('modify_ap', env, ap, attacker, target));
  let damage = get(profile, 'damage', 1);
  const mpbD = gdIntOf(get(F.cus11eMeleeProfileBonus(env, attacker), 'd', 0));
  if (mpbD > 0) damage += mpbD;
  const baseSave = get(get(get(target, 'meta', {}), 'stats', {}), 'save', 7);
  let damageRaw = str(get(profile, 'damage_raw', str(damage)));
  damageRaw = F.cus11eDamageRawPlus(damageRaw, mpbD);
  const alloc = getSaveAllocationRequirements(target, attackerUnitId, board);
  let effectInvuln = EP.getEffectInvuln(target, env);
  let effectInvulnSource = EP.getEffectInvulnSource(target);
  const cInv = F.cus11eInvuln(env, target, true, effectInvuln, board);
  if (cInv !== effectInvuln) {
    effectInvuln = cInv;
    effectInvulnSource = 'Codex: Adeptus Custodes';
  }
  const profiles: Dict[] = [];
  for (const mi of alloc.models) {
    const model = mi.model as Dict;
    const mSave = getModelEffectiveSave(model, target, baseSave);
    let mInv = getModelEffectiveInvuln(model, target, get(model, 'invuln', 0));
    let invSrc = mInv > 0 ? 'Native' : '';
    if (mInv !== get(model, 'invuln', 0) && mInv > 0) invSrc = 'Wargear';
    if (effectInvuln > 0 && (mInv === 0 || effectInvuln < mInv)) {
      mInv = effectInvuln;
      invSrc = effectInvulnSource !== '' ? effectInvulnSource : 'Ability';
    }
    const sr = calculateSaveNeeded(mSave, ap, false, mInv);
    profiles.push({
      model_id: mi.model_id,
      model_index: mi.model_index,
      is_wounded: mi.is_wounded,
      is_character: get(mi, 'is_character', false),
      current_wounds: get(model, 'current_wounds', get(model, 'wounds', 1)),
      max_wounds: get(model, 'wounds', 1),
      has_cover: false,
      save_needed: sr.use_invuln ? sr.inv : sr.armour,
      using_invuln: sr.use_invuln,
      invuln_value: sr.inv,
      invuln_source: invSrc,
      armour_value: sr.armour,
      model_type: get(model, 'model_type', ''),
    });
  }
  const hasDev = truthy(get(devData, 'has_devastating_wounds', false));
  const crit = get(devData, 'critical_wounds', 0);
  const regular = get(devData, 'regular_wounds', woundsCaused);
  const devCount = hasDev ? crit : 0;
  const ork6 = F.ork11eAbMods(env, attacker, target, profile, true, board);
  const daBigger = gdIntOf(get(ork6, 'damage', 0));
  if (daBigger > 0) log(env, `RulesEngine: [WP-O6] (melee interactive) +${daBigger} damage per attack`);
  const tm = get(target, 'meta', {});
  return {
    success: true,
    wounds_to_save: hasDev ? regular : woundsCaused,
    total_wounds: woundsCaused,
    target_unit_id: targetUnitId,
    target_unit_name: get(tm, 'display_name', get(tm, 'name', targetUnitId)),
    shooter_unit_id: attackerUnitId,
    weapon_name: get(profile, 'name', 'Unknown Weapon'),
    ap,
    damage,
    damage_raw: damageRaw,
    base_save: baseSave,
    model_save_profiles: profiles,
    allocation_priority: alloc.priority_model_ids,
    has_devastating_wounds: hasDev,
    devastating_wounds: devCount,
    devastating_damage: devCount * damage,
    ignores_cover: true,
    indirect_fire: false,
    melta_bonus: 0,
    melta_models_in_half_range: 0,
    melta_total_models: 0,
    has_precision: get(precisionData, 'has_precision', false),
    precision_wounds: get(precisionData, 'precision_wounds', 0),
    precision_critical_hits: get(precisionData, 'critical_hits', 0),
    character_model_ids: alloc.character_model_ids,
    bodyguard_alive: alloc.bodyguard_alive,
    has_half_damage: getUnitHalfDamage(target),
    minus_damage: EP.getEffectMinusDamage(target, env),
    da_bigger_damage_bonus: daBigger,
    is_melee: true,
  };
}


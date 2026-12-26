// Overwatch and 11e snap shooting (checklist 2.6, RulesEngine.gd:1259-1693).
//
//  * 11e 15.09 SNAP SHOOTING is the ranged pipeline itself: build_snap_assignments_11e
//    stamps overwatch: true / shooting_type "snap" on each assignment and the
//    phases call resolveShoot / resolveShootUntilWounds (src/attack/ranged.ts),
//    which force BS 7, clamp the crit threshold and strip hit re-rolls.
//    snap_shooting_targets_11e lists the legal targets.
//  * resolve_overwatch_shooting is Godot's fourth attack copy (StratagemManager:
//    the FIRE OVERWATCH fallback and CALL DAT DAKKA?). Its dice semantics differ
//    from the pipeline (hits compared to a raw threshold, no evaluate_hit_roll;
//    Pyromaniaks re-rolls inline; 10e per-wound saves), so merging it would
//    change the RNG order: it is ported as is, sharing the helpers. Its Godot
//    defects are listed in .llm/godot-defects-copied.md (X2, X3).

import { diceFixes, godotDefect } from '../engine/defects.ts';
import { get, gdIntOf, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { str, gdFormat } from '../compat/format.ts';
import { dist, vec } from '../compat/f32.ts';
import type { V } from '../compat/f32.ts';
import type { DiceRng } from '../rules/dice.ts';
import { rollVariableCharacteristic } from '../rules/dice.ts';
import { WoundModifier } from '../rules/modifiers.ts';
import { getAttachedUnitToughness, calculateWoundThreshold, getCriticalWoundThreshold, calculateSaveNeeded } from '../rules/thresholds.ts';
import { getModelEffectiveInvuln, getModelEffectiveSave, resolveBearerModel, resolveBearerUnit, getModelDisplayLabel } from '../rules/model-stats.ts';
import { attachedUnitTargetId } from '../rules/attached.ts';
import { isAttachedUnitEngaged } from '../rules/engagement.ts';
import { getEligibleTargets, getEligibleShooterModels, hasLoneOperative, getLoneOperativeRange } from '../rules/targeting.ts';
import { unitSightLine } from '../rules/visibility.ts';
import { modelDistancePxState } from '../rules/state-geometry.ts';
import { pxToInches, baseExtentPx, makeShape } from '../geometry/bases.ts';
import { attachedUnitComponentIds, getModelWeaponIds, getUnitWeapons } from '../data/loadout/stamping.ts';
import { stampSafeViewSource } from '../data/loadout/view.ts';
import { hasFiredOneShot, isOneShotProfile } from '../weapons/catalog.ts';
import { fromWeapon, hasAbility } from '../weapons/ability-registry.ts';
import { isMonsterOrVehicle, isPistolProfile, isPistolWeapon, unitHasKeyword, weaponProfileCanTarget } from '../weapons/keywords.ts';
import * as EP from '../effects/query.ts';
import * as V2 from '../effects/vocabulary.ts';
import type { AttackEnv } from './env.ts';
import { applyDiffToBoard, improveAp, log, profileOf, worsenAp } from './env.ts';
import * as F from './faction.ts';
import { ork11eAntiThreshold, resolveShoot } from './ranged.ts';
import { checkModelHasCover } from './save-data.ts';
import { findAllocationTargetModel } from '../damage/damage.ts';
import { applyHalfDamage, getUnitHalfDamage } from '../damage/fnp.ts';

/** Godot's dice-log source per allocated_damage implementation (RulesEngine.gd:2047, :2051). */
const OW_ALLOCATED_DAMAGE_LABEL: { readonly [script: string]: string } = { CustodesAbilities: 'Praesidium Shield', SMAbilitiesB: 'Refuse to Yield' };
import { engineAutoPreference } from '../damage/casualty-preference.ts';
import { withWeaponOwner } from '../weapons/catalog.ts';

const isEmpty = (d: unknown): boolean => !isDict(d) || Object.keys(d).length === 0;
const flagsOf = (u: Dict): Dict => (isDict(get(u, 'flags', {})) ? get(u, 'flags', {}) : {});
const joinRolls = (rolls: number[]): string => rolls.map((r) => str(r)).join(', ');
const unitsOf = (b: Dict): Dict => (get(b, 'units', {}) ?? {}) as Dict;

/** GameConstants.engagement_range_inches() / barricade_engagement_range_inches() at 11e. */
const ENGAGEMENT_RANGE_IN = 2.0;
const BARRICADE_ENGAGEMENT_RANGE_IN = 2.0;

// ── resolve_overwatch_shooting (the FIRE OVERWATCH / CALL DAT DAKKA? copy) ──

/** _build_overwatch_weapon_assignments: every ranged weapon of every alive model, grouped by weapon (first-seen order). */
export function buildOverwatchWeaponAssignments(shooterUnit: Dict, _shooterUnitId: string, _board: Dict): Dict[] {
  const byWeapon = new Map<string, unknown[]>();
  const models = (get(shooterUnit, 'models', []) ?? []) as Dict[];
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (!truthy(get(m, 'alive', true))) continue;
    const mid = get(m, 'id', `m${i + 1}`);
    for (const wid of getModelWeaponIds(shooterUnit, m, 'Ranged')) {
      if (!byWeapon.has(wid)) byWeapon.set(wid, []);
      byWeapon.get(wid)!.push(mid);
    }
  }
  return [...byWeapon].map(([wid, mids]) => ({ weapon_id: wid, model_ids: mids, modifiers: {} }));
}

/** _resolve_overwatch_assignment */
function resolveOverwatchAssignmentOwned(env: AttackEnv, assignment: Dict, shooterUnitId: string, targetUnitId: string, board: Dict, rng: DiceRng, hitOnSix = true): Dict {
  const result: Dict = { diffs: [], dice: [], log_text: '', hits: 0, wounds: 0, damage: 0, casualties: 0 };
  const weaponId = str(get(assignment, 'weapon_id', ''));
  const modelIds = (get(assignment, 'model_ids', []) ?? []) as unknown[];
  const units = unitsOf(board);
  const shooter = get(units, shooterUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(target)) return result;
  const profile = profileOf(env, weaponId, board);
  if (isEmpty(profile)) return result;
  const weaponName = get(profile, 'name', weaponId);
  const attacksRaw = str(get(profile, 'attacks_raw', str(get(profile, 'attacks', 1))));
  let totalAttacks = 0;
  const ork6 = F.ork11eAbMods(env, shooter, target, profile, false, board, modelIds);
  const abA = gdIntOf(get(ork6, 'attacks', 0));
  for (let k = 0; k < modelIds.length; k++) totalAttacks += rollVariableCharacteristic(attacksRaw, rng, diceFixes(env.ctx)).value + abA;
  if (totalAttacks <= 0) return result;

  const hitRolls = rng.rollD6(totalAttacks);
  let hits = 0;
  let threshold = 6;
  if (!hitOnSix) {
    const bsStr = str(get(profile, 'ballistic_skill', '6'));
    threshold = /^[+-]?[0-9]+$/.test(bsStr) ? gdIntOf(bsStr) : 6;
  }
  const failBand = F.ork11eRangedHitFailBand(target, 1);
  for (const r of hitRolls) if (r >= threshold && r > failBand) hits += 1;
  result.dice.push({
    context: 'overwatch_to_hit',
    weapon_name: weaponName,
    threshold: hitOnSix ? '6 (Overwatch)' : gdFormat('%d+ (unmodified BS)', [threshold]),
    rolls_raw: hitRolls,
    total_attacks: totalAttacks,
    successes: hits,
    overwatch: true,
  });
  const gs = F.ork11eGrotShieldsIntercept(env, shooterUnitId, target, 0, hits, 0, { value: 0, is_dice: false }, false, board, rng);
  if (gs.active && gs.intercepted > 0) {
    hits = gs.regular_hits;
    result.diffs.push(...gs.diffs);
    result.dice.push({ context: 'grot_shields', message: gs.log_text, intercepted: gs.intercepted, gretchin_unit_id: gs.gretchin_unit_id, target_unit_id: targetUnitId });
  }
  result.hits = hits;
  if (hits === 0) {
    result.log_text = gdFormat('%s (Overwatch): %d attacks, 0 hits [%s] vs 6+', [weaponName, totalAttacks, joinRolls(hitRolls)]);
    return result;
  }

  let strength = gdIntOf(get(profile, 'strength', 4));
  if (gdIntOf(get(ork6, 'strength', 0)) !== 0) strength += gdIntOf(get(ork6, 'strength', 0));
  strength += F.ork11eDetStrengthBonus(env, shooter, weaponId, board);
  let toughness = getAttachedUnitToughness(target, board, (l) => log(env, l));
  const dga = F.getDedGlowyAmmoToughnessPenalty(env, target, board);
  if (dga > 0) toughness = Math.max(1, toughness - dga);
  const woundThreshold = calculateWoundThreshold(strength, toughness);
  let critWound = getCriticalWoundThreshold(weaponId, target, board, env.targeting);
  critWound = Math.min(critWound, ork11eAntiThreshold(env, ork6, target));
  if (truthy(get(flagsOf(shooter), 'effect_rolling_loot_heap', false)) && unitHasKeyword(target, 'VEHICLE')) critWound = Math.min(critWound, 4);
  if (truthy(get(flagsOf(shooter), 'effect_speshul_ammo', false))) {
    const t = str(get(profileOf(env, weaponId, board), 'special_rules', '')).toLowerCase().includes('torrent');
    if (!t && (unitHasKeyword(target, 'MONSTER') || unitHasKeyword(target, 'VEHICLE'))) critWound = Math.min(critWound, 4);
  }
  // GODOT DEFECT X2 (.llm/godot-defects-copied.md; fixed behind the switch): the wound modifier below is
  // computed and reported but never applied to the wound rolls. Fixed: 05.02 applies it (an unmodified 1 still fails,
  // a critical wound still wounds).
  let owMod = 0;
  if (F.ork11eAbWoundPenalty(env, target, strength, toughness)) owMod = -1;
  if (owMod === 0 && F.getSGtTWoundPenalty(target, strength, toughness) === WoundModifier.MINUS_ONE) owMod = -1;
  if (EP.hasEffectMinusOneWoundDefense(target, env)) owMod = -1;
  if (F.ork11eRangedWoundPenalty(target, strength, toughness)) owMod = -1;
  let cusNet = 0;
  for (const c of env.ctx.codex.concat('wound_effects', env, shooter, target, false, strength, toughness, board, {}) as Dict[]) {
    if (str(get(c, 'kind', '')) === 'plus_one') cusNet += 1;
    else if (str(get(c, 'kind', '')) === 'minus_one') cusNet -= 1;
  }
  owMod = Math.max(-1, Math.min(1, owMod + cusNet));
  const pyro = F.getPyromaniaksRerollScope(env, shooter, target, weaponId, board, env.tables);
  const applyMod = godotDefect(env.ctx, 'X2') ? 0 : owMod; // GODOT DEFECT X2: the switch
  const woundRolls = rng.rollD6(hits);
  let wounds = 0;
  for (const roll of woundRolls) {
    let eff = roll;
    if (pyro === 'ones' && roll === 1) eff = rng.rollD6(1)[0];
    else if (pyro === 'failed' && roll !== 1) {
      if (roll + applyMod < woundThreshold && roll < critWound) eff = rng.rollD6(1)[0];
    } else if (pyro === 'failed' && roll === 1) eff = rng.rollD6(1)[0];
    if (eff === 1) continue;
    if (eff >= critWound || eff + applyMod >= woundThreshold) wounds += 1;
  }
  result.dice.push({ context: 'to_wound', weapon_name: weaponName, threshold: `${str(woundThreshold)}+`, rolls_raw: woundRolls, successes: wounds, overwatch: true, wound_modifier: owMod });
  result.wounds = wounds;
  if (wounds === 0) {
    result.log_text = gdFormat('%s (Overwatch): %d hits, no wounds', [weaponName, hits]);
    return result;
  }

  let ap = gdIntOf(get(profile, 'ap', 0));
  if (gdIntOf(get(ork6, 'ap', 0)) > 0) ap = improveAp(ap, gdIntOf(get(ork6, 'ap', 0)));
  const imp = EP.getEffectImproveApScoped(shooter, 'ranged');
  if (imp > 0) ap = improveAp(ap, imp);
  const ss = F.getSpeshulShellsApBonus(shooter, target);
  if (ss > 0) ap = improveAp(ap, ss);
  const prey = F.getPreyApBonus(env, shooter, target);
  if (prey > 0) ap = improveAp(ap, prey);
  ap = gdIntOf(env.ctx.codex.fold('modify_ap', env, ap, shooter, target));
  const worsen = EP.getEffectWorsenAp(target, env);
  if (worsen > 0 && ap !== 0) ap = worsenAp(ap, worsen);
  let damageRaw = str(get(profile, 'damage_raw', str(get(profile, 'damage', 1))));
  damageRaw = F.cus11eDamageRawPlus(damageRaw, gdIntOf(env.ctx.codex.sum('ranged_damage_bonus', env, shooter, profile)));
  const baseSave = get(get(get(target, 'meta', {}), 'stats', {}), 'save', 7);
  let ignoresCover = false;
  for (const kw of (get(profile, 'keywords', []) ?? []) as unknown[]) {
    if (str(kw).toLowerCase().includes('ignores cover')) {
      ignoresCover = true;
      break;
    }
  }
  if (!ignoresCover && str(get(profile, 'special_rules', '')).toLowerCase().includes('ignores cover')) ignoresCover = true;
  if (!ignoresCover && truthy(get(flagsOf(shooter), V2.FLAG_IGNORES_COVER, false))) ignoresCover = true;

  // GODOT DEFECT X3: 10e per-wound allocation and saves at 11e (no 05.03 groups,
  // no FNP, no [DEVASTATING WOUNDS]), copied as is.
  let focus: unknown = null;
  const models = (get(target, 'models', []) ?? []) as Dict[];
  let casualties = 0;
  let damageTotal = 0;
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    if (!truthy(get(m, 'alive', true))) continue;
    const mw = get(m, 'wounds', 1);
    if (get(m, 'current_wounds', mw) < mw) {
      focus = get(m, 'id', `m${i}`);
      break;
    }
  }
  for (let w = 0; w < wounds; w++) {
    let tm: Dict | null = null;
    let ti = -1;
    if (truthy(focus)) {
      for (let i = 0; i < models.length; i++) {
        if (get(models[i], 'id', `m${i}`) === focus && truthy(get(models[i], 'alive', true))) {
          tm = models[i];
          ti = i;
          break;
        }
      }
    }
    if (tm === null) {
      const pick = findAllocationTargetModel(models, engineAutoPreference(target, env));
      if (pick >= 0) {
        tm = models[pick];
        ti = pick;
        focus = get(models[pick], 'id', `m${pick}`);
      }
    }
    if (tm === null) break;
    const effectCover = EP.hasEffectCover(target);
    let hasCover = false;
    if (!ignoresCover) hasCover = checkModelHasCover(tm, shooterUnitId, board) || effectCover;
    const mSave = getModelEffectiveSave(tm, target, baseSave);
    let mInv = getModelEffectiveInvuln(tm, target, get(tm, 'invuln', 0));
    let eInv = EP.getEffectInvuln(target, env);
    eInv = F.cus11eInvuln(env, target, false, eInv, board);
    if (eInv > 0 && (mInv === 0 || eInv < mInv)) mInv = eInv;
    const sr = calculateSaveNeeded(mSave, ap, hasCover, mInv, target);
    const sMod = Math.max(-1, Math.min(1, gdIntOf(get(flagsOf(target), 'save_modifier', 0)) + gdIntOf(env.ctx.codex.sum('save_roll_bonus', env, target))));
    const sRoll = rng.rollD6(1)[0];
    let saved = false;
    if (sRoll > 1) saved = sRoll + sMod >= (sr.use_invuln ? sr.inv : sr.armour);
    if (saved) continue;
    let dmg = rollVariableCharacteristic(damageRaw, rng, diceFixes(env.ctx)).value;
    if (getUnitHalfDamage(target)) dmg = applyHalfDamage(dmg);
    const minus = EP.getEffectMinusDamage(target, env);
    if (minus > 0) dmg = Math.max(1, dmg - minus);
    // Praesidium Shield / Refuse to Yield (RulesEngine.gd:2044-2051): CustodesAbilities, then SMAbilitiesB,
    // each on the damage the previous returned (hook kind `pipe`, as in allocation-11e.ts).
    const piped = env.ctx.codex.pipe('allocated_damage', env, dmg, target, tm, minus);
    for (const { source, result: ps } of piped.results) {
      if (str(get(ps, 'note', '')) === '') continue;
      dmg = gdIntOf(get(ps, 'damage', dmg));
      result.dice.push({ context: 'damage_modifier', source: OW_ALLOCATED_DAMAGE_LABEL[source.split('.')[0]] ?? str(get(ps, 'source', '')), message: str(get(ps, 'note', '')) });
    }
    const cur = get(tm, 'current_wounds', get(tm, 'wounds', 1));
    const nw = Math.max(0, cur - dmg);
    result.diffs.push({ op: 'set', path: `units.${targetUnitId}.models.${ti}.current_wounds`, value: nw });
    damageTotal += dmg;
    if (nw === 0) {
      result.diffs.push({ op: 'set', path: `units.${targetUnitId}.models.${ti}.alive`, value: false });
      casualties += 1;
      focus = null;
      tm.alive = false; // Godot writes the passed board in place
      log(env, `RulesEngine: 💀 ${str(getModelDisplayLabel(tm, target))} destroyed (Overwatch)`);
    } else tm.current_wounds = nw;
  }
  result.casualties = casualties;
  result.damage = damageTotal;
  const parts = [
    gdFormat('%s (Overwatch)', [weaponName]),
    gdFormat('Hit: %d/%d [%s] vs 6+', [hits, totalAttacks, joinRolls(hitRolls)]),
    gdFormat('Wound: %d/%d [%s] vs %s+', [wounds, hits, joinRolls(woundRolls), str(woundThreshold)]),
  ];
  if (casualties > 0) parts.push(gdFormat('%d slain', [casualties]));
  else if (wounds > 0) parts.push('all saved');
  result.log_text = parts.join(' - ');
  return result;
}

/** RulesEngine.resolve_overwatch_shooting (RulesEngine.gd:1259). Mutates `board` like Godot. */
function resolveOverwatchShootingOwned(env: AttackEnv, shooterUnitId: string, targetUnitId: string, board: Dict, rng: DiceRng, hitOnSix = true): Dict {
  const result: Dict = { success: true, diffs: [], dice: [], log_text: '', total_hits: 0, total_wounds: 0, total_damage: 0, total_casualties: 0, weapon_results: [] };
  const units = unitsOf(board);
  const shooter = get(units, shooterUnitId, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(shooter)) {
    result.success = false;
    result.log_text = 'Shooter unit not found';
    return result;
  }
  if (isEmpty(target)) {
    result.success = false;
    result.log_text = 'Target unit not found';
    return result;
  }
  const sName = get(get(shooter, 'meta', {}), 'name', shooterUnitId);
  const tName = get(get(target, 'meta', {}), 'name', targetUnitId);
  // GODOT DEFECT X3 (fixed behind the switch): the snap shot (only unmodified 6s hit) resolves through the 11e
  // snap path (build_snap_assignments_11e + resolve_shoot: 05.03 groups, FNP, crit abilities, cover) instead of the
  // 10e per-wound loop below. hitOnSix=false (hits on the unmodified BS) is not snap shooting and keeps the copy.
  if (hitOnSix && !godotDefect(env.ctx, 'X3')) return overwatchViaSnap11e(env, shooterUnitId, targetUnitId, board, rng, result, str(sName), str(tName));
  const was = buildOverwatchWeaponAssignments(shooter, shooterUnitId, board);
  if (was.length === 0) {
    result.log_text = gdFormat('%s has no ranged weapons for overwatch', [sName]);
    return result;
  }
  for (const wa of was) {
    const tu = get(unitsOf(board), targetUnitId, {}) as Dict;
    if (!((get(tu, 'models', []) ?? []) as Dict[]).some((m) => truthy(get(m, 'alive', true)))) break;
    const r = resolveOverwatchAssignment(env, wa, shooterUnitId, targetUnitId, board, rng, hitOnSix);
    result.diffs.push(...(r.diffs as Dict[]));
    result.dice.push(...(r.dice as Dict[]));
    result.total_hits += gdIntOf(r.hits);
    result.total_wounds += gdIntOf(r.wounds);
    result.total_damage += gdIntOf(r.damage);
    result.total_casualties += gdIntOf(r.casualties);
    result.weapon_results.push(r);
    if (str(r.log_text) !== '') result.log_text += r.log_text + '\n';
    for (const d of r.diffs as Dict[]) applyDiffToBoard(board, d);
  }
  if (result.total_casualties > 0) result.log_text = gdFormat('OVERWATCH: %s → %s: %d hit(s) (6+ only), %d wound(s), %d slain', [sName, tName, result.total_hits, result.total_wounds, result.total_casualties]);
  else if (result.total_hits > 0) result.log_text = gdFormat('OVERWATCH: %s → %s: %d hit(s) (6+ only), %d wound(s), all saved', [sName, tName, result.total_hits, result.total_wounds]);
  else result.log_text = gdFormat('OVERWATCH: %s → %s: 0 hits (only unmodified 6s hit)', [sName, tName]);
  return result;
}

/** X3 fixed: resolve_overwatch_shooting's result from the 11e snap path (15.09), board mutated like the copy. */
function overwatchViaSnap11e(env: AttackEnv, shooterUnitId: string, targetUnitId: string, board: Dict, rng: DiceRng, result: Dict, sName: string, tName: string): Dict {
  const assignments = buildSnapAssignments11e(env, shooterUnitId, targetUnitId, board);
  if (assignments.length === 0) {
    result.log_text = gdFormat('%s has no weapon that can see %s and has it in range for overwatch', [sName, tName]);
    return result;
  }
  const target = get(unitsOf(board), targetUnitId, {}) as Dict;
  const before = ((get(target, 'models', []) ?? []) as Dict[]).map((m) => ({ alive: truthy(get(m, 'alive', true)), w: gdIntOf(get(m, 'current_wounds', get(m, 'wounds', 1))) }));
  const shot = resolveShoot(env, { type: 'SHOOT', actor_unit_id: attachedUnitTargetId(shooterUnitId, board), payload: { assignments, overwatch: true, shooting_type: 'snap' } }, board, rng);
  for (const d of shot.diffs) applyDiffToBoard(board, d);
  result.success = shot.success;
  result.diffs.push(...shot.diffs);
  result.dice.push(...shot.dice);
  let hits = 0;
  let wounds = 0;
  for (const d of shot.dice) {
    const ctx = str(get(d, 'context', ''));
    if (ctx === 'to_hit' || ctx === 'auto_hit') hits += gdIntOf(get(d, 'successes', 0));
    else if (ctx === 'to_wound') wounds += gdIntOf(get(d, 'successes', 0));
  }
  const after = (get(target, 'models', []) ?? []) as Dict[];
  let damage = 0;
  let casualties = 0;
  for (let i = 0; i < before.length && i < after.length; i++) {
    const w = truthy(get(after[i], 'alive', true)) ? gdIntOf(get(after[i], 'current_wounds', get(after[i], 'wounds', 1))) : 0;
    if (before[i].alive) damage += Math.max(0, before[i].w - w);
    if (before[i].alive && !truthy(get(after[i], 'alive', true))) casualties += 1;
  }
  result.total_hits = hits;
  result.total_wounds = wounds;
  result.total_damage = damage;
  result.total_casualties = casualties;
  result.weapon_results = [{ log_text: shot.log_text, hits, wounds, damage, casualties }];
  if (casualties > 0) result.log_text = gdFormat('OVERWATCH: %s → %s: %d hit(s) (6+ only), %d wound(s), %d slain', [sName, tName, hits, wounds, casualties]);
  else if (hits > 0) result.log_text = gdFormat('OVERWATCH: %s → %s: %d hit(s) (6+ only), %d wound(s), all saved', [sName, tName, hits, wounds]);
  else result.log_text = gdFormat('OVERWATCH: %s → %s: 0 hits (only unmodified 6s hit)', [sName, tName]);
  return result;
}

// ── 11e 15.09 snap shooting: targets and assignments ──

/** _snap_board_unengaged: a shallow copy whose component units read flags.in_engagement = false. */
export function snapBoardUnengaged(board: Dict, componentIds: readonly string[]): Dict {
  const units: Dict = { ...unitsOf(board) };
  for (const cid of componentIds) {
    if (!Object.hasOwn(units, cid)) continue;
    const u: Dict = { ...units[cid] };
    // (snap_unengaged: the same for a game playing D-TGT-2 fixed, whose shooter reads the engagement geometry)
    u.flags = { ...(get(u, 'flags', {}) as Dict), in_engagement: false, snap_unengaged: true };
    units[cid] = u;
  }
  return { ...board, units };
}

interface SnapPt {
  m: Dict;
  c: V;
  r: number;
}

/** _snap_model_points */
export function snapModelPoints(componentIds: readonly string[], board: Dict): SnapPt[] {
  const pts: SnapPt[] = [];
  const units = unitsOf(board);
  for (const cid of componentIds) {
    for (const m of (get(get(units, cid, {}), 'models', []) ?? []) as Dict[]) {
      if (!truthy(get(m, 'alive', true)) || get(m, 'position', null) === null) continue;
      const p = get(m, 'position', {});
      const c = vec(Number(get(p, 'x', 0.0)), Number(get(p, 'y', 0.0)));
      const shape = makeShape({ base_type: get(m, 'base_type', 'circular'), base_mm: get(m, 'base_mm', 32), base_dimensions: get(m, 'base_dimensions', {}) } as any);
      pts.push({ m, c, r: baseExtentPx(shape) });
    }
  }
  return pts;
}

/** _snap_min_distance_pts */
export function snapMinDistancePts(a: readonly SnapPt[], b: readonly SnapPt[], cutoff = Infinity): number {
  let best = Infinity;
  for (const x of a) {
    for (const t of b) {
      const lower = (dist(x.c, t.c) - x.r - t.r) / 40;
      if (lower > cutoff || lower >= best) continue;
      best = Math.min(best, pxToInches(modelDistancePxState(x.m, t.m)));
    }
  }
  return best <= cutoff ? best : Infinity;
}

/** _cus11e_snap_block_reason + SMDetachmentsA.snap_block_reason */
function snapBlockReason(env: AttackEnv, target: Dict): string {
  if (isEmpty(target)) return '';
  if (env.ctx.codex.any('blocks_snap_shooting_at', env, target)) return 'GOLDEN LIGHT OF THE MOIRAIDES';
  if (env.ctx.codex.any('blocks_snap_shooting', env, target)) return 'Combat Deployment';
  return str(env.ctx.codex.first('snap_block_reason', env, target) ?? '');
}

/** UnitAbilityManager.has_sneaky_surprise (reads the live GameState). */
function hasSneakySurprise(env: AttackEnv, unitId: string): boolean {
  const u = get(get(env.state, 'units', {}), unitId, {}) as Dict;
  if (isEmpty(u)) return false;
  for (const ab of (get(get(u, 'meta', {}), 'abilities', []) ?? []) as unknown[]) {
    const n = typeof ab === 'string' ? ab : isDict(ab) ? str(get(ab, 'name', '')) : '';
    if (n === 'Sneaky Surprise') return true;
  }
  return false;
}

/** RulesEngine.snap_shooting_targets_11e: [{unit_id, label, distance_inches}], nearest first (ties by id). */
function snapShootingTargets11eOwned(env: AttackEnv, shooterUnitId: string, board: Dict, ptsCache: Map<string, SnapPt[]> = new Map()): Dict[] {
  const out: Dict[] = [];
  const units = unitsOf(board);
  const shooter = get(units, shooterUnitId, {}) as Dict;
  if (isEmpty(shooter)) return out;
  const owner = gdIntOf(get(shooter, 'owner', 0));
  const head = attachedUnitTargetId(shooterUnitId, board);
  const components = attachedUnitComponentIds(head, board);
  const near = new Map<string, number>();
  const shooterPts = snapModelPoints(components, board);
  if (shooterPts.length === 0) return out;
  for (const tid of Object.keys(units)) {
    const tu = units[tid] as Dict;
    if (gdIntOf(get(tu, 'owner', 0)) === owner) continue;
    if (get(tu, 'attached_to', null) !== null || get(tu, 'embarked_in', null) !== null) continue;
    if (!ptsCache.has(tid)) ptsCache.set(tid, snapModelPoints(attachedUnitComponentIds(tid, board), board));
    const d = snapMinDistancePts(shooterPts, ptsCache.get(tid)!, 24.0);
    if (d <= 24.0) near.set(tid, d);
  }
  if (near.size === 0) return out;
  let nearest = Infinity;
  for (const d of near.values()) nearest = Math.min(nearest, d);
  if (nearest <= Math.max(ENGAGEMENT_RANGE_IN, BARRICADE_ENGAGEMENT_RANGE_IN) + 1.0 && isAttachedUnitEngaged(head, board)) return out;
  const b = snapBoardUnengaged(board, components);
  // Visibility on the state a stamp-safe view was made from (data/loadout/view.ts stampSafeViewSource):
  // the same model geometry, terrain and hidden inputs, and possibly the tracked state with its caches.
  const vis = stampSafeViewSource(board);
  const candidates: string[] = [];
  for (const cid of components) {
    // Visibility on the board itself (b differs only in flags.in_engagement, which visibility never
    // reads, and in the copy's loadout stamps): the scans share the tracked state's epoch memo.
    for (const tid of Object.keys(getEligibleTargets(cid, b, env.targeting, false, [...near.keys()], { keysOnly: true, visibilityBoard: vis }))) if (!candidates.includes(tid)) candidates.push(tid);
  }
  for (const tid of candidates) {
    const target = get(units, tid, {}) as Dict;
    if (isEmpty(target) || gdIntOf(get(target, 'owner', 0)) === owner) continue;
    if (hasSneakySurprise(env, tid)) continue;
    if (snapBlockReason(env, target) !== '') continue;
    if (isAttachedUnitEngaged(tid, board)) continue;
    const tcs = attachedUnitComponentIds(tid, board);
    let visible = false;
    for (const sid of components) {
      for (const t of tcs) {
        if (unitSightLine(sid, t, vis, env.targeting, false).has_los) {
          visible = true;
          break;
        }
      }
      if (visible) break;
    }
    if (!visible) continue;
    const meta = get(target, 'meta', {});
    out.push({ unit_id: tid, label: str(get(meta, 'display_name', get(meta, 'name', tid))), distance_inches: near.has(tid) ? near.get(tid)! : Infinity });
  }
  out.sort((a, c) => (a.distance_inches !== c.distance_inches ? a.distance_inches - c.distance_inches : str(a.unit_id) < str(c.unit_id) ? -1 : str(a.unit_id) > str(c.unit_id) ? 1 : 0));
  return out;
}

/** String.is_valid_float (decimal / exponent forms). */
function isValidFloat(s: string): boolean {
  return /^[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?$/.test(s);
}

/** _snap_avg_value */
export function snapAvgValue(v: unknown): number {
  let s = str(v).toUpperCase().replaceAll(' ', '');
  if (isValidFloat(s)) return Number(s);
  let plus = 0.0;
  if (s.includes('+')) {
    const p = s.split('+');
    s = p[0];
    plus = p.length > 1 && isValidFloat(p[1]) ? Number(p[1]) : 0.0;
  }
  const d = s.indexOf('D');
  if (d < 0) return plus;
  const n = d > 0 && isValidFloat(s.substring(0, d)) ? Number(s.substring(0, d)) : 1.0;
  const sides = isValidFloat(s.substring(d + 1)) ? Number(s.substring(d + 1)) : 6.0;
  return (n * (sides + 1.0)) / 2.0 + plus;
}

/** _snap_profile_value: expected damage heuristic of one profile vs the target. */
export function snapProfileValue(env: AttackEnv, weaponId: string, target: Dict, board: Dict, profile?: Dict): number {
  const prof = profile ?? profileOf(env, weaponId, board);
  const ts = str(get(get(get(target, 'meta', {}), 'stats', {}), 'toughness', 4));
  const t = isValidFloat(ts) ? Number(ts) : 4.0;
  const ss = str(get(prof, 'strength', 4));
  const s = isValidFloat(ss) ? Number(ss) : 4.0;
  let pw = 3.0 / 6.0;
  if (s >= 2.0 * t) pw = 5.0 / 6.0;
  else if (s > t) pw = 4.0 / 6.0;
  else if (s * 2.0 <= t) pw = 1.0 / 6.0;
  else if (s < t) pw = 2.0 / 6.0;
  const as = str(get(prof, 'ap', 0));
  const ap = isValidFloat(as) ? Math.abs(Number(as)) : 0.0;
  return snapAvgValue(get(prof, 'attacks_raw', get(prof, 'attacks', 1))) * pw * snapAvgValue(get(prof, 'damage_raw', get(prof, 'damage', 1))) * (1.0 + 0.15 * ap);
}

/** _snap_weapon_base_name: the profile name before " – " / " — " / " - ". */
export function snapWeaponBaseName(env: AttackEnv, weaponId: string, board: Dict, profile?: Dict): string {
  const name = str(get(profile ?? profileOf(env, weaponId, board), 'name', weaponId));
  for (const sep of [' – ', ' — ', ' - ']) {
    const idx = name.indexOf(sep);
    if (idx > 0) return name.substring(0, idx);
  }
  return name;
}

/** _snap_is_close_quarters_weapon ([CLOSE-QUARTERS] or [PISTOL], 24.07 / 24.27). */
export function snapIsCloseQuartersWeapon(env: AttackEnv, weaponId: string, board: Dict, profile?: Dict): boolean {
  if (profile !== undefined ? isPistolProfile(profile) : isPistolWeapon(weaponId, board, env.tables)) return true;
  const abilities = fromWeapon(profile ?? profileOf(env, weaponId, board));
  return hasAbility(abilities, 'close_quarters') || hasAbility(abilities, 'pistol');
}

/** RulesEngine.build_snap_assignments_11e: the assignments a snap shot makes (overwatch: true, shooting_type "snap"). */
function buildSnapAssignments11eOwned(env: AttackEnv, shooterUnitId: string, targetUnitId: string, board: Dict): Dict[] {
  const head = attachedUnitTargetId(shooterUnitId, board);
  const components = attachedUnitComponentIds(head, board);
  const b = snapBoardUnengaged(board, components);
  const units = unitsOf(b);
  const headUnit = get(units, head, {}) as Dict;
  const target = get(units, targetUnitId, {}) as Dict;
  if (isEmpty(headUnit) || isEmpty(target)) return [];
  let loRange = -1.0;
  if (hasLoneOperative(target, env.targeting) && get(target, 'attached_to', null) === null && ((get(get(target, 'attachment_data', {}), 'attached_characters', []) ?? []) as unknown[]).length === 0) {
    loRange = getLoneOperativeRange(target);
  }
  const uw = getUnitWeapons(head, b, env.loadout);
  // Perf (not in Godot): each weapon's profile built once for this call (it was rebuilt by every helper
  // below, per bearer and per comparison). The profile is only read here, and a rebuild could not
  // differ: the one write a build can make (D-CAT-3, into the weapon's own empty keywords array) is
  // made by the first build, and that array is the one every profile of the weapon shares.
  const profs = new Map<string, Dict>();
  const pf = (wid: string): Dict => {
    let p = profs.get(wid);
    if (p === undefined) profs.set(wid, (p = profileOf(env, wid, b)));
    return p;
  };
  const eligibleCache = new Map<string, string[]>();
  const modelsFor = new Map<string, string[]>();
  for (const bearerId of Object.keys(uw)) {
    const bm = resolveBearerModel(headUnit, bearerId, b);
    if (isEmpty(bm) || !truthy(get(bm, 'alive', true)) || get(bm, 'position', null) === null) continue;
    if (loRange > 0.0) {
      let best = Infinity;
      for (const tm of (get(target, 'models', []) ?? []) as Dict[]) {
        if (truthy(get(tm, 'alive', true)) && get(tm, 'position', null) !== null) best = Math.min(best, pxToInches(modelDistancePxState(bm, tm)));
      }
      if (best > loRange) continue;
    }
    const bestCq = new Map<string, string>();
    const bestOther = new Map<string, string>();
    for (const wid of uw[bearerId]) {
      const prof = pf(wid);
      if (isEmpty(prof) || str(get(prof, 'type', '')).toLowerCase() === 'melee') continue;
      if (!weaponProfileCanTarget(wid, target, b, env.tables)) continue;
      if (isOneShotProfile(pf(wid)) && hasFiredOneShot(headUnit, bearerId, wid)) continue;
      if (!eligibleCache.has(wid)) eligibleCache.set(wid, getEligibleShooterModels(head, wid, targetUnitId, b, env.targeting).eligible);
      if (!eligibleCache.get(wid)!.includes(bearerId)) continue;
      const base = snapWeaponBaseName(env, wid, b, prof);
      const bucket = snapIsCloseQuartersWeapon(env, wid, b, prof) ? bestCq : bestOther;
      if (!bucket.has(base) || snapProfileValue(env, wid, target, b, prof) > snapProfileValue(env, bucket.get(base)!, target, b, pf(bucket.get(base)!))) bucket.set(base, wid);
    }
    const bu = resolveBearerUnit(headUnit, bearerId, b);
    let chosen: string[];
    if (isMonsterOrVehicle(!isEmpty(bu) ? bu : headUnit)) chosen = [...bestCq.values(), ...bestOther.values()];
    else {
      let cq = 0.0;
      for (const w of bestCq.values()) cq += snapProfileValue(env, w, target, b, pf(w));
      let other = 0.0;
      for (const w of bestOther.values()) other += snapProfileValue(env, w, target, b, pf(w));
      chosen = other >= cq && bestOther.size > 0 ? [...bestOther.values()] : [...bestCq.values()];
    }
    for (const wid of chosen) {
      if (!modelsFor.has(wid)) modelsFor.set(wid, []);
      modelsFor.get(wid)!.push(bearerId);
    }
  }
  return [...modelsFor].map(([wid, mids]) => ({ weapon_id: wid, target_unit_id: targetUnitId, model_ids: mids, overwatch: true, shooting_type: 'snap' }));
}

// ---- GODOT DEFECT D-CAT-2 (fixed when played): the attacking unit's own weapons for every lookup inside (weapons/catalog.ts withWeaponOwner)
export function resolveOverwatchAssignment(...a: Parameters<typeof resolveOverwatchAssignmentOwned>): ReturnType<typeof resolveOverwatchAssignmentOwned> {
  return withWeaponOwner(a[2], () => resolveOverwatchAssignmentOwned(...a));
}
export function resolveOverwatchShooting(...a: Parameters<typeof resolveOverwatchShootingOwned>): ReturnType<typeof resolveOverwatchShootingOwned> {
  return withWeaponOwner(a[1], () => resolveOverwatchShootingOwned(...a));
}
export function snapShootingTargets11e(...a: Parameters<typeof snapShootingTargets11eOwned>): ReturnType<typeof snapShootingTargets11eOwned> {
  return withWeaponOwner(a[1], () => snapShootingTargets11eOwned(...a));
}
export function buildSnapAssignments11e(...a: Parameters<typeof buildSnapAssignments11eOwned>): ReturnType<typeof buildSnapAssignments11eOwned> {
  return withWeaponOwner(a[1], () => buildSnapAssignments11eOwned(...a));
}

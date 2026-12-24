// StratagemManager._apply_stratagem_effects (StratagemManager.gd:1888-2280) and
// _clear_stratagem_flags (:2282-2443): a used stratagem's effects as unit-flag
// diffs (EffectPrimitives, src/effects), and their removal on expiry.
//
// Ported: the codex dispatch (hooks apply/clear), the 11e core branch, the
// generic EffectPrimitives path (any non-codex faction row), the invuln
// source, STICKY_OBJECTIVE_CONTROL (through the injected mission queries) and
// REMOVE_BATTLE_SHOCK. Godot clears flags in place; here they are `remove`
// diffs.
//
// Not ported (11e only, plan §10.1): the 10e name-keyed handlers (GRAB AND
// BASH … DED SNEAKY) and the 10e Ork detachment sweep. At 11e every Ork /
// Custodes row is a codex row, so they are unreachable for the shipped armies
// (port-inventory stratagems §1); a non-codex row with one of those names
// throws UnportedRuleError. One exception is ported: the sweep's "CRUSHING IMPACT"
// case, which the core CRUSHING IMPACT (11e) reaches by falling through Godot's 11e
// branch — used without an enemy (no diffs), or whose T dice did no damage (the
// Bully Boyz second roll, GODOT DEFECT D-STRAT-3).

import type { Change } from '../core/diff.ts';
import type { EngineContext } from '../engine/context.ts';
import { str as gdStr } from '../compat/format.ts';
import { unported } from '../phases/unported.ts';
import { applyEffects, clearEffectsChanges } from '../effects/primitives.ts';
import { GRANT_INVULN, REMOVE_BATTLE_SHOCK, STICKY_OBJECTIVE_CONTROL } from '../effects/vocabulary.ts';
import { attachedUnitComponentIds, attachedUnitTargetId } from '../rules/attached.ts';
import { stratagemRules } from './deps.ts';
import { env, get, getUnit, gdInt, isDict, registry } from './registry.ts';
import type { Dict, State } from './registry.ts';
import { codexHandles } from './validate.ts';
import { splitCodexApply } from '../codex/dispatcher.ts';
import { isWaaaghActiveForUnit } from '../attack/faction.ts';
import { cloneStructured } from '../core/structured-clone.ts';
import { godotDefect } from '../engine/defects.ts';

/** The 10e name-keyed apply handlers (StratagemManager.gd:1960-2205), upper-cased with ’ -> '. */
export const LEGACY_APPLY_NAMES: readonly string[] = [
  'GRAB AND BASH', "BOARDIN' RUSH", 'BASH AND GRAB', 'ROLLING LOOT-HEAP', 'DECK FRAGGERS', 'KRUMP AND RUN',
  'DEFIANT TO THE LAST', 'SWIFT AS THE EAGLE', 'UNLEASH THE LIONS', 'GILDED CHAMPION', 'CAREEN!', 'SPESHUL AMMO',
  'EVASIVE MANOOVA', 'MOBILE DAKKASTORM', 'DED KILLY CONSTRUCTION', 'FIGHT PROPPA', "KRUNCHIN' DESCENT",
  'ON TO DA NEXT', 'DED SNEAKY',
];

/** The 10e Ork detachment sweep's apply cases (_apply_ork_sweep_effects, StratagemManager.gd:2450). */
export const SWEEP_APPLY_NAMES: readonly string[] = [
  "BRAGGIN' RIGHTS", 'BULLDOZER BRUTALITY', 'COME ON LADZ!', 'COMPETITIVE STREAK', "GO GET 'EM!", 'TIDE OF MUSCLE',
  'CALL DAT DAKKA?', 'ORKS IS STILL ORKS', 'SPESHUL SHELLS', 'GET STUCK IN, LADZ!', 'HUGE SHOW-OFFS',
  "ALWAYS LOOKIN' FER A FIGHT", 'ARMED TO DA TEEF', 'CRUSHING IMPACT', "CUT' EM DOWN", 'TOO ARROGANT TO DIE',
  "DAT ONE'S EVEN BIGGA!", 'DRAG IT DOWN', 'INSTINCTIVE HUNTERS', 'UNSTOPPABLE MOMENTUM', "STALKIN' TAKTIKS",
  "WHERE D'YA FINK YOU'RE GOING?", 'SPEEDIEST FREEKS', "SQUIG FLINGIN'", 'BLITZA FIRE', 'DAKKASTORM', 'FULL THROTTLE!',
  "MORE GITZ OVER 'ERE!", 'BIGGER SHELLS FOR BIGGER GITZ', 'DAKKA! DAKKA! DAKKA!', "KLANKIN' KLAWS", 'CONNIVING RUNTS',
  'ARMOURED DUELLISTS', 'IMPERVIOUS', 'MEKANISED BRUTALITY', 'MOUNT UP, LADZ', "RUN 'EM DOWN", 'YOOZ IN TROUBLE NOW',
  'BRUTAL BROADSIDE', 'IMPENDING CRUNCH', 'DEVASTATING DRIFT',
];

/** The 10e name-keyed clear handlers (StratagemManager.gd:2320-2420) and the sweep clears. */
export const LEGACY_CLEAR_NAMES: readonly string[] = [
  'GRAB AND BASH', "BOARDIN' RUSH", 'BASH AND GRAB', 'ROLLING LOOT-HEAP', 'DECK FRAGGERS', 'DEFIANT TO THE LAST',
  'SWIFT AS THE EAGLE', 'UNLEASH THE LIONS', 'SPESHUL AMMO', 'EVASIVE MANOOVA', 'MOBILE DAKKASTORM',
  'DED KILLY CONSTRUCTION', 'FIGHT PROPPA', "KRUNCHIN' DESCENT", 'ON TO DA NEXT', 'DED SNEAKY',
];

const nameKey = (strat: Dict): string => gdStr(get(strat, 'name', '')).replaceAll('\u2019', "'").toUpperCase();

export interface ApplyResult {
  diffs: Change[];
  /** design §3.2: a follow-up the phase that opened the window executes (StratagemManager._last_codex_followup). */
  followup: Dict;
}

/** Context value for enemy_unit_id / target_enemy_unit_id. */
function enemyFromContext(context: Dict): string {
  if (!isDict(context)) return '';
  return gdStr(get(context, 'enemy_unit_id', get(context, 'target_enemy_unit_id', '')));
}

/**
 * StratagemManager._apply_stratagem_effects(id, target, strat, context): the
 * effect diffs (not applied) and the follow-up.
 */
export function applyStratagemEffects(ctx: EngineContext, state: State, stratagemId: string, targetUnitId: string, strat: Dict, context: Dict = {}): ApplyResult {
  const e = env(ctx, state);
  let followup: Dict = {};
  if (codexHandles(ctx, state, strat)) {
    const r = ctx.codex.first('apply', e, strat, targetUnitId, isDict(context) ? context : {}) as unknown;
    // Godot: a Dictionary result carries {diffs, followup}; an Array is the diffs.
    if (isDict(r)) return { diffs: get<Change[]>(r, 'diffs', []), followup: get<Dict>(r, 'followup', {}) };
    // A follow-up travels as a marker element of the concatenated list (codex/dispatcher.ts CODEX_APPLY_FOLLOWUP).
    return Array.isArray(r) ? splitCodexApply(r) : { diffs: [], followup: {} };
  }

  if (gdInt(get(strat, 'edition', 10)) >= 11) {
    const diffs11: Change[] = [];
    let crushingRolled = false;
    for (const eff of get<Dict[]>(strat, 'effects', [])) {
      switch (gdStr(get(eff, 'type', ''))) {
        case 'grant_weapon_ability':
          // EPIC CHALLENGE (15.03)
          if (gdStr(get(eff, 'ability', '')) === 'precision') diffs11.push({ op: 'set', path: `units.${targetUnitId}.flags.effect_precision_melee`, value: true });
          break;
        case 'benefit_of_cover_aura':
          // SMOKESCREEN (15.10): stratagem_cover (the 11e hit-side check) + effect_cover
          diffs11.push({ op: 'set', path: `units.${targetUnitId}.flags.stratagem_cover`, value: true });
          diffs11.push({ op: 'set', path: `units.${targetUnitId}.flags.effect_cover`, value: true });
          break;
        case 'grant_fights_first':
          // COUNTEROFFENSIVE (15.12)
          diffs11.push({ op: 'set', path: `units.${targetUnitId}.flags.fights_first`, value: true });
          break;
        case 'explosives_11e': {
          // EXPLOSIVES (15.05): 6D6, 4+ = 1 MW to an enemy unit within 8" (2.4 damage).
          const enemy = enemyFromContext(context);
          if (enemy !== '') {
            const rules = stratagemRules(ctx);
            const re = rules.resolve_explosives_11e(enemy, cloneStructured(state) as Dict, rules.make_rng()); // GameState.create_snapshot(): the allocation writes the copy, never `state`
            diffs11.push(...(get<Change[]>(re, 'diffs', [])));
          }
          break;
        }
        case 'shooting_type':
          // FIRE OVERWATCH (15.08): snap shooting, rolled by the phase that opened the window.
          if (gdStr(get(eff, 'shooting', '')) === 'snap') {
            followup = {
              type: 'snap_shooting',
              shooter_unit_id: targetUnitId,
              target_unit_id: isDict(context) ? gdStr(get(context, 'secondary_id', '')) : '',
              source: gdStr(get(strat, 'name', 'FIRE OVERWATCH')),
            };
          }
          break;
        case 'crushing_impact_11e': {
          // CRUSHING IMPACT (15.06): T dice vs an engaged enemy (2.4 damage).
          const enemy = enemyFromContext(context);
          if (enemy !== '' && targetUnitId !== '') {
            const rules = stratagemRules(ctx);
            const rc = rules.resolve_crushing_impact_11e(targetUnitId, enemy, cloneStructured(state) as Dict, rules.make_rng()); // GameState.create_snapshot()
            diffs11.push(...(get<Change[]>(rc, 'diffs', [])));
            crushingRolled = true;
            // GODOT DEFECT (copied, D-STRAT-3): an 11e CRUSHING IMPACT whose T dice did no
            // damage (empty diffs) falls through to the 10e Bully Boyz sweep case
            // below and rolls AGAIN (RulesEngine.resolve_krunchin_descent).
          }
          break;
        }
      }
    }
    if (diffs11.length > 0) return { diffs: diffs11, followup };
    // GODOT DEFECT D-STRAT-3 (fixed when the game plays it fixed): 15.06 is one roll of T dice; a roll that
    // did no damage ends the stratagem instead of falling through to the Bully Boyz sweep's second roll.
    if (crushingRolled && !godotDefect(ctx, 'D-STRAT-3')) return { diffs: [], followup };
  }

  const key = nameKey(strat);
  if (LEGACY_APPLY_NAMES.includes(key)) unported('2.8 10e name-keyed stratagems (11e only)', `StratagemManager._apply_stratagem_effects ${key}`);
  if (SWEEP_APPLY_NAMES.includes(key)) {
    if (key === 'CRUSHING IMPACT') {
      // CRUSHING IMPACT without context.enemy_unit_id: the sweep logs and returns [].
      const ciEnemy = enemyFromContext(context);
      if (ciEnemy === '' || targetUnitId === '') {
        ctx.logger.info('StratagemManager: CRUSHING IMPACT (Bully Boyz) used without context.enemy_unit_id — no dice rolled');
        return { diffs: [], followup };
      }
      // StratagemManager._apply_ork_sweep_effects "CRUSHING IMPACT" (Bully Boyz): D6 per model in ER of the
      // enemy, 5+ (4+ while a Waaagh! is active) = 1 MW, max 6. At 11e it is reached only by the core
      // CRUSHING IMPACT whose T dice did no damage (GODOT DEFECT D-STRAT-3, above): the second roll.
      // Godot rolls on GameState.create_snapshot(): a deep copy, so the allocation never touches `state`.
      const ciThreshold = isWaaaghActiveForUnit(getUnit(state, targetUnitId)) ? 4 : 5;
      const rules = stratagemRules(ctx);
      const ci = rules.resolve_krunchin_descent(targetUnitId, ciEnemy, cloneStructured(state) as Dict, rules.make_rng(), ciThreshold);
      ctx.logger.info(`StratagemManager: CRUSHING IMPACT (Bully Boyz) — ${gdInt(get(ci, 'mortal_wounds', 0))} mortal wounds to ${ciEnemy} (threshold ${ciThreshold}+)`);
      return { diffs: get<Change[]>(ci, 'diffs', []), followup };
    }
    unported('2.8 10e Ork detachment sweep (11e only)', `StratagemManager._apply_ork_sweep_effects ${key}`);
  }

  const effects = get<Dict[]>(strat, 'effects', []);
  const diffs = applyEffects(effects, targetUnitId);
  for (const eff of effects) {
    if (get(eff, 'type', '') === GRANT_INVULN) {
      diffs.push({ op: 'set', path: `units.${targetUnitId}.flags.effect_invuln_source`, value: get(strat, 'name', stratagemId) });
      break;
    }
  }
  for (const eff of effects) {
    if (get(eff, 'type', '') === STICKY_OBJECTIVE_CONTROL) {
      const rules = stratagemRules(ctx);
      const nearest = rules.find_nearest_controlled_objective(targetUnitId);
      if (nearest === '') break;
      const owner = gdInt(get(getUnit(state, targetUnitId), 'owner', 0));
      if (rules.lock_objective_via_stratagem(nearest, owner, targetUnitId)) {
        diffs.push({ op: 'set', path: `units.${targetUnitId}.flags.effect_sticky_objective_control`, value: nearest });
      }
      break;
    }
  }
  for (const eff of effects) {
    if (get(eff, 'type', '') === REMOVE_BATTLE_SHOCK) {
      const bsTarget = gdStr(isDict(context) ? get(context, 'battle_shock_target_id', targetUnitId) : targetUnitId);
      const head = attachedUnitTargetId(bsTarget, state);
      const group = attachedUnitComponentIds(head, state).map((x) => gdStr(x));
      if (!group.includes(bsTarget)) group.push(bsTarget);
      for (const id of group) diffs.push({ op: 'set', path: `units.${id}.flags.battle_shocked`, value: false });
      break;
    }
  }
  return { diffs, followup };
}

/**
 * StratagemManager._clear_stratagem_flags(unit_id, stratagem_id) as diffs
 * (Godot erases in place). Codex rows: the dispatcher's clear (hook `clear`).
 */
export function clearStratagemFlags(ctx: EngineContext, state: State, unitId: string, stratagemId: string): Change[] {
  const unit = getUnit(state, unitId);
  if (Object.keys(unit).length === 0) return [];
  const flags = get<Dict>(unit, 'flags', {});
  const strat = get<Dict>(registry(ctx, state).stratagems, stratagemId, {});
  if (codexHandles(ctx, state, strat)) return ctx.codex.each('clear', env(ctx, state), strat, unitId);
  const rm = (k: string): Change[] => (Object.hasOwn(flags, k) ? [{ op: 'remove', path: `units.${unitId}.flags.${k}` }] : []);
  if (gdInt(get(strat, 'edition', 10)) >= 11) {
    const out: Change[] = [];
    const gone = new Set<string>();
    const erase = (k: string): void => {
      if (gone.has(k)) return;
      gone.add(k);
      out.push(...rm(k));
    };
    for (const eff of get<Dict[]>(strat, 'effects', [])) {
      switch (gdStr(get(eff, 'type', ''))) {
        case 'grant_weapon_ability':
          if (gdStr(get(eff, 'ability', '')) === 'precision') erase('effect_precision_melee');
          break;
        case 'benefit_of_cover_aura':
          erase('stratagem_cover');
          erase('effect_cover');
          break;
        case 'grant_fights_first':
          erase('fights_first');
          break;
      }
    }
    return out;
  }
  const key = nameKey(strat);
  if (LEGACY_CLEAR_NAMES.includes(key) || SWEEP_APPLY_NAMES.includes(key)) {
    unported('2.8 10e name-keyed stratagems (11e only)', `StratagemManager._clear_stratagem_flags ${key}`);
  }
  const effects = get<Dict[]>(strat, 'effects', []);
  const out = clearEffectsChanges(effects, unitId, flags);
  for (const eff of effects) {
    if (get(eff, 'type', '') === GRANT_INVULN) {
      if (Object.hasOwn(flags, 'effect_invuln_source') && !out.some((c) => c.path === `units.${unitId}.flags.effect_invuln_source`)) out.push(...rm('effect_invuln_source'));
      break;
    }
  }
  return out;
}

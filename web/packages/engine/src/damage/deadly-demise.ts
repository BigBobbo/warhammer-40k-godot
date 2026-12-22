// Deadly Demise (checklist 2.5 damage half, rules/deadly-demise). Ports of
// RulesEngine.gd:16923-17072 (queue_careen_move, resolve_deadly_demise,
// unit_has_enhancement), :17472-17533 (_find_units_within_range_of_unit,
// _roll_deadly_demise_damage) and UnitAbilityManager.gd:4205-4239
// (has_deadly_demise, get_deadly_demise_value).
//
// As in Godot, resolve_deadly_demise mutates the board it is given: the
// CAREEN! translation of the destroyed unit's models (and the cleared flags),
// and the targets' models through apply_mortal_wounds (pool, D-DMG-1). The
// writes to the targets come back as diffs; the CAREEN! move does NOT (Godot
// moves the models of the passed board only — on the phase path that board is
// GameState.state itself, so the move lands in state without a diff).
// GODOT DEFECT (D-DMG-3): the CAREEN! move and the cleared CAREEN! flags reach
// the host's state with no diff (undo, replays and the network peer miss
// them). `careenWrites` receives them as diffs (positions `set`, flags
// `remove`) so the TS action result carries what the host state holds.

import { arrOf, dictOf, get, isDict, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { FLAG_CAREEN_PENDING_MOVE } from '../effects/vocabulary.ts';
import { modelDistanceInches } from '../rules/transports.ts';
import { isValidInt, toInt } from '../compat/strings.ts';
import { gdFormat, str } from '../compat/format.ts';
import { applyMortalWounds } from './mortal-wounds.ts';

const unitsOf = (board: Dict): Dict => dictOf(get(board, 'units', {}));

function abilityName(ability: unknown): string {
  if (typeof ability === 'string') return ability;
  if (isDict(ability)) return str(get(ability, 'name', ''));
  return '';
}

/** UnitAbilityManager.has_deadly_demise (reads the state's unit; FLYIN' HEADBUTT removes it). */
export function hasDeadlyDemise(state: Dict, unitId: string): boolean {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  if (Object.keys(unit).length === 0) return false;
  if (truthy(get(dictOf(get(unit, 'flags', {})), 'ork11e_no_deadly_demise', false))) return false;
  for (const ab of arrOf(get(dictOf(get(unit, 'meta', {})), 'abilities', []))) if (abilityName(ab).startsWith('Deadly Demise')) return true;
  return false;
}

/** UnitAbilityManager.get_deadly_demise_value: the third space-separated word ("D6", "D3", "1"), "D3" if none, "" without the ability. */
export function getDeadlyDemiseValue(state: Dict, unitId: string): string {
  const unit = dictOf(get(unitsOf(state), unitId, {}));
  if (Object.keys(unit).length === 0) return '';
  for (const ab of arrOf(get(dictOf(get(unit, 'meta', {})), 'abilities', []))) {
    const name = abilityName(ab);
    if (name.startsWith('Deadly Demise')) {
      // String.split(" ") keeps empty parts, like JS split
      const parts = name.split(' ');
      if (parts.length >= 3) return parts[2];
      return 'D3';
    }
  }
  return '';
}

/** RulesEngine.unit_has_enhancement: meta.enhancements holds the name (string or {name}). */
export function unitHasEnhancement(unit: Dict, enhancementName: string): boolean {
  for (const enh of arrOf(get(dictOf(get(unit, 'meta', {})), 'enhancements', []))) {
    const n = typeof enh === 'string' ? enh : isDict(enh) ? get(enh, 'name', '') : '';
    if (n === enhancementName) return true;
  }
  return false;
}

/** RulesEngine.queue_careen_move (Issue #390): arms CAREEN! on the board's unit (in place, as Godot). */
export function queueCareenMove(unitId: string, dest: { x: number; y: number }, board: Dict): boolean {
  const unit = dictOf(get(unitsOf(board), unitId, {}));
  if (Object.keys(unit).length === 0) return false;
  if (!Object.hasOwn(unit, 'flags')) unit.flags = {};
  unit.flags[FLAG_CAREEN_PENDING_MOVE] = true;
  unit.flags.careen_destination = { x: dest.x, y: dest.y };
  return true;
}

export interface UnitInRange {
  unit_id: string;
  unit_name: unknown;
  distance: number;
}

/**
 * RulesEngine._find_units_within_range_of_unit: every other unit with an alive
 * model whose edge-to-edge distance to ANY model of the source (dead ones too:
 * their positions stand) is within range; units in board order.
 */
export function findUnitsWithinRangeOfUnit(sourceUnitId: string, rangeInches: number, board: Dict): UnitInRange[] {
  const units = unitsOf(board);
  const source = dictOf(get(units, sourceUnitId, {}));
  if (Object.keys(source).length === 0) return [];
  const sourceModels = arrOf(get(source, 'models', [])) as Dict[];
  const out: UnitInRange[] = [];
  for (const otherId of Object.keys(units)) {
    if (otherId === sourceUnitId) continue;
    const other = dictOf(units[otherId]);
    const models = arrOf(get(other, 'models', [])) as Dict[];
    if (!models.some((m) => truthy(get(m, 'alive', true)))) continue;
    let minDist = Infinity;
    for (const sm of sourceModels) {
      if (get(sm, 'position', null) == null) continue;
      for (const om of models) {
        if (!truthy(get(om, 'alive', true))) continue;
        minDist = Math.min(minDist, modelDistanceInches(sm, om));
      }
    }
    if (minDist <= rangeInches) out.push({ unit_id: otherId, unit_name: get(dictOf(get(other, 'meta', {})), 'name', otherId), distance: minDist });
  }
  return out;
}

/** RulesEngine._roll_deadly_demise_damage: D6 = a d6, D3 = ceil(d6 / 2), else the integer (1 when not an integer). */
export function rollDeadlyDemiseDamage(ddValue: string, rng: DiceRng): number {
  const upper = ddValue.toUpperCase();
  if (upper === 'D6') return rng.rollD6(1)[0];
  if (upper === 'D3') return Math.ceil(rng.rollD6(1)[0] / 2.0);
  return isValidInt(ddValue) ? toInt(ddValue) : 1;
}

export interface DeadlyDemiseResult {
  triggered: boolean;
  trigger_roll: number;
  diffs: Change[];
  per_target: Dict[];
  total_mortal_wounds: number;
  total_casualties: number;
}

/**
 * RulesEngine.resolve_deadly_demise: a d6 — on a 6, every unit within 6" (friend
 * and foe) suffers the value's mortal wounds (rolled per unit), through
 * apply_mortal_wounds. CAREEN! first moves the destroyed unit.
 * `careenWrites` (optional) receives the CAREEN! position writes as set-diffs.
 */
export function resolveDeadlyDemise(env: HookEnv, destroyedUnitId: string, ddValue: string, board: Dict, rng: DiceRng, careenWrites?: Change[]): DeadlyDemiseResult {
  const units = unitsOf(board);
  const destroyed = dictOf(get(units, destroyedUnitId, {}));
  const triggerRoll = rng.rollD6(1)[0];
  if (triggerRoll !== 6) {
    env.ctx.logger.debug(gdFormat('RulesEngine: Deadly Demise %s did NOT trigger (rolled %d, needed 6)', [destroyedUnitId, triggerRoll]));
    return { triggered: false, trigger_roll: triggerRoll, diffs: [], per_target: [], total_mortal_wounds: 0, total_casualties: 0 };
  }
  const flags = dictOf(get(destroyed, 'flags', {}));
  if (truthy(get(flags, FLAG_CAREEN_PENDING_MOVE, false))) {
    const dest = get<any>(flags, 'careen_destination', null);
    if (dest != null) {
      const models = arrOf(get(destroyed, 'models', [])) as Dict[];
      const anchor = models.find((m) => Object.hasOwn(m, 'position'));
      if (anchor !== undefined) {
        const ap = anchor.position;
        const dx = dest.x - ap.x;
        const dy = dest.y - ap.y;
        for (let i = 0; i < models.length; i++) {
          const m2 = models[i];
          if (!Object.hasOwn(m2, 'position')) continue;
          const p = m2.position;
          // Godot: a Dictionary position stays a Dictionary of doubles (a Vector2 stays a Vector2).
          m2.position = { x: p.x + dx, y: p.y + dy };
          careenWrites?.push({ op: 'set', path: `units.${destroyedUnitId}.models.${i}.position`, value: m2.position });
        }
      }
    }
    delete flags[FLAG_CAREEN_PENDING_MOVE];
    delete flags.careen_destination;
    careenWrites?.push({ op: 'remove', path: `units.${destroyedUnitId}.flags.${FLAG_CAREEN_PENDING_MOVE}` }, { op: 'remove', path: `units.${destroyedUnitId}.flags.careen_destination` });
  }
  const targets = findUnitsWithinRangeOfUnit(destroyedUnitId, 6.0, board);
  const allDiffs: Change[] = [];
  const perTarget: Dict[] = [];
  let totalMw = 0;
  let totalCas = 0;
  for (const t of targets) {
    const mw = rollDeadlyDemiseDamage(ddValue, rng);
    const tr: Dict = { target_unit_id: t.unit_id, target_name: t.unit_name, mortal_wounds: mw, casualties: 0 };
    if (mw > 0) {
      const r = applyMortalWounds(env, t.unit_id, mw, board, rng);
      allDiffs.push(...r.diffs);
      tr.casualties = r.casualties;
      tr.fnp_rolls = r.fnp_rolls;
      tr.wounds_applied = r.wounds_applied;
      totalCas += r.casualties;
    }
    totalMw += mw;
    perTarget.push(tr);
  }
  return { triggered: true, trigger_roll: triggerRoll, diffs: allDiffs, per_target: perTarget, total_mortal_wounds: totalMw, total_casualties: totalCas };
}

// 24.14 Firing Deck (11th edition): phases/ShootingPhase.gd:6486-6680 plus the
// rules half of scripts/FiringDeckDialog.gd, statement for statement, as
// functions over the dispatch's ShootingPhase.
//
// The loan's state shape is the one the attack pipeline reads
// (data/loadout/stamping.ts getUnitWeapons, RulesEngine.get_unit_weapons):
// units.<transport>.flags.firing_deck_weapons = [{unit_id, model_id, weapon_id}],
// each loan surfacing as a synthetic hull bearer `<hullModel>@fd<i>`.
//
// Differences from Godot, on purpose:
//   * _apply_firing_deck_loan applies its writes out of band through the
//     parent (PhaseManager.apply_state_changes) -> sp.applyNow, the same point.
//     The `game_state_snapshot = GameState.state.duplicate(true)` refresh is a
//     no-op: sp.state IS the live state.
//   * _clear_firing_deck_loan erases the flag on GameState.state and the
//     snapshot directly (no diff) -> one `remove` diff through sp.applyNow.
//   * The FiringDeckDialog (call_deferred _show_firing_deck_dialog, the
//     models_selected signal) becomes data + an action: firingDeckDialogSetup
//     is the dialog's setup + _populate_available_weapons, the parent's
//     FIRING_DECK_SELECT action is validated by validateFiringDeckSelect (the
//     dialog's toggle / confirm guards) and processed by
//     firingDeckModelsSelected (_on_firing_deck_models_selected).
//   * Signals -> sp.emit; log_phase_message -> sp.log; DebugLogger -> sp.debug.

import type { Change } from '../../core/diff.ts';
import type { Action, ProcessResult, Validation } from '../../core/registry.ts';
import { str as gdStr } from '../../compat/format.ts';
import { isValidInt, toInt } from '../../compat/strings.ts';
import { getWeaponProfile } from '../../weapons/catalog.ts';
import { isHazardousWeapon, isOneShotWeapon, isPistolWeapon } from '../../weapons/keywords.ts';
import { createResult } from './phase.ts';
import type { Dict, ShootingPhase } from './phase.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { godotDefect } from '../../engine/defects.ts';

const isDict = (v: unknown): v is Dict => v !== null && typeof v === 'object' && !Array.isArray(v);
const dictOf = (v: unknown): Dict => (isDict(v) ? v : {});
const arrOf = (v: unknown): any[] => (Array.isArray(v) ? v : []);
const hasKey = (o: unknown, k: string): boolean => isDict(o) && Object.prototype.hasOwnProperty.call(o, k);
const gdInt = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
};
/** Godot truthiness for the flag / alive reads. */
const gdBool = (v: unknown): boolean => {
  if (v === null || v === undefined || v === false || v === 0 || v === '') return false;
  if (Array.isArray(v)) return v.length > 0;
  if (isDict(v)) return Object.keys(v).length > 0;
  return true;
};

/** One firing-deck loan: an embarked model's weapon treated as the transport's own (24.14). */
export interface FiringDeckLoan {
  unit_id: string;
  model_id: string;
  weapon_id: string;
  [key: string]: unknown;
}

/** _compute_firing_deck_plan's result. Godot only ever returns mode "auto". */
export interface FiringDeckPlan {
  mode: string;
  loans: FiringDeckLoan[];
}

/**
 * _compute_firing_deck_plan (ShootingPhase.gd:6496-6544): each eligible
 * embarked model's BASIC ranged gun, fitted under Firing Deck X (MEGA ARMOUR /
 * JUMP PACK / any capacity_multiplier > 1 keyword costs 2 slots).
 */
export function computeFiringDeckPlan(sp: ShootingPhase, transportId: string, eligibleEmbarked: readonly string[]): FiringDeckPlan {
  const transport = sp.getUnit(transportId);
  const tData = dictOf(transport.transport_data ?? {});
  const capacity = gdInt(tData.firing_deck ?? 0);
  // [EMBARKING]: MEGA ARMOUR / JUMP PACK models (and any keyword the transport
  // declares with a capacity_multiplier > 1) count as two for Firing Deck.
  const multiKeywords: string[] = ['MEGA ARMOUR', 'JUMP PACK'];
  const multipliers = dictOf(tData.capacity_multipliers ?? {});
  for (const mk of Object.keys(multipliers)) {
    if (gdInt(multipliers[mk]) > 1 && !multiKeywords.includes(mk)) multiKeywords.push(mk);
  }
  const board = sp.state;
  // One candidate loan per eligible model, tagged with its Firing Deck slot cost.
  const candidates: Array<{ loan: FiringDeckLoan; cost: number }> = [];
  for (const embarkedIdIn of eligibleEmbarked) {
    const embarkedId = gdStr(embarkedIdIn);
    const embarked = sp.getUnit(embarkedId);
    if (Object.keys(embarked).length === 0) continue;
    const kws = arrOf(dictOf(embarked.meta ?? {}).keywords ?? []);
    // GODOT DEFECT Y4-7 (copied; fix plan .llm/defect-fix-plan.md): the auto plan charges MEGA ARMOUR / JUMP PACK 2 firing-deck slots; 24.14 counts models.
    // Fixed: every model costs 1 of the X slots (24.14 "Select up to X models embarked within this TRANSPORT", txt:3713-3717).
    let slotCost = 1;
    for (const mk of godotDefect(sp.ctx, 'Y4-7') ? multiKeywords : []) {
      if (kws.includes(mk)) {
        slotCost = 2;
        break;
      }
    }
    const modelWeapons = sp.unitWeapons(embarkedId);
    for (const model of arrOf(embarked.models ?? [])) {
      if (!gdBool(dictOf(model).alive ?? true)) continue;
      const mid = gdStr(dictOf(model).id ?? '');
      const chosen = pickFiringDeckWeapon(sp, hasKey(modelWeapons, mid) ? modelWeapons[mid] : [], board);
      if (chosen === '') continue; // no auto-eligible (non-[ONE SHOT], non-[HAZARDOUS]) gun
      candidates.push({ loan: { unit_id: embarkedId, model_id: mid, weapon_id: chosen }, cost: slotCost });
    }
  }
  // Fit the candidates under Firing Deck X (double-counting models cost 2).
  const loans: FiringDeckLoan[] = [];
  let used = 0;
  for (const c of candidates) {
    if (used + gdInt(c.cost) <= capacity) {
      loans.push(c.loan);
      used += gdInt(c.cost);
    }
  }
  return { mode: 'auto', loans };
}

/**
 * _pick_firing_deck_weapon (ShootingPhase.gd:6553-6582): drop [ONE SHOT]
 * (24.14 step 2) and [HAZARDOUS]; prefer non-Pistol; plainest gun wins
 * (lowest Damage, then lowest Strength; ties keep order). "" when none.
 *
 * GODOT DEFECT (comment only, copied as-is): the Godot comment says a random
 * Damage ("D6") sorts high via _fd_numeric_rank, but get_weapon_profile has
 * already averaged it to an int (RulesEngine.gd:8852, ceil((min+max)/2)), so
 * "D6" ranks as 4 and "D3" as 2. Behaviour is reproduced, not the comment.
 */
// GODOT DEFECT Y4-6 (copied; fix plan .llm/defect-fix-plan.md): _fd_numeric_rank ranks the averaged damage int, not the dice string.
export function pickFiringDeckWeapon(sp: ShootingPhase, weaponIds: readonly unknown[], board: Dict = sp.state): string {
  const tables = sp.env.tables;
  const eligible: string[] = [];
  for (const wid of weaponIds) {
    if (isOneShotWeapon(gdStr(wid), board, tables)) continue;
    if (isHazardousWeapon(gdStr(wid), board, tables)) continue;
    eligible.push(gdStr(wid));
  }
  if (eligible.length === 0) return '';
  // Prefer non-Pistol guns when the model has any (a Pistol is a fallback gun).
  let pool: string[] = [];
  for (const wid of eligible) if (!isPistolWeapon(wid, board, tables)) pool.push(wid);
  if (pool.length === 0) pool = eligible;
  // Plainest gun wins: lowest Damage, then lowest Strength; ties keep order.
  let best = '';
  let bestDmg = 1 << 30;
  let bestStr = 1 << 30;
  for (const wid of pool) {
    const prof = getWeaponProfile(wid, board, tables) as Dict;
    // GODOT DEFECT Y4-6 fixed (switch off): rank the datasheet's Damage string (damage_raw), so a random Damage ("D3", "D6")
    // ranks high, as the Godot comment intends (the auto pick is policy; 24.14 lets the player choose).
    const dmgKey = !godotDefect(sp.ctx, 'Y4-6') && hasKey(prof, 'damage_raw') ? 'damage_raw' : 'damage';
    const dmg = fdNumericRank(gdStr(hasKey(prof, dmgKey) ? prof[dmgKey] : '1'));
    const stg = fdNumericRank(gdStr(hasKey(prof, 'strength') ? prof.strength : '1'));
    if (best === '' || dmg < bestDmg || (dmg === bestDmg && stg < bestStr)) {
      best = wid;
      bestDmg = dmg;
      bestStr = stg;
    }
  }
  return best;
}

/** _fd_numeric_rank (ShootingPhase.gd:6588): an integer string by value, anything else 1 << 20. */
export function fdNumericRank(s: string): number {
  return isValidInt(s) ? toInt(s) : 1 << 20;
}

/**
 * _apply_firing_deck_loan (ShootingPhase.gd:6596-6616): mark each contributing
 * embarked unit as having shot and loan the weapons onto the transport, applied
 * out of band (PhaseManager.apply_state_changes -> sp.applyNow). Returns the
 * changes it applied (already applied: do NOT apply them again).
 */
export function applyFiringDeckLoan(sp: ShootingPhase, transportId: string, loans: readonly unknown[]): Change[] {
  const changes: Change[] = [];
  const marked: { [id: string]: boolean } = {};
  for (const loan of loans) {
    const embId = gdStr(dictOf(loan).unit_id ?? '');
    if (embId !== '' && !hasKey(marked, embId)) {
      marked[embId] = true;
      changes.push({ op: 'set', path: `units.${embId}.flags.has_shot`, value: true });
    }
  }
  changes.push({ op: 'set', path: `units.${transportId}.flags.firing_deck_weapons`, value: cloneStructured(loans) as unknown[] });
  // get_parent().apply_state_changes(changes)
  sp.applyNow(changes);
  // game_state_snapshot = GameState.state.duplicate(true): sp.state is the live state.
  return changes;
}

/** One row of FiringDeckDialog.available_weapons (scripts/FiringDeckDialog.gd:115-123). */
export interface FiringDeckOption {
  unit_id: string;
  unit_name: string;
  model_idx: number;
  model_id: string;
  weapon_name: string;
  weapon_id: string;
  weapon_profile: Dict;
}

/** What _show_firing_deck_dialog hands FiringDeckDialog.setup, plus the list it populates. */
export interface FiringDeckDialogSetup {
  transport_id: string;
  embarked_unit_ids: string[];
  firing_deck_capacity: number;
  available_weapons: FiringDeckOption[];
}

/**
 * _show_firing_deck_dialog (ShootingPhase.gd:6618-6633) + FiringDeckDialog.setup
 * / _populate_available_weapons (FiringDeckDialog.gd:62, 85-124): the data the
 * client's dialog shows. The UI part (popup) is the client's.
 */
export function firingDeckDialogSetup(sp: ShootingPhase, transportId: string): FiringDeckDialogSetup {
  const transport = sp.getUnit(transportId);
  const tData = dictOf(transport.transport_data ?? {});
  const firingDeckCapacity = gdInt(tData.firing_deck ?? 0);
  const embarkedUnits = arrOf(tData.embarked_units ?? []).map((e) => gdStr(e));
  return {
    transport_id: transportId,
    embarked_unit_ids: embarkedUnits,
    firing_deck_capacity: firingDeckCapacity,
    available_weapons: firingDeckAvailableWeapons(sp, embarkedUnits),
  };
}

/**
 * FiringDeckDialog._populate_available_weapons (FiringDeckDialog.gd:85-124):
 * ISS-071 (24.14) each embarked model offers its RANGED weapons (get_unit_weapons
 * is ranged-only), EXCLUDING [ONE SHOT]; units that already shot offer nothing.
 */
export function firingDeckAvailableWeapons(sp: ShootingPhase, embarkedUnitIds: readonly string[]): FiringDeckOption[] {
  const available: FiringDeckOption[] = [];
  const board = sp.state;
  const tables = sp.env.tables;
  for (const unitId of embarkedUnitIds) {
    const unit = sp.getUnit(unitId);
    if (Object.keys(unit).length === 0) continue;
    // Skip if unit has already shot
    if (gdBool(dictOf(unit.flags ?? {}).has_shot ?? false)) continue;
    const unitName = gdStr(dictOf(unit.meta).name ?? unitId);
    // Ranged-only weapon ids per model id.
    const modelWeapons = sp.unitWeapons(unitId);
    const models = arrOf(unit.models);
    for (let modelIdx = 0; modelIdx < models.length; modelIdx++) {
      const model = dictOf(models[modelIdx]);
      if (!gdBool(model.alive)) continue;
      const mid = gdStr(model.id ?? '');
      for (const weaponId of hasKey(modelWeapons, mid) ? modelWeapons[mid] : []) {
        // 24.14: exclude [ONE SHOT] weapons.
        if (isOneShotWeapon(weaponId, board, tables)) continue;
        const profile = getWeaponProfile(weaponId, board, tables) as Dict;
        available.push({
          unit_id: unitId,
          unit_name: unitName,
          model_idx: modelIdx,
          model_id: mid,
          weapon_name: gdStr(hasKey(profile, 'name') ? profile.name : weaponId),
          weapon_id: weaponId,
          weapon_profile: profile,
        });
      }
    }
  }
  return available;
}

/** FiringDeckDialog._model_already_has_selection (FiringDeckDialog.gd:262): ISS-071 one weapon per model. */
export function modelAlreadyHasSelection(selectedWeapons: readonly unknown[], unitId: string, modelIdx: number): boolean {
  for (const sel of selectedWeapons) {
    const s = dictOf(sel);
    if ((hasKey(s, 'unit_id') ? s.unit_id : '') === unitId && gdInt(hasKey(s, 'model_idx') ? s.model_idx : -1) === modelIdx) return true;
  }
  return false;
}

/**
 * FIRING_DECK_SELECT (the dialog's confirm): the guards FiringDeckDialog applies
 * before it emits models_selected — the toggle guards (_on_weapon_toggled
 * FiringDeckDialog.gd:190-219: one weapon per model, capacity) and the confirm
 * guard (_on_confirm_pressed :245: at least one), over rows the dialog offered
 * (_populate_available_weapons). Matching an offered row is by unit_id +
 * model_id + weapon_id (model_idx comes from that row when omitted).
 *
 * Payload: {selected_weapons: [{unit_id, model_id, weapon_id, model_idx?}]};
 * actor_unit_id is the transport (the active shooter awaiting the choice).
 */
export function validateFiringDeckSelect(sp: ShootingPhase, action: Action): Validation {
  const transportId = gdStr(action.actor_unit_id ?? '');
  if (transportId === '') return { valid: false, errors: ['Missing actor_unit_id'] };
  const transport = sp.getUnit(transportId);
  if (Object.keys(transport).length === 0) return { valid: false, errors: ['Unit not found'] };
  if (gdStr(sp.L.active_shooter_id ?? '') !== transportId) return { valid: false, errors: ['Unit is not the active shooter'] };
  const setup = firingDeckDialogSetup(sp, transportId);
  if (setup.firing_deck_capacity <= 0) return { valid: false, errors: ['Unit has no Firing Deck'] };
  const selected = arrOf(dictOf(action.payload).selected_weapons);
  if (selected.length === 0) return { valid: false, errors: ['Please select at least one model to shoot through the firing deck.'] };
  const accepted: Dict[] = [];
  for (const sel of selected) {
    const s = dictOf(sel);
    const row = setup.available_weapons.find((w) => w.unit_id === gdStr(s.unit_id ?? '') && w.model_id === gdStr(s.model_id ?? '') && w.weapon_id === gdStr(s.weapon_id ?? ''));
    if (row === undefined) return { valid: false, errors: [`Weapon ${gdStr(s.weapon_id ?? '')} on ${gdStr(s.unit_id ?? '')}:${gdStr(s.model_id ?? '')} cannot fire through the firing deck`] };
    if (modelAlreadyHasSelection(accepted, row.unit_id, row.model_idx)) return { valid: false, errors: ['Each embarked model may fire only ONE weapon through the firing deck (24.14).'] };
    if (accepted.length >= setup.firing_deck_capacity) {
      return { valid: false, errors: [`Maximum firing deck capacity reached.\nOnly ${setup.firing_deck_capacity} models can shoot through the firing deck.`] };
    }
    accepted.push({ unit_id: row.unit_id, model_idx: row.model_idx });
  }
  return { valid: true, errors: [] };
}

/**
 * _on_firing_deck_models_selected (ShootingPhase.gd:6635-6666), the
 * FIRING_DECK_SELECT action's process: record the choice in resolution_state,
 * loan the weapons (applied out of band, like Godot), resume targeting.
 * The result carries no changes: the loan was applied through sp.applyNow.
 */
export function firingDeckModelsSelected(sp: ShootingPhase, transportId: string, selectedWeapons: readonly unknown[]): ProcessResult {
  const L = sp.L;
  // Store the selected weapons as part of transport's temporary shooting state
  if (!hasKey(L.resolution_state, 'firing_deck_weapons')) L.resolution_state.firing_deck_weapons = {};
  L.resolution_state.firing_deck_weapons[transportId] = cloneStructured(selectedWeapons) as unknown[];
  // 24.14: the selected weapons are treated as being equipped by the TRANSPORT
  // model for this activation (synthetic hull bearers in get_unit_weapons).
  const loans: FiringDeckLoan[] = [];
  for (const weaponData of selectedWeapons) {
    const w = dictOf(weaponData);
    loans.push({
      unit_id: hasKey(w, 'unit_id') ? w.unit_id : '',
      model_id: hasKey(w, 'model_id') ? w.model_id : '',
      weapon_id: hasKey(w, 'weapon_id') ? w.weapon_id : '',
    });
  }
  applyFiringDeckLoan(sp, transportId, loans);
  // Resume the normal shooting flow so the loaned weapons appear in the weapon tree.
  const eligibleTargets = sp.eligibleTargets(transportId);
  sp.emit('unit_selected_for_shooting', { unit_id: transportId });
  sp.emit('targets_available', { unit_id: transportId, eligible_targets: eligibleTargets });
  sp.log(`Firing deck weapons selected for ${gdStr(dictOf(sp.getUnit(transportId).meta).name ?? transportId)}`);
  return createResult(true, [], '', { firing_deck_weapons: loans });
}

/**
 * _clear_firing_deck_loan (ShootingPhase.gd:6668-6680): the loan lasts for the
 * activation only (called from _process_complete_shooting_for_unit :6733).
 * Godot erases on GameState.state + the snapshot with no diff -> one remove diff.
 */
export function clearFiringDeckLoan(sp: ShootingPhase, transportId: string): void {
  const unit = sp.getUnit(transportId);
  if (Object.keys(unit).length === 0 || !hasKey(unit.flags ?? {}, 'firing_deck_weapons')) return;
  sp.applyNow([{ op: 'remove', path: `units.${transportId}.flags.firing_deck_weapons` }]);
}

// FightPhase.gd flows (checklist 2.15), statement for statement at edition 11:
// phase entry (174-371), selection through the FightSequencer (969-1102,
// 3370-3621), the global Pile In step (4082-4320), attack assignment and the
// one-shot melee resolution (1103-1626, 2489-2727), the end of an activation
// (2853-2990), the global Consolidate step (3222-3306, 4321-4453), END_FIGHT
// and the end-of-phase triggers (5291-5547), Counter-Offensive and Epic
// Challenge (5039-5290), Sweeping Advance / Acrobatic Escape (5635-6077).
//
// Members are rt.L (runtime.ts). Godot emits signals for the UI; the engine
// returns the same trigger_* result fields and a `decision_required` event.

import { godotDefect } from '../../engine/defects.ts';
import type { Change } from '../../core/diff.ts';
import type { ProcessResult } from '../../core/registry.ts';
import { completePhase } from '../../core/phase-machine.ts';
import { consumeWindowDiffs, openStratagemWindow, openStratagemWindowBothPlayers, openStratagemWindows } from '../../engine/windows/queue.ts';
import { getPendingStratagemWindowDecider } from '../../engine/windows/state.ts';
import type { WindowEntry } from '../../engine/windows/state.ts';
import type { DecisionKind } from '../../engine/events.ts';
import { onPhaseStart as uamPhaseStart, isOncePerBattleUsed, markOncePerBattleUsed } from '../../abilities/unit.ts';
import { counterOffensiveEligibleUnits, isCounterOffensiveAvailable, isEpicChallengeAvailable } from '../../stratagems/core/charge-fight.ts';
import { activeEffects, setActiveEffectsDiffs } from '../../stratagems/registry.ts';
import { useStratagem } from '../../stratagems/use.ts';
import { FLAG_PRECISION_MELEE } from '../../effects/vocabulary.ts';
import {
  afterFightResolved, canPass, eligibleToFight, eligibleUnits, FIGHT_DONE_FLAG, groupEligibleToFight, groupIsFightsFirst, hasEligible,
  isFightsFirst, markFought, nextSelection, passSelection, peekSelection, selectableUnits, selectToFight, sequencerBegin, snapshotStepStart, turnKey, unselectToFight,
} from '../../rules/fight-sequencer.ts';
import { attachedUnitComponentIds, attachedUnitTargetId, isAttachedCharacter } from '../../rules/attached.ts';
import { getMoveType } from '../../rules/movetypes/registry.ts';
import type { ConsolidationMove } from '../../rules/movetypes/fight-moves.ts';
import { resolveMeleeAttacks } from '../../attack/melee.ts';
import { getUnitMeleeWeapons } from '../../weapons/catalog.ts';
import { hasExtraAttacks, weaponDataHasExtraAttacks } from '../../weapons/keywords.ts';
import { generateWeaponId } from '../../data/loadout/stamping.ts';
import { averageDiceNotation } from '../../attack/preview.ts';
import { eligibleMeleeModelIndices, modelsEngagedWithTarget } from '../../rules/fight.ts';
import type { FightRt, Dict } from './runtime.ts';
import { FIGHT, assignedTargetName, STEP_ACTIVE, STEP_DONE, STEP_NOT_STARTED, flagsOf, get, gdInt, isEmpty, metaName, modelsOf, aliveModel, other, truthy } from './runtime.ts';
import {
  attachedCharIds, attachedDisplayName, attackingModelRefs, clearFightEligibilityStamps, eligibleMeleeTargets, eraseFlag, fightIsAttachedCharacter, foldedBoard, groupIds, hasKw,
  isUnitInCombat, meleeTargetsForComponent, moveChanges, moveGroupIds, movementsFromAction, payloadForModel, reachableMeleeTargetFor, rotationsFromAction, setEngagementFlags,
  stampFightEligibility, unitDestroyed, unitsInER, writeFlag, ownerOf,
} from './helpers.ts';
import { fodIntercept, fodRemove, fodRemoveAll, checkKillDiffs } from './kill.ts';
import { unported } from '../unported.ts';
import { stagedFightBegin, processRollDiceInteractive } from './staged.ts';
import { cloneStructured } from '../../core/structured-clone.ts';
import { emitMeleeCombatLogPerWeapon, emitVerboseMeleeCombatLog, meleeHeader, meleeResultLine } from './combat-log.ts';
import { profileOf } from '../../attack/env.ts';
import { cannotBeMoved } from '../../rules/immobile.ts';

export type Result = ProcessResult & Dict;

/** BasePhase/FightPhase.create_result */
export function createResult(success: boolean, changes: Change[] = [], error = '', extra: Dict = {}): Result {
  if (!success) return { success: false, phase: FIGHT, error };
  return { success: true, phase: FIGHT, changes, ...extra };
}

function decision(rt: FightRt, kind: DecisionKind, player: number, data: Dict): void {
  rt.tx.emit({ type: 'decision_required', kind, player, data: cloneStructured(data) });
}

/**
 * Engine-only member (not a FightPhase var; phase_state is outside both hashes): the EPIC CHALLENGE
 * offer still open. Godot drives the decision through the epic_challenge_opportunity signal
 * (AIPlayer._on_epic_challenge_opportunity, FightController's dialog) and keeps no state for it;
 * the engine keeps the offer so get_available_actions can present USE / DECLINE_EPIC_CHALLENGE.
 */
export const EPIC_PENDING = '_epic_challenge_pending';

/**
 * The CHARACTER parts of an Attached unit that may take the EPIC CHALLENGE, the likeliest first: engaged, then the strongest
 * melee weapon (attacks x damage).
 */
export function epicCharacters(rt: FightRt, unitId: string): string[] {
  const worth = (cid: string): number => {
    const u = rt.unit(cid);
    const melee = ((get(get(u, 'meta', {}), 'weapons', []) ?? []) as Dict[]).filter((w) => String(get(w, 'type', '')).toLowerCase() === 'melee');
    const blow = Math.max(0, ...melee.map((w) => averageDiceNotation(String(get(w, 'attacks', '1'))) * averageDiceNotation(String(get(w, 'damage', '1')))));
    return blow + (eligibleMeleeModelIndices(u, rt.state).length > 0 ? 1e6 : 0);
  };
  return groupIds(rt, unitId).filter((cid) => hasKw(rt.unit(cid), 'CHARACTER') && modelsOf(rt.unit(cid)).some(aliveModel)).sort((a, b) => worth(b) - worth(a));
}

/** The offer's extra field when the player has a choice (15.03 "Select one CHARACTER model in your unit"). */
function epicChoice(rt: FightRt, unitId: string): Dict {
  const ids = godotDefect(rt.ctx, 'EPIC-ONE-MODEL') ? [] : epicCharacters(rt, unitId); // GODOT DEFECT EPIC-ONE-MODEL fixed
  return ids.length > 1 ? { epic_challenge_characters: ids.map((id) => ({ unit_id: id, name: metaName(rt.unit(id), id) })) } : {};
}

function offerEpicChallenge(rt: FightRt, unitId: string, player: number): void {
  const choice = epicChoice(rt, unitId);
  (rt.L as unknown as Dict)[EPIC_PENDING] = { unit_id: unitId, player, ...choice };
  decision(rt, 'epic_challenge', player, { unit_id: unitId, ...choice });
}

function closeEpicChallenge(rt: FightRt): void {
  delete (rt.L as unknown as Dict)[EPIC_PENDING];
}

/** Run the window framework with the members flushed, then pick up whatever it wrote. */
function windows<T>(rt: FightRt, f: () => T): T {
  rt.flush();
  const r = f();
  rt.reload();
  return r;
}

const seqOf = (rt: FightRt) => rt.L.sequencer_11e;

// ════════════════════════════════════════════════════════════════════════
// PHASE ENTRY (174-371)
// ════════════════════════════════════════════════════════════════════════

/** FightPhase._on_phase_enter (after BasePhase.enter_phase's codex sites). */
export function onPhaseEnter(rt: FightRt): void {
  rt.log('Entering Fight Phase');
  // fresh members: the section was just reset to FIGHT_DEFAULT
  rt.apply(clearFightEligibilityStamps(rt));
  uamPhaseStart(rt.ctx, rt.state, rt.tx, FIGHT);
  // WP-M4c FEARSOME ASSAULT (SMAbilitiesC.on_fight_phase_start): battle-shock rolls, codex.
  // GODOT DEFECT Y6-1: its Godot body draws RulesEngine.make_rng() BEFORE any faction check (SMAbilitiesC.gd:979), so every
  // game — codex-free too — consumes one test seed here. Without a registered body, draw it at the site.
  if (rt.ctx.codex.has('on_fight_phase_start')) rt.apply(rt.ctx.codex.concat('on_fight_phase_start', rt.env) as Change[]);
  else rt.makeRng();
  // Codex: Orks (11e) Wurrband — Visions of Violence (OrkDetachments11e.fight_start_window_entries).
  const fs = rt.ctx.codex.has('fight_start_window_entries') ? (rt.ctx.codex.concat('fight_start_window_entries', rt.env, rt.activePlayer()) as WindowEntry[]) : [];
  if (fs.length > 0 && windows(rt, () => openStratagemWindows(rt.w, fs, '_ork11e_resume_after_fight_start', {}))) {
    rt.log('Waiting for the start-of-Fight-phase psychic ability decision (Visions of Violence)');
    return;
  }
  initializeFightSequence(rt);
  checkForCombats(rt);
}

/** _ork11e_resume_after_fight_start */
export function ork11eResumeAfterFightStart(rt: FightRt): Result {
  initializeFightSequence(rt);
  checkForCombats(rt);
  return createResult(true, []);
}

/** _initialize_fight_sequence */
export function initializeFightSequence(rt: FightRt): void {
  rt.log(() => `Checking ${Object.keys(rt.units()).length} units for combat eligibility`);
  rt.L.current_selecting_player = other(rt.activePlayer());
  // Perf scope: up to setEngagementFlags only phase_state.fight and unit flags are written.
  rt.engagementScope(() => {
    const begun = sequencerBegin(rt.moveEnv, rt.state, rt.activePlayer());
    const ns = nextSelection(rt.moveEnv, begun, rt.state);
    rt.L.sequencer_11e = ns.state;
    if (!ns.selection.done) rt.L.current_selecting_player = ns.selection.player;
    rt.log(() => `[11e] FightSequencer: ${ns.selection.step} step, Player ${ns.selection.player} picks from ${gdArr(ns.selection.candidates)}`);
    stampFightEligibility(rt);
    rt.log('=== FIGHT PHASE INITIALIZATION ===');
    rt.log(() => `Active Player: ${rt.activePlayer()}`);
    rt.log(() => `Selecting Player (starts first): ${rt.L.current_selecting_player}`);
    setEngagementFlags(rt);
  });
  startFightPhaseAfterStartRules(rt);
}

/** _start_fight_phase_after_start_rules: the fight_phase_start windows, then the Pile In step. */
export function startFightPhaseAfterStartRules(rt: FightRt): Result {
  if (!rt.L._fight_phase_start_window_opened) {
    rt.L._fight_phase_start_window_opened = true;
    if (windows(rt, () => openStratagemWindowBothPlayers(rt.w, 'fight_phase_start', { phase: 'fight' }, '_resume_after_fight_phase_start_window'))) {
      rt.log(() => `[11e 12.01] start of the Fight phase — waiting for Player ${getPendingStratagemWindowDecider(rt.state)}'s fight_phase_start decision`);
      return createResult(true, consumeWindowDiffs(rt.w));
    }
  }
  const startDiffs = consumeWindowDiffs(rt.w);
  const res = beginPileInStep(rt);
  if (startDiffs.length > 0) res.changes = [...startDiffs, ...((res.changes ?? []) as Change[])];
  return res;
}

/** _resume_after_fight_phase_start_window */
export function resumeAfterFightPhaseStartWindow(rt: FightRt): Result {
  rt.log('[11e 12.01] fight_phase_start windows answered — the Pile In step begins');
  return beginPileInStep(rt);
}

/** _check_for_combats (log only) */
function checkForCombats(rt: FightRt): void {
  const c = combatants(rt);
  if (c.length === 0) rt.log('No units in combat, ready to end fight phase');
  else rt.log(() => `Found ${c.length} unit(s) in combat`);
}

/** _combatants_11e: still-eligible first, then already-fought (attached characters folded). */
export function combatants(rt: FightRt): string[] {
  return rt.engagementScope(() => combatantsIn(rt));
}

function combatantsIn(rt: FightRt): string[] {
  const out: string[] = [];
  const seq = seqOf(rt);
  if (seq === null) return out;
  for (const uid of Object.keys(rt.units())) {
    if (isAttachedCharacter(uid, rt.state)) continue;
    if (groupEligibleToFight(rt.moveEnv, seq, uid, rt.state)) out.push(uid);
  }
  for (const uid of rt.L.units_that_fought as string[]) {
    if (isAttachedCharacter(uid, rt.state)) continue;
    if (!out.includes(uid)) out.push(uid);
  }
  return out;
}

// ════════════════════════════════════════════════════════════════════════
// FIGHT SELECTION (FightSequencer, 12.04)
// ════════════════════════════════════════════════════════════════════════

function subphaseString(rt: FightRt): string {
  const seq = seqOf(rt);
  return seq !== null && seq.step === 'fights_first' ? 'FIGHTS_FIRST' : 'REMAINING_COMBATS';
}

function fightsFirstUnits(rt: FightRt): Dict {
  const d: Dict = { '1': [], '2': [] };
  const seq = seqOf(rt);
  if (seq !== null) {
    d['1'] = eligibleUnits(rt.moveEnv, seq, rt.state, 1, true);
    d['2'] = eligibleUnits(rt.moveEnv, seq, rt.state, 2, true);
  }
  return d;
}

function remainingUnits(rt: FightRt): Dict {
  const d: Dict = { '1': [], '2': [] };
  const seq = seqOf(rt);
  if (seq !== null) {
    for (const pk of ['1', '2']) {
      d[pk] = eligibleUnits(rt.moveEnv, seq, rt.state, Number(pk), false).filter((u) => !groupIsFightsFirst(rt.moveEnv, u, rt.state));
    }
  }
  return d;
}

/** _fight_group_melee_weapons: the chosen unit's keys plain, attached characters' prefixed "<id>:". Stamps loadouts like Godot. */
function groupMeleeWeapons(rt: FightRt, unitId: string): Dict {
  const out: Dict = cloneStructured(getUnitMeleeWeapons(unitId, rt.state, rt.loadout));
  for (const cid of attachedCharIds(rt, unitId)) {
    const cw = getUnitMeleeWeapons(cid, rt.state, rt.loadout);
    for (const k of Object.keys(cw)) out[`${cid}:${k}`] = cw[k];
  }
  return out;
}

/** _get_eligible_units_for_selection */
function eligibleUnitsForSelection(rt: FightRt): Dict {
  const eligible: Dict = {};
  const seq = seqOf(rt);
  if (seq === null) return eligible;
  const onlyFf = seq.step === 'fights_first';
  for (const uid of selectableUnits(rt.moveEnv, seq, rt.state, rt.L.current_selecting_player, onlyFf)) {
    if (isEmpty(rt.unit(uid))) continue;
    eligible[uid] = { name: attachedDisplayName(rt, uid), weapons: groupMeleeWeapons(rt, uid), targets: eligibleMeleeTargets(rt, uid) };
  }
  return eligible;
}

function dialogData(rt: FightRt, eligible: Dict): Dict {
  const seq = seqOf(rt);
  return {
    current_subphase: subphaseString(rt),
    selecting_player: rt.L.current_selecting_player,
    eligible_units: eligible,
    fights_first_units: fightsFirstUnits(rt),
    remaining_units: remainingUnits(rt),
    fights_last_units: { '1': [], '2': [] },
    units_that_fought: [...(rt.L.units_that_fought as string[])],
    can_pass: seq !== null && canPass(rt.moveEnv, seq, rt.state, rt.L.current_selecting_player),
  };
}

/** _build_fight_selection_dialog_data_internal (no player switch) */
export function buildFightSelectionDialogDataInternal(rt: FightRt): Dict {
  return rt.engagementScope(() => {
    rt.log('=== REQUESTING FIGHT SELECTION ===');
    const eligible = eligibleUnitsForSelection(rt);
    rt.log(() => `Eligible Units: ${Object.keys(eligible).length}`);
    return dialogData(rt, eligible);
  });
}

/** _build_fight_selection_dialog_data: switches to the opponent when the picker has nothing; {} when the Fight step is over. */
export function buildFightSelectionDialogData(rt: FightRt): Dict {
  // Perf scope: reads, phase_state.fight members and the lazy loadout stamps only.
  return rt.engagementScope(() => buildFightSelectionDialogDataIn(rt));
}

function buildFightSelectionDialogDataIn(rt: FightRt): Dict {
  rt.log('=== REQUESTING FIGHT SELECTION ===');
  rt.log(() => `Current Subphase: ${subphaseString(rt)}`);
  rt.log(() => `Selecting Player: ${rt.L.current_selecting_player}`);
  let eligible = eligibleUnitsForSelection(rt);
  rt.log(() => `Eligible Units: ${Object.keys(eligible).length}`);
  if (Object.keys(eligible).length === 0) {
    rt.log(() => `No eligible units for Player ${rt.L.current_selecting_player}, switching...`);
    switchSelectingPlayer(rt);
    eligible = eligibleUnitsForSelection(rt);
    rt.log(() => `After switch, Player ${rt.L.current_selecting_player} has ${Object.keys(eligible).length} eligible units`);
    if (Object.keys(eligible).length === 0) {
      rt.log('Still no eligible units — Fight step complete');
      return {};
    }
  }
  return dialogData(rt, eligible);
}

/** _emit_fight_selection_required */
function emitFightSelectionRequired(rt: FightRt): void {
  const d = buildFightSelectionDialogData(rt);
  if (!isEmpty(d)) {
    rt.L._pending_fight_selection_data = d;
    decision(rt, 'fight_selection', rt.L.current_selecting_player, d);
  }
}

/** _switch_selecting_player: after_fight_resolved, then next_selection. */
export function switchSelectingPlayer(rt: FightRt): void {
  const seq = seqOf(rt);
  if (seq === null) return;
  const { s1, ns } = rt.engagementScope(() => {
    const s1 = afterFightResolved(rt.moveEnv, seq, rt.state);
    return { s1, ns: nextSelection(rt.moveEnv, s1, rt.state) };
  });
  rt.L.sequencer_11e = ns.state;
  if (!ns.selection.done) {
    rt.L.current_selecting_player = ns.selection.player;
    rt.log(() => `[11e] Next: Player ${ns.selection.player} picks in the ${ns.selection.step} step (${gdArr(ns.selection.candidates)})`);
  } else {
    rt.L.sequencer_11e = ns.state;
  }
}

function triggerFightSelection(rt: FightRt, result: Result, data: Dict, pending: boolean): Result {
  if (pending) rt.L._pending_fight_selection_data = data;
  decision(rt, 'fight_selection', gdInt(data.selecting_player), data);
  result.trigger_fight_selection = true;
  result.fight_selection_data = data;
  return result;
}

/** SELECT_FIGHTER */
export function processSelectFighter(rt: FightRt, action: Dict): Result {
  // GODOT DEFECT Y6-2: _validate_select_fighter calls sequencer_11e.next_selection(), which advances
  // picker / step — validation mutates phase state. A TS validator cannot write, so it is mirrored here.
  if (rt.L.sequencer_11e !== null) rt.L.sequencer_11e = nextSelection(rt.moveEnv, rt.L.sequencer_11e, rt.state).state;
  rt.L.active_fighter_id = String(action.unit_id);
  const fid = rt.L.active_fighter_id;
  for (const gid of groupIds(rt, fid)) rt.L._ork11e_selected_to_fight[gid] = true;
  const seq = seqOf(rt);
  if (seq !== null) {
    const ft = selectToFight(rt.moveEnv, seq, fid, rt.state);
    rt.L.sequencer_11e = ft.state;
    rt.log(() => `[11e] ${fid} selected to fight — types: ${gdArr(ft.fight_types)}`);
    stampFightEligibility(rt);
  }
  rt.log(() => `Player ${rt.L.current_selecting_player} selects ${metaName(rt.unit(fid), fid)} to fight`);
  // FactionAbilityManager.process_try_dat_button: the 10e Dread Mob rule; returns at edition 11.
  const fighterOwner = gdInt(get(rt.unit(fid), 'owner', rt.L.current_selecting_player));
  const stfCtx = { phase: 'fight', unit_id: fid };
  if (windows(rt, () => openStratagemWindow(rt.w, fighterOwner, 'unit_selected_to_fight', stfCtx, '_resume_after_selected_to_fight_window'))) {
    rt.log(() => `Waiting for Player ${fighterOwner}'s unit_selected_to_fight stratagem decision for ${fid}`);
    return createResult(true, consumeWindowDiffs(rt.w));
  }
  const after = afterSelectedToFightWindows(rt, fid);
  const sync = consumeWindowDiffs(rt.w);
  if (sync.length > 0) after.changes = [...sync, ...((after.changes ?? []) as Change[])];
  return after;
}

/** _resume_after_selected_to_fight_window */
export function resumeAfterSelectedToFightWindow(rt: FightRt, ctx: Dict): Result {
  return afterSelectedToFightWindows(rt, String(get(ctx, 'unit_id', rt.L.active_fighter_id)));
}

/** _after_selected_to_fight_windows: Epic Challenge, then the fight moves. */
function afterSelectedToFightWindows(rt: FightRt, fighterId: string): Result {
  rt.L.active_fighter_id = fighterId;
  const epic = isEpicChallengeAvailable(rt.ctx, rt.state, rt.L.current_selecting_player, fighterId);
  if (epic.available) {
    rt.log(() => `EPIC CHALLENGE available for ${fighterId} (CHARACTER unit)`);
    offerEpicChallenge(rt, fighterId, rt.L.current_selecting_player);
    return createResult(true, [], '', { trigger_epic_challenge: true, epic_challenge_unit_id: fighterId, epic_challenge_player: rt.L.current_selecting_player, ...epicChoice(rt, fighterId) });
  }
  return proceedToFightMoves(rt, fighterId);
}

/** CANCEL_FIGHTER_SELECTION */
export function processCancelFighterSelection(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', rt.L.active_fighter_id));
  closeEpicChallenge(rt);
  rt.log(() => `[11e 12.04] Activation of ${metaName(rt.unit(uid), uid)} cancelled before any attacks — back to fighter selection`);
  rt.L.active_fighter_id = '';
  for (const gid of groupIds(rt, uid)) delete rt.L._ork11e_selected_to_fight[gid];
  rt.L.selected_weapon_id = '';
  rt.L.pending_attacks = [];
  rt.L.confirmed_attacks = [];
  rt.L.resolution_state = {};
  if (rt.L.overrun_pile_in_unit_11e === uid) rt.L.overrun_pile_in_unit_11e = '';
  const seq = seqOf(rt);
  if (seq !== null) {
    rt.L.sequencer_11e = unselectToFight(seq, uid, rt.state);
    rt.L.current_selecting_player = gdInt(get(rt.unit(uid), 'owner', rt.L.current_selecting_player));
  }
  emitFightSelectionRequired(rt);
  return createResult(true, []);
}

/** SELECT_MELEE_WEAPON */
export function processSelectMeleeWeapon(rt: FightRt, action: Dict): Result {
  rt.L.selected_weapon_id = String(get(action, 'weapon_id', ''));
  eligibleMeleeTargets(rt, String(get(action, 'unit_id', '')));
  rt.log(() => `Selected weapon ${rt.L.selected_weapon_id} for ${String(get(action, 'unit_id', ''))}`);
  return createResult(true, []);
}

/**
 * _proceed_to_fight_moves: a normal fight (12.05) goes straight to attacks; an
 * OVERRUN fight (12.06: unengaged now, or not engaged at the start of the Fight
 * step) first gets ONE additional pile-in move per phase.
 */
export function proceedToFightMoves(rt: FightRt, unitId: string): Result {
  let overrun = false;
  const seq = seqOf(rt);
  if (seq !== null) {
    let engagedNow = false;
    let engagedAtStart = false;
    for (const cid of attachedUnitComponentIds(unitId, rt.state)) {
      if (rt.eng.isUnitEngaged(String(cid), rt.state)) engagedNow = true;
      if (truthy(get(seq.engaged_at_step_start, String(cid), false))) engagedAtStart = true;
    }
    overrun = !engagedNow || !engagedAtStart;
    rt.log(() => `[11e 12.05/12.06] ${unitId} fight check — Attached unit engaged now: ${engagedNow}, at step start: ${engagedAtStart}`);
  }
  if (truthy(get(flagsOf(rt.unit(unitId)), 'overrun_pile_in_made_this_phase', false))) overrun = false;
  if (cannotBeMoved(rt.ctx, rt.unit(unitId))) overrun = false;
  if (overrun) {
    rt.L.overrun_pile_in_unit_11e = unitId;
    writeFlag(rt, unitId, 'selected_for_overrun_fight', true);
    rt.log(() => `[11e 12.06] ${unitId} makes an OVERRUN fight — one additional pile-in move`);
    decision(rt, 'pile_in', gdInt(get(rt.unit(unitId), 'owner', 0)), { unit_id: unitId, max_distance: 3.0 });
    return createResult(true, [], '', { trigger_pile_in: true, pile_in_unit_id: unitId, pile_in_distance: 3.0 });
  }
  return requestAttackAssignment(rt, unitId, createResult(true, []));
}

/** _request_attack_assignment */
export function requestAttackAssignment(rt: FightRt, unitId: string, result: Result): Result {
  const pending = (result.changes ?? []) as Change[];
  if (pending.length > 0) rt.apply(pending);
  const targets = eligibleMeleeTargets(rt, unitId);
  // FIGHT-SKIP fixed: a unit without a usable melee weapon "just makes no attacks and then the fight type is resolved" (12.04 FAQ);
  // nobody has to skip it
  if (Object.keys(targets).length === 0 || (!godotDefect(rt.ctx, 'FIGHT-SKIP') && legalStrikes(rt, unitId).length === 0)) { // GODOT DEFECT FIGHT-SKIP fixed
    rt.log(() => `[11e] ${unitId} has ${Object.keys(targets).length === 0 ? 'no enemies within Engagement Range' : 'no melee weapon to strike with'} after its fight moves — no attacks possible, activation ends`);
    {
      // GameEventLog.add_combat_result (FightPhase.gd:1216)
      const u = rt.unit(unitId);
      meleeResultLine(rt.ctx, `P${gdInt(get(u, 'owner', rt.currentPlayer()))}: ${metaName(u, unitId)} — ${Object.keys(targets).length === 0 ? 'no enemies in engagement range' : 'nothing to strike with'}, fight ends without attacks`);
    }
    return finishFightActivation(rt, result);
  }
  decision(rt, 'attack_assignment', gdInt(get(rt.unit(unitId), 'owner', 0)), { unit_id: unitId, targets });
  result.trigger_attack_assignment = true;
  result.attack_unit_id = unitId;
  result.attack_targets = targets;
  return result;
}

// ════════════════════════════════════════════════════════════════════════
// PILE IN (12.02-12.03 step; 12.06 overrun move)
// ════════════════════════════════════════════════════════════════════════

/** _pile_in_eligible_units_11e */
export function pileInEligibleUnits(rt: FightRt, player: number): string[] {
  const out: string[] = [];
  const tmpl = getMoveType('pile_in');
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    if (fightIsAttachedCharacter(rt, uid)) continue;
    if (rt.L.units_that_piled_in[uid]) continue;
    if (hasKw(unit, 'AIRCRAFT')) continue;
    let anyAlive = false;
    for (const gid of moveGroupIds(rt, uid)) {
      if (modelsOf(rt.unit(gid)).some(aliveModel)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive || tmpl === null) continue;
    let ge = false;
    for (const gid of moveGroupIds(rt, uid)) {
      if (tmpl.eligible(rt.moveEnv, gid, rt.state).eligible) {
        ge = true;
        break;
      }
    }
    if (!ge) continue;
    out.push(uid);
  }
  return out;
}

/** _begin_pile_in_step_11e */
export function beginPileInStep(rt: FightRt): Result {
  rt.L.pile_in_step_11e = STEP_ACTIVE;
  rt.L.pile_in_done_players_11e = {};
  rt.L.piling_in_player_11e = rt.activePlayer();
  rt.log(() => `[11e 12.02] PILE IN step begins — Player ${rt.L.piling_in_player_11e} (active) first`);
  rt.tx.emit({ type: 'subphase_transition', from: 'START_OF_FIGHT_PHASE', to: 'PILE_IN' });
  return advancePileInStep(rt, createResult(true, []));
}

/** _advance_pile_in_step_11e */
export function advancePileInStep(rt: FightRt, result: Result): Result {
  // Perf scope: reads, decisions, phase_state.fight members and unit flags only.
  return rt.engagementScope(() => advancePileInStepIn(rt, result));
}

function advancePileInStepIn(rt: FightRt, result: Result): Result {
  for (;;) {
    const p = rt.L.piling_in_player_11e;
    const eligible = pileInEligibleUnits(rt, p);
    if (eligible.length > 0 && !rt.L.pile_in_done_players_11e[String(p)]) {
      rt.L.current_selecting_player = p;
      const data = buildPileInStepData(rt, eligible);
      rt.L._pending_pile_in_step_data = data;
      decision(rt, 'pile_in', p, data);
      result.trigger_pile_in_selection = true;
      result.pile_in_selection_data = data;
      return result;
    }
    if (!rt.L.pile_in_done_players_11e[String(p)]) {
      rt.L.pile_in_done_players_11e[String(p)] = true;
      rt.log(() => `[11e 12.02] Player ${p}'s pile-in half complete`);
    }
    const o = other(p);
    if (!rt.L.pile_in_done_players_11e[String(o)]) {
      rt.L.piling_in_player_11e = o;
      continue;
    }
    rt.L.pile_in_step_11e = STEP_DONE;
    rt.L._pending_pile_in_step_data = {};
    rt.log('[11e 12.02] PILE IN step complete — the Fight step begins (12.04)');
    rt.tx.emit({ type: 'subphase_transition', from: 'PILE_IN', to: 'FIGHT' });
    let seq = seqOf(rt);
    if (seq !== null) {
      seq = snapshotStepStart(rt.moveEnv, seq, rt.state);
      rt.L.sequencer_11e = seq;
      const ids = Object.keys(seq.engaged_at_step_start).filter((k) => seq!.engaged_at_step_start[k]);
      rt.log(() => `[11e 12.04] Fight step engagement snapshot (after Pile In): ${gdArr(ids)}`);
      stampFightEligibility(rt);
    }
    seq = seqOf(rt);
    if (seq !== null) {
      const ns = nextSelection(rt.moveEnv, seq, rt.state);
      rt.L.sequencer_11e = ns.state;
      if (!ns.selection.done) rt.L.current_selecting_player = ns.selection.player;
    }
    const d = buildFightSelectionDialogData(rt);
    if (!isEmpty(d)) return triggerFightSelection(rt, result, d, true);
    return result;
  }
}

/** _build_pile_in_step_data_11e */
export function buildPileInStepData(rt: FightRt, eligible: string[]): Dict {
  const units: Dict = {};
  for (const uid of eligible) {
    let engaged = false;
    for (const gid of moveGroupIds(rt, uid)) {
      if (rt.eng.isUnitEngaged(gid, rt.state)) {
        engaged = true;
        break;
      }
    }
    units[uid] = { name: attachedDisplayName(rt, uid), engaged, attached_characters: attachedCharIds(rt, uid) };
  }
  return { piling_in_player: rt.L.piling_in_player_11e, eligible_units: units, piled_in_units: Object.keys(rt.L.units_that_piled_in), done_players: Object.keys(rt.L.pile_in_done_players_11e).map(Number) };
}

/** PILE_IN */
export function processPileIn(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', get(action, 'actor_unit_id', '')));
  const changes = moveChanges(rt, uid, movementsFromAction(action), rotationsFromAction(action), 'PILE_IN');
  rt.L.units_that_piled_in[uid] = true;
  for (const cid of attachedCharIds(rt, uid)) rt.L.units_that_piled_in[cid] = true;
  rt.log(() => `Unit ${uid} piled in`);
  if (rt.L.pile_in_step_11e === STEP_ACTIVE) {
    rt.apply(changes);
    stampFightEligibility(rt);
    return advancePileInStep(rt, createResult(true, changes));
  }
  if (uid === rt.L.overrun_pile_in_unit_11e) {
    rt.L.overrun_pile_in_unit_11e = '';
    writeFlag(rt, uid, 'overrun_pile_in_made_this_phase', true);
    rt.apply(changes);
    stampFightEligibility(rt);
  }
  return requestAttackAssignment(rt, uid, createResult(true, changes));
}

/** END_PILE_IN */
export function processEndPileIn(rt: FightRt): Result {
  rt.L.pile_in_done_players_11e[String(rt.L.piling_in_player_11e)] = true;
  rt.log(() => `[11e 12.02] Player ${rt.L.piling_in_player_11e} ends their pile-in half`);
  return advancePileInStep(rt, createResult(true, []));
}

// ════════════════════════════════════════════════════════════════════════
// ATTACKS
// ════════════════════════════════════════════════════════════════════════

/** _normalize_model_refs: "m3" -> "3". */
function normalizeModelRefs(models: unknown[]): string[] {
  return (models ?? []).map((e) => {
    const s = String(e);
    return s.startsWith('m') && /^[+-]?\d+$/.test(s.substring(1)) ? s.substring(1) : s;
  });
}

/** _find_one_weapon_rule_conflict */
export function findOneWeaponRuleConflict(rt: FightRt, weaponId: string, attackingModels: unknown[], attackerUnitId = ''): string {
  const attackerId = attackerUnitId !== '' ? attackerUnitId : rt.L.active_fighter_id;
  // the attacker's own weapon (D-CAT-2): another datasheet's weapon of that name may have [EXTRA ATTACKS] where this one has not
  if (hasExtraAttacks(weaponId, rt.state, rt.attackEnv.tables, attackerId)) return '';
  const nm = normalizeModelRefs(attackingModels);
  for (const p of rt.L.pending_attacks as Dict[]) {
    const pw = String(get(p, 'weapon', ''));
    if (pw === '') continue;
    if (String(get(p, 'attacker', rt.L.active_fighter_id)) !== attackerId) continue;
    if (hasExtraAttacks(pw, rt.state, rt.attackEnv.tables, attackerId)) continue;
    const pm = normalizeModelRefs((get(p, 'models', []) ?? []) as unknown[]);
    if (nm.length === 0 || pm.length === 0) return pw;
    for (const m of nm) if (pm.includes(m)) return pw;
  }
  return '';
}

/** ASSIGN_ATTACKS */
export function processAssignAttacks(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  const tid = String(get(action, 'target_id', ''));
  const wid = String(get(action, 'weapon_id', ''));
  const models = attackingModelRefs(rt, uid, (get(action, 'attacking_models', []) ?? []) as unknown[]);
  const conflict = findOneWeaponRuleConflict(rt, wid, models, uid);
  if (conflict !== '') {
    rt.log(() => `REJECTED assignment ${wid} → ${tid}: each model fights with only ONE melee weapon per activation ('${conflict}' already assigned)`);
    rt.ctx.logger.warn(`[FightPhase] One-weapon rule: dropped ${wid} for ${uid} — '${conflict}' already assigned`);
    return createResult(true, []);
  }
  rt.L.pending_attacks.push({ attacker: uid, target: tid, weapon: wid, models: cloneStructured(models) });
  rt.log(() => `Assigned ${wid} attacks to ${tid}`);
  return createResult(true, []);
}

/** CONFIRM_AND_RESOLVE_ATTACKS */
export function processConfirmAndResolveAttacks(rt: FightRt): Result {
  rt.L.confirmed_attacks = cloneStructured(rt.L.pending_attacks);
  rt.L._sw11e_fought_assignments = cloneStructured(rt.L.confirmed_attacks);
  rt.L._sw11e_dice_mark = rt.L.dice_log.length;
  rt.L.pending_attacks = [];
  autoInjectExtraAttacksWeapons(rt);
  autoAssignUnassignedModels(rt);
  splitWholeUnitPicks(rt);
  // _show_mathhammer_predictions: a log line only (Mathhammer.analytic_forecast); not ported (model/ owns it).
  rt.log(() => `Attack assignments confirmed for ${rt.L.active_fighter_id} - ready to roll dice!`);
  const etf = enemyTargetsUnitFightTargets(rt);
  if (etf.length > 0) {
    const fo = gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', rt.L.current_selecting_player));
    const decider = other(fo);
    const ectx = { phase: 'fight', attacker_unit_id: rt.L.active_fighter_id, target_unit_ids: etf };
    if (windows(rt, () => openStratagemWindow(rt.w, decider, 'enemy_targets_unit_fight', ectx, '_resume_after_enemy_targets_fight_window'))) {
      rt.log(() => `Waiting for Player ${decider}'s enemy_targets_unit_fight stratagem decision (${rt.L.active_fighter_id} attacks ${gdArr(etf)})`);
      return createResult(true, consumeWindowDiffs(rt.w));
    }
  }
  return createResult(true, consumeWindowDiffs(rt.w));
}

/** _enemy_targets_unit_fight_targets */
function enemyTargetsUnitFightTargets(rt: FightRt): string[] {
  const out: string[] = [];
  const fo = gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', 0));
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    const tid = String(get(a, 'target', ''));
    if (tid === '' || isEmpty(rt.unit(tid))) continue;
    const head = String(attachedUnitTargetId(tid, rt.state));
    if (gdInt(get(rt.unit(head), 'owner', 0)) === fo) continue;
    if (!out.includes(head)) out.push(head);
  }
  return out;
}

/** _auto_inject_extra_attacks_weapons: [EXTRA ATTACKS] weapons of every component swing too. */
function autoInjectExtraAttacksWeapons(rt: FightRt): void {
  if (rt.L.active_fighter_id === '') return;
  for (const mid of groupIds(rt, rt.L.active_fighter_id)) autoInjectExtraAttacksForUnit(rt, mid);
}

function autoInjectExtraAttacksForUnit(rt: FightRt, fighterId: string): void {
  const unit = rt.unit(fighterId);
  if (isEmpty(unit)) return;
  const ea: Dict[] = [];
  for (const w of (get(get(unit, 'meta', {}), 'weapons', []) ?? []) as Dict[]) {
    if (String(get(w, 'type', '')).toLowerCase() === 'melee' && weaponDataHasExtraAttacks(w)) ea.push(w);
  }
  if (ea.length === 0) return;
  const assigned: Dict = {};
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    if (String(get(a, 'attacker', rt.L.active_fighter_id)) !== fighterId) continue;
    assigned[String(get(a, 'weapon', ''))] = true;
  }
  let target = '';
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    if (String(get(a, 'attacker', rt.L.active_fighter_id)) === fighterId && String(get(a, 'target', '')) !== '') {
      target = String(get(a, 'target', ''));
      break;
    }
  }
  if (target === '' && rt.L.confirmed_attacks.length > 0) target = String(get(rt.L.confirmed_attacks[0], 'target', ''));
  if (target !== '') {
    const t2 = reachableMeleeTargetFor(rt, fighterId, target);
    if (t2 !== target) rt.log(() => `[19.03] ${fighterId} is not engaged with ${target} — its Extra Attacks swing at ${t2 !== '' ? t2 : 'nothing'}`);
    target = t2;
  }
  for (const w of ea) {
    const name = String(get(w, 'name', 'Unknown'));
    const wid = generateWeaponId(name, String(get(w, 'type', '')));
    if (assigned[wid]) {
      rt.debug(() => `[FightPhase] T3-3: Extra Attacks weapon '${name}' already assigned, skipping`);
      continue;
    }
    if (target === '') {
      rt.debug(() => `[FightPhase] T3-3: No target available for Extra Attacks weapon '${name}'`);
      continue;
    }
    rt.L.confirmed_attacks.push({ attacker: fighterId, weapon: wid, target });
    rt.debug(() => `[FightPhase] T3-3: Auto-injected Extra Attacks weapon '${name}' → '${target}'`);
  }
  rt.log(() => `T3-3: Extra Attacks weapons auto-included for ${fighterId}`);
}

/**
 * _auto_assign_unassigned_models (MA-LOADOUT, FightPhase.gd:2555-2727): the
 * models a whole-unit pick leaves out swing the one melee weapon they carry;
 * an attached component with no assignment swings its best weapon. These are
 * the engine's own (deterministic) gap fills, not AI decisions: Godot runs
 * them inside CONFIRM for every attacker.
 */
function autoAssignUnassignedModels(rt: FightRt): void {
  if (rt.L.active_fighter_id === '') return;
  for (const mid of groupIds(rt, rt.L.active_fighter_id)) autoAssignForUnit(rt, mid);
}

/**
 * GODOT DEFECT FIGHT-MODEL-TARGET: an attack assignment is checked for its unit only, so a model engaged with X strikes Y
 * because a mate of its stands next to Y. 04.02: "Each target must be engaged with the model that has that weapon."
 * Fixed: these models by the target each strikes: `preferred` if the model itself is engaged with it, else the first
 * enemy unit it is engaged with (none: it does not strike).
 */
function byReach(rt: FightRt, unitId: string, models: readonly number[], preferred: string): Map<string, string[]> {
  if (godotDefect(rt.ctx, 'FIGHT-MODEL-TARGET')) return new Map([[preferred, models.map(String)]]); // GODOT DEFECT FIGHT-MODEL-TARGET
  const unit = rt.unit(unitId);
  const reach = [preferred, ...meleeTargetsForComponent(rt, unitId).filter((t) => t !== preferred)].map((t) => ({ t, near: modelsEngagedWithTarget(unit, t, rt.state) }));
  const out = new Map<string, string[]>();
  for (const i of models) {
    const t = reach.find((r) => r.near.includes(i))?.t;
    if (t === undefined) continue;
    if (!out.has(t)) out.set(t, []);
    out.get(t)!.push(String(i));
  }
  return out;
}

/** FIGHT-MODEL-TARGET for a pick without a model list (the whole unit, [EXTRA ATTACKS] included): who cannot reach the target strikes what it can. */
function splitWholeUnitPicks(rt: FightRt): void {
  if (godotDefect(rt.ctx, 'FIGHT-MODEL-TARGET')) return; // GODOT DEFECT FIGHT-MODEL-TARGET
  const out: Dict[] = [];
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    const uid = String(get(a, 'attacker', rt.L.active_fighter_id));
    const target = String(get(a, 'target', ''));
    const unit = rt.unit(uid);
    const able = ((get(a, 'models', []) ?? []) as unknown[]).length > 0 ? [] : eligibleMeleeModelIndices(unit, rt.state);
    const near = able.length === 0 ? [] : modelsEngagedWithTarget(unit, target, rt.state);
    if (able.every((i) => near.includes(i))) {
      out.push(a);
      continue;
    }
    const wid = String(get(a, 'weapon', ''));
    const byIndex = meleeByIndex(getUnitMeleeWeapons(uid, rt.state, rt.loadout));
    const armed = able.filter((i) => (byIndex.get(i) ?? []).some((n) => generateWeaponId(String(n), 'Melee') === wid));
    for (const [t, models] of byReach(rt, uid, armed.length > 0 ? armed : able, target)) {
      out.push({ ...a, target: t, models });
      if (t !== target) rt.log(() => `[04.02] ${models.length} model(s) of ${uid} are not engaged with ${target} — they strike ${t}`);
    }
  }
  rt.L.confirmed_attacks = out as typeof rt.L.confirmed_attacks;
}

/**
 * What the activation can still do: for each part of the Attached unit, each enemy it is engaged with and the best melee
 * weapon of the models engaged with it (one enemy per model). Empty: no attack is possible.
 */
export function legalStrikes(rt: FightRt, unitId: string): Dict[] {
  const out: Dict[] = [];
  const candidates = Object.keys(eligibleMeleeTargets(rt, unitId));
  if (candidates.length === 0) return out;
  for (const cid of groupIds(rt, unitId)) {
    const unit = rt.unit(cid);
    if (isEmpty(unit)) continue;
    const byIndex = meleeByIndex(getUnitMeleeWeapons(cid, rt.state, rt.loadout));
    const all = ((get(get(unit, 'meta', {}), 'weapons', []) ?? []) as Dict[]).filter((w) => String(get(w, 'type', '')).toLowerCase() === 'melee').map((w) => get(w, 'name', ''));
    const done = new Set<number>();
    for (const t of meleeTargetsForComponent(rt, cid, candidates)) {
      const byWeapon = new Map<string, string[]>();
      for (const i of modelsEngagedWithTarget(unit, t, rt.state)) {
        if (done.has(i)) continue;
        const names = (byIndex.size === 0 ? all : byIndex.get(i)) ?? [];
        const wid = names.length === 0 ? '' : bestMeleeWeaponId(rt, cid, unit, names) || generateWeaponId(String(names[0]), 'Melee');
        if (wid === '' || isEmpty(profileOf(rt.attackEnv, wid, rt.state))) continue;
        done.add(i);
        if (!byWeapon.has(wid)) byWeapon.set(wid, []);
        byWeapon.get(wid)!.push(String(i));
      }
      for (const [wid, models] of byWeapon) out.push({ unit_id: cid, target_id: t, weapon_id: wid, attacking_models: models });
    }
  }
  return out;
}

function meleeByIndex(perModel: Dict): Map<number, unknown[]> {
  const by = new Map<number, unknown[]>();
  for (const key of Object.keys(perModel)) {
    let idx = -1;
    if (key.startsWith('m') && /^[+-]?\d+$/.test(key.substring(1))) idx = Number(key.substring(1));
    else if (/^[+-]?\d+$/.test(key)) idx = Number(key);
    if (idx >= 0) by.set(idx, perModel[key] as unknown[]);
  }
  return by;
}

function autoAssignForUnit(rt: FightRt, fighterId: string): void {
  const unit = rt.unit(fighterId);
  if (isEmpty(unit)) return;
  const tables = rt.attackEnv.tables;
  const regular: Dict[] = [];
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    if (String(get(a, 'attacker', rt.L.active_fighter_id)) !== fighterId) continue;
    if (hasExtraAttacks(String(get(a, 'weapon', '')), rt.state, tables, fighterId)) continue;
    if (((get(a, 'models', []) ?? []) as unknown[]).length > 0) return;
    regular.push(a);
  }
  let target = '';
  for (const a of regular) {
    if (String(get(a, 'target', '')) !== '') {
      target = String(get(a, 'target', ''));
      break;
    }
  }
  if (target === '') {
    for (const a of rt.L.confirmed_attacks as Dict[]) {
      if (String(get(a, 'target', '')) !== '') {
        target = String(get(a, 'target', ''));
        break;
      }
    }
  }
  if (target === '') return;
  const ct = reachableMeleeTargetFor(rt, fighterId, target);
  if (ct === '') {
    rt.log(() => `[19.03] ${fighterId} is in no enemy's Engagement Range — no auto-assigned attacks for it`);
    return;
  }
  if (ct !== target) rt.log(() => `[19.03] ${fighterId} is not engaged with ${target} — its models swing at ${ct} instead`);
  target = ct;
  if (regular.length === 0) {
    if (fighterId === rt.L.active_fighter_id) return;
    autoAssignGroupWeaponForUnit(rt, fighterId, target);
    return;
  }
  const eligible = eligibleMeleeModelIndices(unit, rt.state);
  if (eligible.length === 0) return;
  const byIndex = meleeByIndex(getUnitMeleeWeapons(fighterId, rt.state, rt.loadout));
  const covered = new Set<number>();
  for (const a of regular) {
    const wid = String(get(a, 'weapon', ''));
    for (const [idx, names] of byIndex) {
      for (const n of names) {
        if (generateWeaponId(String(n), 'Melee') === wid) {
          covered.add(idx);
          break;
        }
      }
    }
  }
  const extra = new Map<string, number[]>();
  for (const idx of eligible) {
    if (covered.has(idx) || !byIndex.has(idx)) continue;
    const names = byIndex.get(idx)!;
    if (names.length !== 1) continue;
    const wid = generateWeaponId(String(names[0]), 'Melee');
    if (hasExtraAttacks(wid, rt.state, tables, fighterId)) continue;
    if (!extra.has(wid)) extra.set(wid, []);
    extra.get(wid)!.push(idx);
  }
  for (const [wid, idxs] of extra) for (const [tid, models] of byReach(rt, fighterId, idxs, target)) {
    rt.L.confirmed_attacks.push({ attacker: fighterId, weapon: wid, target: tid, models });
    rt.log(() => `Auto-assigned ${wid} for ${models.length} model(s) the unit's weapon pick left out → ${tid}`);
  }
}

function autoAssignGroupWeaponForUnit(rt: FightRt, fighterId: string, targetId: string): void {
  const unit = rt.unit(fighterId);
  if (isEmpty(unit)) return;
  const eligible = eligibleMeleeModelIndices(unit, rt.state);
  if (eligible.length === 0) {
    rt.log(() => `[19.03] ${fighterId} (part of the Attached unit) has no model eligible to fight — no attacks from it`);
    return;
  }
  const byIndex = meleeByIndex(getUnitMeleeWeapons(fighterId, rt.state, rt.loadout));
  const byWeapon = new Map<string, number[]>();
  for (const idx of eligible) {
    if (!byIndex.has(idx)) continue;
    const wid = bestMeleeWeaponId(rt, fighterId, unit, byIndex.get(idx)!);
    if (wid === '') continue;
    if (!byWeapon.has(wid)) byWeapon.set(wid, []);
    byWeapon.get(wid)!.push(idx);
  }
  for (const [wid, idxs] of byWeapon) for (const [tid, models] of byReach(rt, fighterId, idxs, targetId)) {
    rt.L.confirmed_attacks.push({ attacker: fighterId, weapon: wid, target: tid, models });
    rt.log(() => `[19.03] ${metaName(rt.unit(fighterId), fighterId)} fights with the Attached unit: ${wid} for ${models.length} model(s) → ${tid}`);
  }
}

/** _best_melee_weapon_id: highest avg attacks x damage (x100) + strength; [EXTRA ATTACKS] skipped. */
function bestMeleeWeaponId(rt: FightRt, unitId: string, unit: Dict, names: unknown[]): string {
  let bestId = '';
  let best = -1.0;
  for (const n of names) {
    const wid = generateWeaponId(String(n), 'Melee');
    if (hasExtraAttacks(wid, rt.state, rt.attackEnv.tables, unitId)) continue;
    let profile: Dict = {};
    for (const w of (get(get(unit, 'meta', {}), 'weapons', []) ?? []) as Dict[]) {
      if (String(get(w, 'name', '')) === String(n)) {
        profile = w;
        break;
      }
    }
    const score = averageDiceNotation(String(get(profile, 'attacks', '1'))) * averageDiceNotation(String(get(profile, 'damage', '1'))) * 100.0 + averageDiceNotation(String(get(profile, 'strength', '0')));
    if (score > best) {
      best = score;
      bestId = wid;
    }
  }
  return bestId;
}

/** _is_defender_human_player */
function isDefenderHumanPlayer(rt: FightRt): boolean {
  for (const a of rt.L.confirmed_attacks as Dict[]) {
    const tid = String(get(a, 'target', ''));
    if (tid === '') continue;
    const t = rt.unit(tid);
    if (isEmpty(t)) continue;
    if (!rt.ctx.seats.isAi(gdInt(get(t, 'owner', 0)))) return true;
  }
  return false;
}

/** _fight_attacker_is_ai */
export function fightAttackerIsAi(rt: FightRt): boolean {
  return rt.ctx.seats.isAi(gdInt(get(rt.unit(rt.L.active_fighter_id), 'owner', rt.currentPlayer())));
}

/** _should_stage_fight */
export function shouldStageFight(rt: FightRt, action: Dict, interactiveSaves: boolean): boolean {
  if (truthy(get(get(action, 'payload', {}), 'fast_roll', false))) return false;
  if (rt.ctx.seats.networked) return false;
  if (!fightAttackerIsAi(rt)) return true;
  return interactiveSaves;
}

/** fight_activation_will_stage: FightController's question once CONFIRM has moved pending_attacks into confirmed_attacks. */
export function fightActivationWillStage(rt: FightRt): boolean {
  let autoAlloc = rt.ctx.settings.autoAllocateWounds;
  if (rt.ctx.seats.networked) autoAlloc = false;
  return shouldStageFight(rt, {}, isDefenderHumanPlayer(rt) && !autoAlloc);
}

/** ROLL_DICE */
export function processRollDice(rt: FightRt, action: Dict): Result {
  // VERBOSE COMBAT LOG: the combat header before resolution (FightPhase.gd:1398-1408)
  {
    const names: string[] = [];
    for (const a of rt.L.confirmed_attacks as Dict[]) {
      const tid = String(get(a, 'target', ''));
      const n = metaName(rt.unit(tid), tid);
      if (!names.includes(n)) names.push(n);
    }
    meleeHeader(rt.ctx, `P${rt.currentPlayer()}: ${metaName(rt.unit(rt.L.active_fighter_id), rt.L.active_fighter_id)} fights ${names.join(', ')}`);
  }
  const meleeAction = { type: 'FIGHT', actor_unit_id: rt.L.active_fighter_id, payload: { assignments: cloneStructured(rt.L.confirmed_attacks) } };
  const defenderHuman = isDefenderHumanPlayer(rt);
  let autoAlloc = rt.ctx.settings.autoAllocateWounds;
  if (rt.ctx.seats.networked) autoAlloc = false;
  const interactive = defenderHuman && !autoAlloc;
  if (shouldStageFight(rt, action, interactive)) return stagedFightBegin(rt, interactive);
  if (interactive) return processRollDiceInteractive(rt, meleeAction);
  return processRollDiceAuto(rt, meleeAction);
}

/** _process_roll_dice_auto: RulesEngine.resolve_melee_attacks (11e allocation, swing-back). */
function processRollDiceAuto(rt: FightRt, meleeAction: Dict): Result {
  const rng = rt.rng(-1); // melee_action.payload has no rng_seed: RNGService.new(-1)
  const result = resolveMeleeAttacks(rt.attackEnv, meleeAction, rt.state, rng);
  const diffs = (result.diffs ?? []) as Change[];
  if (diffs.length > 0) {
    rt.debug(() => `[FightPhase] RulesEngine returned ${diffs.length} state changes`);
    for (const d of diffs) rt.debug(() => `  - ${d.op}: ${d.path} = ${JSON.stringify(d.value)}`);
  }
  if (!result.success) return createResult(false, [], String(get(result, 'log_text', 'Melee combat failed')));
  for (const db of (result.dice ?? []) as Dict[]) rt.tx.emit({ type: 'dice_rolled', phase: FIGHT, dice: db });
  // VERBOSE COMBAT LOG (FightPhase.gd:1565-1584): per assignment, over ALL of the result's dice.
  // GODOT DEFECT Z1-GEL-1: an activation with N assignments writes the whole log N times (the loop does not filter the
  // dice by assignment / target).
  {
    const dice = (result.dice ?? []) as Dict[];
    const isSave = (d: Dict): boolean => ['save_roll', 'save', 'feel_no_pain'].includes(String(get(d, 'context', '')));
    let cas = 0;
    for (const d of diffs) if (String(d.path).endsWith('.alive') && d.value === false) cas += 1;
    // GODOT DEFECT Z1-GEL-1 godotDefect false = fixed: one block per weapon over its own dice, then one Result line.
    if (!godotDefect(rt.ctx, 'Z1-GEL-1')) emitMeleeCombatLogPerWeapon(rt.ctx, dice, cas, (wid) => String(get(profileOf(rt.attackEnv, wid, rt.state), 'name', wid)), (wid) => assignedTargetName(rt, wid));
    else for (const _a of rt.L.confirmed_attacks as Dict[]) emitVerboseMeleeCombatLog(rt.ctx, dice.filter((d) => !isSave(d)), dice.filter(isSave), cas);
  }
  // result.diffs: the resolution's diffs, as Godot's signal carries them (FightController's Phase Damage tally reads them)
  for (const a of rt.L.confirmed_attacks as Dict[]) rt.tx.emit({ type: 'attacks_resolved', unitId: rt.L.active_fighter_id, targetId: String(get(a, 'target', '')), melee: true, result: { success: true, diffs } });
  rt.L.confirmed_attacks = [];
  rt.log(() => `Melee combat resolved for ${rt.L.active_fighter_id}`);
  const final = createResult(true, diffs, '', { log_text: String(get(result, 'log_text', '')) });
  if (Object.prototype.hasOwnProperty.call(result, 'dice')) final.dice = result.dice;
  if (Object.prototype.hasOwnProperty.call(result, 'save_data_list')) final.save_data_list = result.save_data_list;
  return finishFightActivation(rt, final);
}

// ════════════════════════════════════════════════════════════════════════
// END OF AN ACTIVATION (11e: no per-fighter consolidation)
// ════════════════════════════════════════════════════════════════════════

/** _fight_done_changes_11e: FightSequencer.FIGHT_DONE_FLAG = this turn's key on the Attached unit. */
export function fightDoneChanges(rt: FightRt, unitId: string, group = true): Change[] {
  const key = turnKey(rt.state);
  const ids = group ? groupIds(rt, unitId) : [unitId];
  return ids.map((m) => ({ op: 'set', path: `units.${m}.flags.${FIGHT_DONE_FLAG}`, value: key }));
}

/** First-site codex concat for a hook name two Godot modules share (each site names its module). */
function concatFrom(rt: FightRt, name: 'on_unit_has_fought', script: string, ...args: [string]): Change[] {
  // Godot calls one module's on_unit_has_fought at each site (OrkDetachments11e / SMAbilitiesC).
  return rt.ctx.codex.concatOf(name, [script], rt.env, ...args) as Change[];
}

/** _finish_fight_activation_11e */
export function finishFightActivation(rt: FightRt, final: Result): Result {
  const uid = rt.L.active_fighter_id;
  const changes = [...((final.changes ?? []) as Change[])];
  fodIntercept(rt, changes);
  changes.push(...fodRemove(rt, groupIds(rt, uid), 'has fought'));
  changes.push(...concatFrom(rt, 'on_unit_has_fought', 'OrkDetachments11e', uid));
  final.changes = changes;
  if (changes.length > 0) rt.apply(changes);
  const group = groupIds(rt, uid);
  for (const m of group) {
    changes.push({ op: 'set', path: `units.${m}.flags.has_fought`, value: true });
    if (!(rt.L.units_that_fought as string[]).includes(m)) rt.L.units_that_fought.push(m);
  }
  let seq = seqOf(rt);
  if (seq !== null) {
    for (const m of group) seq = markFought(seq, m);
    rt.L.sequencer_11e = seq;
  }
  changes.push(...fightDoneChanges(rt, uid));
  final.changes = changes;
  rt.L.active_fighter_id = '';
  rt.L.confirmed_attacks = [];
  // GODOT DEFECT Y6-9: pending_attacks outlives the activation (a late ASSIGN_ATTACKS); fixed: cleared with it
  if (!godotDefect(rt.ctx, 'Y6-9')) rt.L.pending_attacks = []; // GODOT DEFECT Y6-9 fixed
  rt.L.overrun_pile_in_unit_11e = '';
  eraseFlag(rt, uid, 'selected_for_overrun_fight');
  stampFightEligibility(rt);
  // VIGIL UNENDING / IN AURAMITE CLAD (Custodes), HEROIC RESOLVE (SW), ARMOUR OF CONTEMPT (SM): "until that enemy unit has attacked".
  // GODOT DEFECT Y6-8: CustodesCodexShooting.on_unit_has_attacked erases VIGIL UNENDING / IN AURAMITE CLAD in place here, but the
  // window USE's diffs (BasePhase.gd:901-911, 938-940) are applied again after the resumed attack, so both outlive the attack.
  // Fixed (11e: VIGIL UNENDING RULES.md:120 / IN AURAMITE CLAD :157 last "until that enemy unit has attacked"): the erase
  // is also in the action's changes, after the window USE's, so the re-applied USE head cannot set the markers again.
  if (rt.ctx.codex.has('on_unit_has_attacked')) {
    const erase = rt.ctx.codex.each('on_unit_has_attacked', rt.env, uid) as Change[];
    rt.apply(erase);
    if (!godotDefect(rt.ctx, 'Y6-8')) changes.push(...erase); // GODOT DEFECT Y6-8 fixed
  }
  const foughtOwner = gdInt(get(rt.unit(uid), 'owner', 0));
  let swUhf: WindowEntry[] = [];
  if (rt.ctx.codex.has('unit_has_fought_entries')) {
    const mark = Math.min(rt.L._sw11e_dice_mark, rt.L.dice_log.length);
    const hit = rt.ctx.codex.concat('melee_hit_unit_ids', rt.env, rt.L._sw11e_fought_assignments, rt.L.dice_log.slice(mark));
    swUhf = rt.ctx.codex.concat('unit_has_fought_entries', rt.env, uid, hit) as WindowEntry[];
  }
  changes.push(...concatFrom(rt, 'on_unit_has_fought', 'SMAbilitiesC', uid));
  rt.L._sw11e_fought_assignments = [];
  const sm11eEhf = foughtOwner !== rt.activePlayer() && rt.ctx.codex.any('player_has_window_stratagem', rt.env, other(foughtOwner), 'enemy_has_fought');
  if (foughtOwner === rt.activePlayer() || swUhf.length > 0 || sm11eEhf) {
    const decider = other(foughtOwner);
    const ehfCtx = { phase: 'fight', enemy_unit_id: uid, attacker_unit_id: uid };
    const entries: WindowEntry[] = [...swUhf];
    if (foughtOwner === rt.activePlayer() || sm11eEhf) entries.push({ player: decider, window_id: 'enemy_has_fought', ctx: ehfCtx });
    if (windows(rt, () => openStratagemWindows(rt.w, entries, '_cus11e_resume_after_enemy_has_fought', ehfCtx))) {
      rt.log(() => `Waiting for Player ${getPendingStratagemWindowDecider(rt.state)}'s ${gdArr(entries.map((e) => e.window_id))} decision (${uid} has fought)`);
      changes.push(...consumeWindowDiffs(rt.w));
      final.changes = changes;
      return final;
    }
    const sync = consumeWindowDiffs(rt.w);
    if (sync.length > 0) {
      changes.push(...sync);
      final.changes = changes;
    }
  }
  return afterEnemyHasFoughtWindow(rt, uid, final);
}

/** _cus11e_resume_after_enemy_has_fought */
export function resumeAfterEnemyHasFought(rt: FightRt, ctx: Dict): Result {
  return afterEnemyHasFoughtWindow(rt, String(get(ctx, 'enemy_unit_id', '')), createResult(true, []));
}

/** The units the Counter-Offensive offer (15.12) lists for `player` (StratagemManager.get_counter_offensive_eligible_units over the live FightSequencer). */
export function counterOffensiveOfferUnits(rt: FightRt, player: number): Dict[] {
  const seq = seqOf(rt);
  const fe = seq !== null ? eligibleUnits(rt.moveEnv, seq, rt.state, player, false) : null;
  return counterOffensiveEligibleUnits(rt.ctx, rt.state, player, rt.L.units_that_fought, fe);
}

/** _after_enemy_has_fought_window: the Counter-Offensive offer (15.12), then the next selection. */
function afterEnemyHasFoughtWindow(rt: FightRt, unitId: string, final: Result): Result {
  const opp = other(gdInt(get(rt.unit(unitId), 'owner', 0)));
  let available = isCounterOffensiveAvailable(rt.ctx, rt.state, opp).available;
  if (opp === rt.activePlayer()) available = false;
  const coEligible: Dict[] = available ? counterOffensiveOfferUnits(rt, opp) : [];
  if (coEligible.length > 0) {
    rt.L.awaiting_counter_offensive = true;
    rt.L.counter_offensive_player = opp;
    rt.log(() => `COUNTER-OFFENSIVE available for Player ${opp} (${coEligible.length} eligible units)`);
    decision(rt, 'counter_offensive', opp, { eligible_units: coEligible });
    final.trigger_counter_offensive = true;
    final.counter_offensive_player = opp;
    final.counter_offensive_eligible_units = coEligible;
    return final;
  }
  switchSelectingPlayer(rt);
  const d = buildFightSelectionDialogData(rt);
  if (!isEmpty(d)) return triggerFightSelection(rt, final, d, false);
  if (rt.L.consolidation_step_11e === STEP_ACTIVE) return advanceConsolidationStep(rt, final);
  rt.log('[11e] Fight step complete — waiting for END_FIGHT to enter the Consolidate step (12.07)');
  return final;
}

/** SKIP_UNIT: ends the active fighter's activation (the whole Attached unit). */
export function processSkipUnit(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  for (const m of groupIds(rt, uid)) if (!(rt.L.units_that_fought as string[]).includes(m)) rt.L.units_that_fought.push(m);
  rt.L.active_fighter_id = '';
  const seq = seqOf(rt);
  if (seq !== null) {
    rt.L.sequencer_11e = markFought(seq, uid, rt.state);
    if (rt.L.overrun_pile_in_unit_11e === uid) rt.L.overrun_pile_in_unit_11e = '';
    eraseFlag(rt, uid, 'selected_for_overrun_fight');
  }
  const changes: Change[] = [];
  for (const m of groupIds(rt, uid)) changes.push({ op: 'set', path: `units.${m}.flags.has_fought`, value: true });
  changes.push(...fightDoneChanges(rt, uid));
  const fod = fodRemove(rt, groupIds(rt, uid), 'has fought');
  if (fod.length > 0) {
    rt.apply(fod);
    changes.push(...fod);
  }
  changes.push(...concatFrom(rt, 'on_unit_has_fought', 'OrkDetachments11e', uid));
  switchSelectingPlayer(rt);
  rt.log(() => `Skipped unit ${uid}`);
  const result = createResult(true, changes);
  const d = buildFightSelectionDialogData(rt);
  if (!isEmpty(d)) return triggerFightSelection(rt, result, d, true);
  if (rt.L.consolidation_step_11e === STEP_ACTIVE) return advanceConsolidationStep(rt, result);
  return result;
}

// ════════════════════════════════════════════════════════════════════════
// COUNTER-OFFENSIVE (15.12) / EPIC CHALLENGE
// ════════════════════════════════════════════════════════════════════════

/** USE_COUNTER_OFFENSIVE */
export function processUseCounterOffensive(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  const player = gdInt(get(action, 'player', rt.L.counter_offensive_player));
  const strat = useStratagem(rt.ctx, rt.state, rt.tx, player, 'counter_offensive', uid);
  if (!strat.success) return createResult(false, [], `Failed to use Counter-Offensive: ${String(get(strat, 'error', 'unknown'))}`);
  rt.log(() => `Player ${player} uses COUNTER-OFFENSIVE — ${metaName(rt.unit(uid), uid)} fights next!`);
  rt.L.awaiting_counter_offensive = false;
  rt.L.counter_offensive_unit_id = uid;
  rt.L.current_selecting_player = player;
  rt.L.active_fighter_id = uid;
  const seq = seqOf(rt);
  if (seq !== null) rt.L.sequencer_11e = markFought(seq, uid, rt.state);
  rt.log(() => `Player ${player} selects ${metaName(rt.unit(uid), uid)} to fight (via COUNTER-OFFENSIVE)`);
  const sd = (strat.diffs ?? []) as Change[];
  if (isEpicChallengeAvailable(rt.ctx, rt.state, player, uid).available) {
    rt.log(() => `EPIC CHALLENGE available for ${uid} (CHARACTER unit)`);
    offerEpicChallenge(rt, uid, player);
    return createResult(true, sd, '', { trigger_epic_challenge: true, epic_challenge_unit_id: uid, epic_challenge_player: player, ...epicChoice(rt, uid) });
  }
  const res = proceedToFightMoves(rt, uid);
  if (sd.length > 0) res.changes = [...sd, ...((res.changes ?? []) as Change[])];
  return res;
}

/** DECLINE_COUNTER_OFFENSIVE */
export function processDeclineCounterOffensive(rt: FightRt, action: Dict): Result {
  const player = gdInt(get(action, 'player', rt.L.counter_offensive_player));
  rt.log(() => `Player ${player} declined COUNTER-OFFENSIVE`);
  rt.L.awaiting_counter_offensive = false;
  rt.L.counter_offensive_player = 0;
  switchSelectingPlayer(rt);
  const d = buildFightSelectionDialogData(rt);
  const result = createResult(true, []);
  if (!isEmpty(d)) return triggerFightSelection(rt, result, d, false);
  if (rt.L.consolidation_step_11e === STEP_ACTIVE) return advanceConsolidationStep(rt, result);
  return result;
}

/**
 * USE_EPIC_CHALLENGE: [PRECISION] on the CHARACTER components (19.03).
 *
 * GODOT DEFECT EPIC-ONE-MODEL: every CHARACTER in the Attached unit gets it, its bodyguard too, and only the bodyguard loses
 * it when the phase ends. 15.03: "Select one CHARACTER model in your unit.
 * Until the end of the phase, that model's melee weapons have the [PRECISION] ability." Fixed: the one named in
 * `character_id`, else the first of epicCharacters.
 */
export function processUseEpicChallenge(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  closeEpicChallenge(rt);
  const player = gdInt(get(action, 'player', rt.L.current_selecting_player));
  const had = truthy(get(flagsOf(rt.unit(uid)), FLAG_PRECISION_MELEE, false));
  const strat = useStratagem(rt.ctx, rt.state, rt.tx, player, 'epic_challenge', uid);
  if (!strat.success) return createResult(false, [], `Failed to use Epic Challenge: ${String(get(strat, 'reason', 'unknown'))}`);
  rt.log(() => `Player ${player} uses EPIC CHALLENGE on ${metaName(rt.unit(uid), uid)} — melee attacks gain [PRECISION]`);
  const pc: Change[] = [];
  const named = String(get(action, 'character_id', '') ?? '');
  const one = !godotDefect(rt.ctx, 'EPIC-ONE-MODEL'); // GODOT DEFECT EPIC-ONE-MODEL fixed
  const takers = one ? (named !== '' ? [named] : epicCharacters(rt, uid).slice(0, 1)) : groupIds(rt, uid).filter((cid) => hasKw(rt.unit(cid), 'CHARACTER'));
  if (one && takers.length > 0 && takers[0] !== uid) {
    // the stratagem flagged its target, the bodyguard: the ability is its CHARACTER's, until the end of the phase
    if (!had) pc.push({ op: 'remove', path: `units.${uid}.flags.${FLAG_PRECISION_MELEE}` });
    const mine = activeEffects(rt.state).findLast((e) => String(get(e, 'stratagem_id', '')).startsWith('epic_challenge') && get(e, 'target_unit_id', '') === uid);
    pc.push(...setActiveEffectsDiffs(rt.state, activeEffects(rt.state).map((e) => (e === mine ? { ...e, target_unit_id: takers[0] } : e))));
  }
  for (const cid of takers) pc.push({ op: 'set', path: `units.${cid}.flags.${FLAG_PRECISION_MELEE}`, value: true });
  if (pc.length === 0) pc.push({ op: 'set', path: `units.${uid}.flags.${FLAG_PRECISION_MELEE}`, value: true });
  rt.apply(pc);
  const res = proceedToFightMoves(rt, uid);
  const sd = ((strat.diffs ?? []) as Change[]).filter((c) => !one || takers.includes(uid) || takers.length === 0 || c.path !== `units.${uid}.flags.${FLAG_PRECISION_MELEE}`);
  if (sd.length > 0) res.changes = [...sd, ...((res.changes ?? []) as Change[])];
  return res;
}

/** DECLINE_EPIC_CHALLENGE */
export function processDeclineEpicChallenge(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', rt.L.active_fighter_id));
  closeEpicChallenge(rt);
  rt.log(() => `Player declined EPIC CHALLENGE for ${metaName(rt.unit(uid), uid)}`);
  return proceedToFightMoves(rt, uid);
}

// ════════════════════════════════════════════════════════════════════════
// CONSOLIDATE STEP (12.07-12.08)
// ════════════════════════════════════════════════════════════════════════

/** _consolidation_eligible_units_11e */
export function consolidationEligibleUnits(rt: FightRt, player: number): string[] {
  const out: string[] = [];
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const unit = units[uid] as Dict;
    if (gdInt(get(unit, 'owner', 0)) !== player) continue;
    if (fightIsAttachedCharacter(rt, uid)) continue;
    if (rt.L.units_that_consolidated_11e[uid]) continue;
    let was = false;
    for (const gid of moveGroupIds(rt, uid)) {
      if (truthy(get(flagsOf(rt.unit(gid)), 'was_eligible_to_fight', false))) {
        was = true;
        break;
      }
    }
    if (!was) continue;
    if (hasKw(unit, 'AIRCRAFT')) continue;
    if (cannotBeMoved(rt.ctx, unit)) continue;
    let anyAlive = false;
    for (const gid of moveGroupIds(rt, uid)) {
      if (modelsOf(rt.unit(gid)).some(aliveModel)) {
        anyAlive = true;
        break;
      }
    }
    if (!anyAlive) continue;
    out.push(uid);
  }
  return out;
}

/**
 * _forced_fights_pending_11e. GODOT DEFECT Y6-7: has_eligible turns false once the forced fighter is selected, so its
 * activation is not "pending" and the Consolidate-step list hides it (g68 R3 seq 239; cf_g01 phone seq 505, Wazdakka
 * Gutsmek engaged by Custodian Guard D's consolidation); see .llm/godot-defects-copied.md. Fixed: a running activation
 * is a pending forced fight (Godot `or active_fighter_id != ""`) — its PILE_IN / ASSIGN_ATTACKS are offered, the
 * consolidating player's CONSOLIDATE / END_CONSOLIDATION and END_FIGHT refused until it ends.
 */
export function forcedFightsPending(rt: FightRt): boolean {
  if (rt.L.consolidation_step_11e !== STEP_ACTIVE) return false;
  if (!godotDefect(rt.ctx, 'Y6-7') && rt.L.active_fighter_id !== '') return true; // GODOT DEFECT Y6-7 fixed
  const seq = seqOf(rt);
  return seq !== null && hasEligible(rt.moveEnv, seq, rt.state);
}

/** _begin_consolidation_step_11e */
export function beginConsolidationStep(rt: FightRt): Result {
  rt.L.consolidation_step_11e = STEP_ACTIVE;
  rt.L.consolidation_done_players_11e = {};
  rt.L.units_that_consolidated_11e = {};
  const passed: Change[] = [];
  // Perf scope: the stamps write unit flags only; `passed` is applied after the scope.
  rt.engagementScope(() => {
    stampFightEligibility(rt);
    let seq = seqOf(rt);
    if (seq !== null) {
      for (const uid of Object.keys(rt.units())) {
        if (eligibleToFight(rt.moveEnv, seq, uid, rt.state)) {
          rt.log(() => `[11e 12.07] ${uid} did not fight (its player passed, p.74)`);
          seq = markFought(seq, uid);
          rt.L.sequencer_11e = seq;
          passed.push(...fightDoneChanges(rt, uid, false));
        }
      }
      rt.L.sequencer_11e = { ...seq, passed: {} };
    }
  });
  if (passed.length > 0) rt.apply(passed);
  rt.L.consolidating_player_11e = rt.activePlayer();
  rt.log(() => `[11e 12.07] CONSOLIDATE step begins — Player ${rt.L.consolidating_player_11e} (active) first`);
  rt.tx.emit({ type: 'subphase_transition', from: subphaseString(rt), to: 'CONSOLIDATE' });
  return advanceConsolidationStep(rt, createResult(true, passed));
}

/** _advance_consolidation_step_11e */
export function advanceConsolidationStep(rt: FightRt, result: Result): Result {
  for (;;) {
    const p = rt.L.consolidating_player_11e;
    const eligible = consolidationEligibleUnits(rt, p);
    if (eligible.length > 0 && !rt.L.consolidation_done_players_11e[String(p)]) {
      rt.L.current_selecting_player = p;
      const data = buildConsolidationStepData(rt, eligible);
      decision(rt, 'consolidate', p, data);
      result.trigger_consolidation_selection = true;
      result.consolidation_selection_data = data;
      return result;
    }
    if (!rt.L.consolidation_done_players_11e[String(p)]) {
      rt.L.consolidation_done_players_11e[String(p)] = true;
      rt.log(() => `[11e 12.07] Player ${p}'s consolidation half complete`);
    }
    const o = other(p);
    if (!rt.L.consolidation_done_players_11e[String(o)]) {
      rt.L.consolidating_player_11e = o;
      continue;
    }
    rt.L.consolidation_step_11e = STEP_DONE;
    rt.log('[11e 12.07] CONSOLIDATE step complete — resolving end-of-fight-phase triggers');
    return runEndOfFightTriggers(rt, result);
  }
}

/** consolidation_objective_label_11e: "obj_nml_1" -> "NML 1". */
export function consolidationObjectiveLabel(objId: string): string {
  if (objId === '') return '';
  return objId.replace('obj_', '').toUpperCase().replaceAll('_', ' ');
}

/** _build_consolidation_step_data_11e (mode assessed on the folded board). */
export function buildConsolidationStepData(rt: FightRt, eligible: string[]): Dict {
  const units: Dict = {};
  const tmpl = getMoveType('consolidation') as ConsolidationMove | null;
  for (const uid of eligible) {
    let mode = '';
    let def = '';
    if (tmpl !== null) {
      const folded = foldedBoard(rt, uid, rt.state);
      mode = String(tmpl.selectMode(rt.moveEnv, uid, folded).mode);
      if (mode === 'objective') {
        const c = tmpl.objectiveCandidates(rt.moveEnv, uid, folded);
        def = c.length > 0 ? String(c[0]) : '';
      }
    }
    units[uid] = { name: attachedDisplayName(rt, uid), mode, objective: def, objective_label: consolidationObjectiveLabel(def), attached_characters: attachedCharIds(rt, uid) };
  }
  return { consolidating_player: rt.L.consolidating_player_11e, eligible_units: units, consolidated_units: Object.keys(rt.L.units_that_consolidated_11e), done_players: Object.keys(rt.L.consolidation_done_players_11e).map(Number) };
}

/** CONSOLIDATE (_process_consolidate_step_11e) */
export function processConsolidate(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  const movements = movementsFromAction(action);
  const chosen = String(get(action, 'chosen_objective', ''));
  const toward = chosen !== '' ? ` toward ${consolidationObjectiveLabel(chosen)}` : '';
  if (Object.keys(movements).length === 0) rt.log(() => `[11e 12.07] ${uid} consolidates${toward} — no models moved`);
  else rt.log(() => `[11e 12.07] ${uid} consolidates${toward} — ${Object.keys(movements).length} model(s) moved`);
  const changes = moveChanges(rt, uid, movements, rotationsFromAction(action), 'CONSOLIDATE');
  rt.L.units_that_consolidated_11e[uid] = true;
  for (const cid of attachedCharIds(rt, uid)) rt.L.units_that_consolidated_11e[cid] = true;
  rt.apply(changes);
  // GODOT DEFECT Y6-19: a unit that consolidates without having fought (eligible earlier, not engaged when the step began)
  // and ends its move engaged stays eligible in the FightSequencer, so _forced_fights_pending_11e (has_eligible) reads it
  // as a 12.08 forced fight: the opponent's consolidation half is refused and its owner is offered SELECT_FIGHTER.
  // 12.08 forces only ENEMY units engaged by an Engaging Consolidation; the mover's fight step is over. Fixed: the mover
  // is marked done in the sequencer (net human-game cf_g01 seq 604).
  if (!godotDefect(rt.ctx, 'Y6-19')) { // GODOT DEFECT Y6-19 fixed
    const seq = seqOf(rt);
    if (seq !== null && groupIds(rt, uid).some((g) => !truthy(get(seq.fought, g, false)))) rt.L.sequencer_11e = markFought(seq, uid, rt.state);
  }
  const result = createResult(true, changes);
  const newly = scanNewlyEligibleAfterConsolidation(rt, uid, movements);
  if (newly.length > 0) {
    let forcedOwner = 0;
    for (const fid of newly) {
      forcedOwner = gdInt(get(rt.unit(fid), 'owner', 0));
      writeFlag(rt, fid, 'was_eligible_to_fight', true);
      // GODOT DEFECT Y6-20 fixed: a forced unit the step's start closed (its player passed, p.74: marked fought in the
      // sequencer, fight_done_turn set) is reopened, so its owner can select it (12.08)
      if (!godotDefect(rt.ctx, 'Y6-20')) { // GODOT DEFECT Y6-20 fixed
        const seq = seqOf(rt);
        if (seq !== null) {
          const fought = { ...seq.fought };
          for (const g of groupIds(rt, fid)) delete fought[g];
          rt.L.sequencer_11e = { ...seq, fought };
        }
        const key = turnKey(rt.state);
        const reopen = groupIds(rt, fid).filter((g) => get(flagsOf(rt.unit(g)), FIGHT_DONE_FLAG, '') === key).map((g) => ({ op: 'remove', path: `units.${g}.flags.${FIGHT_DONE_FLAG}` }) as Change);
        if (reopen.length > 0) rt.apply(reopen);
      }
    }
    rt.log(() => `[11e 12.08] Engaging Consolidation by ${uid} forces ${newly.length} enemy unit(s) to fight: ${gdArr(newly)}`);
    rt.L.current_selecting_player = forcedOwner;
    const d = buildFightSelectionDialogDataInternal(rt);
    rt.L._pending_fight_selection_data = d;
    triggerFightSelection(rt, result, d, false);
    result.forced_by_consolidation = true;
    return result;
  }
  return advanceConsolidationStep(rt, result);
}

/**
 * _scan_newly_eligible_units_after_consolidation (12.08 AFTER MOVING): enemy
 * units the move engaged that were not eligible to fight this phase. Positions
 * are already applied in the engine (Godot simulated them: same geometry).
 */
function scanNewlyEligibleAfterConsolidation(rt: FightRt, cuid: string, movements: Dict): string[] {
  const newly: string[] = [];
  const units = rt.units();
  const already: Dict = { [cuid]: true };
  const chars = attachedCharIds(rt, cuid);
  for (const c of chars) already[c] = true;
  // GODOT DEFECT Y6-20: every unit stamped was_eligible_to_fight is left out, so an enemy unit that was eligible this
  // phase but never selected to fight (its enemy died first, or its player passed, p.74) is not forced when the move
  // engages it, though 12.08 forces each engaged enemy unit that "has not been selected to fight this phase". Fixed: a
  // stamped ENEMY unit counts when this move engages it (the static "engaged with anything" check stays unstamped-only).
  const fixed20 = !godotDefect(rt.ctx, 'Y6-20'); // GODOT DEFECT Y6-20 fixed
  const stamped: Dict = {};
  for (const u of Object.keys(units)) if (truthy(get(flagsOf(units[u]), 'was_eligible_to_fight', false))) (fixed20 ? stamped : already)[u] = true;
  const cu = (get(units, cuid, {}) ?? {}) as Dict;
  if (isEmpty(cu)) return newly;
  const temp = cloneStructured(cu) as Dict;
  const tm = modelsOf(temp);
  for (let i = 0; i < tm.length; i++) {
    const np = payloadForModel(cuid, movements, cuid, i, tm[i]);
    if (np !== null && np !== undefined) tm[i].position = posXY(np);
  }
  for (const c of chars) {
    const cms = modelsOf((get(units, c, {}) ?? {}) as Dict);
    for (let i = 0; i < cms.length; i++) {
      const cm = cloneStructured(cms[i]);
      const cnp = payloadForModel(cuid, movements, c, i, cm);
      if (cnp !== null && cnp !== undefined) cm.position = posXY(cnp);
      tm.push(cm);
    }
  }
  if (!Array.isArray(temp.models)) temp.models = tm;
  const cOwner = get(cu, 'owner', 0);
  for (const id of Object.keys(units)) {
    if (already[id]) continue;
    if ((rt.L.units_that_fought as string[]).includes(id)) continue;
    const u = units[id] as Dict;
    const owner = get(u, 'owner', 0);
    if (!modelsOf(u).some(aliveModel)) continue;
    const isAir = hasKw(u, 'AIRCRAFT');
    const hasFly = hasKw(u, 'FLY');
    let now = false;
    const viaMoverOnly = stamped[id] === true;
    if (viaMoverOnly && owner == cOwner) continue;
    if (owner != cOwner) {
      let skip = false;
      if (isAir && !hasKw(cu, 'FLY')) skip = true;
      if (hasKw(cu, 'AIRCRAFT') && !hasFly) skip = true;
      if (!skip && unitsInER(rt, u, temp)) now = true;
    }
    if (!now && !viaMoverOnly) {
      for (const oid of Object.keys(units)) {
        if (oid === id) continue;
        const o = units[oid] as Dict;
        if (get(o, 'owner', 0) == owner) continue;
        if (oid === cuid || chars.includes(oid)) continue;
        if (isAir && !hasKw(o, 'FLY')) continue;
        if (hasKw(o, 'AIRCRAFT') && !hasFly) continue;
        if (unitsInER(rt, u, o)) {
          now = true;
          break;
        }
      }
    }
    if (now) {
      newly.push(id);
      rt.log(() => `[11e 12.08] NEW FIGHT ELIGIBLE: ${metaName(u, id)} (player ${gdInt(owner)}) is now in engagement range after consolidation by ${cuid}`);
    }
  }
  if (newly.length > 0) rt.log(() => `[11e 12.08] ${newly.length} unit(s) became newly eligible to fight after consolidation`);
  else rt.log('[11e 12.08] No new units became eligible to fight after consolidation');
  return newly;
}

const posXY = (p: unknown): Dict => ({ x: Number(get(p, 'x', 0)), y: Number(get(p, 'y', 0)) });
/**
 * `Vector2(float(p.x), float(p.y))` then `{"x": v.x, "y": v.y}` (FightPhase._process_sweeping_advance /
 * _process_acrobatic_escape): a Godot Vector2 is float32, so the stored position is float32-rounded.
 */
const posVec2 = (p: unknown): Dict => ({ x: Math.fround(Number(get(p, 'x', 0))), y: Math.fround(Number(get(p, 'y', 0))) });

/** END_CONSOLIDATION */
export function processEndConsolidation(rt: FightRt): Result {
  rt.L.consolidation_done_players_11e[String(rt.L.consolidating_player_11e)] = true;
  rt.log(() => `[11e 12.07] Player ${rt.L.consolidating_player_11e} ends their consolidation half`);
  return advanceConsolidationStep(rt, createResult(true, []));
}

// ════════════════════════════════════════════════════════════════════════
// END_FIGHT and the end-of-phase triggers
// ════════════════════════════════════════════════════════════════════════

/** get_end_fight_status */
export function endFightStatus(rt: FightRt): Dict {
  return rt.engagementScope(() => endFightStatusIn(rt));
}

function endFightStatusIn(rt: FightRt): Dict {
  const status: Dict = { step_over: true, selecting_player: 0, can_pass: false, owed_units: [] };
  const seq = seqOf(rt);
  if (seq === null || rt.L.pile_in_step_11e === STEP_ACTIVE || rt.L.consolidation_step_11e !== STEP_NOT_STARTED) return status;
  if (rt.L.pile_in_step_11e === STEP_NOT_STARTED) return { step_over: false, selecting_player: 0, can_pass: false, owed_units: [], pre_pile_in: true };
  const sel = peekSelection(rt.moveEnv, seq, rt.state);
  if (sel.done) return status;
  status.step_over = false;
  status.selecting_player = sel.player;
  status.can_pass = canPass(rt.moveEnv, seq, rt.state, sel.player);
  status.owed_units = unfoughtEligibleUnits(rt, sel.player);
  return status;
}

/** get_unfought_eligible_units */
export function unfoughtEligibleUnits(rt: FightRt, onlyPlayer = -1): Dict[] {
  return rt.engagementScope(() => unfoughtEligibleUnitsIn(rt, onlyPlayer));
}

function unfoughtEligibleUnitsIn(rt: FightRt, onlyPlayer: number): Dict[] {
  const out: Dict[] = [];
  const seq = seqOf(rt);
  if (seq === null) return out;
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    if (!eligibleToFight(rt.moveEnv, seq, uid, rt.state)) continue;
    const u = units[uid] as Dict;
    if (onlyPlayer >= 1 && gdInt(get(u, 'owner', 0)) !== onlyPlayer) continue;
    out.push({ unit_id: uid, unit_name: metaName(u, uid), player: gdInt(get(u, 'owner', 0)), subphase: isFightsFirst(rt.moveEnv, u) ? 'Fights First' : 'Remaining Combats' });
  }
  return out;
}

function endFightLog(result: Result, text: string): Result {
  if (result.success && String(get(result, 'log_text', '')) === '') result.log_text = text;
  return result;
}

/** END_FIGHT: ends the running step (or is the selecting player's p.74 pass). */
export function processEndFight(rt: FightRt, action: Dict): Result {
  rt.log('Fight phase ending...');
  if (rt.L.pile_in_step_11e === STEP_ACTIVE) {
    rt.L.pile_in_done_players_11e[String(rt.L.piling_in_player_11e)] = true;
    rt.log(() => `[11e 12.02] Player ${rt.L.piling_in_player_11e} ends their pile-in half via END_FIGHT`);
    return endFightLog(advancePileInStep(rt, createResult(true, [])), 'Finished Pile In (12.02)');
  }
  if (rt.L.consolidation_step_11e === STEP_NOT_STARTED) {
    const status = endFightStatus(rt);
    const seq = seqOf(rt);
    if (seq !== null && !status.step_over) {
      const passing = gdInt(get(action, 'player', status.selecting_player));
      const ps = passSelection(rt.moveEnv, seq, rt.state, passing);
      rt.L.sequencer_11e = ps.state;
      rt.log(() => `[11e p.74] Player ${passing} passes — every eligible unit is more than 5" from all enemy units${ps.done ? ' — the Fight step ends' : ''}`);
      const text = 'Passed: every eligible unit is more than 5" from all enemy units (p.74)';
      if (!ps.done) return endFightLog(resumeFightStepAfterEnd(rt, createResult(true, [])), text);
      return endFightLog(beginConsolidationStep(rt), text);
    }
    return endFightLog(beginConsolidationStep(rt), 'Ended the Fight step (12.04)');
  }
  if (rt.L.consolidation_step_11e === STEP_ACTIVE) {
    rt.L.consolidation_done_players_11e[String(rt.L.consolidating_player_11e)] = true;
    rt.log(() => `[11e 12.07] Player ${rt.L.consolidating_player_11e} ends their consolidation half via END_FIGHT`);
    return endFightLog(advanceConsolidationStep(rt, createResult(true, [])), 'Finished Consolidation (12.07)');
  }
  return runEndOfFightTriggers(rt, createResult(true, []));
}

/** _resume_fight_step_after_end_11e */
function resumeFightStepAfterEnd(rt: FightRt, result: Result): Result {
  switchSelectingPlayer(rt);
  const d = buildFightSelectionDialogData(rt);
  if (isEmpty(d)) return beginConsolidationStep(rt);
  return triggerFightSelection(rt, result, d, false);
}

/** emit_signal("phase_completed") inside process_action: the transition runs now, nested. */
function completeNow(rt: FightRt): void {
  rt.log('Fight phase ended');
  rt.flush();
  rt.dead = true;
  completePhase(rt.ctx, rt.state, rt.tx);
}

/** _run_end_of_fight_triggers (12.09): FOD removal, fight_phase_end window, Sweeping Advance, Acrobatic Escape, completion. */
export function runEndOfFightTriggers(rt: FightRt, result: Result): Result {
  const fodEnd = fodRemoveAll(rt, 'the end of the Fight phase');
  if (fodEnd.length > 0) {
    rt.apply(fodEnd);
    checkKillDiffs(rt, fodEnd);
    result.changes = [...((result.changes ?? []) as Change[]), ...fodEnd];
  }
  if (!rt.L._fight_phase_end_window_opened) {
    rt.L._fight_phase_end_window_opened = true;
    const paused = windows(rt, () => openStratagemWindowBothPlayers(rt.w, 'fight_phase_end', { phase: 'fight' }, '_resume_after_fight_phase_end_window'));
    const d = consumeWindowDiffs(rt.w);
    if (d.length > 0) result.changes = [...((result.changes ?? []) as Change[]), ...d];
    if (paused) {
      rt.log('Waiting for a fight_phase_end stratagem decision before the Fight phase ends');
      return result;
    }
  }
  const sa = sweepingAdvanceEligibleUnits(rt);
  if (sa.length > 0 && !rt.L.awaiting_sweeping_advance) {
    rt.L.awaiting_sweeping_advance = true;
    rt.L.sweeping_advance_pending_units = cloneStructured(sa);
    return offerSweepingAdvance(rt, result, sa[0]);
  }
  const ae = checkAcrobaticEscapeOrComplete(rt, (result.changes ?? []) as Change[]);
  if (ae !== null) return ae;
  completeNow(rt);
  return result;
}

/** _resume_after_fight_phase_end_window */
export function resumeAfterFightPhaseEndWindow(rt: FightRt): Result {
  return runEndOfFightTriggers(rt, createResult(true, []));
}

// ── Sweeping Advance ────────────────────────────────────────────────────

function offerSweepingAdvance(rt: FightRt, result: Result, first: Dict): Result {
  rt.log(() => `SWEEPING ADVANCE: ${first.unit_name} (player ${first.player}) is eligible — offering ability`);
  decision(rt, 'sweeping_advance', gdInt(first.player), first);
  result.trigger_sweeping_advance = true;
  result.sweeping_advance_unit_id = first.unit_id;
  result.sweeping_advance_player = first.player;
  result.sweeping_advance_in_engagement = first.in_engagement;
  result.sweeping_advance_move_distance = first.move_distance;
  return result;
}

/** _get_sweeping_advance_eligible_units: CustodesAbilities.sweeping_advance_candidates (codex hook), then the generic checks. */
function sweepingAdvanceEligibleUnits(rt: FightRt): Dict[] {
  const out: Dict[] = [];
  let candidates: string[];
  if (rt.ctx.codex.has('sweeping_advance_candidates')) {
    candidates = (rt.ctx.codex.concat('sweeping_advance_candidates', rt.env, rt.L.units_that_fought) as unknown[]).map(String);
  } else {
    // CustodesAbilities.sweeping_advance_candidates is not faction-gated in Godot: any unit with the
    // datasheet ability is a candidate. With the hook unregistered, stop rather than skip it.
    for (const uid of Object.keys(rt.units())) {
      for (const ab of (get(get(rt.unit(uid), 'meta', {}), 'abilities', []) ?? []) as unknown[]) {
        const n = typeof ab === 'string' ? ab : String(get(ab, 'name', ''));
        if (n.toLowerCase().replaceAll('\u2019', "'").includes('sweeping advance')) unported('3 Codex: Adeptus Custodes', 'CustodesAbilities.sweeping_advance_candidates', `${uid} has Sweeping Advance`);
      }
    }
    candidates = [];
  }
  for (const uid of candidates) {
    const unit = rt.unit(uid);
    if (isEmpty(unit)) continue;
    if (isOncePerBattleUsed(rt.state, uid, 'Sweeping Advance')) {
      rt.log(() => `SWEEPING ADVANCE: ${uid} already used this battle — skipping`);
      continue;
    }
    if (unitDestroyed(unit)) continue;
    const inEng = isUnitInCombat(rt, unit);
    const md = Number(get(get(get(unit, 'meta', {}), 'stats', {}), 'move', 6));
    out.push({ unit_id: uid, unit_name: metaName(unit, uid), player: gdInt(get(unit, 'owner', 0)), in_engagement: inEng, move_distance: md });
    rt.log(() => `SWEEPING ADVANCE: ${metaName(unit, uid)} eligible (in_engagement=${inEng}, move=${md}")`);
  }
  return out;
}

/** SWEEPING_ADVANCE */
export function processSweepingAdvance(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  const movements = (get(action, 'movements', {}) ?? {}) as Dict;
  const unit = rt.unit(uid);
  const inEng = isUnitInCombat(rt, unit);
  rt.log(() => `SWEEPING ADVANCE: ${metaName(unit, uid)} performs ${inEng ? 'Fall Back' : 'Normal Move'}`);
  const changes: Change[] = [];
  for (const k of Object.keys(movements)) {
    const p = posVec2(movements[k]);
    changes.push({ op: 'set', path: `units.${uid}.models.${k}.position`, value: p });
  }
  if (inEng) changes.push({ op: 'set', path: `units.${uid}.flags.fell_back`, value: true });
  markOncePerBattleUsed(rt.state, rt.tx, uid, 'Sweeping Advance');
  rt.L.sweeping_advance_pending_units = (rt.L.sweeping_advance_pending_units as Dict[]).filter((u) => u.unit_id !== uid);
  return afterSweepingAdvance(rt, changes);
}

/** DECLINE_SWEEPING_ADVANCE */
export function processDeclineSweepingAdvance(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  rt.log(() => `SWEEPING ADVANCE: ${uid !== '' ? metaName(rt.unit(uid), uid) : ''} declined`);
  rt.L.sweeping_advance_pending_units = (rt.L.sweeping_advance_pending_units as Dict[]).filter((u) => u.unit_id !== uid);
  return afterSweepingAdvance(rt, []);
}

function afterSweepingAdvance(rt: FightRt, changes: Change[]): Result {
  const pend = rt.L.sweeping_advance_pending_units as Dict[];
  if (pend.length > 0) return offerSweepingAdvance(rt, createResult(true, changes), pend[0]);
  rt.log('SWEEPING ADVANCE: All resolved — checking Acrobatic Escape');
  rt.L.awaiting_sweeping_advance = false;
  const ae = checkAcrobaticEscapeOrComplete(rt, changes);
  if (ae !== null) return ae;
  completeNow(rt);
  return createResult(true, changes);
}

// ── Acrobatic Escape (Callidus Assassin) ───────────────────────────────

function offerAcrobaticEscape(rt: FightRt, result: Result, first: Dict): Result {
  decision(rt, 'acrobatic_escape', gdInt(first.player), first);
  result.trigger_acrobatic_escape = true;
  result.acrobatic_escape_unit_id = first.unit_id;
  result.acrobatic_escape_player = first.player;
  result.acrobatic_escape_move_distance = first.move_distance;
  return result;
}

/** _check_acrobatic_escape_or_complete: a result when Acrobatic Escape is offered, null to complete. */
function checkAcrobaticEscapeOrComplete(rt: FightRt, changes: Change[]): Result | null {
  if (rt.L.awaiting_acrobatic_escape) return null;
  const ae = acrobaticEscapeEligibleUnits(rt);
  if (ae.length === 0) return null;
  rt.L.awaiting_acrobatic_escape = true;
  rt.L.acrobatic_escape_pending_units = cloneStructured(ae);
  const first = ae[0];
  rt.log(() => `ACROBATIC ESCAPE: ${first.unit_name} (player ${first.player}) is eligible — D6 roll = ${first.move_distance}" — offering ability`);
  return offerAcrobaticEscape(rt, createResult(true, changes), first);
}

/** _get_acrobatic_escape_eligible_units: rolls a D6 per eligible unit (RulesEngine.make_rng). */
function acrobaticEscapeEligibleUnits(rt: FightRt): Dict[] {
  const out: Dict[] = [];
  const units = rt.units();
  for (const uid of Object.keys(units)) {
    const unit = (get(units, uid, {}) ?? {}) as Dict;
    if (isEmpty(unit)) continue;
    let has = false;
    for (const ab of (get(get(unit, 'meta', {}), 'abilities', []) ?? []) as unknown[]) {
      if ((typeof ab === 'string' && ab === 'Acrobatic Escape') || (typeof ab === 'object' && ab !== null && get(ab, 'name', '') === 'Acrobatic Escape')) {
        has = true;
        break;
      }
    }
    if (!has) continue;
    if (unitDestroyed(unit)) continue;
    if (gdInt(get(unit, 'status', 0)) !== 2) continue; // UnitStatus.DEPLOYED
    if (!isUnitInCombat(rt, unit)) {
      rt.log(() => `ACROBATIC ESCAPE: ${metaName(unit, uid)} not in engagement range — skipping`);
      continue;
    }
    const d6 = gdInt(rt.makeRng().rollD6(1)[0]);
    out.push({ unit_id: uid, unit_name: metaName(unit, uid), player: gdInt(get(unit, 'owner', 0)), move_distance: d6 });
    rt.log(() => `ACROBATIC ESCAPE: ${metaName(unit, uid)} eligible (in engagement, D6 = ${d6}")`);
  }
  return out;
}

/** ACROBATIC_ESCAPE */
export function processAcrobaticEscape(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  const movements = (get(action, 'movements', {}) ?? {}) as Dict;
  rt.log(() => `ACROBATIC ESCAPE: ${metaName(rt.unit(uid), uid)} performs Fall Back move`);
  const changes: Change[] = [];
  for (const k of Object.keys(movements)) changes.push({ op: 'set', path: `units.${uid}.models.${k}.position`, value: posVec2(movements[k]) });
  changes.push({ op: 'set', path: `units.${uid}.flags.fell_back`, value: true });
  rt.L.acrobatic_escape_pending_units = (rt.L.acrobatic_escape_pending_units as Dict[]).filter((u) => u.unit_id !== uid);
  return afterAcrobaticEscape(rt, changes);
}

/** DECLINE_ACROBATIC_ESCAPE */
export function processDeclineAcrobaticEscape(rt: FightRt, action: Dict): Result {
  const uid = String(get(action, 'unit_id', ''));
  rt.log(() => `ACROBATIC ESCAPE: ${uid !== '' ? metaName(rt.unit(uid), uid) : ''} declined`);
  rt.L.acrobatic_escape_pending_units = (rt.L.acrobatic_escape_pending_units as Dict[]).filter((u) => u.unit_id !== uid);
  return afterAcrobaticEscape(rt, []);
}

function afterAcrobaticEscape(rt: FightRt, changes: Change[]): Result {
  const pend = rt.L.acrobatic_escape_pending_units as Dict[];
  if (pend.length > 0) return offerAcrobaticEscape(rt, createResult(true, changes), pend[0]);
  rt.log('ACROBATIC ESCAPE: All resolved — ending Fight phase');
  rt.L.awaiting_acrobatic_escape = false;
  completeNow(rt);
  return createResult(true, changes);
}

// ── misc ────────────────────────────────────────────────────────────────

/** GDScript str(Array) of strings: ["a", "b"]. */
export function gdArr(a: readonly unknown[]): string {
  return `[${a.map((x) => (typeof x === 'string' ? `"${x}"` : String(x))).join(', ')}]`;
}

export { ownerOf, unitsInER, fightIsAttachedCharacter, foldedBoard };

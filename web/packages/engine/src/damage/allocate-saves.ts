// ALLOCATE_SAVES: the defender's 11e save batch as an engine action
// (checklist 2.4; leaked-ui-rules.md §2.7 / port-inventory §6 N19).
//
// In Godot the defender's save dice, damage dice, FNP and casualty picks are
// rolled by the UI (AllocationGroupOverlay.gd:693-1186) with unseeded or
// UI-order-dependent seeds, and the phase trusts the client's `diffs`
// (APPLY_SAVES / APPLY_MELEE_SAVES). Here the same flow is a pure function
// of the pause payload (`save_data`), the defender's decisions and the
// action's RNG. Its state between steps is a plain-JSON `AllocationSession`
// that the phase keeps in `phase_state.attack.pending.allocation` (2.13/2.15).
//
// Overlay flow ported (rules part only):
//   setup              virtual Attached unit, groups, default_order, auto mode (_compute_auto_mode)
//   _on_confirm_pressed order check; attacker's [PRECISION] pick/decline; save dice rolled ONCE
//                      (`_current_rolls`), then a damage seed (`_batch_seed`); auto mode: the
//                      CasualtyPreference order, finalize
//   _show_reroll_step / _on_reroll_die_pressed / _on_keep_rolls_pressed
//                      Command Re-roll of ONE failed save die (new die + new damage seed)
//   _compute_pick_requirements / _toggle_pick / _on_confirm_removal_pressed / _on_auto_pick_pressed
//                      the defender's casualty picks inside each group (wounded model locked in)
//   _finalize_batch    Fight On Death intercept (fight phase, codex), apply, bodyguard check,
//                      secondary "unit destroyed" report
// Seeds: the overlay's `_fresh_seed()` (absi(make_rng().randi())) becomes one
// `randi()` of the action's RNG, in the overlay's order: save dice seed, damage
// seed, [re-roll seed, damage seed]. Every batch run uses GodotRng(batch_seed),
// so re-runs (re-roll, picks) reproduce the same damage dice, as in Godot.
// Not here: the "stratagem window pending" guard (_pending_window_decider) and
// the Command Re-roll CP payment / availability (StratagemManager, item 2.8):
// the phase checks the window and passes `commandRerollAvailable`.

import { arrOf, dictOf, gdIntOf, get, truthy } from '../missions/util.ts';
import type { Dict } from '../missions/util.ts';
import { cloneValue, applyChanges } from '../core/diff.ts';
import type { Change } from '../core/diff.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { DiceRng } from '../rules/dice.ts';
import { GodotRng } from '../rng/index.ts';
import { checkBodyguardDestroyed } from '../rules/attachments.ts';
import { str } from '../compat/format.ts';
import { buildGroups, defaultOrder, validateOrder } from './allocation.ts';
import type { AllocGroup } from './allocation.ts';
import { computePreferredTargets } from './casualty-preference.ts';
import { buildAttachedAllocationUnit11e, precisionEligibleGroups11e, resolveAllocationBatch11e } from './allocation-11e.ts';
import type { BatchResult, CharacterGroupVisible, SaveData } from './allocation-11e.ts';

export const ALLOCATE_SAVES = 'ALLOCATE_SAVES';

/** The defender's (and, for [PRECISION], the attacker's) decisions. Every field optional. */
export interface AllocateSavesPayload {
  /** 05.03 group order (the defender's); default Allocation.default_order. Must be legal. */
  order?: string[];
  /** 24.28: the attacker's CHARACTER group pick ('' = engine auto-pick). */
  precision_group_choice?: string;
  /** 24.28: the attacker declined the promotion. */
  decline_precision?: boolean;
  /** Command Re-roll one failed save die (raw index into the rolled dice); null/absent = keep. */
  command_reroll?: { die_index: number } | null;
  /** Casualty picks (virtual model indices); absent = Auto-pick (engine allocation). */
  casualty_picks?: number[] | null;
}

export interface PickRequirements {
  /** group id -> casualties that landed in it (only groups with a real choice) */
  required: { [gid: string]: number };
  /** group id -> pre-wounded virtual index locked into the casualty set */
  locked: { [gid: string]: number[] };
  candidates: number[];
  /** group id -> its virtual model indices */
  members: { [gid: string]: number[] };
}

export interface CommandRerollRecord {
  used: true;
  player: number;
  die_index: number;
  original: number;
  new: number;
}

/** Everything between steps; plain JSON (phase_state). */
export interface AllocationSession {
  save_data: SaveData;
  defender_player: number;
  order: string[];
  auto_mode: boolean;
  current_rolls: number[];
  batch_seed: number;
  command_reroll: CommandRerollRecord | null;
  /** 'reroll' (a failed die can be re-rolled), 'pick', 'done' */
  step: 'reroll' | 'pick' | 'done';
  preferred: number[];
  pick: PickRequirements | null;
}

export interface AllocateOptions {
  /** 24.28 visibility (TerrainManager + LoS). Default (null): O's real check, defaultCharacterGroupVisible. */
  visible?: CharacterGroupVisible | null;
  /** StratagemManager.is_command_reroll_available(defender) (item 2.8). Default false. */
  commandRerollAvailable?: boolean;
  /** FightPhase._ork11e_fod_intercept (Codex: Orks, Phase 3): rewrites the batch diffs in place. */
  fodIntercept?: ((diffs: Change[]) => void) | null;
}

export interface AllocateSavesResult {
  success: boolean;
  errors: string[];
  session: AllocationSession | null;
  batch: BatchResult | null;
  /** batch diffs, then the bodyguard-destroyed detaches (CharacterAttachmentManager) */
  diffs: Change[];
  /** units whose destruction SecondaryMissionManager.check_and_report_unit_destroyed must hear about (item 2.10) */
  secondary_reports: string[];
}

const fail = (errors: string[]): AllocateSavesResult => ({ success: false, errors, session: null, batch: null, diffs: [], secondary_reports: [] });

/** AllocationGroupOverlay._compute_auto_mode: an AI defender offline, or the "Computer allocates wounds" setting offline. */
export function allocationAutoMode(env: HookEnv, defenderPlayer: number): boolean {
  if (!env.ctx.seats.networked && env.ctx.seats.isAi(defenderPlayer)) return true;
  if (env.ctx.seats.networked) return false;
  return env.ctx.settings.autoAllocateWounds;
}

const freshSeed = (rng: DiceRng): number => Math.abs(rng.randi());

function runBatch(env: HookEnv, s: AllocationSession, board: Dict, preferred: readonly number[], visible: CharacterGroupVisible | null): BatchResult {
  return resolveAllocationBatch11e(env, s.save_data, s.order, board, new GodotRng(BigInt(s.batch_seed)), { forced_save_rolls: s.current_rolls, preferred_targets: preferred }, visible);
}

/** _failed_roll_indices: raw indices of the dice that failed (damage/prevented), identical values interchangeable. */
export function failedRollIndices(batch: BatchResult, currentRolls: readonly number[]): number[] {
  const failedValues: number[] = [];
  for (const d of batch.dice) {
    if (get<unknown>(d, 'context', '') !== 'save') continue;
    for (const ev of arrOf(get(dictOf(get(d, 'allocation_11e', {})), 'events', [])) as Dict[]) {
      const res = str(get(ev, 'result', ''));
      if (res === 'damage' || res === 'prevented') failedValues.push(gdIntOf(get(ev, 'roll', 0)));
    }
  }
  const consumed: number[] = [];
  for (const v of failedValues) {
    for (let i = 0; i < currentRolls.length; i++) {
      if (currentRolls[i] === v && !consumed.includes(i)) {
        consumed.push(i);
        break;
      }
    }
  }
  return consumed;
}

function liveModel(board: Dict, src: { unit_id: string; model_index: number } | undefined): Dict {
  if (src === undefined) return {};
  const models = arrOf(get(dictOf(get(dictOf(get(board, 'units', {})), str(src.unit_id), {})), 'models', [])) as Dict[];
  const mi = gdIntOf(src.model_index);
  return mi >= 0 && mi < models.length ? dictOf(models[mi]) : {};
}

/** _compute_pick_requirements (+ _find_wounded_virtual_index over the live board). */
export function pickRequirements(batch: BatchResult, board: Dict, groups: readonly AllocGroup[]): PickRequirements {
  const out: PickRequirements = { required: {}, locked: {}, candidates: [], members: {} };
  const destroyed = batch.models_destroyed;
  const batchGroups = batch.groups.length > 0 ? batch.groups : groups;
  for (const g of batchGroups) {
    const dead = destroyed.filter((vi) => g.model_indices.includes(gdIntOf(vi)));
    if (dead.length === 0 || dead.length >= g.model_indices.length) continue;
    out.required[g.id] = dead.length;
    out.locked[g.id] = [];
    out.members[g.id] = [...g.model_indices];
    if (g.has_wounded) {
      let wounded = -1;
      for (const vi of g.model_indices) {
        const m = liveModel(board, batch.sources[vi]);
        if (Object.keys(m).length === 0) continue;
        const w = gdIntOf(get(m, 'wounds', 1));
        if (gdIntOf(get(m, 'current_wounds', w)) < w) {
          wounded = vi;
          break;
        }
      }
      if (wounded !== -1) out.locked[g.id].push(wounded);
    }
    if (dead.length - out.locked[g.id].length > 0) {
      for (const vi of g.model_indices) if (!out.locked[g.id].includes(vi)) out.candidates.push(vi);
    }
  }
  return out;
}

/**
 * Step 1 (_on_confirm_pressed): check the order and the [PRECISION] pick, roll
 * the save dice and the damage seed; auto mode applies the CasualtyPreference
 * order and is done.
 */
export function startAllocation(env: HookEnv, saveData: SaveData, defenderPlayer: number, payload: AllocateSavesPayload, board: Dict, rng: DiceRng, opts: AllocateOptions = {}): { session: AllocationSession | null; batch: BatchResult | null; errors: string[] } {
  const visible = opts.visible ?? null;
  const targetUnitId = str(get(saveData, 'target_unit_id', ''));
  if (Object.keys(dictOf(get(dictOf(get(board, 'units', {})), targetUnitId, {}))).length === 0) return { session: null, batch: null, errors: [`target unit ${targetUnitId} not found`] };
  const virtual = buildAttachedAllocationUnit11e(env, targetUnitId, board).unit;
  const groups = buildGroups(virtual);
  const order = payload.order !== undefined && payload.order.length > 0 ? [...payload.order] : defaultOrder(groups);
  const check = validateOrder(groups, order);
  if (!check.valid) return { session: null, batch: null, errors: check.errors.map((e) => `Illegal order: ${e}`) };
  const sd = cloneValue(saveData) as SaveData;
  if (truthy(get(sd, 'has_precision', false))) {
    if (payload.decline_precision === true) {
      sd.precision_group_choice = '';
      sd.has_precision = false;
    } else if (payload.precision_group_choice !== undefined && payload.precision_group_choice !== '') {
      const eligible = precisionEligibleGroups11e(env, sd, board, visible).map((g) => g.id);
      if (!eligible.includes(payload.precision_group_choice)) return { session: null, batch: null, errors: [`precision group ${payload.precision_group_choice} is not an eligible visible CHARACTER group`] };
      sd.precision_group_choice = payload.precision_group_choice;
    }
  }
  const autoMode = allocationAutoMode(env, defenderPlayer);
  const wounds = gdIntOf(get(sd, 'wounds_to_save', 0));
  const currentRolls = wounds > 0 ? new GodotRng(BigInt(freshSeed(rng))).rollD6(wounds) : [];
  const batchSeed = freshSeed(rng);
  const preferred = autoMode ? computePreferredTargets(virtual, { ctx: env.ctx, state: board }, { defender_player: defenderPlayer }) : [];
  const session: AllocationSession = {
    save_data: sd, defender_player: defenderPlayer, order, auto_mode: autoMode,
    current_rolls: currentRolls, batch_seed: batchSeed, command_reroll: null, step: 'done', preferred, pick: null,
  };
  const batch = runBatch(env, session, board, preferred, visible);
  env.ctx.logger.debug(`ALLOCATE_SAVES: rolled saves ${str(currentRolls)} → ${batch.saves_failed} failed, ${batch.casualties} casualties`);
  if (autoMode) return { session, batch, errors: [] };
  if (batch.saves_failed > 0 && opts.commandRerollAvailable === true) session.step = 'reroll';
  else enterPick(session, batch, board, groups);
  return { session, batch, errors: [] };
}

function enterPick(s: AllocationSession, batch: BatchResult, board: Dict, groups: readonly AllocGroup[]): void {
  const req = pickRequirements(batch, board, groups);
  if (Object.keys(req.required).length === 0 || req.candidates.length === 0) {
    s.step = 'done';
    s.pick = null;
  } else {
    s.step = 'pick';
    s.pick = req;
  }
}

/** Step 2 (_on_reroll_die_pressed / _on_keep_rolls_pressed): dieIndex null keeps the rolls. */
export function rerollSave(env: HookEnv, s: AllocationSession, dieIndex: number | null, board: Dict, rng: DiceRng, opts: AllocateOptions = {}): { batch: BatchResult | null; errors: string[] } {
  const visible = opts.visible ?? null;
  if (s.step !== 'reroll') return { batch: null, errors: ['no Command Re-roll is offered at this step'] };
  let batch = runBatch(env, s, board, [], visible);
  if (dieIndex !== null) {
    if (s.command_reroll !== null) return { batch: null, errors: ['the Command Re-roll was already used'] };
    const failed = failedRollIndices(batch, s.current_rolls);
    if (!failed.includes(dieIndex)) return { batch: null, errors: [`die ${dieIndex} did not fail its save`] };
    const original = s.current_rolls[dieIndex];
    const newRoll = new GodotRng(BigInt(freshSeed(rng))).rollD6(1)[0];
    s.current_rolls = [...s.current_rolls];
    s.current_rolls[dieIndex] = newRoll;
    s.batch_seed = freshSeed(rng);
    s.command_reroll = { used: true, player: s.defender_player, die_index: dieIndex, original, new: newRoll };
    batch = runBatch(env, s, board, [], visible);
    env.ctx.logger.debug(`ALLOCATE_SAVES: COMMAND RE-ROLL — die ${dieIndex}: ${original} → ${newRoll}`);
  }
  const groups = buildGroups(buildAttachedAllocationUnit11e(env, str(get(s.save_data, 'target_unit_id', '')), board).unit);
  enterPick(s, batch, board, groups);
  return { batch, errors: [] };
}

/** Step 3 (_on_confirm_removal_pressed / _on_auto_pick_pressed): picks null = Auto-pick. */
export function pickCasualties(env: HookEnv, s: AllocationSession, picks: readonly number[] | null, board: Dict, opts: AllocateOptions = {}): { batch: BatchResult | null; errors: string[] } {
  const visible = opts.visible ?? null;
  if (s.step !== 'pick' || s.pick === null) return { batch: null, errors: ['no casualty pick is required at this step'] };
  if (picks === null) {
    s.step = 'done';
    return { batch: runBatch(env, s, board, [], visible), errors: [] };
  }
  const req = s.pick;
  const selected: { [gid: string]: number[] } = {};
  for (const gid of Object.keys(req.required)) selected[gid] = [];
  const groupOf = (vi: number): string => {
    for (const gid of Object.keys(req.required)) if (req.members[gid].includes(vi) && !req.locked[gid].includes(vi)) return gid;
    return '';
  };
  for (const vi of picks) {
    const gid = req.candidates.includes(vi) ? groupOf(vi) : '';
    if (gid === '') return { batch: null, errors: [`model ${vi} is not a casualty candidate`] };
    if (selected[gid].includes(vi)) return { batch: null, errors: [`model ${vi} picked twice`] };
    selected[gid].push(vi);
  }
  const preferred: number[] = [];
  for (const gid of Object.keys(req.required)) {
    const need = req.required[gid] - req.locked[gid].length;
    if (selected[gid].length !== need) return { batch: null, errors: [`group ${gid}: pick ${need} model(s), got ${selected[gid].length}`] };
    preferred.push(...req.locked[gid], ...selected[gid]);
  }
  s.preferred = preferred;
  s.step = 'done';
  return { batch: runBatch(env, s, board, preferred, visible), errors: [] };
}

/**
 * _finalize_batch (rules part): Fight On Death intercept, the batch diffs,
 * then CharacterAttachmentManager.check_bodyguard_destroyed on the
 * post-batch state; the secondary "unit destroyed" report is returned for
 * the caller (SecondaryMissionManager, item 2.10).
 */
export function finalizeAllocation(env: HookEnv, s: AllocationSession, batch: BatchResult, board: Dict, opts: AllocateOptions = {}): AllocateSavesResult {
  const diffs = cloneValue(batch.diffs) as Change[];
  if (opts.fodIntercept) opts.fodIntercept(diffs);
  const out: AllocateSavesResult = { success: true, errors: [], session: s, batch: { ...batch, diffs }, diffs: [...diffs], secondary_reports: [] };
  const targetUnitId = str(get(s.save_data, 'target_unit_id', ''));
  if (batch.casualties > 0) {
    const post = { units: cloneValue(get(board, 'units', {})) };
    applyChanges(post, diffs);
    const bg = checkBodyguardDestroyed({ ctx: env.ctx, state: post }, targetUnitId);
    out.diffs.push(...bg.diffs);
    out.secondary_reports.push(targetUnitId);
  }
  return out;
}

/**
 * The whole ALLOCATE_SAVES in one call (an AI defender, a replay, or a UI
 * that collected every decision): start, then the re-roll step and the pick
 * step with the payload's decisions, then finalize. A decision the flow does
 * not reach (no failed die, no choice to make) is ignored, as the overlay
 * never offers it; an illegal one fails the action.
 */
export function resolveAllocateSaves(env: HookEnv, saveData: SaveData, defenderPlayer: number, payload: AllocateSavesPayload, board: Dict, rng: DiceRng, opts: AllocateOptions = {}): AllocateSavesResult {
  const st = startAllocation(env, saveData, defenderPlayer, payload, board, rng, opts);
  if (st.session === null || st.batch === null) return fail(st.errors);
  const s = st.session;
  let batch = st.batch;
  if (s.step === 'reroll') {
    const r = rerollSave(env, s, payload.command_reroll?.die_index ?? null, board, rng, opts);
    if (r.batch === null) return fail(r.errors);
    batch = r.batch;
  }
  if (s.step === 'pick') {
    const p = pickCasualties(env, s, payload.casualty_picks ?? null, board, opts);
    if (p.batch === null) return fail(p.errors);
    batch = p.batch;
  }
  return finalizeAllocation(env, s, batch, board, opts);
}

/** validate: the same resolution, dry (pure, the action's own RNG stream). */
export function validateAllocateSaves(env: HookEnv, saveData: SaveData, defenderPlayer: number, payload: AllocateSavesPayload, board: Dict, rng: DiceRng, opts: AllocateOptions = {}): { valid: boolean; errors: string[] } {
  const r = resolveAllocateSaves(env, saveData, defenderPlayer, payload, board, rng, opts);
  return { valid: r.success, errors: r.errors };
}

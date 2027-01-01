// The non-reactive Godot dialogs (40k/scripts/*Dialog.gd; DialogConstants.gd
// and DialogUtils.gd are helpers) and the fight-step prompts, as
// DecisionRequests for mountPrompt. Every option is a candidate the ENGINE
// accepts: candidates come from the state, and each one is kept only when the
// current phase handler's validate() accepts the action it would send (no
// rule copied here). Submits build the engine action Godot's controller sends.
//
//   CharacterAttachDialog    -> characterAttachRequest   (ATTACH_CHARACTER_DEPLOYMENT / COMPOSITE_DEPLOY attach_data)
//   TransportEmbarkDialog    -> transportEmbarkRequest   (EMBARK_UNITS_DEPLOYMENT / COMPOSITE_DEPLOY embark_data)
//   DeploymentTransportDialog   unused in Godot (no script loads it) — not ported
//   DisembarkDialog          -> disembarkRequest         (DISEMBARK_UNIT; the board places the models: CONFIRM_DISEMBARK)
//   FiringDeckDialog         -> firingDeckRequest        (FIRING_DECK_SELECT, ShootingPhase firing-deck setup)
//   WeaponOrderDialog        -> weaponOrderRequest       (RESOLVE_WEAPON_SEQUENCE after CONFIRM_TARGETS' weapon_order_required)
//   NextWeaponDialog         -> requestFromResult(sequential_pause) in prompt.ts
//   FormationsDeclarationDialog -> formationsRequest     (the FORMATIONS phase's own offers)
//   GameOverDialog           -> gameOverRequest          (state only; the host returns to its menu)
//   SaveLoadDialog           -> mountSaveLoad            (host storage; no engine action)
// Fight step (Godot FightController + AttackAssignment / PileIn / Consolidate dialogs):
//   attackAssignmentRequest, pileInRequest, consolidateRequest.

import type { Action, EngineContext } from '@w40k/engine/core';
import { generateWeaponId } from '@w40k/engine/data';
import { firingDeck, shootingFor } from '@w40k/engine/phases/shooting';
import { checkConsolidationModelMove, consolidationContext, consolidationStepData, fightConsolidationDistance, fightLegalStrikes } from '@w40k/engine/phases/fight';
import { canUnitConsolidate, canUnitPileIn, fightTargetsInEngagement } from '@w40k/engine/rules/fight';
import { Phase, UnitStatus } from '@w40k/engine/state';
import { getUnitMeleeWeapons } from '@w40k/engine/weapons';
import { cloneValue, dispatch } from '@w40k/engine/core';
import { godotDefect } from '@w40k/engine/engine';
import { unitCapacityCost } from '@w40k/engine/rules/transports';
import { setupQueries } from '@w40k/engine/phases/setup';
import { engagementRangeInches } from '@w40k/engine/geometry';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { phaseActions } from './phase-bar.ts';
import { codexFormationOptions } from './codex/index.ts';
import { gameOverView } from './game-over.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';
import { esc, isDict, mountPanel, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiEvents, UiModel } from './model.ts';

/** The current phase handler accepts `a` (its validate; false when the phase has no handler or the action type). */
export function engineAccepts(ctx: EngineContext, state: State, a: Action): boolean {
  const h = ctx.registry?.get(Number(state.meta?.phase));
  if (h === undefined || !h.actionTypes.has(String(a.type))) return false;
  try {
    return h.validate(ctx, state, a).valid === true;
  } catch {
    return false;
  }
}

/** The current phase handler's validate of `a`, with its errors (Godot's messages). */
export function engineValidate(ctx: EngineContext, state: State, a: Action): { valid: boolean; errors: string[] } {
  const h = ctx.registry?.get(Number(state.meta?.phase));
  if (h === undefined || !h.actionTypes.has(String(a.type))) return { valid: false, errors: [`${String(a.type)} is not available in this phase`] };
  try {
    const v = h.validate(ctx, state, a) as { valid: boolean; errors?: unknown[]; error?: unknown };
    return { valid: v.valid === true, errors: (v.errors ?? (v.error ? [v.error] : [])).map(String) };
  } catch (e) {
    return { valid: false, errors: [String(e)] };
  }
}

/** A model placement the board drafts: model index -> {x, y} in px (PILE_IN / CONSOLIDATE `movements`). */
/** `rotation`: a pile-in / consolidate model's new facing when it was turned (FightController current_model_rotations). */
export type BoardDraft = { [modelIndex: string]: { x: number; y: number; rotation?: number } };

/**
 * The board-move contract (agreed with @w40k/board): a 'board' prompt option
 * carries one. The board drags the unit's models and hands each draft to
 * hud.setDraft(draft); ui-kit runs validate(draft) — the engine handler's own
 * validate of the full action — shows the errors and sends action(draft) on
 * Confirm. The board may call validate itself to colour models.
 */
export interface BoardMove {
  kind: 'pile_in' | 'consolidate' | 'disembark' | 'reinforcement' | 'redeploy';
  unitId: string;
  player: number;
  maxInches: number;
  /** The engine's constraints in words (12.08 mode / objective, disembark range). */
  notes: string[];
  objective?: string;
  validate(draft: BoardDraft): { valid: boolean; errors: string[] };
  action(draft: BoardDraft): Action;
  /** The actions Confirm sends in order, when one action is not enough (the redeploy: a model at a time, then CONFIRM); default [action(draft)]. */
  sequence?(draft: BoardDraft): Action[];
  /**
   * Switching to this move from another of the same unit (the ConsolidateDialog mode picker): the drafted models still
   * legal under it (FightController.set_consolidate_mode_11e keeps them; the illegal ones go back to where they stood).
   */
  keepLegal?(draft: BoardDraft): { kept: BoardDraft; reverted: string[] };
}

const units = (state: State): Dict[] => Object.values((state.units ?? {}) as Dict) as Dict[];
const kw = (u: Dict): string[] => ((u.meta?.keywords ?? []) as unknown[]).map(String);

// ── deployment ───────────────────────────────────────────────────────────

/**
 * CharacterAttachDialog (DeploymentController._show_character_attach_dialog):
 * the player's undeployed CHARACTERs the engine lets join `bodyguardId`
 * (CharacterAttachmentManager.get_attachable_characters -> the deployment
 * handler's ATTACH_CHARACTER_DEPLOYMENT validation). Pick any number.
 */
export function characterAttachRequest(ctx: EngineContext, state: State, bodyguardId: string): DecisionRequest | null {
  const bg = state.units?.[bodyguardId] as Dict | undefined;
  if (!isDict(bg)) return null;
  const player = Number(bg.owner ?? 0);
  const mk = (ids: readonly string[]): Action => ({ type: 'ATTACH_CHARACTER_DEPLOYMENT', player, bodyguard_id: bodyguardId, character_ids: [...ids] });
  const options: PromptOption[] = units(state)
    .filter((u) => Number(u.owner) === player && kw(u).includes('CHARACTER') && u.id !== bodyguardId && (u.attached_to ?? null) === null)
    .filter((u) => engineAccepts(ctx, state, mk([String(u.id)])))
    .map((u) => ({ id: String(u.id), label: unitLabel(state, String(u.id)), action: mk([String(u.id)]), highlight: [String(u.id)] }));
  if (options.length === 0) return null;
  return {
    key: `attach:${bodyguardId}`,
    dialog: 'CharacterAttachDialog',
    variant: 'multi',
    player,
    title: `Attach characters — ${unitLabel(state, bodyguardId)}`,
    body: 'Characters that join this unit deploy with it.',
    options,
    pick: { min: 1, max: options.length, submit: (ids) => mk(ids) },
    decline: { id: 'none', label: 'No characters', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/**
 * TransportEmbarkDialog (DeploymentController._show_transport_embark_dialog):
 * the player's undeployed units the engine lets start embarked in
 * `transportId` (EMBARK_UNITS_DEPLOYMENT validation: keywords, capacity). The
 * combined pick is validated again on submit (capacity is shared).
 */
export function transportEmbarkRequest(ctx: EngineContext, state: State, transportId: string): DecisionRequest | null {
  const t = state.units?.[transportId] as Dict | undefined;
  if (!isDict(t) || !isDict(t.transport_data)) return null;
  const player = Number(t.owner ?? 0);
  const mk = (ids: readonly string[]): Action => ({ type: 'EMBARK_UNITS_DEPLOYMENT', player, transport_id: transportId, unit_ids: [...ids] });
  const options: PromptOption[] = units(state)
    .filter((u) => Number(u.owner) === player && u.id !== transportId && Number(u.status) === UnitStatus.UNDEPLOYED)
    .filter((u) => engineAccepts(ctx, state, mk([String(u.id)])))
    .map((u) => ({ id: String(u.id), label: unitLabel(state, String(u.id)), detail: `${((u.models ?? []) as unknown[]).length} models`, action: mk([String(u.id)]) }));
  if (options.length === 0) return null;
  return {
    key: `embark:${transportId}`,
    dialog: 'TransportEmbarkDialog',
    variant: 'multi',
    player,
    title: `Embark — ${unitLabel(state, transportId)}`,
    body: `Capacity ${Number(t.transport_data.capacity ?? 0)}. Units picked start the battle embarked.`,
    options,
    pick: { min: 1, max: options.length, submit: (ids) => mk(ids), valid: (ids) => engineAccepts(ctx, state, mk(ids)) },
    decline: { id: 'none', label: 'Deploy empty', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

// ── movement ─────────────────────────────────────────────────────────────

/** MovementPhase.is_ork11e_assault_disembark_pending(unit_id): READIED BRAWLERS waits on `unitId` (phase_state.movement._ork11e_assault_disembark). */
export function assaultDisembarkPending(state: State, unitId: string): boolean {
  const ad = state.phase_state?.movement?._ork11e_assault_disembark as Dict | undefined;
  return isDict(ad) && Object.keys(ad).length > 0 && Array.isArray(ad.remaining) && (ad.remaining as unknown[]).includes(unitId);
}

/** DisembarkDialog._build_dialog_text (DisembarkDialog.gd:80-125): the question, the transport's status block, the rules. */
function disembarkDialogText(state: State, unitId: string): string {
  const u = state.units?.[unitId] as Dict;
  const t = (state.units?.[String(u.embarked_in)] ?? {}) as Dict;
  const name = (x: Dict, id: string): string => String(x.meta?.display_name ?? x.meta?.name ?? id);
  const f = (isDict(t.flags) ? t.flags : {}) as Dict;
  let text = `Do you want to disembark ${name(u, unitId)} from ${name(t, String(u.embarked_in))}?`;
  if (f.advanced === true) text += '\n\nWARNING: Cannot disembark!\nThe transport has Advanced this turn.\nUnits cannot disembark from a transport that Advanced.';
  else if (f.fell_back === true) text += '\n\nWARNING: Cannot disembark!\nThe transport has Fallen Back this turn.\nUnits cannot disembark from a transport that Fell Back.';
  else if (f.ork11e_readied_brawlers === true) text += '\n\nREADIED BRAWLERS — Assault Disembark (18.06)\n• The disembarked unit cannot move further this phase\n• The disembarked unit CAN still declare a charge';
  else if (f.moved === true) text += '\n\nWARNING: Movement Restrictions\nThe transport has already moved this turn.\n• The disembarked unit cannot move further\n• The disembarked unit cannot charge\n• The unit can still shoot and fight normally';
  else text += '\n\nThe transport has not moved yet.\nThe disembarked unit will be able to move normally.';
  text += '\n\nDisembark Rules:\n• Models must be placed wholly within 3" of the transport\n• Models cannot be placed within Engagement Range of enemies\n• All models must be placed or the unit cannot disembark';
  return text;
}

/**
 * "Stay Embarked" (DisembarkDialog cancel, MovementController._on_disembark_canceled): during READIED BRAWLERS it
 * declines that unit's assault disembark (SKIP_ASSAULT_DISEMBARK); otherwise it just closes the dialog.
 */
function stayEmbarked(state: State, unitId: string, player: number): PromptOption {
  const action: Action = assaultDisembarkPending(state, unitId) ? { type: 'SKIP_ASSAULT_DISEMBARK', player, actor_unit_id: unitId, payload: { unit_id: unitId } } : { type: '__UI_CANCEL__' };
  return { id: 'cancel', label: 'Stay Embarked', tone: 'decline', action };
}

/**
 * DisembarkDialog._combat_disembark_could_apply (DisembarkDialog.gd:151-185): an enemy model (not embarked) is within
 * 3" + Engagement Range + the unit's largest base (inches) of the transport, edge to edge — only then can the 3"
 * Tactical set-up be blocked by Engagement Range, so Combat Disembark (18.04) can be the mandatory mode.
 */
export function combatDisembarkCouldApply(state: State, unitId: string): boolean {
  const u = state.units?.[unitId] as Dict | undefined;
  const t = state.units?.[String(u?.embarked_in ?? '')] as Dict | undefined;
  if (!isDict(u) || !isDict(t)) return false;
  let maxBase = 0;
  for (const m of (u.models ?? []) as Dict[]) {
    if (m.alive === false) continue;
    let mm = Number(m.base_mm ?? 32);
    const d = m.base_dimensions as Dict | undefined;
    if (isDict(d) && Object.keys(d).length > 0) mm = Math.max(mm, Number(d.length ?? mm), Number(d.width ?? mm));
    maxBase = Math.max(maxBase, mm / 25.4);
  }
  const threshold = 3 + engagementRangeInches() + maxBase;
  const foe = 3 - Number(u.owner ?? 1);
  for (const [eid, e] of Object.entries((state.units ?? {}) as Dict) as [string, Dict][]) {
    if (Number(e.owner ?? 0) !== foe || (e.embarked_in ?? null) !== null) continue;
    for (const em of (e.models ?? []) as Dict[]) {
      if (em.alive === false || em.position == null) continue;
      for (const tm of (t.models ?? []) as Dict[]) {
        if (tm.alive === false || tm.position == null) continue;
        if (modelDistancePxState(tm, em) / 40 <= threshold) {
          console.debug(`[ui-kit disembark] Combat Disembark offered — enemy ${eid} within ${threshold.toFixed(1)}" of transport`);
          return true;
        }
      }
    }
  }
  return false;
}

/** DisembarkDialog's Combat Disembark tick (DisembarkDialog.gd:135-136), as its own answer. */
const COMBAT_DISEMBARK_DETAIL = 'Only if the unit cannot be set up within 3" outside Engagement Range: 6" set-up, may be placed engaged with the transport\'s foes; hazard roll per model, battle-shocked, no charge';

/**
 * DisembarkDialog (MovementController): disembark `unitId` (DISEMBARK_UNIT); the board then places it (CONFIRM_DISEMBARK). Godot's texts.
 * Godot's "Use Combat Disembark (18.04)" tick (shown when the transport has not moved / advanced / fallen back and a
 * foe is near enough: combatDisembarkCouldApply) is a second answer here: DISEMBARK_UNIT with payload
 * can_setup_tactical=false, which the placement (disembarkPlacementRequest) carries into CONFIRM_DISEMBARK
 * (MovementController._on_disembark_confirmed, :3337-3354, :3399).
 */
export function disembarkRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || (u.embarked_in ?? null) === null) return null;
  const player = Number(u.owner ?? 0);
  const a: Action = { type: 'DISEMBARK_UNIT', player, actor_unit_id: unitId };
  if (!engineAccepts(ctx, state, a)) return null;
  const options: PromptOption[] = [{ id: 'disembark', label: 'Disembark', tone: 'primary', action: a, highlight: [unitId] }];
  const tf = (state.units?.[String(u.embarked_in)]?.flags ?? {}) as Dict;
  // (READIED BRAWLERS: the engine's mode is Assault Disembark whatever the tick says — no combat answer then)
  if (tf.advanced !== true && tf.fell_back !== true && tf.moved !== true && !assaultDisembarkPending(state, unitId) && combatDisembarkCouldApply(state, unitId)) {
    options.push({ id: 'combat', label: 'Use Combat Disembark (18.04)', detail: COMBAT_DISEMBARK_DETAIL, action: { ...a, payload: { can_setup_tactical: false } }, highlight: [unitId] });
  }
  return {
    key: `disembark:${unitId}`,
    dialog: 'DisembarkDialog',
    variant: 'confirm',
    player,
    title: 'Disembark Unit',
    body: disembarkDialogText(state, unitId),
    options,
    decline: stayEmbarked(state, unitId, player),
  };
}

/**
 * Codex: Orks (11e) READIED BRAWLERS (MovementController._on_ork11e_assault_disembark_requested): while the follow-up
 * waits (phase_state.movement._ork11e_assault_disembark, re-asked per remaining unit), the owner gets the usual
 * DisembarkDialog for the next waiting unit — with the READIED BRAWLERS block — from the state alone (a reload too).
 * Disembark -> DISEMBARK_UNIT, then the placement (requestFromResult) -> CONFIRM_DISEMBARK; Stay Embarked ->
 * SKIP_ASSAULT_DISEMBARK. Godot skips it for an AI owner (the engine places for the AI).
 */
export function assaultDisembarkRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
  const ad = state.phase_state?.movement?._ork11e_assault_disembark as Dict | undefined;
  if (!isDict(ad) || !Array.isArray(ad.remaining) || ad.remaining.length === 0) return null;
  const uid = String(ad.remaining[0]);
  const r = disembarkRequest(ctx, state, uid);
  return r === null ? null : { ...r, key: `assault-disembark:${uid}` };
}

/**
 * DisembarkDialog's second half (MovementController placement after
 * DISEMBARK_UNIT): the board sets the unit up; CONFIRM_DISEMBARK with the
 * positions, validated by the engine's MovementPhase (wholly within 3" of the
 * transport, not in engagement range...). Cancelling a READIED BRAWLERS placement
 * is Stay Embarked (SKIP_ASSAULT_DISEMBARK), as in Godot.
 */
export function disembarkPlacementRequest(ctx: EngineContext, state: State, unitId: string, opts: { /** Combat Disembark (18.04): the dialog's tick */ combat?: boolean } = {}): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || (u.embarked_in ?? null) === null) return null;
  const player = Number(u.owner ?? 0);
  const combat = opts.combat === true;
  // DisembarkController: the 18.04 mode's set-up range (6" Combat Disembark, else 3"), echoed to the phase as
  // payload.can_setup_tactical=false (MovementController.gd:3399)
  const base: Action = { type: 'CONFIRM_DISEMBARK', player, actor_unit_id: unitId, payload: combat ? { positions: [], can_setup_tactical: false } : { positions: [] } };
  const assault = assaultDisembarkPending(state, unitId);
  const transport = unitLabel(state, String(u.embarked_in));
  const notes = combat
    ? [`Combat Disembark (18.04): set up wholly within 6" of ${transport}`, "May be set up engaged only with enemy units the transport is engaged with", 'Battle-shocked, cannot charge; hazard roll per model']
    : [`Set up wholly within 3" of ${transport}`, 'Not within Engagement Range of enemy models'];
  if (assault) notes.push('READIED BRAWLERS — Assault Disembark (18.06): no further move this phase, can still charge');
  const board = boardMove(ctx, state, 'disembark', unitId, player, base, notes, undefined, combat ? 6 : 3);
  return {
    key: `disembark-place:${unitId}`,
    dialog: 'DisembarkDialog',
    variant: 'board',
    player,
    title: `Place ${unitLabel(state, unitId)}`,
    options: [{ id: 'confirm', label: `Disembark: ${unitLabel(state, unitId)}`, tone: 'primary', highlight: [unitId], action: base, board }],
    decline: assault ? stayEmbarked(state, unitId, player) : undefined,
  };
}

/**
 * RapidIngressDialog (MovementController._on_rapid_ingress_opportunity, RapidIngressDialog.gd): the opponent's
 * Movement phase is ending and MovementPhase waits on the REACTING player (phase_state.movement._awaiting_rapid_ingress,
 * _rapid_ingress_player, _rapid_ingress_eligible_units — the engine lists no actions for it, as Godot's
 * get_available_actions does not). From the state alone (another seat, a reload): "Rapid Ingress Available -
 * Player N", the 11e card text, "Arrive (1 CP)" per eligible reserve unit ("[DS]" / "[SR]" <name>) ->
 * USE_RAPID_INGRESS (Godot's payload), "Decline" -> DECLINE_RAPID_INGRESS. The set-up follows
 * (rapidIngressPlacementRequest).
 */
/** The answer RapidIngressDialog's "Arrive (1 CP)" sends for `unitId` (MovementPhase USE_RAPID_INGRESS). */
export function rapidIngressUse(state: State, unitId: string): Action {
  const player = Number(state.phase_state?.movement?._rapid_ingress_player ?? 0);
  return { type: 'USE_RAPID_INGRESS', unit_id: unitId, player, actor_unit_id: unitId, payload: { unit_id: unitId } };
}

/** The units the pending Rapid Ingress decision offers `player` ([] when no such decision is open). */
export function rapidIngressEligible(state: State, player: number): string[] {
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  if (Number(state.meta?.phase) !== Phase.MOVEMENT || mv._awaiting_rapid_ingress !== true || Number(mv._rapid_ingress_player ?? 0) !== player) return [];
  return ((Array.isArray(mv._rapid_ingress_eligible_units) ? mv._rapid_ingress_eligible_units : []) as Dict[]).map((r) => String(r.unit_id ?? '')).filter((u) => u !== '');
}

export function rapidIngressRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  if (mv._awaiting_rapid_ingress !== true) return null;
  const player = Number(mv._rapid_ingress_player ?? 0);
  const rows = (Array.isArray(mv._rapid_ingress_eligible_units) ? mv._rapid_ingress_eligible_units : []) as Dict[];
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  // GameState.ingress_opponent_dz_ban_applies(battle_round, false): before the third battle round.
  const dzBan = Number(state.meta?.battle_round ?? 1) < 3;
  const effect =
    "Your opponent's Movement phase is ending. Select one of your strategic reserves units (not AIRCRAFT) to make an ingress move: set it up wholly within 6\" of a battlefield edge and more than 8\" from all enemy units (20.04)." +
    (dzBan ? " Before the third battle round, no models can be set up within your opponent's deployment zone." : '');
  const options: PromptOption[] = rows.map((r) => {
    const uid = String(r.unit_id ?? '');
    const tag = String(r.reserve_type ?? 'strategic_reserves') === 'deep_strike' ? '[DS]' : '[SR]';
    return { id: `ri:${uid}`, label: 'Arrive (1 CP)', group: `${tag} ${String(r.unit_name ?? unitLabel(state, uid))}`, tone: 'primary', highlight: [uid], action: rapidIngressUse(state, uid) };
  });
  return {
    key: `rapid-ingress:${player}`,
    dialog: 'RapidIngressDialog',
    variant: 'choose',
    player,
    grouped: true,
    title: `Rapid Ingress Available - Player ${player}`,
    body: `RAPID INGRESS\nCore Stratagem (15.07)\nCost: 1 CP (You have ${cp} CP)\n${effect}\nSelect a reserve unit to bring in:`,
    options,
    decline: { id: 'decline', label: 'Decline', tone: 'decline', action: { type: 'DECLINE_RAPID_INGRESS', player, actor_unit_id: '' } },
  };
}

/**
 * ScatterDialog (MovementController._on_scatter_opportunity, dialogs/ScatterDialog.gd): an enemy unit just ended a
 * move within 9" of the REACTING player's Grot Tanks (phase_state.movement._awaiting_scatter, _scatter_player,
 * _scatter_eligible_units, _scatter_trigger_unit_id — no listed actions, as Godot's get_available_actions). From the
 * state alone: "Scatter! Available - Player N", SCATTER! / Grot Tanks - Datasheet Ability, the effect line, "Scatter!
 * (6\" move)" per eligible unit -> USE_SCATTER {payload.unit_id} (MovementController._on_scatter_used), "Decline" ->
 * DECLINE_SCATTER. The 6" move itself is the board's Movement reactive move (flows.movementReactiveMove).
 */
export function scatterRequest(_ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  if (mv._awaiting_scatter !== true) return null;
  const player = Number(mv._scatter_player ?? 0);
  const rows = (Array.isArray(mv._scatter_eligible_units) ? mv._scatter_eligible_units : []) as Dict[];
  const trig = String(mv._scatter_trigger_unit_id ?? '');
  const triggerName = trig !== '' ? unitLabel(state, trig) : 'Unknown';
  const options: PromptOption[] = rows.map((r) => {
    const uid = String(r.unit_id ?? '');
    return { id: `scatter:${uid}`, label: 'Scatter! (6" move)', group: String(r.unit_name ?? unitLabel(state, uid)), tone: 'primary', highlight: [uid], action: { type: 'USE_SCATTER', player, actor_unit_id: uid, payload: { unit_id: uid } } };
  });
  return {
    key: `scatter:${player}`,
    dialog: 'ScatterDialog',
    variant: 'choose',
    player,
    grouped: true,
    title: `Scatter! Available - Player ${player}`,
    body: `SCATTER!\nGrot Tanks - Datasheet Ability\nEnemy unit ${triggerName} just ended a move within 9". Select one of your units to make a Normal move of up to 6" (no CP cost).\nSelect a unit to scatter:`,
    options,
    decline: { id: 'decline', label: 'Decline', tone: 'decline', action: { type: 'DECLINE_SCATTER', player, actor_unit_id: '' } },
  };
}

/**
 * The Rapid Ingress set-up (Main._begin_rapid_ingress_placement: the deployment controller in reinforcement mode):
 * after USE_RAPID_INGRESS the chosen unit (phase_state.movement._rapid_ingress_unit_id, still in reserves) is set
 * up by its owner; PLACE_RAPID_INGRESS_REINFORCEMENT {unit_id, model_positions}, judged by the engine's
 * MovementPhase (>8" from enemies, within 6" of an edge for Strategic Reserves, the DZ ban before round 3).
 * A 'board' request with a 'reinforcement' BoardMove; from the state alone.
 */
export function rapidIngressPlacementRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.MOVEMENT) return null;
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  const uid = String(mv._rapid_ingress_unit_id ?? '');
  const u = uid !== '' ? (state.units?.[uid] as Dict | undefined) : undefined;
  if (!isDict(u) || Number(u.status) !== UnitStatus.IN_RESERVES) return null;
  const player = Number(mv._rapid_ingress_player ?? u.owner ?? 0);
  const ds = String(u.reserve_type ?? 'strategic_reserves') === 'deep_strike';
  const base: Action = { type: 'PLACE_RAPID_INGRESS_REINFORCEMENT', player, unit_id: uid, model_positions: [] };
  // Main's status line: "Rapid Ingress: placing <name> (<type>) — >8" from enemies[ — within 6" of board edge]".
  const notes = [`Rapid Ingress: placing ${String(u.meta?.name ?? uid)} (${ds ? 'Deep Strike' : 'Strategic Reserves'}) — >8" from enemies${ds ? '' : ' — within 6" of board edge'}`];
  if (Number(state.meta?.battle_round ?? 1) < 3 && !ds) notes.push("Before the third battle round: not within your opponent's deployment zone");
  const board = boardMove(ctx, state, 'reinforcement', uid, player, base, notes);
  // A way back out (the unit stays in reserves, the CP refunded) when the engine takes a DECLINE now: the rules
  // profile with GODOT DEFECT Y3-5 fixed. Godot has none after USE (a unit with no legal set-up deadlocks the game).
  const back: Action = { type: 'DECLINE_RAPID_INGRESS', player, actor_unit_id: '' }; // MovementController._on_rapid_ingress_declined
  return {
    key: `rapid-ingress-place:${uid}`,
    dialog: 'RapidIngressDialog',
    variant: 'board',
    player,
    title: `Place ${unitLabel(state, uid)}`,
    options: [{ id: 'place', label: `Rapid Ingress: ${unitLabel(state, uid)}`, tone: 'primary', highlight: [uid], action: base, board }],
    // Godot's set-up (Main._begin_rapid_ingress_placement) has no way back: after USE the DECLINE is refused
    // (GODOT DEFECT Y3-5), so no button. A game playing Y3-5 fixed accepts the DECLINE after USE (the unit stays
    // in reserves, the stratagem is given back): offered only then. Godot has no label for it.
    ...(engineAccepts(ctx, state, back) ? { decline: { id: 'back-out', label: 'Cancel Rapid Ingress', tone: 'decline' as const, action: back } } : {}),
  };
}

/**
 * The Redeployment phase's set-up for a unit whose redeploy has begun (BEGIN_REDEPLOY: RedeploymentPhase.active_redeploy,
 * phase_state.redeploy.active_redeploy): its owner drags the models to their new positions on the board ("redeployment
 * uses standard deployment rules": in their deployment zone unless they have Infiltrators, on the board, not
 * overlapping), then Confirm sends SET_REDEPLOY_MODEL_POS for every alive model (a model not moved keeps its place)
 * and CONFIRM_REDEPLOY; "Keep in place" sends SKIP_REDEPLOY. Godot has no player UI for it (only its AI places a
 * redeploy, AIDecisionMaker): WEB ADDITION, the board's drag drafts the move and the engine judges it.
 */
export function redeployPlacementRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.REDEPLOYMENT) return null;
  const active = (state.phase_state?.redeploy?.active_redeploy ?? {}) as Dict;
  const mover = Number(state.meta?.active_player ?? 0);
  const uid = Object.keys(active).find((id) => Number(state.units?.[id]?.owner ?? 0) === mover);
  if (uid === undefined) return null;
  const models = ((state.units?.[uid]?.models ?? []) as Dict[]);
  const sequence = (draft: BoardDraft): Action[] => {
    const out: Action[] = [];
    models.forEach((m, i) => {
      if (m?.alive === false) return;
      const p = (draft[String(i)] ?? m.position) as Dict | undefined;
      if (!p) return;
      out.push({ type: 'SET_REDEPLOY_MODEL_POS', player: mover, unit_id: uid, model_id: String(m.id ?? ''), destination: { x: Number(p.x), y: Number(p.y) } } as Action);
    });
    out.push({ type: 'CONFIRM_REDEPLOY', player: mover, unit_id: uid } as Action);
    return out;
  };
  // the whole sequence on a copy: the first refusal is the draft's error (each model is judged where it is put)
  const validate = (draft: BoardDraft): { valid: boolean; errors: string[] } => {
    const s = cloneValue(state) as State;
    for (const a of sequence(draft)) {
      let r: { success?: boolean; error?: string; errors?: string[] };
      try {
        r = dispatch(ctx, s as never, a) as never;
      } catch (e) {
        return { valid: false, errors: [e instanceof Error ? e.message : String(e)] };
      }
      if (r.success !== true) {
        const errs = (r.errors ?? []).length > 0 ? (r.errors as string[]) : [String(r.error ?? 'refused')];
        const idx = models.findIndex((m) => String(m.id) === String((a as Dict).model_id));
        return { valid: false, errors: errs.map((e) => (idx >= 0 ? `Model ${idx + 1}: ${e}` : e)) };
      }
    }
    return { valid: true, errors: [] };
  };
  const notes = ['Redeploy: drag the models to their new positions (in your deployment zone, not overlapping other models), then Confirm'];
  const board: BoardMove = { kind: 'redeploy', unitId: uid, player: mover, maxInches: 0, notes, action: (d) => sequence(d)[0] ?? ({ type: 'CONFIRM_REDEPLOY', player: mover, unit_id: uid } as Action), sequence, validate };
  const name = unitLabel(state, uid);
  return {
    key: `redeploy:${uid}`,
    dialog: 'RedeployPlacement',
    variant: 'board',
    player: mover,
    title: `Redeploy ${name}`,
    body: 'Move the unit to its new position: drag it on the board (Shift-drag, or on a touch screen long-press then drag: one model), then Confirm. It is set up as in deployment: in your deployment zone, not overlapping other models.',
    options: [{ id: 'redeploy', label: `Redeploy ${name}`, tone: 'primary', highlight: [uid], action: board.action({}), board }],
    decline: { id: 'keep', label: 'Keep in place', tone: 'decline', action: { type: 'SKIP_REDEPLOY', player: mover, unit_id: uid } as Action },
  };
}

// ── shooting ─────────────────────────────────────────────────────────────

/** FiringDeckDialog: the engine's firing-deck setup for the active shooter `transportId` (one weapon per model, up to the capacity). */
export function firingDeckRequest(ctx: EngineContext, state: State, transportId: string): DecisionRequest | null {
  let setup: { firing_deck_capacity: number; available_weapons: Dict[] };
  try {
    setup = firingDeck.firingDeckDialogSetup(shootingFor(ctx, cloneValue(state) as never, null), transportId) as never;
  } catch {
    return null;
  }
  if (!setup || setup.firing_deck_capacity <= 0 || setup.available_weapons.length === 0) return null;
  const player = Number(state.units?.[transportId]?.owner ?? 0);
  const row = (w: Dict): Dict => ({ unit_id: w.unit_id, model_id: w.model_id, weapon_id: w.weapon_id });
  const mk = (rows: Dict[]): Action => ({ type: 'FIRING_DECK_SELECT', player, actor_unit_id: transportId, payload: { selected_weapons: rows } });
  const options = setup.available_weapons.map((w) => ({ id: `${w.unit_id}|${w.model_id}|${w.weapon_id}`, label: `${unitLabel(state, String(w.unit_id))} ${String(w.model_id)} — ${String(w.weapon_name ?? w.weapon_id)}`, action: mk([row(w)]) }));
  const byId = new Map(setup.available_weapons.map((w) => [`${w.unit_id}|${w.model_id}|${w.weapon_id}`, w]));
  return {
    key: `firing-deck:${transportId}`,
    dialog: 'FiringDeckDialog',
    variant: 'multi',
    player,
    title: `Firing Deck — ${unitLabel(state, transportId)}`,
    body: `Up to ${setup.firing_deck_capacity} embarked models shoot, one weapon each.`,
    options,
    pick: { min: 1, max: setup.firing_deck_capacity, submit: (ids) => mk(ids.map((id) => row(byId.get(id)!))), valid: (ids) => engineAccepts(ctx, state, mk(ids.map((id) => row(byId.get(id)!)))) },
  };
}

/**
 * WeaponOrderDialog: CONFIRM_TARGETS answered weapon_order_required with the
 * confirmed assignments. One row per weapon type in Godot's order; "Fast roll"
 * resolves them all at once (RESOLVE_WEAPON_SEQUENCE payload.fast_roll).
 */
export function weaponOrderRequest(state: State, action: Action, result: Dict | undefined): DecisionRequest | null {
  if (!isDict(result) || result.weapon_order_required !== true) return null;
  const assignments = (result.confirmed_assignments ?? []) as Dict[];
  const player = Number(action.player ?? state.meta?.active_player ?? 0);
  const shooter = String(action.actor_unit_id ?? '');
  const order: Dict[] = [];
  for (const a of assignments) if (!order.some((o) => o.weapon_id === a.weapon_id)) order.push({ weapon_id: a.weapon_id, target_unit_id: a.target_unit_id });
  const mk = (fast: boolean): Action => ({ type: 'RESOLVE_WEAPON_SEQUENCE', player, actor_unit_id: shooter, payload: { weapon_order: assignments.map((a) => ({ ...a })), fast_roll: fast } });
  return {
    key: `weapon-order:${shooter}`,
    dialog: 'WeaponOrderDialog',
    variant: 'choose',
    player,
    title: `Weapon order — ${unitLabel(state, shooter)}`,
    body: order.map((o, i) => `${i + 1}. ${String(o.weapon_id)} → ${unitLabel(state, String(o.target_unit_id))}`).join('  ·  '),
    options: [
      { id: 'step', label: 'Resolve weapon by weapon', tone: 'primary', action: mk(false) },
      { id: 'fast', label: 'Fast roll (all at once)', tone: 'primary', action: mk(true) },
    ],
    decline: { id: 'cancel', label: 'Change targets', tone: 'decline', action: { type: 'CANCEL_WEAPON_ORDER', player, actor_unit_id: shooter } },
  };
}

// ── formations / game over ───────────────────────────────────────────────

/** The FORMATIONS offers the Declare Battle Formations form is built from (FormationsDeclarationDialog.gd:280-560). */
const FORMATION_FORM_TYPES = new Set(['DECLARE_LEADER_ATTACHMENT', 'DECLARE_TRANSPORT_EMBARKATION', 'DECLARE_RESERVES', 'DESIGNATE_WARLORD', 'CONFIRM_FORMATIONS']);

const RESERVE_LABEL: { [k: string]: string } = { deep_strike: 'Deep Strike', strategic_reserves: 'Strategic Reserves' };

/**
 * FormationsDeclarationDialog (FormationsDeclarationDialog.gd, Main.gd:10518-10805): "Player N — Declare Battle
 * Formations", one form. The codex rows (UNIT SPLITS (SPACE WOLVES), CODEX: SPACE MARINES — BATTLE FORMATIONS
 * ABILITIES; codex/) are buttons above it, applied at once (Godot rebuilds the form after each). The form's rows,
 * built from the engine's FORMATIONS offers (Y2's formationsAvailableActions; never from copied rules):
 *   LEADER ATTACHMENTS              "<character> →"  (Unattached) | "<bodyguard> (<n> models)"
 *   WARLORD DESIGNATION             "Warlord:"        (Auto-select) | each CHARACTER that can lead, less codex-blocked ones (the lone one pre-selected)
 *   TRANSPORT EMBARKATION           "<unit> (<n> models)" (capacity-weighted, as Godot) — not embarked — | each transport
 *                                   whose DECLARE_TRANSPORT_EMBARKATION the engine accepts for that unit
 *   STRATEGIC RESERVES / DEEP STRIKE "<unit> (<pts> pts)[ + <character> (<pts> pts)]"  Deploy on the battlefield | its type
 * "Confirm Formations" sends Godot's sequence (Main._on_formations_dialog_confirmed): every leader attachment, one
 * embarkation per transport, the reserves, the warlord, then CONFIRM_FORMATIONS; the whole sequence is first
 * dispatched on a copy and the first refusal is shown instead (Godot reports it after the dialog has closed).
 * "Skip (No Declarations)" sends CONFIRM_FORMATIONS alone.
 */
export function formationsRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.FORMATIONS) return null;
  const offers = phaseActions(ctx, state).filter((a) => Number(a.player ?? player) === player);
  if (offers.length === 0) return null;
  const confirm = offers.find((a) => a.type === 'CONFIRM_FORMATIONS') ?? offers.find((a) => String(a.type).startsWith('END_'));
  const other = offers.filter((a) => !FORMATION_FORM_TYPES.has(String(a.type)) && a !== confirm);
  const options: PromptOption[] = codexFormationOptions(
    state,
    other.map((a, i) => ({ id: `f${i}`, label: String(a.description ?? a.type), group: String(a.type).replace(/_/g, ' ').toLowerCase(), action: a as Action, tone: 'primary' as const })),
  );
  const name = (uid: string): string => unitLabel(state, uid);
  const models = (uid: string): number => (((state.units?.[uid] as Dict | undefined)?.models ?? []) as unknown[]).length;
  const rows: Array<{ id: string; label: string; section: string }> = [];
  const rowTargets: { [row: string]: Array<{ id: string; label: string }> } = {};
  const selected: { [row: string]: string } = {};
  const of = (t: string): Dict[] => offers.filter((a) => a.type === t);
  // LEADER ATTACHMENTS: one row per CHARACTER with an eligible bodyguard.
  const leaders = new Map<string, string[]>();
  for (const a of of('DECLARE_LEADER_ATTACHMENT')) leaders.set(String(a.character_id), [...(leaders.get(String(a.character_id)) ?? []), String(a.bodyguard_id)]);
  for (const [c, bgs] of leaders) {
    rows.push({ id: `leader:${c}`, label: `${name(c)} →`, section: 'LEADER ATTACHMENTS' });
    rowTargets[`leader:${c}`] = [{ id: '', label: '(Unattached)' }, ...bgs.map((b) => ({ id: b, label: `${name(b)} (${models(b)} models)` }))];
  }
  // WARLORD DESIGNATION (FormationsDeclarationDialog._build_warlord_section, :337-400): every CHARACTER of
  // GameState.get_characters_for_player (those that can lead; the current Warlord included — the engine's
  // DESIGNATE_WARLORD offers leave it out), less those a codex blocks (CustodesKatah / SWAbilities11e
  // warlord_block_reason, the hook Godot's FormationsPhase reads too); "(Auto-select)" first, the lone one pre-selected.
  const dets = ctx.codex.has('player_detachments') ? ctx.codex.concat('player_detachments', { ctx, state } as never, player) : [];
  const blocked = (uid: string): boolean =>
    ctx.codex.has('warlord_block_reason') && String(ctx.codex.first('warlord_block_reason', { ctx, state } as never, { ...(state.units[uid] as Dict), id: uid }, dets) ?? '') !== '';
  const warlords = setupQueries.charactersForPlayer(ctx, state as never, player).filter((uid) => !blocked(uid));
  if (warlords.length > 0) {
    rows.push({ id: 'warlord', label: 'Warlord:', section: 'WARLORD DESIGNATION' });
    rowTargets.warlord = [{ id: '', label: '(Auto-select)' }, ...warlords.map((w) => ({ id: w, label: name(w) }))];
    if (warlords.length === 1) selected.warlord = warlords[0];
  }
  // TRANSPORT EMBARKATION: a unit row per unit some transport accepts on its own.
  const transports = of('DECLARE_TRANSPORT_EMBARKATION').map((a) => String(a.transport_id));
  const embarkAction = (tid: string, ids: string[]): Action => ({ type: 'DECLARE_TRANSPORT_EMBARKATION', transport_id: tid, unit_ids: ids, player }) as unknown as Action;
  for (const uid of Object.keys(state.units ?? {})) {
    if (Number((state.units[uid] as Dict).owner) !== player || transports.includes(uid)) continue;
    const fits = transports.filter((t) => engineAccepts(ctx, state, embarkAction(t, [uid])));
    if (fits.length === 0) continue;
    const t0 = state.units[fits[0]] as Dict;
    const weighted = unitCapacityCost({ ctx, state } as never, state.units[uid] as Dict, t0);
    rows.push({ id: `embark:${uid}`, label: `${name(uid)} (${weighted} models)`, section: 'TRANSPORT EMBARKATION' });
    rowTargets[`embark:${uid}`] = [{ id: '', label: '— not embarked —' }, ...fits.map((t) => {
      const td = ((state.units[t] as Dict).transport_data ?? {}) as Dict;
      const kws = (td.capacity_keywords ?? []) as unknown[];
      return { id: t, label: `${name(t)} (Capacity: ${Number(td.capacity ?? 0)}${kws.length > 0 ? ` — ${kws.join('/')} only` : ''})` };
    })];
  }
  // STRATEGIC RESERVES / DEEP STRIKE: a row per unit the engine offers, with its reserve type.
  const reserveOffers = new Map<string, Dict>();
  for (const a of of('DECLARE_RESERVES')) if (!reserveOffers.has(String(a.unit_id))) reserveOffers.set(String(a.unit_id), a);
  const pts = (uid: string): number => Number(((state.units?.[uid] as Dict | undefined)?.meta ?? {}).points ?? 0);
  for (const [uid, a] of reserveOffers) {
    const chars = ((a.attached_character_ids ?? []) as unknown[]).map(String);
    const rtype = String(a.reserve_type ?? 'strategic_reserves');
    rows.push({ id: `reserve:${uid}`, label: `${name(uid)} (${pts(uid)} pts)${chars.map((c) => ` + ${name(c)} (${pts(c)} pts)`).join('')}`, section: 'STRATEGIC RESERVES / DEEP STRIKE' });
    rowTargets[`reserve:${uid}`] = [{ id: '', label: 'Deploy on the battlefield' }, { id: rtype, label: RESERVE_LABEL[rtype] ?? rtype }];
  }
  const sequence = (map: { [row: string]: string }): Action[] => {
    const out: Action[] = [];
    for (const c of leaders.keys()) if (map[`leader:${c}`]) out.push({ type: 'DECLARE_LEADER_ATTACHMENT', character_id: c, bodyguard_id: map[`leader:${c}`], player } as unknown as Action);
    // One embarkation per transport, in the engine's transport order, its units in row order (Godot's follow the clicks).
    const byTransport = new Map<string, string[]>(transports.map((t) => [t, []]));
    for (const r of rows) if (r.id.startsWith('embark:') && map[r.id]) byTransport.get(map[r.id])?.push(r.id.slice('embark:'.length));
    for (const [t, ids] of byTransport) if (ids.length === 0) byTransport.delete(t);
    for (const [t, ids] of byTransport) out.push(embarkAction(t, ids));
    for (const [uid, a] of reserveOffers) {
      if (!map[`reserve:${uid}`]) continue;
      // The characters already attached, plus the ones this form attaches to the unit
      // (FormationsDeclarationDialog._sync_reserves_after_attachment_change).
      const chars = [...((a.attached_character_ids ?? []) as unknown[]).map(String), ...[...leaders.keys()].filter((c) => map[`leader:${c}`] === uid)];
      out.push({ type: 'DECLARE_RESERVES', unit_id: uid, reserve_type: map[`reserve:${uid}`], player, ...(chars.length > 0 ? { attached_character_ids: chars } : {}) } as unknown as Action);
    }
    if (map.warlord) out.push({ type: 'DESIGNATE_WARLORD', unit_id: map.warlord, player } as unknown as Action);
    out.push({ type: 'CONFIRM_FORMATIONS', player } as unknown as Action);
    return out;
  };
  return {
    key: `formations:${player}`,
    dialog: 'FormationsDeclarationDialog',
    variant: rows.length > 0 ? 'assign' : 'choose',
    player,
    title: `Player ${player} — Declare Battle Formations`,
    // The codex rows keep their section headings (UNIT SPLITS (SPACE WOLVES), ...) even with one button each.
    grouped: true,
    body: 'Declare your battle formations before deployment begins.\nThese choices are locked in before either player deploys.',
    options,
    assign:
      rows.length > 0
        ? {
            rows,
            targets: [{ id: '', label: '—' }],
            rowTargets,
            selected,
            submit: sequence,
            submitLabel: 'Confirm Formations',
            problem: (map) => {
              const st = cloneValue(state) as State;
              for (const a of sequence(map)) {
                const r = dispatch(ctx, st, a);
                if (!r.success) return `${String(a.type)}: ${r.error ?? (r.errors ?? []).join('; ')}`;
              }
              return null;
            },
          }
        : undefined,
    decline: confirm ? { id: 'skip', label: 'Skip (No Declarations)', tone: 'decline', action: { type: 'CONFIRM_FORMATIONS', player } as unknown as Action } : undefined,
  };
}

/**
 * GameOverDialog: Godot's texts (GameOverDialog.gd via game-over.ts gameOverView): the banner (VICTORY! / DEFEAT for
 * the viewer's seat, DRAW), the reason line, both final-score lines and the battle-round line, from the state
 * (meta.game_ended / winner / game_over_reason); the host's onAction gets {type:'__UI_RETURN_TO_MENU__'}.
 */
export function gameOverRequest(state: State, viewer: number): DecisionRequest | null {
  const m = (state.meta ?? {}) as Dict;
  // GameManager sets meta.game_ended (and meta.winner: 0 = draw) when the battle ends.
  if (m.game_ended !== true) return null;
  const v = gameOverView(state, { localPlayer: viewer, reason: String(m.game_over_reason ?? m.end_reason ?? '') });
  return {
    key: 'game-over',
    dialog: 'GameOverDialog',
    variant: 'confirm',
    player: viewer,
    title: v.banner,
    body: [v.reason, ...v.finalScore, v.rounds].join(' · '),
    options: [{ id: 'menu', label: 'Return to Menu', tone: 'primary', action: { type: '__UI_RETURN_TO_MENU__' } }],
  };
}

// ── fight step ───────────────────────────────────────────────────────────

/**
 * AttackAssignmentDialog: the fighter's melee weapons (get_unit_melee_weapons)
 * against the enemy units in engagement range (fight targets). Submit sends one
 * ASSIGN_ATTACKS per weapon then CONFIRM_AND_RESOLVE_ATTACKS, as Godot's
 * FightController does.
 */
export function attackAssignmentRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  const loadout = (ctx.data as Dict | undefined)?.loadout;
  if (!isDict(u) || loadout === undefined) return null;
  const player = Number(u.owner ?? 0);
  const targets = Object.entries(fightTargetsInEngagement(unitId, state)).map(([id]) => ({ id, label: unitLabel(state, id) }));
  if (targets.length === 0) return strikeRequest(ctx, state, unitId);
  const board = { ...state, units: { ...state.units, [unitId]: cloneValue(u) } };
  const names = new Set<string>();
  for (const list of Object.values(getUnitMeleeWeapons(unitId, board, loadout as never))) for (const n of list) names.add(String(n));
  const rows = [...names].map((n) => ({ id: generateWeaponId(n, 'Melee'), label: n }));
  if (rows.length === 0) return strikeRequest(ctx, state, unitId);
  // FightController._on_attacks_confirmed: ONE BATCH_FIGHT_ACTIONS — ASSIGN_ATTACKS per used weapon, then
  // CONFIRM_AND_RESOLVE_ATTACKS and ROLL_DICE — so the fight resolves in the one answer.
  const assignOf = (wid: string, tid: string): Action => ({ type: 'ASSIGN_ATTACKS', player, unit_id: unitId, weapon_id: wid, target_id: tid, attacking_models: [] }) as unknown as Action;
  const batchOf = (map: { [row: string]: string }): Action =>
    ({
      type: 'BATCH_FIGHT_ACTIONS',
      player,
      sub_actions: [...rows.filter((r) => (map[r.id] ?? '') !== '').map((r) => assignOf(r.id, map[r.id])), { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player }, { type: 'ROLL_DICE', player }],
    }) as unknown as Action;
  // Each model fights with ONE melee weapon ([EXTRA ATTACKS] aside): the rows start on the first target in order,
  // and a row the engine refuses after the ones before it (a weapon's 2nd / 3rd profile) starts "not used".
  const selected: { [row: string]: string } = {};
  const probe = cloneValue(state) as State;
  for (const r of rows) {
    let okay = false;
    try {
      okay = dispatch(ctx, probe, assignOf(r.id, targets[0].id)).success;
    } catch {
      okay = false;
    }
    selected[r.id] = okay ? targets[0].id : '';
  }
  const rowTargets = Object.fromEntries(rows.map((r) => [r.id, [{ id: '', label: '— not used —' }, ...targets]]));
  return {
    key: `attacks:${unitId}`,
    dialog: 'AttackAssignmentDialog',
    variant: 'assign',
    player,
    title: `Fight — ${unitLabel(state, unitId)}`,
    options: [],
    assign: {
      rows,
      targets,
      rowTargets,
      selected,
      submitLabel: 'Fight!',
      problem: (map) => {
        if (!rows.some((r) => (map[r.id] ?? '') !== '')) return 'Assign at least one weapon to a target.';
        const s2 = cloneValue(state) as State;
        try {
          const r = dispatch(ctx, s2, batchOf(map));
          return r.success ? null : String(r.error ?? (r.errors ?? []).join('; '));
        } catch (e) {
          return String(e);
        }
      },
      submit: (map) => batchOf(map),
    },
    // 12.01 "you have to fight with all units that can": no Skip where the engine refuses it
    decline: fightLegalStrikes(ctx, state, unitId).length > 0 && !godotDefect(ctx, 'FIGHT-SKIP') ? undefined : { id: 'skip', label: 'Skip', tone: 'decline', action: { type: 'SKIP_UNIT', player, unit_id: unitId } }, // GODOT DEFECT FIGHT-SKIP fixed
  };
}

/** Only the unit's attached CHARACTER can strike (the rows above are the bodyguard's): one button with what the engine says it can do. */
function strikeRequest(ctx: EngineContext, state: State, unitId: string): DecisionRequest | null {
  const strikes = godotDefect(ctx, 'FIGHT-SKIP') ? [] : fightLegalStrikes(ctx, state, unitId); // GODOT DEFECT FIGHT-SKIP fixed
  if (strikes.length === 0) return null;
  const player = Number((state.units?.[unitId] as Dict | undefined)?.owner ?? 0);
  return {
    key: `attacks:${unitId}`,
    dialog: 'AttackAssignmentDialog',
    variant: 'choose',
    player,
    title: `Fight — ${unitLabel(state, unitId)}`,
    body: strikes.map((s) => `${unitLabel(state, String(s.unit_id))} strikes ${unitLabel(state, String(s.target_id))}`).join('. '),
    options: [{ id: 'strike', label: 'Fight!', tone: 'primary', highlight: [unitId], action: { type: 'BATCH_FIGHT_ACTIONS', player, sub_actions: [...strikes.map((s) => ({ type: 'ASSIGN_ATTACKS', player, ...s })), { type: 'CONFIRM_AND_RESOLVE_ATTACKS', player }, { type: 'ROLL_DICE', player }] } as unknown as Action }],
  };
}

function moveStep(kind: 'PILE_IN' | 'CONSOLIDATE', state: State, unitId: string, allowed: boolean, ctx?: EngineContext): DecisionRequest | null {
  const u = state.units?.[unitId] as Dict | undefined;
  if (!isDict(u) || !allowed) return null;
  const player = Number(u.owner ?? 0);
  const word = kind === 'PILE_IN' ? 'Pile in' : 'Consolidate';
  const action: Action = { type: kind, player, unit_id: unitId, actor_unit_id: unitId, movements: {} };
  return {
    key: `${kind}:${unitId}`,
    dialog: kind === 'PILE_IN' ? 'PileInDialog' : 'ConsolidateDialog',
    variant: 'board',
    player,
    title: `${word} — ${unitLabel(state, unitId)}`,
    body: `Drag a model to move it (Shift-drag: the whole unit); Q / E or right-drag turns a vehicle. Up to 3" each; end closer to the closest enemy model, then confirm.`,
    options: [{ id: 'confirm', label: `${word}: ${unitLabel(state, unitId)}`, tone: 'primary', highlight: [unitId], action, board: ctx ? boardMove(ctx, state, kind === 'PILE_IN' ? 'pile_in' : 'consolidate', unitId, player, action, ['Up to 3" each; end closer to the closest enemy model']) : undefined }],
    decline: { id: 'skip', label: 'Skip', tone: 'decline', action: { type: `SKIP_${kind}`, player, unit_id: unitId } },
  };
}

/**
 * FightController's step-section tags and waiting note for the 11e Pile In / Consolidate step (the phone has no room for
 * the board panel's section next to this prompt): the tag per unit (_populate_pile_in_step_panel: [Engaged] /
 * [Charged] from the phase's pile_in_step data; _populate_consolidation_step_panel: [Ongoing] / [Engaging] /
 * [Objective (<label>)] / [No move possible] from _build_consolidation_step_data_11e) and _show_step_panel_waiting's
 * "Waiting for Player N to finish their … moves...". Outside the step (an overrun pile-in): no tags, no note.
 */
export function fightStepTags(ctx: EngineContext | undefined, state: State, kind: 'PILE_IN' | 'CONSOLIDATE', unitIds: readonly string[]): { tags: { [unitId: string]: string }; waiting: ((player: number) => string) | null } {
  const fl = (state.phase_state?.fight ?? {}) as Dict;
  const tags: { [unitId: string]: string } = {};
  if (kind === 'PILE_IN') {
    if (Number(fl.pile_in_step_11e ?? 0) !== 1) return { tags, waiting: null };
    const eligible = ((fl._pending_pile_in_step_data as Dict | undefined)?.eligible_units ?? {}) as Dict;
    for (const u of unitIds) if (isDict(eligible[u])) tags[u] = eligible[u].engaged === true ? 'Engaged' : 'Charged';
    return { tags, waiting: (p) => `Waiting for Player ${p} to finish their pile-in moves...` };
  }
  if (Number(fl.consolidation_step_11e ?? 0) !== 1) return { tags, waiting: null };
  if (ctx !== undefined) {
    let eligible: Dict = {};
    try {
      eligible = ((consolidationStepData(ctx, state, [...unitIds]) as Dict).eligible_units ?? {}) as Dict;
    } catch {
      eligible = {};
    }
    for (const u of unitIds) {
      const info = eligible[u];
      if (!isDict(info)) continue;
      const mode = String(info.mode ?? '');
      const label = String(info.objective_label ?? '');
      tags[u] = mode === 'ongoing' ? 'Ongoing' : mode === 'engaging' ? 'Engaging' : mode === 'objective' ? (label !== '' ? `Objective (${label})` : 'Objective') : 'No move possible';
    }
  }
  return { tags, waiting: (p) => `Waiting for Player ${p} to finish their consolidation moves...` };
}

/** A BoardMove whose drafts become `movements` (pile-in / consolidate) or `payload.positions` (disembark) of `base`. */
function boardMove(ctx: EngineContext, state: State, kind: BoardMove['kind'], unitId: string, player: number, base: Action, notes: string[], objective?: string, maxInches = 3): BoardMove {
  const action = (draft: BoardDraft): Action => {
    if (kind === 'disembark') {
      const models = (state.units?.[unitId]?.models ?? []) as unknown[];
      const positions = models.map((_m, i) => draft[String(i)] ?? null).filter((p) => p !== null);
      return { ...base, payload: { ...((base.payload as Dict | undefined) ?? {}), positions } };
    }
    if (kind === 'reinforcement') {
      // A set-up from reserves: model_positions in model order (null for a model not placed).
      const models = (state.units?.[unitId]?.models ?? []) as unknown[];
      return { ...base, model_positions: models.map((_m, i) => draft[String(i)] ?? null) };
    }
    if (kind === 'pile_in' || kind === 'consolidate') {
      // FightController get_pile_in_movements / get_pile_in_rotations: a turned model's facing goes in `rotations`; a
      // model only turned where it stands is no movement
      const movements: Dict = {};
      const rotations: Dict = {};
      for (const [k, e] of Object.entries(draft)) {
        const turned = typeof e.rotation === 'number';
        if (turned) rotations[k] = e.rotation;
        const sep = k.indexOf(':');
        const m = ((state.units?.[sep < 0 ? unitId : k.slice(0, sep)] as Dict | undefined)?.models as Dict[] | undefined)?.[Number(sep < 0 ? k : k.slice(sep + 1))];
        const p = m?.position as Dict | undefined;
        const still = !!p && Math.hypot(Number(e.x) - Number(p.x), Number(e.y) - Number(p.y)) <= 0.01;
        if (!(turned && still)) movements[k] = { x: e.x, y: e.y };
      }
      return { ...base, movements, ...(Object.keys(rotations).length > 0 ? { rotations } : {}) };
    }
    return { ...base, movements: { ...draft } };
  };
  return { kind, unitId, player, maxInches, notes, objective, action, validate: (draft) => engineValidate(ctx, state, action(draft)) };
}

/** PileInDialog (FightController): the unit may pile in (rules/fight canUnitPileIn). */
export const pileInRequest = (state: State, unitId: string, ctx?: EngineContext): DecisionRequest | null => moveStep('PILE_IN', state, unitId, canUnitPileIn(unitId, state), ctx);
/**
 * ConsolidateDialog (FightController): the unit may consolidate (rules/fight
 * canUnitConsolidate). With `ctx`, the 12.08 mode from the engine
 * (consolidationContext): an Objective Consolidation offers one option per
 * objective it may end on (chosen_objective, as the dialog's Confirm sends).
 */
export function consolidateRequest(state: State, unitId: string, ctx?: EngineContext): DecisionRequest | null {
  const req = moveStep('CONSOLIDATE', state, unitId, canUnitConsolidate(unitId, state), ctx);
  if (req === null || ctx === undefined) return req;
  let c: Dict;
  try {
    c = consolidationContext(ctx, state, unitId);
  } catch {
    return req;
  }
  // ConsolidateDialog's reach (FightController._fight_move_base_cap / _get_consolidation_distance): 3", or more
  // (Drive-by Krumpin', effect_consolidate_max, the Custodes fight_move_cap fold: UNSTOPPABLE DESTROYER 4")
  const reach = fightConsolidationDistance(ctx, state, unitId);
  const modes = ((c.available_modes ?? []) as unknown[]).map(String);
  if (modes.length >= 2) return consolidateModeRequest(ctx, state, unitId, req, c, modes, reach);
  if (String(c.mode ?? '') !== 'objective') return { ...req, body: `${req.body} Mode: ${String(c.mode || 'engagement')}.`, options: req.options.map((o) => (o.board ? { ...o, board: { ...o.board, notes: [...o.board.notes, `12.08 mode: ${String(c.mode || 'engagement')}`] } } : o)) };
  const base = req.options[0];
  const opts = ((c.objective_options ?? []) as Dict[]).map((o) => {
    const action = { ...base.action, chosen_objective: String(o.id) };
    return { ...base, id: `obj:${String(o.id)}`, label: `Consolidate: ${unitLabel(state, unitId)} onto ${String(o.label ?? o.id)} (${Number(o.distance_inches ?? 0).toFixed(1)}")`, action, board: boardMove(ctx, state, 'consolidate', unitId, req.player, action, [`Objective Consolidation (12.08): end within range of ${String(o.label ?? o.id)}`], String(o.id)) };
  });
  return opts.length === 0 ? req : { ...req, body: 'Objective Consolidation: end within range of the chosen objective (12.08).', options: opts };
}

/**
 * FightController.set_consolidate_mode_11e (:3474-3502): each drafted model is judged under the new mode's context
 * (check_consolidation_model_move_11e); a model whose move is illegal there goes back (leaves the draft).
 */
export function keepLegalConsolidation(ctx: EngineContext, state: State, unitId: string, draft: BoardDraft, modeContext: Dict): { kept: BoardDraft; reverted: string[] } {
  const kept: BoardDraft = {};
  const reverted: string[] = [];
  for (const [key, pos] of Object.entries(draft)) {
    let ok = false;
    try {
      ok = checkConsolidationModelMove(ctx, state as never, unitId, key, pos, modeContext).allowed === true;
    } catch (e) {
      console.warn(`[ui-kit consolidate] check_consolidation_model_move_11e(${unitId}, ${key}) failed:`, e);
    }
    if (ok) kept[key] = pos;
    else reverted.push(key);
  }
  console.info(`[ui-kit consolidate] mode ${String(modeContext.mode ?? '?')}: kept ${Object.keys(kept).length}, reverted ${reverted.length} (${reverted.join(', ')})`);
  return { kept, reverted };
}

const CONSOLIDATION_MODE_LABELS: Dict = { ongoing: 'Ongoing', engaging: 'Engaging', objective: 'Objective' };

/**
 * ConsolidateDialog's mode picker (ConsolidateDialog._build_mode_picker, :362-395) when the phase offers more than
 * one mode (12.08 free choice, e.g. Codex: Adeptus Custodes UNSTOPPABLE DESTROYER): "<source> — mode:" with one
 * "<Mode> Consolidation" per available mode, the context re-derived for the picked mode
 * (FightController.set_consolidate_mode_11e -> get_consolidation_context_11e(unit, '', mode)). Objective mode lists
 * the objectives of that context (_build_objective_picker). The CONSOLIDATE carries chosen_mode, and
 * chosen_objective in Objective mode (FightController's confirm, :2700-2708).
 */
function consolidateModeRequest(ctx: EngineContext, state: State, unitId: string, req: DecisionRequest, c: Dict, modes: string[], reach: number): DecisionRequest {
  const base = req.options[0];
  const name = unitLabel(state, unitId);
  const source = String(c.free_choice_source ?? 'Free choice');
  const options: PromptOption[] = [];
  for (const m of modes) {
    let cm: Dict;
    try {
      cm = consolidationContext(ctx, state, unitId, '', m);
    } catch {
      continue;
    }
    if (String(cm.mode ?? '') !== m) continue;
    const label = `${String(CONSOLIDATION_MODE_LABELS[m] ?? m)} Consolidation`;
    if (m === 'objective') {
      for (const o of (cm.objective_options ?? []) as Dict[]) {
        const action = { ...base.action, chosen_mode: m, chosen_objective: String(o.id) };
        const board = boardMove(ctx, state, 'consolidate', unitId, req.player, action, [`${source} — ${label} (12.08): end within range of ${String(o.label ?? o.id)}`], String(o.id));
        options.push({ ...base, id: `mode:${m}:${String(o.id)}`, label: `${label}: ${name} onto ${String(o.label ?? o.id)} (${Number(o.distance_inches ?? 0).toFixed(1)}")`, action, board: { ...board, maxInches: reach, keepLegal: (d) => keepLegalConsolidation(ctx, state, unitId, d, cm) } });
      }
      continue;
    }
    const action = { ...base.action, chosen_mode: m };
    const board = boardMove(ctx, state, 'consolidate', unitId, req.player, action, [`${source} — ${label} (12.08)`]);
    options.push({ ...base, id: `mode:${m}`, label: `${label}: ${name}`, action, board: { ...board, maxInches: reach, keepLegal: (d) => keepLegalConsolidation(ctx, state, unitId, d, cm) } });
  }
  if (options.length === 0) return req;
  return { ...req, body: `${source} — mode: pick any consolidation mode whose own condition holds (engaged / enemy within 3" / objective within 3"). Move up to ${reach.toFixed(1)}".`, options };
}

// ── save / load (host storage) ───────────────────────────────────────────

export interface SaveSlot {
  id: string;
  name: string;
  /** ISO time or display text. */
  when?: string;
  detail?: string;
}

export interface SaveLoadOptions {
  slots: readonly SaveSlot[];
  onSave?(name: string): void;
  onLoad?(id: string): void;
  onDelete?(id: string): void;
}

/** SaveLoadDialog: the host's save slots (the engine's state codec is the host's business); no engine action. */
export function mountSaveLoad(host: HTMLElement, model: UiModel, opts: SaveLoadOptions, events: UiEvents = {}): Panel {
  let slots = opts.slots;
  const p = mountPanel(
    host,
    'uk-saveload',
    () => slots,
    (s) => ({
      html: `<h3 class="uk-h">Save / Load</h3><form class="uk-save-form" data-uk-save><input class="uk-sel" name="name" placeholder="Save name" value="Round ${esc(model.state.meta?.battle_round ?? '')}"> <button type="submit" class="uk-btn uk-primary">Save</button></form>${
        s.length === 0
          ? '<div class="uk-empty">No saves yet</div>'
          : `<ul class="uk-strat-list">${s.map((x) => `<li class="uk-strat" data-uk-slot="${esc(x.id)}"><div class="uk-strat-main"><span class="uk-strat-name">${esc(x.name)}</span> <span class="uk-muted uk-tiny">${esc(x.when ?? '')}</span></div><div class="uk-strat-status">${esc(x.detail ?? '')}</div><button type="button" class="uk-btn uk-primary" data-uk-load="${esc(x.id)}">Load</button> <button type="button" class="uk-btn uk-ghost" data-uk-delete="${esc(x.id)}">Delete</button></li>`).join('')}</ul>`
      }`,
      actions: [],
    }),
    model,
    events,
  );
  p.el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement | null;
    const load = t?.closest?.('[data-uk-load]');
    const del = t?.closest?.('[data-uk-delete]');
    if (load) opts.onLoad?.(load.getAttribute('data-uk-load') ?? '');
    if (del) opts.onDelete?.(del.getAttribute('data-uk-delete') ?? '');
  });
  p.el.addEventListener('submit', (e) => {
    e.preventDefault();
    const input = p.el.querySelector('input[name="name"]') as HTMLInputElement | null;
    const name = (input?.value ?? '').trim();
    if (name) opts.onSave?.(name);
  });
  return {
    el: p.el,
    update(m) {
      model = m;
      p.update(m);
    },
    destroy: p.destroy,
    setSlots(next: readonly SaveSlot[]) {
      slots = next;
      p.update(model);
    },
  } as Panel & { setSlots(next: readonly SaveSlot[]): void };
}

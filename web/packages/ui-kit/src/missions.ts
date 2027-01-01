// Mission prompts (CommandController.gd:1795-2700, ScoringController.gd:1007-1185): the 11e Punishment
// Condemn choice, the Disruption relic-marker setup, the Beacon designation, the Burden of
// Trust guards and the primary card action at the end of the turn. Each reads the engine's own pending query (MissionManager / SecondaryMissionManager
// ports in @w40k/engine/missions) and offers only answers the Command phase validates.
//
// Godot opens these for the ACTIVE player in their Command phase and skips them for an AI seat
// (the AI keeps the auto picks); the host decides who answers. "Pick on board" (Godot's board-pick
// banner) is the board's (Z2); these prompts carry each option's unit in `highlight`.
import type { Action, EngineContext } from '@w40k/engine/core';
import { cloneValue, Tx } from '@w40k/engine/core';
import { initializeSecondariesForGame } from '@w40k/engine/missions';
import { getPendingCondemnChoice11e, getPendingRelicSetup11e } from '@w40k/engine/missions/primary';
import { beaconEligibleUnits, canVoluntarilyDiscard, getActiveMissions, getDeckSize, getPendingSecondaryScores, inDrawersCommand, pendingGuardChoice, secondaryCards } from '@w40k/engine/missions/secondary';
import { godotDefect } from '@w40k/engine/engine';
import { getNewlyDrawnMissions, secondarySwapRefusal } from '@w40k/engine/phases/command';
import { factionName } from './game-over.ts';
import { Phase } from '@w40k/engine/state';
import { engineAccepts } from './forms.ts';
import type { Dict, State } from './model.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';


const objectiveLabel = (id: string): string =>
  // CommandController.gd:2557: obj_id.replace("obj_", "Objective ").replace("_", " ").capitalize()
  id
    .replace('obj_', 'Objective ')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());

/**
 * CondemnChoiceDialog (CommandController.gd:1826-1975): "<card> — Condemn", "CONDEMN UP TO 3 ENEMY
 * UNITS", the card text, one checkbox per eligible unit (the current auto picks ticked, at most
 * max_picks), "Confirm Condemned Units" -> RESOLVE_CONDEMN {unit_ids}, "Keep Current Picks" ->
 * DISMISS_CONDEMN.
 */
export function condemnRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  const pending = getPendingCondemnChoice11e(null, state, player) as Dict;
  if (!Array.isArray(pending.eligible) || pending.eligible.length === 0) return null;
  const max = Number(pending.max_picks ?? 3);
  const submit = (ids: readonly string[]): Action => ({ type: 'RESOLVE_CONDEMN', player, unit_ids: [...ids] }) as unknown as Action;
  const keep = { type: 'DISMISS_CONDEMN', player } as unknown as Action;
  if (!engineAccepts(ctx, state, keep)) return null;
  const options: PromptOption[] = (pending.eligible as Dict[]).map((e) => ({ id: String(e.id), label: String(e.label ?? e.id), action: submit([String(e.id)]), highlight: [String(e.id)] }));
  return {
    key: `mission:condemn:${player}`,
    dialog: 'CondemnChoiceDialog',
    variant: 'multi',
    player,
    title: `${String(pending.card_name ?? 'Punishment')} — Condemn`,
    body: `CONDEMN UP TO ${max} ENEMY UNITS\n${String(pending.description ?? '')}`,
    options,
    pick: { min: Number(pending.min_picks ?? 0), max, submit, selected: ((pending.current ?? []) as unknown[]).map(String), submitLabel: 'Confirm Condemned Units', valid: (ids) => engineAccepts(ctx, state, submit(ids)) },
    // PickCondemnOnBoard (CommandController.gd:1881-1911): multi-select until Done.
    boardPick: {
      kind: 'unit',
      prompt: `Click enemy units to condemn (up to ${max}), then Done`,
      wrongMsg: "That isn't a condemnable enemy unit — click an eligible enemy unit, or Done.",
      tooltip: `Click, then click enemy units on the battlefield to condemn them (up to ${max}); press Done when finished`,
    },
    decline: { id: 'keep', label: 'Keep Current Picks', tone: 'decline', action: keep },
  };
}

/**
 * RelicSetupDialog (CommandController.gd:2001-2128): "Operation Markers — Disruption Setup",
 * "MARK <n> TERRAIN AREAS", the description, one checkbox per eligible terrain area (the current
 * markers ticked), "Place Markers" (exactly n: "Select exactly n terrain areas (k selected)") ->
 * RESOLVE_RELIC_SETUP {feature_ids}, "Keep Current Locations" -> DISMISS_RELIC_SETUP.
 */
export function relicSetupRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  const pending = getPendingRelicSetup11e(null, state, player) as Dict;
  if (!Array.isArray(pending.eligible) || pending.eligible.length === 0) return null;
  const n = Number(pending.required_picks ?? 5);
  const submit = (ids: readonly string[]): Action => ({ type: 'RESOLVE_RELIC_SETUP', player, feature_ids: [...ids] }) as unknown as Action;
  const keep = { type: 'DISMISS_RELIC_SETUP', player } as unknown as Action;
  if (!engineAccepts(ctx, state, keep)) return null;
  return {
    key: `mission:relic:${player}`,
    dialog: 'RelicSetupDialog',
    variant: 'multi',
    player,
    title: 'Operation Markers — Disruption Setup',
    body: `MARK ${n} TERRAIN AREAS\n${String(pending.description ?? '')}`,
    options: (pending.eligible as Dict[]).map((e) => ({ id: String(e.id), label: String(e.label ?? e.id), action: submit([String(e.id)]) })),
    pick: { min: n, max: n, submit, selected: ((pending.current ?? []) as unknown[]).map(String), submitLabel: 'Place Markers', problem: (ids) => (ids.length === n ? null : `Select exactly ${n} terrain areas (${ids.length} selected)`) },
    decline: { id: 'keep', label: 'Keep Current Locations', tone: 'decline', action: keep },
  };
}

/**
 * BeaconDialog (CommandController.gd:2351-2470): "Beacon — Designate Your Beacon Unit", "BEACON", the
 * scoring text, one button per eligible friendly unit ("<name>", "+ (embarked)") ->
 * RESOLVE_BEACON_UNIT {unit_id}. No decline (the card must be answered).
 */
export function beaconRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  // asked in the drawer's own Command phase only (the room refuses RESOLVE_BEACON_UNIT at any other time; a Beacon left
  // pending at END_COMMAND is re-raised at the next one: inDrawersCommand)
  if (!inDrawersCommand(state as Dict, player)) return null;
  const options: PromptOption[] = [];
  for (const e of beaconEligibleUnits(state as Dict, player)) {
    const action = { type: 'RESOLVE_BEACON_UNIT', player, unit_id: e.unit_id } as unknown as Action;
    if (!engineAccepts(ctx, state, action)) continue;
    options.push({ id: e.unit_id, label: e.unit_name + (e.embarked ? ' (embarked)' : ''), action, tone: 'primary', highlight: [e.unit_id] });
  }
  if (options.length === 0) return null;
  return {
    key: `mission:beacon:${player}`,
    dialog: 'BeaconDialog',
    variant: 'choose',
    player,
    title: 'Beacon — Designate Your Beacon Unit',
    body: "BEACON\nDesignate one friendly unit as your beacon unit.\nScore at the end of your opponent's turn: 3 VP if it is on the battlefield and not within your deployment zone, 5 VP if it is not within your territory.",
    options,
    // PickBeaconOnBoard (CommandController.gd:2430-2461): the click designates the Beacon.
    boardPick: {
      kind: 'unit',
      prompt: 'Click one of your units on the board to designate as your Beacon',
      wrongMsg: "That isn't one of your eligible units — click one of your units, or Cancel.",
      tooltip: 'Click, then click one of your units on the battlefield to designate it as your Beacon',
    },
  };
}

/**
 * GuardDialog (CommandController.gd:2493-2700): "Burden of Trust — Assign Guards", "SELECT ONE
 * FRIENDLY UNIT PER OBJECTIVE TO GUARD IT", the help text; one picker per objective ("— No guard —",
 * then "<name> (<n> models[, embarked | in range])", pre-set to the auto guard); "Confirm Guards"
 * refuses a unit on two objectives ("Each unit can guard only one objective.") else RESOLVE_GUARDS
 * {guards: {objective: unit}}; "Keep Auto Picks" -> DISMISS_GUARDS.
 */
export function guardsRequest(ctx: EngineContext, state: State, player: number): DecisionRequest | null {
  const pending = pendingGuardChoice(state as Dict, player);
  const objectives = (pending.objectives ?? []) as Dict[];
  if (objectives.length === 0) return null;
  const keep = { type: 'DISMISS_GUARDS', player } as unknown as Action;
  if (!engineAccepts(ctx, state, keep)) return null;
  const current = (pending.guards ?? {}) as Dict;
  const rowTargets: { [row: string]: Array<{ id: string; label: string }> } = {};
  for (const o of objectives) {
    rowTargets[String(o.objective_id)] = [
      { id: '', label: '— No guard —' },
      ...(o.eligible as Dict[]).map((eu) => ({ id: String(eu.unit_id), label: `${String(eu.unit_name)} (${[`${Number(eu.model_count)} models`, ...(eu.embarked ? ['embarked'] : eu.in_range ? ['in range'] : [])].join(', ')})` })),
    ];
  }
  const picks = (map: { [row: string]: string }): Dict => Object.fromEntries(Object.entries(map).filter(([, u]) => u !== ''));
  const submit = (map: { [row: string]: string }): Action => ({ type: 'RESOLVE_GUARDS', player, guards: picks(map) }) as unknown as Action;
  return {
    key: `mission:guards:${player}`,
    dialog: 'GuardDialog',
    variant: 'assign',
    player,
    title: 'Burden of Trust — Assign Guards',
    body: 'SELECT ONE FRIENDLY UNIT PER OBJECTIVE TO GUARD IT\nPick any friendly unit to guard each objective (units in range now are marked). Each row is pre-filled with your closest unit to that objective — Keep Auto Picks takes them as-is. At the end of your opponent\'s turn you score 2 VP (max 5) for each guarded objective you control while its guard is within range of it.',
    options: [],
    assign: {
      rows: objectives.map((o) => ({ id: String(o.objective_id), label: objectiveLabel(String(o.objective_id)) })),
      targets: [{ id: '', label: '— No guard —' }],
      rowTargets,
      selected: Object.fromEntries(objectives.map((o) => [String(o.objective_id), String(current[String(o.objective_id)] ?? '')])),
      problem: (map) => {
        const used = Object.values(map).filter((u) => u !== '');
        if (new Set(used).size !== used.length) return 'Each unit can guard only one objective.';
        return engineAccepts(ctx, state, submit(map)) ? null : 'The engine refused these guards.';
      },
      submit,
      submitLabel: 'Confirm Guards',
    },
    // PickBoard_<objective> (CommandController.gd:2592-2599, _enter_guard_board_pick :2809-2820): the row's picker takes the unit.
    boardPick: {
      kind: 'unit',
      prompt: (row) => `Click one of your units on the board to guard ${objectiveLabel(row)}`,
      wrongMsg: "That isn't one of your units on the battlefield — click one of your units, or Cancel.",
      tooltip: (row) => `Click, then click one of your units on the board to guard ${objectiveLabel(row)}`,
    },
    decline: { id: 'keep', label: 'Keep Auto Picks', tone: 'decline', action: keep },
  };
}

/**
 * CardActionDialog (ScoringController.gd:1007-1185), the 11e primary card's end-of-turn action the
 * Scoring phase holds open for a human (phase_state.scoring._awaiting_card_action /
 * _card_action_pending, ScoringPhase.handle_end_turn): "<card> — <action>", the action name in
 * capitals, the description and help; single mode: one button per target -> RESOLVE_CARD_ACTION
 * {targets: [id]}; multi mode: a checkbox per target (default_selected, else all ticked), "Confirm
 * Selection" -> RESOLVE_CARD_ACTION {targets}, refused while more than max_picks are ticked ("You have
 * N unit(s) able to do this — untick K area(s)."). "Skip (no action this turn)" -> SKIP_CARD_ACTION.
 */
export function cardActionRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  const s = (state.phase_state?.scoring ?? {}) as Dict;
  if (s._awaiting_card_action !== true) return null;
  const pending = (s._card_action_pending ?? {}) as Dict;
  const targets = (Array.isArray(pending.targets) ? pending.targets : []) as Dict[];
  const player = Number(pending.player ?? state.meta?.active_player ?? 0);
  const skip = { type: 'SKIP_CARD_ACTION', player } as unknown as Action;
  if (!engineAccepts(ctx, state, skip)) return null;
  const submit = (ids: readonly string[]): Action => ({ type: 'RESOLVE_CARD_ACTION', targets: [...ids], player }) as unknown as Action;
  const body = [
    String(pending.action_name ?? 'CARD ACTION').toUpperCase(),
    String(pending.description ?? ''),
    ...(String(pending.help ?? '') !== '' ? [String(pending.help)] : []),
    ...(pending.highlight_kind === 'terrain_area' ? ['Every area you can trap is outlined in orange on the board. Point at a row below (or tab to it) and that area lights up brighter, so you can see exactly which footprint it is.'] : []),
  ].join('\n');
  const base = {
    key: `mission:card_action:${player}`,
    dialog: 'CardActionDialog',
    player,
    title: `${String(pending.card_name ?? 'Primary Mission')} — ${String(pending.action_name ?? 'Card Action')}`,
    body,
    decline: { id: 'skip', label: String(pending.skip_label ?? 'Skip (no action this turn)'), tone: 'decline' as const, action: skip },
  };
  const ids = targets.map((t) => String(t.id ?? ''));
  if (String(pending.mode ?? 'single') !== 'multi') {
    return { ...base, variant: 'choose', options: targets.map((t) => ({ id: String(t.id), label: String(t.label ?? t.id), action: submit([String(t.id)]), tone: 'primary' as const })) };
  }
  const cap = Number(pending.max_picks ?? 0);
  return {
    ...base,
    variant: 'multi',
    options: targets.map((t) => ({ id: String(t.id), label: String(t.label ?? t.id), action: submit([String(t.id)]) })),
    pick: {
      min: 0,
      max: ids.length,
      submit,
      selected: Array.isArray(pending.default_selected) ? (pending.default_selected as unknown[]).map(String) : ids,
      submitLabel: 'Confirm Selection',
      ...(pending.card_id === 'consecrate' ? { valid: (picked: readonly string[]) => engineAccepts(ctx, state, submit(picked)) } : {}),
      problem: (picked) => (cap > 0 && picked.length > cap ? `You have ${cap} unit(s) able to do this — untick ${picked.length - cap} area(s).` : null),
    },
  };
}

/**
 * The mission prompts the active player's turn waits on: in the Command phase Condemn, relic setup
 * and guards; in the Scoring phase the primary card action.
 */
export function missionRequests(ctx: EngineContext, state: State): DecisionRequest[] {
  const phase = Number(state.meta?.phase);
  if (phase === Phase.SCORING) {
    const r = cardActionRequest(ctx, state);
    return r === null ? [] : [r];
  }
  if (phase !== Phase.COMMAND) return [];
  const p = Number(state.meta?.active_player ?? 0);
  return [condemnRequest(ctx, state, p), relicSetupRequest(ctx, state, p), guardsRequest(ctx, state, p)].filter((r): r is DecisionRequest => r !== null);
}

// ── FixedMissionSelectionDialog (new-game setup) ─────────────────────────

/** FixedMissionSelectionDialog._get_timing_display. */
function timingDisplay(timing: string): string {
  switch (timing) {
    case 'end_of_your_turn':
      return 'End of your turn';
    case 'end_of_either_turn':
      return 'End of either turn';
    case 'end_of_opponent_turn':
      return "End of opponent's turn";
    case 'while_active':
      return 'While active';
  }
  return timing;
}

/** FixedMissionSelectionDialog._add_mission_row detail: the fixed-mode VP awards | timing | description. */
function fixedMissionDetail(m: Dict): string {
  const scoring = (isDictLike(m.scoring_11e) ? m.scoring_11e : isDictLike(m.scoring) ? m.scoring : {}) as Dict;
  const parts: string[] = [];
  for (const c of (Array.isArray(scoring.conditions) ? scoring.conditions : []) as Dict[]) {
    if (String(c.mode ?? '') === 'tactical') continue;
    let part = `${Number(c.vp ?? 0)}VP`;
    if (c.per_count === true) {
      part = `${Number(c.vp ?? 0)}VP each`;
      if (Number(c.vp_max ?? 0) > 0) part += ` (max ${Number(c.vp_max)})`;
    }
    if (c.cumulative === true) part = `+${part}`;
    parts.push(part);
  }
  return `${parts.join(', ')}  |  ${timingDisplay(String(scoring.when ?? ''))}  |  ${String(m.description ?? '')}`;
}

const isDictLike = (v: unknown): v is Dict => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The host action FixedMissionSelectionDialog's "Confirm Selection" makes (MainMenu._on_fixed_missions_selected); no engine action — fold it into the game config with withFixedMissions. */
export interface SelectFixedMissions extends Action {
  type: 'SELECT_FIXED_MISSIONS';
  player: number;
  mission_ids: string[];
}

/** MainMenu P2-85: the game config with `player`'s secondaries in Fixed mode on `ids` (read by initializeSecondariesForGame). */
export function withFixedMissions(config: Dict, player: number, ids: readonly string[]): Dict {
  return { ...config, [`player${player}_secondary_mode`]: 'fixed', [`player${player}_fixed_missions`]: [...ids] };
}

/** MainMenu._update_fixed_button_text: "<A> + <B>" once two are chosen, else "Select Missions...". */
export function fixedMissionsButtonText(ctx: EngineContext, ids: readonly string[]): string {
  if (ids.length !== 2) return 'Select Missions...';
  const cards = secondaryCards(ctx as never);
  return ids.map((id) => String(cards.getMissionById(id).name ?? id)).join(' + ');
}

/**
 * FixedMissionSelectionDialog (40k/dialogs, MainMenu "Select Missions..."): the 11e fixed-eligible
 * secondaries grouped by category (sorted), by card number within one; exactly two; "Confirm
 * Selection" -> SELECT_FIXED_MISSIONS, "Cancel" closes. With the new-game `state` (armies loaded)
 * the pick is judged by the engine: initializeSecondariesForGame on a copy with the config applied.
 */
export function fixedMissionsRequest(ctx: EngineContext, player: number, state?: State, selected: readonly string[] = []): DecisionRequest {
  const cards = secondaryCards(ctx as never);
  const byCat = new Map<string, Dict[]>();
  for (const id of cards.getFixedEligible11e()) {
    const m = cards.getMissionById(id) as Dict;
    if (Object.keys(m).length === 0) continue;
    const cat = String(m.category ?? 'Other');
    byCat.set(cat, [...(byCat.get(cat) ?? []), m]);
  }
  const mk = (ids: readonly string[]): SelectFixedMissions => ({ type: 'SELECT_FIXED_MISSIONS', player, mission_ids: [...ids] });
  const options: PromptOption[] = [];
  for (const cat of [...byCat.keys()].sort()) {
    for (const m of byCat.get(cat)!.sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0))) {
      options.push({ id: String(m.id), label: String(m.name ?? 'Unknown'), detail: fixedMissionDetail(m), group: cat, action: mk([String(m.id)]) });
    }
  }
  const engineOk = (ids: readonly string[]): boolean => {
    if (state === undefined) return true;
    const s = cloneValue(state) as State;
    const meta = (s.meta ?? (s.meta = {})) as Dict;
    meta.game_config = withFixedMissions(isDictLike(meta.game_config) ? meta.game_config : {}, player, ids);
    return initializeSecondariesForGame(ctx, s, new Tx(s))[String(player)]?.success === true;
  };
  return {
    key: `fixed-missions:${player}`,
    dialog: 'FixedMissionSelectionDialog',
    variant: 'multi',
    player,
    grouped: true,
    title: `Select Fixed Secondary Missions - Player ${player}`,
    body: 'FIXED SECONDARY MISSIONS\nSelect exactly 2 secondary missions. These will remain active for the entire battle\nand can be scored multiple times (up to 20VP per mission).',
    options,
    pick: {
      min: 2,
      max: 2,
      selected,
      submitLabel: 'Confirm Selection',
      submit: (ids) => mk(ids),
      // _update_status: "Select 2 missions (n/2 selected)" until two are ticked ("Ready: A + B").
      problem: (ids) => (ids.length === 2 ? null : `Select 2 missions (${ids.length}/2 selected)`),
      valid: (ids) => ids.length === 2 && ids[0] !== ids[1] && engineOk(ids),
    },
    decline: { id: 'cancel', label: 'Cancel', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/** _update_status's ready line for two picks: "Ready: <A> + <B>". */
export function fixedMissionsStatus(ctx: EngineContext, ids: readonly string[]): string {
  return ids.length === 2 ? `Ready: ${fixedMissionsButtonText(ctx, ids)}` : `Select 2 missions (${ids.length}/2 selected)`;
}

// ── MissionDiscardDialog (end of turn) ───────────────────────────────────

/**
 * MissionDiscardDialog (Main.gd:13069-13096 + _show_mission_discard_dialog, 40k/dialogs/MissionDiscardDialog.gd):
 * at the end of the active player's turn, each active secondary as a card (name, category). A met Tactical card
 * (pending_score_vp) gets the 11e "Score N VP" / "Hold" toggle (HOLD_SECONDARY, sent at once, Main
 * _on_mission_hold_toggled_from_dialog); every card a "Discard (+1 CP)" ("+0 CP (cap)") that sends
 * DISCARD_SECONDARY {mission_index} and then END_SCORING (_on_mission_discard_from_dialog); a card that may not be
 * discarded (Fixed; scored this turn) stays listed with the button locked and the reason. "End Turn" ("End Turn
 * Without Discarding" when nothing is pending) sends END_SCORING. Null when Main would end the turn without asking.
 */
export function missionDiscardRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  // Asked before END_SCORING: once the turn has ended (phase_state.scoring._turn_ended) there is nothing to ask.
  if (Number(state.meta?.phase) !== Phase.SCORING || state.phase_state?.scoring?._turn_ended === true || state.meta?.game_ended === true) return null;
  const player = Number(state.meta?.active_player ?? 0);
  const active = getActiveMissions(state, player) as unknown as Dict[];
  if (active.length === 0) return null;
  const gates = active.map((_, i) => canVoluntarilyDiscard(state, player, i));
  const pendingScores = getPendingSecondaryScores(state, player);
  if (!gates.some((g) => g.allowed) && pendingScores.length === 0) return null;
  const hasPending = active.some((m) => Number(m.pending_score_vp ?? 0) > 0);
  // GameState.can_gain_bonus_cp: under BONUS_CP_CAP_PER_ROUND (1) this battle round.
  const canGain = Number(state.players?.[String(player)]?.bonus_cp_gained_this_round ?? 0) < 1;
  const end: Action = { type: 'END_SCORING', player };
  const capitalize = (c: string): string => c.replace(/_/g, ' ').replace(/\b\w/g, (x) => x.toUpperCase());
  const options: PromptOption[] = [];
  active.forEach((m, i) => {
    const group = `${String(m.name ?? 'Unknown Mission')}${m.category ? ` — ${capitalize(String(m.category))}` : ''}`;
    const vp = Number(m.pending_score_vp ?? 0);
    if (vp > 0) {
      const id = String(m.id ?? '');
      const held = m.score_held === true;
      // The toggle pair: the side that is on is shown pressed (not clickable).
      options.push({ id: `score:${id}`, label: `Score ${vp} VP`, detail: 'Score this card now; it is then discarded as achieved.', group, tone: held ? 'decline' : 'primary', disabled: !held, action: { type: 'HOLD_SECONDARY', player, mission_id: id, hold: false } });
      options.push({ id: `hold:${id}`, label: 'Hold', detail: "Don't score now — keep the card active to score it later.", group, tone: held ? 'primary' : 'decline', disabled: held, action: { type: 'HOLD_SECONDARY', player, mission_id: id, hold: true } });
    }
    const g = gates[i];
    options.push({
      id: `discard:${i}`,
      label: `Discard (${canGain ? '+1 CP' : '+0 CP (cap)'})`,
      detail: g.allowed ? undefined : g.reason,
      group,
      tone: 'danger',
      disabled: !g.allowed,
      action: { type: 'DISCARD_SECONDARY', player, mission_index: i },
      then: [end],
    });
  });
  const explain = `${hasPending ? 'Missions you achieved can be scored now (then discarded) or HELD to score later.\n' : ''}${canGain ? 'You may discard one Secondary Mission to gain +1 CP.' : 'You may discard one Secondary Mission (bonus CP cap reached — no CP gained).'}\nSelect a mission to discard, or end your turn without discarding.`;
  const locked = active.map((m, i) => (gates[i].allowed ? '' : `${String(m.name ?? '')}: ${gates[i].reason}`)).filter((x) => x !== '');
  return {
    key: `discard:${player}`,
    dialog: 'MissionDiscardDialog',
    variant: 'choose',
    player,
    grouped: true,
    title: hasPending ? 'Score or Hold Secondary Missions' : 'Discard a Secondary Mission?',
    body: `${hasPending ? 'SCORE, HOLD OR DISCARD?' : 'DISCARD FOR CP?'}\n${explain}${locked.length ? `\n${locked.join('\n')}` : ''}`,
    options,
    decline: { id: 'end', label: hasPending ? 'End Turn' : 'End Turn Without Discarding', tone: 'decline', action: end },
  };
}

// ── SecondaryMissionReviewDialog (Command phase draw) ─────────────────────

/** One drawn card's lines (SecondaryMissionReviewDialog._add_mission_card): name, category, "Scored: <when>", the pending note. */
function reviewCardLine(m: Dict): string {
  const scoring = (isDictLike(m.scoring) ? m.scoring : {}) as Dict;
  return `${String(m.name ?? 'Unknown Mission')}${m.category ? ` (${String(m.category)})` : ''} — Scored: ${timingDisplay(String(scoring.when ?? ''))}${m.pending_interaction === true ? ' — AWAITING OPPONENT INTERACTION' : ''}`;
}

/**
 * SecondaryMissionReviewDialog (CommandController._show_drawn_missions_review_dialog, SecondaryMissionReviewDialog.gd):
 * the missions the active player drew this Command phase (CommandPhase.get_newly_drawn_missions), each with
 * "Replace this mission (1 CP)" (REPLACE_SECONDARY_MISSION, its index in the active list) when the player has
 * 1 CP and a deck, and "Continue" — keep them, free (Godot clears the newly drawn list; here the host dismisses
 * the prompt, the engine clears the list itself at the end of the phase). From the state alone (a reload, a
 * hot-seat handoff). Godot skips it for an AI seat. Null when nothing was drawn.
 */
export function secondaryReviewRequest(ctx: EngineContext, state: State): DecisionRequest | null {
  if (Number(state.meta?.phase) !== Phase.COMMAND) return null;
  const drawn = getNewlyDrawnMissions(state as never) as Dict[];
  if (!Array.isArray(drawn) || drawn.length === 0) return null;
  const player = Number(state.meta?.active_player ?? 0);
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  const deck = getDeckSize(state, player);
  const active = getActiveMissions(state, player) as unknown as Dict[];
  const options: PromptOption[] = [];
  // GODOT DEFECT SECONDARY-SWAP: the swap is offered here, as the cards are drawn. Fixed: it belongs to the end of the
  // Command phase (endphase.ts commandConfirm asks); here the player is told so.
  const here = godotDefect(ctx, 'SECONDARY-SWAP');
  const refusal = here ? '' : secondarySwapRefusal(ctx, state as never, player, true);
  if (here && cp >= 1 && deck > 0) {
    for (const m of drawn) {
      const i = active.findIndex((a) => a.id === m.id);
      if (i < 0) continue;
      const action: Action = { type: 'REPLACE_SECONDARY_MISSION', player, mission_index: i };
      if (!engineAccepts(ctx, state, action)) continue;
      options.push({ id: `replace:${String(m.id)}`, label: 'Replace this mission (1 CP)', detail: 'Spend 1 CP to put this mission back in your deck and draw a different one', group: String(m.name ?? m.id), tone: 'primary', action });
    }
  }
  const info = !here
    ? refusal !== '' ? refusal : `Once per battle, at the end of your Command phase, you may spend 1 CP to discard one of your secondary cards and draw a new one: you are asked when you press End Command Phase.\nYou have ${cp} CP | Deck: ${deck} cards remaining`
    : cp >= 1 && deck > 0
      ? `You may spend 1 CP to replace one mission (it returns to your deck).\nYou have ${cp} CP | Deck: ${deck} cards remaining`
      : cp < 1
        ? `Not enough CP to replace a mission (need 1 CP, have ${cp})`
        : 'Deck is empty - cannot replace a mission';
  return {
    key: `secondary-review:${player}:${Number(state.meta?.battle_round ?? 0)}`,
    dialog: 'SecondaryMissionReviewDialog',
    variant: 'choose',
    player,
    local: true,
    grouped: true,
    title: `Secondary Missions Drawn - Player ${player} (${factionName(state, player)})`,
    body: `NEW SECONDARY MISSIONS\nYour secondary objectives for this turn\n${drawn.map(reviewCardLine).join('\n')}\n${info}`,
    options,
    decline: { id: 'continue', label: 'Continue', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

/** SecondaryMissionReviewDialog.update_after_replacement: the new active missions, "Mission replaced!", Continue only. */
export function secondaryReviewAfterReplace(state: State, player: number): DecisionRequest {
  const active = getActiveMissions(state, player) as unknown as Dict[];
  return {
    key: `secondary-review:${player}:${Number(state.meta?.battle_round ?? 0)}`,
    dialog: 'SecondaryMissionReviewDialog',
    variant: 'choose',
    player,
    local: true,
    title: `Secondary Missions Drawn - Player ${player} (${factionName(state, player)})`,
    body: `NEW SECONDARY MISSIONS\nYour secondary objectives for this turn\n${active.map(reviewCardLine).join('\n')}\nMission replaced! Review your new mission above.`,
    options: [],
    decline: { id: 'continue', label: 'Continue', tone: 'decline', action: { type: '__UI_CANCEL__' } },
  };
}

// Mission prompts (CommandController.gd:1795-2700, ScoringController.gd:1007-1185): the 11e Punishment
// Condemn choice, the Disruption relic-marker setup, the Beacon designation, the Burden of
// Trust guards and the primary card action at the end of the turn. Each reads the engine's own pending query (MissionManager / SecondaryMissionManager
// ports in @w40k/engine/missions) and offers only answers the Command phase validates.
//
// Godot opens these for the ACTIVE player in their Command phase and skips them for an AI seat
// (the AI keeps the auto picks); the host decides who answers. "Pick on board" (Godot's board-pick
// banner) is the board's (Z2); these prompts carry each option's unit in `highlight`.
import type { Action, EngineContext } from '@w40k/engine/core';
import { getPendingCondemnChoice11e, getPendingRelicSetup11e } from '@w40k/engine/missions/primary';
import { beaconEligibleUnits, pendingGuardChoice } from '@w40k/engine/missions/secondary';
import { Phase } from '@w40k/engine/state';
import { engineAccepts } from './forms.ts';
import type { State } from './model.ts';
import type { DecisionRequest, PromptOption } from './prompt.ts';

type Dict = { [k: string]: any };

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
    pick: { min: 0, max, submit, selected: ((pending.current ?? []) as unknown[]).map(String), submitLabel: 'Confirm Condemned Units', valid: (ids) => engineAccepts(ctx, state, submit(ids)) },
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
    decline: { id: 'skip', label: 'Skip (no action this turn)', tone: 'decline' as const, action: skip },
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

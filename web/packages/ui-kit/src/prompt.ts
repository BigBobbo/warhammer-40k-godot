// The ONE reactive-decision prompt (Godot's 33 dialogs, src/dialogs.ts), as a
// normalised DecisionRequest and one renderer with a variant per dialog kind.
// Requests come from engine state, never from rules copied here:
//   * the open stratagem / event window (phase_state.base._window_pending:
//     its player, window id and the offers StratagemManager built);
//   * the current phase handler's own offers (availableActions), classified by
//     action type into the Godot dialog that sent them (USE_X / DECLINE_X);
//     templates the AI completes are completed from engine queries (the
//     Heroic Intervention offer is expanded to the eligible units);
//   * pending secondary-mission interactions (SecondaryMissionManager): the
//     candidate answers are kept only if the phase handler's validate accepts;
//   * requestFromEvent: a host holding a decision_required event;
//   * confirmRequest: a host's "end the phase?" confirmation (confirm dialogs
//     are never raised automatically).
// Answers are engine actions handed to UiEvents.onAction.

import type { Action, EngineContext } from '@w40k/engine/core';
import { cloneValue, dispatch } from '@w40k/engine/core';
import { base } from '@w40k/engine/engine/windows';
import { pendingInteractions } from '@w40k/engine/missions/secondary';
import { beaconRequest, cardActionRequest, missionRequests } from './missions.ts';
import { heroicInterventionEligibleUnits11e, previewCpCost } from '@w40k/engine/stratagems';
import { phaseName } from '@w40k/engine/state';
import { DIALOGS, dialogById, dialogForAction } from './dialogs.ts';
import { shootingRequestFromResult, shootingRequests } from './shooting.ts';
import { codexRequestFromResult, codexRequests } from './codex/index.ts';
import { attackAssignmentRequest, consolidateRequest, engineAccepts, pileInRequest, weaponOrderRequest } from './forms.ts';
import type { BoardDraft, BoardMove } from './forms.ts';
import type { DialogSpec, PromptVariant } from './dialogs.ts';
import { diceBlockView } from './log.ts';
import type { DiceBlockView } from './log.ts';
import { phaseActions } from './phase-bar.ts';
import { codexOfferOptions, codexPhaseRequests } from './codex/index.ts';
import { ActionList, actionButton, esc, isDict, mountPanel, unitLabel } from './model.ts';
import type { Dict, Panel, State, UiEvents, UiModel } from './model.ts';

export interface PromptOption {
  id: string;
  label: string;
  detail?: string;
  action: Action;
  tone?: 'primary' | 'decline' | 'danger';
  /** Option group heading (stratagem name, unit) for the stratagem / choose variants. */
  group?: string;
  /** Units the board should highlight while this option is hovered. */
  highlight?: readonly string[];
  /** 'board' variant: the move the board drafts (forms.ts BoardMove); Confirm sends board.action(draft). */
  board?: BoardMove;
}

export interface DecisionRequest {
  key: string;
  dialog: string;
  variant: PromptVariant;
  /** The seat that must answer. */
  player: number;
  title: string;
  body?: string;
  options: PromptOption[];
  decline?: PromptOption;
  dice?: DiceBlockView[];
  /** Always show each option's group as its row label (a row per unit whose buttons share a label: CounterOffensiveDialog). */
  grouped?: boolean;
  /** multi: pick between min and max of `options`; submit(ids) builds the answer. */
  pick?: {
    min: number;
    max: number;
    submit(ids: readonly string[]): Action;
    /** the engine accepts this combination (e.g. a shared transport capacity) */ valid?(ids: readonly string[]): boolean;
    /** ids ticked when the prompt opens (Godot's current picks: Condemn, relic markers) */ selected?: readonly string[];
    /** the confirm button's text (default "Confirm (min–max)") */ submitLabel?: string;
    /** null, or the message shown instead of sending (Godot's status label; default: the min–max count) */ problem?(ids: readonly string[]): string | null;
  };
  /** assign: rows each given one of `targets`; submit(map row -> target) builds the answer. */
  assign?: {
    rows: Array<{ id: string; label: string; /** a heading shown above the first row of each section */ section?: string }>;
    targets: Array<{ id: string; label: string }>;
    /** one action, or the sequence Godot sends (ASSIGN_ATTACKS per weapon, then CONFIRM) */ submit(map: { [row: string]: string }): Action | Action[];
    /** per-row targets (default: `targets` for every row) */ rowTargets?: { [row: string]: Array<{ id: string; label: string }> };
    /** the target each row starts on (Godot's pre-filled pickers) */ selected?: { [row: string]: string };
    /** null, or the message shown instead of sending (Godot's status label) */ problem?(map: { [row: string]: string }): string | null;
    submitLabel?: string;
  };
}

type AvailableFn = (ctx: EngineContext, state: State) => Dict[];

const titleCase = (s: string): string => s.toLowerCase().replace(/_/g, ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase());

/** StratagemDialog cost label (StratagemDialog.gd:549-557): KA'TAH for a ka'tah card, FREE for a rule choice, the ability's cost_text, else N CP. */
export function offerCostText(offer: Dict): string {
  if (String(offer.kind ?? '') === 'katah') return "KA'TAH";
  if (offer.is_ability === true) return String(offer.cost_text ?? 'Ability');
  if (offer.rule === true) return 'FREE';
  return `${Number(offer.cp_cost ?? 1)} CP`;
}


// ── sources ──────────────────────────────────────────────────────────────

/** StratagemDialog.variant_display_label (StratagemDialog.gd:114): a variant label without a leading "+1CP:" cost prefix. */
export function variantDisplayLabel(label: string): string {
  const out = label.replace(/^\s*\+\s*\d+\s*CP\s*:\s*/, '').trim();
  return out !== '' ? out : label;
}

/** The open stratagem / event window as a StratagemDialog request (BasePhase._window_pending). */
export function windowRequest(state: State): DecisionRequest | null {
  const pend = (base(state as never) as Dict)._window_pending as Dict | undefined;
  if (!isDict(pend) || Object.keys(pend).length === 0) return null;
  const player = Number(pend.player ?? 0);
  const windowId = String(pend.window_id ?? '');
  const options: PromptOption[] = [];
  for (const offer of (pend.offers ?? []) as Dict[]) {
    const sid = String(offer.stratagem_id ?? '');
    const name = String(offer.name ?? sid);
    const group = `${name} · ${offerCostText(offer)}`;
    const all = ((offer.targets ?? []) as Dict[]).map((t) => String(t.unit_id ?? ''));
    for (const t of (offer.targets ?? []) as Dict[]) {
      const uid = String(t.unit_id ?? '');
      const variants = (t.variants ?? []) as Dict[];
      // mk(…, sec): a secondary choice (Main._on_window_stratagem_selected, Main.gd:16420-16446) goes in
      // context.secondary_id; the codex prompt files (./codex/) expand their cards' secondary picks.
      const mk = (variant: string, label: string, sec?: Dict): PromptOption => {
        const context: Dict = {};
        if (variant) context.variant_id = variant;
        if (sec !== undefined) context.secondary_id = String(sec.id ?? '');
        const secUid = sec !== undefined && state.units?.[String(sec.id ?? '')] !== undefined ? [String(sec.id)] : [];
        return {
          id: `${sid}|${uid}|${variant}${sec !== undefined ? `|${String(sec.id ?? '')}` : ''}`,
          label,
          detail: sec !== undefined && t.secondary?.prompt ? String(t.secondary.prompt) : String(offer.effect_text ?? ''),
          group,
          highlight: [...(uid ? [uid] : all), ...secUid],
          action: { type: 'USE_WINDOW_STRATAGEM', player, window_id: windowId, stratagem_id: sid, target_unit_id: uid, ...(Object.keys(context).length > 0 ? { context } : {}) },
        };
      };
      const base = String(t.label ?? (uid ? unitLabel(state, uid) : name));
      const codex = codexOfferOptions({ state, player, windowId, offer, target: t, group, base, make: mk });
      if (codex !== null) options.push(...codex);
      else {
        // StratagemDialog.gd:601-640: a plain use unless the target requires a variant; beside a paid
        // upgrade both buttons name their cost; variant labels as Godot words them.
        const variantOnly = t.require_variant === true && variants.length > 0;
        const hasUpgrade = !variantOnly && variants.length > 0;
        const isKatah = String(offer.kind ?? '') === 'katah';
        const free = offer.rule === true || offer.is_ability === true;
        if (!variantOnly) options.push(mk('', hasUpgrade ? `${base} (${Number(offer.cp_cost ?? 1)} CP)` : base));
        for (const v of variants) {
          const vid = String(v.id ?? '');
          if (vid === '') continue;
          const cost = Number(v.cp_cost ?? offer.cp_cost ?? 1);
          const text = variantDisplayLabel(String(v.label ?? vid));
          const label = isKatah ? text : hasUpgrade ? (uid ? `Upgrade on ${base} (${cost} CP): ${text}` : `Upgrade (${cost} CP): ${text}`) : free ? text : `${text} (${cost} CP)`;
          options.push(mk(vid, label));
        }
      }
    }
  }
  const spec = dialogById('StratagemDialog')!;
  return {
    key: `window:${windowId}:${player}`,
    dialog: spec.id,
    variant: 'stratagem',
    player,
    title: `${titleCase(windowId)} — Player ${player}`,
    body: `${titleCase(phaseName(Number(state.meta?.phase)) ?? '')} phase stratagem window`,
    options,
    decline: { id: 'decline', label: 'No stratagem', tone: 'decline', action: { type: 'DECLINE_WINDOW_STRATAGEM', player, window_id: windowId } },
  };
}

/** Group the phase handler's offers by the dialog their action types belong to (confirm / board-less UI dialogs excluded). */
export function phaseRequests(ctx: EngineContext, state: State, available?: AvailableFn): DecisionRequest[] {
  const all = phaseActions(ctx, state, available);
  // Codex-only phase actions (Combat Doctrines, Howling Onslaught, unit splits, …): the per-faction prompt files (./codex/).
  const codex = codexPhaseRequests(ctx, state, all);
  const offers = all.filter((a) => !codex.consumed.has(String(a.type ?? '')));
  const byDialog = new Map<string, { spec: DialogSpec; use: Dict[]; decline: Dict[] }>();
  const hasBattleShock = offers.some((a) => a.type === 'BATTLE_SHOCK_TEST');
  for (const a of offers) {
    const t = String(a.type ?? '');
    if (t === 'USE_STRATAGEM' && !hasBattleShock) continue;
    const spec = t === 'USE_STRATAGEM' ? dialogById('BattleShockSequenceDialog') : dialogForAction(t);
    if (spec === null || spec.variant === 'confirm') continue;
    const g = byDialog.get(spec.id) ?? { spec, use: [], decline: [] };
    (spec.decline.includes(t) ? g.decline : g.use).push(a);
    byDialog.set(spec.id, g);
  }
  const out: DecisionRequest[] = [...codex.requests];
  // FightPhase offers the attack assignment as a template (ASSIGN_ATTACKS_UI {unit_id}): the
  // AttackAssignmentDialog's rows x targets, with CANCEL_FIGHTER_SELECTION as its way back.
  const ui = offers.find((a) => a.type === 'ASSIGN_ATTACKS_UI');
  if (ui !== undefined) {
    const r = attackAssignmentRequest(ctx, state, String(ui.unit_id ?? ''));
    const cancel = offers.find((a) => a.type === 'CANCEL_FIGHTER_SELECTION');
    if (r !== null) out.push(cancel ? { ...r, decline: { id: 'cancel', label: 'Choose another unit', tone: 'decline', action: { ...cancel, player: r.player } as Action } } : r);
  }
  for (const { spec, use, decline: declined } of byDialog.values()) {
    let decline = declined;
    // Only declines offered (e.g. ShootingPhase's SKIP_UNIT, shared with the fight dialog's table row): no decision to make.
    if (use.length === 0) continue;
    const player = Number(use[0]?.player ?? decline[0]?.player ?? state.meta?.active_player ?? 0);
    let uses: Dict[] = use;
    // Godot's AI completes this template with a unit (AIDecisionMaker._decide_heroic_intervention):
    // the prompt offers each eligible unit (StratagemManager.get_heroic_intervention_eligible_units).
    // TankShockDialog (ChargeController.gd:5075-5133): the engine offers the template without a target;
    // the dialog picks the enemy unit — one option per enemy unit the phase's validate accepts.
    if (spec.id === 'TankShockDialog') {
      uses = use.flatMap((a) => {
        if (String(((a.payload ?? {}) as Dict).target_unit_id ?? '') !== '') return [a];
        const actor = String(a.actor_unit_id ?? '');
        const owner = Number(state.units?.[actor]?.owner ?? a.player ?? 0);
        return Object.keys(state.units ?? {})
          .filter((uid) => Number(state.units[uid]?.owner) !== owner)
          .map((uid) => ({ ...a, player: owner, payload: { ...((a.payload ?? {}) as Dict), target_unit_id: uid }, description: `Crushing Impact on ${unitLabel(state, uid)}` }))
          .filter((x) => engineAccepts(ctx, state, x as unknown as Action));
      });
      decline = decline.map((d) => ({ ...d, player: Number(state.units?.[String(d.actor_unit_id ?? '')]?.owner ?? d.player ?? 0) }));
    }
    if (spec.id === 'HeroicInterventionDialog') {
      uses = use.flatMap((a) => (String(a.unit_id ?? '') !== '' ? [a] : heroicInterventionEligibleUnits11e(ctx, state, Number(a.player)).map((e) => ({ ...a, unit_id: String(e.unit_id ?? e.id ?? ''), description: `Counter-charge with ${String(e.unit_name ?? e.name ?? unitLabel(state, String(e.unit_id ?? e.id ?? '')))}` }))));
      const hi = heroicInterventionRequest(ctx, state, player, uses, decline[0]);
      if (hi !== null) {
        out.push(hi);
        continue;
      }
    }
    if (spec.id === 'CounterOffensiveDialog') {
      const units = uses.map((a) => ({ unit_id: String(a.unit_id ?? ''), unit_name: String(a.description ?? '').replace(/^.*?:\s*/, '') }));
      const co = counterOffensiveRequest(state, player, units, decline[0] === undefined ? undefined : ({ ...decline[0], player } as unknown as Action), ctx);
      if (co !== null) {
        out.push(co);
        continue;
      }
    }
    // Pile-in / consolidate: each offered unit as a board move (forms.ts; consolidation mode / objectives from the engine).
    if (spec.id === 'ConsolidateDialog' || spec.id === 'PileInDialog') {
      const build = spec.id === 'PileInDialog' ? pileInRequest : consolidateRequest;
      const opts = uses.flatMap((a) => build(state, String(a.unit_id ?? ''), ctx)?.options ?? []);
      if (opts.length > 0) uses = [];
      const d = decline[0];
      if (opts.length > 0) {
        out.push({ key: `phase:${spec.id}:${player}`, dialog: spec.id, variant: spec.variant, player, title: spec.title, options: opts.map((o) => ({ ...o, group: unitLabel(state, String(o.action.unit_id)) })), decline: d === undefined ? undefined : { id: 'decline', label: String(d.description ?? titleCase(String(d.type))), tone: 'decline', action: d as Action } });
        continue;
      }
    }
    const options: PromptOption[] = uses.map((a, i) => {
      const uid = String(a.unit_id ?? a.actor_unit_id ?? a.target_unit_id ?? '');
      return { id: `${spec.id}:${i}`, label: String(a.description ?? titleCase(String(a.type))), action: a as Action, tone: 'primary', highlight: uid ? [uid] : [], group: uid ? unitLabel(state, uid) : undefined };
    });
    const d = decline[0];
    const dice = spec.variant === 'dice' ? pendingDice(ctx, state) : undefined;
    out.push({
      key: `phase:${spec.id}:${player}`,
      dialog: spec.id,
      variant: spec.variant,
      player,
      title: spec.title,
      options,
      decline: d === undefined ? undefined : { id: 'decline', label: String(d.description ?? titleCase(String(d.type))), tone: 'decline', action: d as Action },
      dice,
    });
  }
  return out;
}

/**
 * HeroicInterventionDialog (11e, HeroicInterventionDialog.gd:86-190): the cost line "Cost: 1 CP (You
 * have N CP)", then per eligible unit a "Leap to Defend (N CP)" and an "Into the Fray (N CP)" button
 * (15.11 mode, sent as action.mode — ChargeController.gd:4961-4966). N is
 * StratagemManager.preview_cp_cost(player, "heroic_intervention", unit): the codex discounts
 * (Space Wolves Countercharge / Grimnar's Mark) per unit; the cost line says when some unit pays less.
 * Only the modes the engine accepts are offered: Godot shows both buttons for every unit, and an
 * Into the Fray with no enemy within 6" is refused after the dialog has closed (GODOT DEFECT, UI).
 */
function heroicInterventionRequest(ctx: EngineContext, state: State, player: number, uses: readonly Dict[], d: Dict | undefined): DecisionRequest | null {
  if (uses.length === 0) return null;
  const base = 1; // hi_cost at 11e (HeroicInterventionDialog.gd:89)
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  let cheaper = false;
  const options: PromptOption[] = [];
  for (const a of uses) {
    const uid = String(a.unit_id ?? '');
    const cost = previewCpCost(ctx, state, player, 'heroic_intervention', uid);
    if (cost < base) cheaper = true;
    for (const [mode, label] of [['leap_to_defend', 'Leap to Defend'], ['into_the_fray', 'Into the Fray']] as const) {
      // Dry run on a copy: ChargePhase refuses an ineligible Into the Fray in process_action, not validate.
      if (!engineAccepts(ctx, state, { ...a, mode } as unknown as Action) || !dispatch(ctx, cloneValue(state) as State, { ...a, mode } as unknown as Action).success) continue;
      options.push({
        id: `HeroicInterventionDialog:${uid}:${mode}`,
        label: `${label} (${cost} CP)`,
        detail: cost < 1 ? `Countercharge / Grimnar's Mark: this use costs ${cost} CP` : undefined,
        action: { ...a, mode } as unknown as Action,
        tone: 'primary',
        highlight: uid ? [uid] : [],
        group: unitLabel(state, uid),
      });
    }
  }
  if (options.length === 0) return null;
  return {
    key: `phase:HeroicInterventionDialog:${player}`,
    dialog: 'HeroicInterventionDialog',
    variant: 'choose',
    player,
    title: 'Heroic Intervention',
    body: `Cost: ${base} CP (You have ${cp} CP)${cheaper ? ' — less for some units: see each button' : ''}`,
    options,
    decline: d === undefined ? undefined : { id: 'decline', label: String(d.description ?? titleCase(String(d.type))), tone: 'decline', action: d as Action },
  };
}

/**
 * CounterOffensiveDialog (CounterOffensiveDialog.gd:36-160, FightController.gd:2197-2265): title
 * "Counter-Offensive Available - Player N", "COUNTER-OFFENSIVE" / "Core Stratagem - 15.12", the cost line
 * "Cost: 2 CP (You have N CP)", the effect text, then one row per eligible unit — its name and a
 * "Fight Next (2 CP)" button sending USE_COUNTER_OFFENSIVE {unit_id, player} — and Decline
 * (DECLINE_COUNTER_OFFENSIVE {player}). One row per Attached unit (19.01), addressed by the bodyguard's id
 * (the engine's eligible list already folds it). Godot's dialog is skipped for an AI seat (T7-32); the
 * host decides who answers. With an engine context, only units the phase's validate accepts are offered.
 */
export function counterOffensiveRequest(state: State, player: number, units: ReadonlyArray<{ unit_id: string; unit_name: string }>, decline: Action | undefined, ctx?: EngineContext): DecisionRequest | null {
  const cp = Number(state.players?.[String(player)]?.cp ?? 0);
  const options: PromptOption[] = [];
  for (const u of units) {
    if (u.unit_id === '') continue;
    const action = { type: 'USE_COUNTER_OFFENSIVE', unit_id: u.unit_id, player } as unknown as Action;
    if (ctx !== undefined && !engineAccepts(ctx, state, action)) continue;
    options.push({ id: `CounterOffensiveDialog:${u.unit_id}`, label: 'Fight Next (2 CP)', action, tone: 'primary', highlight: [u.unit_id], group: u.unit_name || unitLabel(state, u.unit_id) });
  }
  if (options.length === 0) return null;
  return {
    key: `counter_offensive:${player}`,
    dialog: 'CounterOffensiveDialog',
    variant: 'choose',
    player,
    title: `Counter-Offensive Available - Player ${player}`,
    grouped: true,
    body: `COUNTER-OFFENSIVE — Core Stratagem - 15.12\nCost: 2 CP (You have ${cp} CP)\nAn enemy unit has just resolved its attacks. Until the end of the phase, the unit you select has the Fights First ability and must be the next unit you select to fight.\nSelect a unit to fight next:`,
    options,
    decline: decline === undefined ? undefined : { id: 'decline', label: 'Decline', tone: 'decline', action: decline },
  };
}

/** The dice a pending re-roll decision is about (the pending charge roll: ChargePhase pending_charges). */
function pendingDice(_ctx: EngineContext, state: State): DiceBlockView[] | undefined {
  const ch = (state.phase_state?.charge ?? {}) as Dict;
  const uid = String(ch.reroll_pending_unit_id || ch.ability_reroll_unit_id || '');
  const pc = uid ? (ch.pending_charges?.[uid] as Dict | undefined) : undefined;
  if (pc === undefined || !Array.isArray(pc.dice_rolls)) return undefined;
  return [diceBlockView(state, { context: 'charge_roll', unit_id: uid, rolls: pc.dice_rolls, total: pc.distance })];
}

/** Pending secondary interactions (Marked for Death, A Tempting Target) for which the phase accepts an answer. */
export function interactionRequests(ctx: EngineContext, state: State): DecisionRequest[] {
  const out: DecisionRequest[] = [];
  const h = ctx.registry?.get(Number(state.meta?.phase));
  const valid = (a: Action): boolean => {
    if (h === undefined || !h.actionTypes.has(String(a.type))) return false;
    try {
      return h.validate(ctx, state, a).valid === true;
    } catch {
      return false;
    }
  };
  for (const p of pendingInteractions(state)) {
    if (p.mission_id === 'a_tempting_target') {
      const options: PromptOption[] = [];
      for (const o of (state.board?.objectives ?? []) as Dict[]) {
        const id = String(o.id ?? '');
        const a: Action = { type: 'RESOLVE_TEMPTING_TARGET', player: p.player, objective_id: id };
        if (valid(a)) options.push({ id, label: id.replace(/_/g, ' '), action: a, tone: 'primary' });
      }
      if (options.length) out.push({ key: `secondary:${p.mission_id}:${p.player}`, dialog: 'TemptingTargetDialog', variant: 'choose', player: p.responder, title: 'A Tempting Target', body: `Player ${p.responder}: choose an objective in No Man's Land for Player ${p.player}'s mission`, options });
    } else if (p.mission_id === 'beacon') {
      const r = beaconRequest(ctx, state, p.player);
      if (r !== null) out.push(r);
    } else if (p.mission_id === 'marked_for_death') {
      const units = Object.keys(state.units ?? {}).filter((uid) => valid({ type: 'RESOLVE_MARKED_FOR_DEATH', player: p.player, alpha_targets: [uid], gamma_target: '' }));
      if (units.length === 0) continue;
      out.push({
        key: `secondary:${p.mission_id}:${p.player}`,
        dialog: 'MarkedForDeathDialog',
        variant: 'multi',
        player: p.responder,
        title: 'Marked for Death',
        body: `Player ${p.responder}: choose the units Player ${p.player} must destroy (the last one picked is the Gamma target)`,
        options: units.map((uid) => ({ id: uid, label: unitLabel(state, uid), action: { type: 'RESOLVE_MARKED_FOR_DEATH', player: p.player, alpha_targets: [uid], gamma_target: '' }, highlight: [uid] })),
        pick: {
          min: 1,
          max: Math.min(4, units.length),
          submit: (ids) => ({ type: 'RESOLVE_MARKED_FOR_DEATH', player: p.player, alpha_targets: ids.length > 1 ? ids.slice(0, -1) : ids, gamma_target: ids.length > 1 ? ids[ids.length - 1] : '' }),
        },
      });
    }
  }
  return out;
}

/**
 * CoherencyRemovalDialog (ScoringController._show_coherency_removal_dialog, ScoringController.gd:869-947; 11e
 * 03.03): while ScoringPhase._awaiting_coherency_removal, title "Out of Coherency — Remove Models (03.03)", the
 * "REGAINING COHERENCY" text, then per pending unit a "<unit name> (Player N)" row with one button per offender —
 * the list is sorted most-isolated first, so the first reads "Remove <model> — X.X\" from nearest" (its gap; the
 * others "Remove <model>", their gap as the tooltip) — sending REMOVE_MODEL_FOR_COHERENCY {unit_id, model_id} with
 * no player (the host stamps the seat). The phase's own pending list (re-computed after each removal) drives it:
 * ScoringController._recheck_coherency_removal re-opens the dialog until every unit is coherent, then re-sends END_TURN
 * (board interact.ts).
 * Who answers: Godot networked shows each seat only its OWN entries (ScoringController._on_coherency_removal_required
 * filters by entry.player); hot-seat Godot shows them all on the one screen. `owners` limits the rows to those players'
 * units and `player` is the seat asked (default: the single owner, else the active player) — requestFromEvent passes
 * the room decision's own (its player and the owners of its data.pending), so the prompt is the decision's whether the
 * room asks the active player for every entry or each owner for its own.
 */
export function coherencyRemovalRequest(state: State, player?: number, owners?: readonly number[]): DecisionRequest | null {
  const sc = (state.phase_state?.scoring ?? {}) as Dict;
  const all = (sc._awaiting_coherency_removal === true && Array.isArray(sc._coherency_removal_pending) ? sc._coherency_removal_pending : []) as Dict[];
  const pending = owners === undefined || owners.length === 0 ? all : all.filter((e) => owners.includes(Number(e.player ?? 0)));
  const options: PromptOption[] = [];
  for (const entry of pending) {
    const uid = String(entry.unit_id ?? '');
    const gaps = new Map<string, number>();
    for (const det of (entry.offender_details ?? []) as Dict[]) gaps.set(String(det.model_id ?? ''), Number(det.nearest_inches ?? -1));
    const offenders = (entry.offenders ?? []) as unknown[];
    offenders.forEach((m, i) => {
      const mid = String(m);
      const gap = gaps.get(mid) ?? -1;
      options.push({
        id: `CoherencyRemovalDialog:${uid}:${mid}`,
        label: i === 0 && gap >= 0 ? `Remove ${mid} — ${gap.toFixed(1)}" from nearest` : `Remove ${mid}`,
        detail: i === 0 ? 'Most isolated model — highlighted on the board' : gap >= 0 ? `${gap.toFixed(1)}" from the nearest model in its unit` : undefined,
        action: { type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: uid, model_id: mid } as unknown as Action,
        tone: 'primary',
        highlight: uid ? [uid] : [],
        group: `${unitLabel(state, uid)} (Player ${Number(entry.player ?? 0)})`,
      });
    });
  }
  if (options.length === 0) return null;
  const ownersLeft = [...new Set(pending.map((e) => Number(e.player ?? 0)))];
  const seat = player ?? (ownersLeft.length === 1 ? ownersLeft[0] : Number(state.meta?.active_player ?? 0));
  return {
    key: `phase:CoherencyRemovalDialog:${seat}`,
    dialog: 'CoherencyRemovalDialog',
    variant: 'choose',
    player: seat,
    title: 'Out of Coherency — Remove Models (03.03)',
    body: 'REGAINING COHERENCY\nThese units end the turn out of unit coherency. The offending models are flashing red on the board, ringed by their 2" coherency reach. Choose a model to remove (destroyed, no on-death rules) until each unit is coherent.',
    options,
    grouped: true,
  };
}

/** CoherencyRemovalDialog per owner of a pending unit (Godot networked: each seat decides for its own units), P1 first. */
export function coherencyRemovalRequests(state: State): DecisionRequest[] {
  const sc = (state.phase_state?.scoring ?? {}) as Dict;
  const pending = (sc._awaiting_coherency_removal === true && Array.isArray(sc._coherency_removal_pending) ? sc._coherency_removal_pending : []) as Dict[];
  const owners = [...new Set(pending.map((e) => Number(e.player ?? 0)))].sort((x, y) => x - y);
  return owners.map((p) => coherencyRemovalRequest(state, p, [p])).filter((r): r is DecisionRequest => r !== null);
}

/** Every decision the state waits on, the open window first. */
export function pendingRequests(ctx: EngineContext, state: State, available?: AvailableFn): DecisionRequest[] {
  const w = windowRequest(state);
  // The Command-phase mission prompts (Condemn, relic markers, guards) last: Godot opens them once the
  // drawn-missions review is closed (CommandController._on_review_closed_recheck_condemn, :1814).
  return [...(w ? [w] : []), ...coherencyRemovalRequests(state), ...interactionRequests(ctx, state), ...codexRequests(ctx, state), ...shootingRequests(ctx, state), ...phaseRequests(ctx, state, available), ...missionRequests(ctx, state)];
}

/**
 * Prompts a dispatch RESULT asks for that the phase's available actions do
 * not list (the phases Godot drives from the result: board flows.ts
 * resultFollowUps). `result` is DispatchResult.result (the handler's own
 * result) and `action` the action just dispatched.
 *   awaiting_reroll       -> CommandRerollDialog: USE / DECLINE_COMMAND_REROLL {actor_unit_id}
 *   trigger_epic_challenge -> EpicChallengeDialog (FightPhase: epic_challenge_unit_id / _player): USE / DECLINE_EPIC_CHALLENGE {unit_id}
 *   sequential_pause      -> NextWeaponDialog (ShootingPhase: remaining_weapons, last_weapon_result): CONTINUE_SEQUENCE / COMPLETE_SHOOTING_FOR_UNIT
 */
export function requestFromResult(state: State, action: Action, result: Dict | undefined, ctx?: EngineContext): DecisionRequest | null {
  if (!isDict(result)) return null;
  // Shooting's own pauses (staged hits / wounds with the engine's re-roll gate, next weapon, saves).
  if (ctx !== undefined) {
    const codex = codexRequestFromResult(ctx, state, action, result);
    if (codex !== null) return codex;
    const shot = shootingRequestFromResult(ctx, state, result);
    if (shot !== null) return shot;
    // ScoringPhase.handle_end_turn holds the 11e primary card action open for a human (CardActionDialog).
    if (result.trigger_card_action_prompt === true) {
      const card = cardActionRequest(ctx, state);
      if (card !== null) return card;
    }
  }
  if (result.weapon_order_required === true) return weaponOrderRequest(state, action, result);
  const player = Number(action.player ?? state.meta?.active_player ?? 0);
  const dice = Array.isArray(result.dice) ? (result.dice as Dict[]).map((d) => diceBlockView(state, d)) : undefined;
  const unitOf = (): string => String(action.actor_unit_id ?? action.unit_id ?? (Array.isArray(result.dice) ? (result.dice[0] as Dict)?.unit_id : '') ?? '');
  if (result.awaiting_reroll === true) {
    const uid = unitOf();
    // CommandRerollDialog's FREE-ABILITY MODE (CommandRerollDialog.gd:13-55, :78-178): a free unit-ability re-roll
    // (Waaagh! advance, SM Swift Onslaught) — MovementPhase keeps its name in _reroll_pending_data.free_ability.
    const pend = (state.phase_state?.movement?._reroll_pending_data ?? {}) as Dict;
    const freeName = String(result.free_ability_name ?? (String(pend.unit_id ?? '') === uid ? (pend.free_ability ?? '') : ''));
    if (freeName !== '') {
      return {
        key: `result:reroll:${uid}`,
        dialog: 'CommandRerollDialog',
        variant: 'dice',
        player,
        title: `${freeName} — Free Re-roll - Player ${player}`,
        body: `${freeName.toUpperCase()} — FREE RE-ROLL\nUnit Ability — Free Re-roll\n${unitLabel(state, uid)}: FREE — costs no CP`,
        options: [{ id: 'use', label: 'Re-roll (Free)', tone: 'primary', highlight: uid ? [uid] : [], action: { type: 'USE_COMMAND_REROLL', player, actor_unit_id: uid } }],
        decline: { id: 'decline', label: 'Keep Roll', tone: 'decline', action: { type: 'DECLINE_COMMAND_REROLL', player, actor_unit_id: uid } },
        dice,
      };
    }
    return {
      key: `result:reroll:${uid}`,
      dialog: 'CommandRerollDialog',
      variant: 'dice',
      player,
      title: 'Command Re-roll',
      body: `Re-roll ${unitLabel(state, uid)}'s dice for 1 CP?`,
      options: [{ id: 'use', label: 'Use Command Re-roll (1 CP)', tone: 'primary', highlight: uid ? [uid] : [], action: { type: 'USE_COMMAND_REROLL', player, actor_unit_id: uid } }],
      decline: { id: 'decline', label: 'Keep the roll', tone: 'decline', action: { type: 'DECLINE_COMMAND_REROLL', player, actor_unit_id: uid } },
      dice,
    };
  }
  if (result.trigger_counter_offensive === true) {
    const p = Number(result.counter_offensive_player ?? 0);
    const units = (Array.isArray(result.counter_offensive_eligible_units) ? result.counter_offensive_eligible_units : []) as Dict[];
    const r = counterOffensiveRequest(state, p, units.map((u) => ({ unit_id: String(u.unit_id ?? ''), unit_name: String(u.unit_name ?? '') })), { type: 'DECLINE_COUNTER_OFFENSIVE', player: p } as unknown as Action, ctx);
    if (r !== null) return r;
  }
  if (result.trigger_epic_challenge === true) {
    const uid = String(result.epic_challenge_unit_id ?? unitOf());
    const p = Number(result.epic_challenge_player ?? player);
    return {
      key: `result:epic:${uid}`,
      dialog: 'EpicChallengeDialog',
      variant: 'choose',
      player: p,
      title: 'Epic Challenge',
      body: `${unitLabel(state, uid)}: use EPIC CHALLENGE (1 CP) — its melee attacks gain [PRECISION]?`,
      options: [{ id: 'use', label: 'Use Epic Challenge', tone: 'primary', highlight: [uid], action: { type: 'USE_EPIC_CHALLENGE', unit_id: uid, player: p } }],
      decline: { id: 'decline', label: 'Decline', tone: 'decline', action: { type: 'DECLINE_EPIC_CHALLENGE', unit_id: uid, player: p } },
    };
  }
  if (result.sequential_pause === true) {
    const uid = unitOf();
    const remaining = Array.isArray(result.remaining_weapons) ? result.remaining_weapons.length : 0;
    const options: PromptOption[] = [];
    if (remaining > 0) options.push({ id: 'continue', label: `Next weapon (${remaining} left)`, tone: 'primary', action: { type: 'CONTINUE_SEQUENCE', player, actor_unit_id: uid } });
    options.push({ id: 'complete', label: 'Complete shooting', tone: remaining > 0 ? 'decline' : 'primary', action: { type: 'COMPLETE_SHOOTING_FOR_UNIT', player, actor_unit_id: uid } });
    return { key: `result:sequence:${uid}`, dialog: 'NextWeaponDialog', variant: 'dice', player, title: 'Weapon resolved', body: unitLabel(state, uid), options, dice };
  }
  return null;
}

/** A host-side confirmation (the confirm dialogs): `action` is sent on yes, nothing on no. */
export function confirmRequest(dialogId: string, player: number, action: Action, body = ''): DecisionRequest {
  const spec = dialogById(dialogId);
  return {
    key: `confirm:${dialogId}`,
    dialog: dialogId,
    variant: 'confirm',
    player,
    title: spec?.title ?? dialogId,
    body: body || undefined,
    options: [{ id: 'yes', label: 'Confirm', action, tone: 'primary' }],
    decline: { id: 'no', label: 'Cancel', action: { type: '__UI_CANCEL__' }, tone: 'decline' },
  };
}

/** A decision_required event (core pipeline EngineEvent) as a request: its kind names the dialog. */
export function requestFromEvent(ctx: EngineContext, state: State, ev: Dict, available?: AvailableFn): DecisionRequest | null {
  const kind = String(ev.kind ?? '');
  if (kind === 'coherency_removal') {
    // the decision's own seat and units (the room asks the active player for all, or each owner for its own)
    const owners = [...new Set((((ev.data ?? {}) as Dict).pending ?? []).map((e: Dict) => Number(e?.player ?? 0)).filter((p: number) => p > 0))] as number[];
    const r = coherencyRemovalRequest(state, Number(ev.player ?? 0) || undefined, owners);
    if (r !== null) return r;
  }
  const reqs = pendingRequests(ctx, state, available);
  const want: { [k: string]: string } = { command_reroll: 'CommandRerollDialog', ability_reroll: 'CommandRerollDialog', heroic_intervention: 'HeroicInterventionDialog', tank_shock: 'TankShockDialog', rapid_ingress: 'RapidIngressDialog', acrobatic_escape: 'AcrobaticEscapeDialog', coherency_removal: 'CoherencyRemovalDialog', marked_for_death: 'MarkedForDeathDialog', tempting_target: 'TemptingTargetDialog', stratagem_window: 'StratagemDialog' };
  const id = want[kind];
  return reqs.find((r) => r.dialog === id) ?? reqs[0] ?? null;
}

// ── render ───────────────────────────────────────────────────────────────

function optionButtons(req: DecisionRequest, acts: ActionList, hl: { [k: string]: readonly string[] }): string {
  let groups = new Map<string, PromptOption[]>();
  for (const o of req.options) groups.set(o.group ?? '', [...(groups.get(o.group ?? '') ?? []), o]);
  // One option per group (one unit per answer): a flat list labelled by the option itself. Not for a
  // stratagem window: StratagemDialog always shows each card's name and cost (StratagemDialog.gd:540-557).
  if (req.variant !== 'stratagem' && req.grouped !== true && [...groups.values()].every((g) => g.length === 1)) groups = new Map([['', req.options]]);
  return [...groups.entries()]
    .map(([g, opts]) => {
      const btns = opts
        .map((o) => {
          if (o.highlight?.length) hl[o.id] = o.highlight;
          if (o.board) return `<button type="button" class="uk-btn uk-primary" data-uk-board="${req.options.indexOf(o)}"${o.highlight?.length ? ` data-uk-highlight="${esc(o.id)}"` : ''}>${esc(o.label)}</button>`;
          return actionButton(acts.push(o.action), o.label, { cls: o.tone === 'decline' ? 'uk-ghost' : 'uk-primary', title: o.detail, highlight: o.highlight?.length ? o.id : undefined });
        })
        .join('');
      return g ? `<fieldset class="uk-opt-group"><legend>${esc(g)}</legend>${btns}</fieldset>` : `<div class="uk-opt-row">${btns}</div>`;
    })
    .join('');
}

export function promptHtml(req: DecisionRequest | null, viewer: number): { html: string; actions: Action[]; highlight: { [k: string]: readonly string[] } } {
  const acts = new ActionList();
  const hl: { [k: string]: readonly string[] } = {};
  if (req === null) return { html: '', actions: [], highlight: hl };
  const theirs = req.player !== viewer;
  const dice = req.dice?.length
    ? `<div class="uk-prompt-dice">${req.dice.map((b) => `<div class="uk-dice-block"><b>${esc(b.label)}</b> <span class="uk-muted">${esc(b.unit)}</span><div class="uk-dice">${b.rolls.map((r) => `<span class="uk-die">${r.value}</span>`).join('')}</div><div class="uk-tiny uk-muted">${esc(b.summary)}</div></div>`).join('')}</div>`
    : '';
  let body = '';
  if (theirs) body = `<div class="uk-waiting">Waiting for Player ${req.player}…</div>`;
  else if (req.variant === 'multi' && req.pick) {
    const on = new Set(req.pick.selected ?? []);
    const boxes = req.options.map((o) => `<label class="uk-check"><input type="checkbox" value="${esc(o.id)}" data-uk-pick${on.has(o.id) ? ' checked' : ''}> ${esc(o.label)}</label>`).join('');
    body = `<div class="uk-picks" data-uk-min="${req.pick.min}" data-uk-max="${req.pick.max}">${boxes}</div><div class="uk-tiny uk-warn" data-uk-problem></div><button type="button" class="uk-btn uk-primary" data-uk-submit="pick">${esc(req.pick.submitLabel ?? `Confirm (${req.pick.min}–${req.pick.max})`)}</button>`;
  } else if (req.variant === 'assign' && req.assign) {
    const a = req.assign;
    const sel = (row: string): string => `<select class="uk-sel" data-uk-assign="${esc(row)}">${(a.rowTargets?.[row] ?? a.targets).map((t) => `<option value="${esc(t.id)}"${a.selected?.[row] === t.id ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select>`;
    let section: string | undefined;
    const tr = a.rows
      .map((r) => {
        const head = r.section !== undefined && r.section !== section ? `<tr class="uk-assign-section"><th colspan="2">${esc(r.section)}</th></tr>` : '';
        section = r.section ?? section;
        return `${head}<tr><th scope="row">${esc(r.label)}</th><td>${sel(r.id)}</td></tr>`;
      })
      .join('');
    // Buttons that act at once (e.g. the formations form's codex rows) come above the form.
    body = `${req.options.length > 0 ? optionButtons(req, acts, hl) : ''}<table class="uk-table">${tr}</table><div class="uk-tiny uk-warn" data-uk-problem></div><button type="button" class="uk-btn uk-primary" data-uk-submit="assign">${esc(a.submitLabel ?? 'Confirm')}</button>`;
  } else body = optionButtons(req, acts, hl);
  if (!theirs && req.options.some((o) => o.board)) {
    body += `<div class="uk-board-move"><div class="uk-board-notes uk-tiny uk-muted" data-uk-board-notes></div><div class="uk-board-status uk-tiny" data-uk-board-status>Pick a move, then drag the models on the board.</div><button type="button" class="uk-btn uk-primary" data-uk-submit="board" disabled>Confirm move</button></div>`;
  }
  const decline = !theirs && req.decline ? `<div class="uk-prompt-foot">${actionButton(acts.push(req.decline.action), req.decline.label, { cls: 'uk-ghost' })}</div>` : '';
  const html = `<div class="uk-prompt uk-v-${req.variant}${theirs ? ' uk-theirs' : ''}" role="dialog" aria-label="${esc(req.title)}" data-uk-dialog="${esc(req.dialog)}" data-uk-variant="${req.variant}">
<header class="uk-prompt-head"><h3>${esc(req.title)}</h3><span class="uk-chip uk-info">Player ${req.player}</span></header>${req.body ? `<p class="uk-prompt-body">${esc(req.body)}</p>` : ''}${dice}${body}${decline}</div>`;
  return { html, actions: acts.list, highlight: hl };
}

/**
 * Mount the prompt for `req` (or, with no req, the first pending request of
 * the state). The multi / assign variants build their answer with the
 * request's submit() and hand it to onAction.
 */
export function mountPrompt(host: HTMLElement, model: UiModel, events: UiEvents = {}, req?: DecisionRequest | null): Panel & { request(): DecisionRequest | null; setDraft(draft: BoardDraft | null): { valid: boolean; errors: string[] } | null; boardMove(): BoardMove | null } {
  let current: DecisionRequest | null = null;
  let active: BoardMove | null = null;
  let draft: BoardDraft | null = null;
  const pick = (m: UiModel): DecisionRequest | null => (req !== undefined ? req : (pendingRequests(m.ctx, m.state, m.available)[0] ?? null));
  const p = mountPanel(
    host,
    'uk-prompt-panel',
    (m) => (current = pick(m)),
    (r) => promptHtml(r, model.viewer),
    model,
    events,
  );
  const status = (v: { valid: boolean; errors: string[] } | null): void => {
    const st = p.el.querySelector('[data-uk-board-status]');
    const ok = p.el.querySelector('[data-uk-submit="board"]');
    const notes = p.el.querySelector('[data-uk-board-notes]');
    if (notes) notes.textContent = active ? active.notes.join(' · ') : '';
    if (st) {
      st.textContent = v === null ? (active ? 'Drag the models on the board.' : 'Pick a move, then drag the models on the board.') : v.valid ? 'Move is legal.' : v.errors.join(' · ');
      st.setAttribute('data-uk-valid', v === null ? '' : String(v.valid));
    }
    if (ok) {
      if (v?.valid) ok.removeAttribute('disabled');
      else ok.setAttribute('disabled', '');
    }
  };
  const activate = (m: BoardMove | null): void => {
    active = m;
    draft = null;
    for (const b of p.el.querySelectorAll('[data-uk-board]')) b.classList.toggle('uk-active', current?.options[Number(b.getAttribute('data-uk-board'))]?.board === m && m !== null);
    events.onBoardMove?.(m);
    status(null);
  };
  p.el.addEventListener('click', (e) => {
    const bb = (e.target as HTMLElement | null)?.closest?.('[data-uk-board]') as HTMLElement | null;
    if (bb !== null && current !== null) {
      activate(current.options[Number(bb.getAttribute('data-uk-board'))]?.board ?? null);
      return;
    }
    const t = (e.target as HTMLElement | null)?.closest?.('[data-uk-submit]') as HTMLElement | null;
    if (t === null || current === null) return;
    if (t.getAttribute('data-uk-submit') === 'board') {
      if (active === null || draft === null || !active.validate(draft).valid) return;
      events.onAction?.(active.action(draft));
      return;
    }
    if (t.getAttribute('data-uk-submit') === 'pick' && current.pick) {
      const ids = [...p.el.querySelectorAll('input[data-uk-pick]')].filter((x) => (x as HTMLInputElement).checked).map((x) => (x as HTMLInputElement).value);
      const slot = p.el.querySelector('[data-uk-problem]');
      const count = ids.length < current.pick.min || ids.length > current.pick.max ? (current.pick.min === current.pick.max ? `Select exactly ${current.pick.min} (${ids.length} selected)` : `Select ${current.pick.min}–${current.pick.max} (${ids.length} selected)`) : null;
      const problem = current.pick.problem?.(ids) ?? count;
      if (slot) slot.textContent = problem ?? '';
      if (problem !== null) return;
      if (current.pick.valid && !current.pick.valid(ids)) {
        p.el.setAttribute('data-uk-invalid', 'true');
        return;
      }
      p.el.removeAttribute('data-uk-invalid');
      events.onAction?.(current.pick.submit(ids));
    } else if (t.getAttribute('data-uk-submit') === 'assign' && current.assign) {
      const map: { [row: string]: string } = {};
      for (const s of p.el.querySelectorAll('select[data-uk-assign]')) map[(s as HTMLSelectElement).getAttribute('data-uk-assign') ?? ''] = (s as HTMLSelectElement).value;
      const problem = current.assign.problem?.(map) ?? null;
      const slot = p.el.querySelector('[data-uk-problem]');
      if (slot) slot.textContent = problem ?? '';
      if (problem !== null) return;
      const out = current.assign.submit(map);
      for (const a of Array.isArray(out) ? out : [out]) events.onAction?.(a);
    }
  });
  p.el.hidden = current === null;
  // One board move: it is active from the start (the board can begin dragging at once).
  const boards = (current as DecisionRequest | null)?.options.filter((o) => o.board) ?? [];
  if (boards.length === 1 && current !== null && (current as DecisionRequest).player === model.viewer) activate(boards[0].board!);
  return {
    el: p.el,
    update(m) {
      p.update(m);
      p.el.hidden = current === null;
      status(draft && active ? active.validate(draft) : null);
    },
    destroy() {
      if (active !== null) events.onBoardMove?.(null);
      p.destroy();
    },
    request: () => current,
    boardMove: () => active,
    setDraft(d) {
      draft = d;
      const v = d && active ? active.validate(d) : null;
      status(v);
      return v;
    },
  };
}

export { DIALOGS };

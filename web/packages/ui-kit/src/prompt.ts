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
import { closestHiTarget11e } from '@w40k/engine/phases/charge';
import { base } from '@w40k/engine/engine/windows';
import { answerableInteractions } from '@w40k/engine/missions/secondary';
import { beaconRequest, cardActionRequest, missionDiscardRequest, missionRequests, secondaryReviewAfterReplace, secondaryReviewRequest } from './missions.ts';
import { heroicInterventionEligibleUnits11e, previewCpCost } from '@w40k/engine/stratagems';
import { phaseName } from '@w40k/engine/state';
import { DIALOGS, dialogById, dialogForAction } from './dialogs.ts';
import { shootingRequestFromResult, shootingRequests, meleeSavesRequest } from './shooting.ts';
import { codexRequestFromResult, codexRequests } from './codex/index.ts';
import { fightStepTags, assaultDisembarkRequest, rapidIngressPlacementRequest, redeployPlacementRequest, rapidIngressRequest, scatterRequest, attackAssignmentRequest, consolidateRequest, disembarkPlacementRequest, engineAccepts, pileInRequest, weaponOrderRequest } from './forms.ts';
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
  /** 'neutral': a plain button (not the primary answer hosts and e2e drivers take). */
  tone?: 'primary' | 'decline' | 'danger' | 'neutral';
  /** Option group heading (stratagem name, unit) for the stratagem / choose variants. */
  group?: string;
  /** Units the board should highlight while this option is hovered. */
  highlight?: readonly string[];
  /** 'board' variant: the move the board drafts (forms.ts BoardMove); Confirm sends board.action(draft). */
  board?: BoardMove;
  /** Actions sent right after `action` by the same click (MissionDiscardDialog: DISCARD_SECONDARY then END_SCORING). */
  then?: readonly Action[];
  /** Shown but not clickable (a locked Discard with its reason in `detail`, a toggle already on). */
  disabled?: boolean;
  /**
   * A short status tag shown after the label as "[tag]" (FightController's step rows: Pile In [Engaged] / [Charged],
   * Consolidate [Ongoing] / [Engaging] / [Objective (NML 1)] / [No move possible] — _add_step_unit_row).
   */
  tag?: string;
}

/**
 * "Pick on board" (CommandController._begin_board_pick, :2692-2800): the dialog hides, the board's banner asks for a
 * unit / objective marker, and the click answers the dialog. choose: the picked option is sent (Beacon, A Tempting
 * Target); multi: the pick toggles its checkbox, capped at max ("n / max selected" in the banner, Done ends it:
 * Condemn, Marked for Death); assign: a button per row, the pick fills that row (Burden of Trust guards).
 */
export interface BoardPickSpec {
  kind: 'unit' | 'objective';
  /** The banner text (assign: per row). */
  prompt: string | ((row: string) => string);
  /** Shown when the click is not an eligible target. */
  wrongMsg?: string;
  /** The button's tooltip (assign: per row). */
  tooltip?: string | ((row: string) => string);
  /** The ids the board accepts (default: the enabled options' ids; assign: the row's targets). */
  eligible?: readonly string[];
}

/** A board pick in progress, kept across prompt re-mounts (mountPrompt opts.pickState). */
export interface PromptPickState {
  /** The request key the board is picking for. */
  picking: string | null;
  /** Picks made on the board (multi: the ticked ids; assign: row -> id), re-applied over each render. */
  held: { key: string; ticks?: Set<string>; rows?: { [row: string]: string } } | null;
  /** The live mount (the board's callbacks act on it). */
  live?: { el: HTMLElement; request(): DecisionRequest | null };
}

/** What the prompt hands the host for a board pick (BoardUI.beginBoardPick's argument). */
export interface BoardPickRequest {
  kind: 'unit' | 'objective';
  prompt: string;
  eligible: string[];
  multi?: boolean;
  wrongMsg?: string;
  /** The picked id; multi: returns the banner's status text. */
  onPick(id: string): string | void;
  /** The pick ended (Done / a single pick: false; Cancel / Esc: true): the prompt shows again. */
  onEnd?(cancelled: boolean): void;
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
  /** The other seats' text instead of "Waiting for Player N…" (FightController._show_step_panel_waiting's note). */
  waitingText?: string;
  /**
   * A seat-local review no engine decision waits on (SecondaryMissionReviewDialog: its Continue is UI bookkeeping
   * in Godot): raised only on its own player's seat, never as the other seat's "Waiting for …" (a rejoined client
   * would otherwise show it over the decision the game is really waiting on).
   */
  local?: boolean;
  /**
   * A Godot side-panel section shown as a prompt here (the Ork WAAAGH! / PLANT DA WAAAGH! BANNER blocks of
   * CommandController._setup_waaagh_subsection: buttons in the Command panel, not a modal): queued after every modal
   * decision (the GuardDialog / Condemn / relic popups sit over that panel in Godot — tutorial gap #12, T7).
   */
  panel?: boolean;
  /** "Pick on board" (shown when the host passes UiEvents.boardPick). */
  boardPick?: BoardPickSpec;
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

/**
 * StratagemDialog's offer card buttons (StratagemDialog.gd:540-640, _create_offer_card) for one window offer:
 * per target a plain use unless it requires a variant, its variants (paid upgrades name their cost), the codex
 * prompt files' expansions (./codex/). `act(stratagemId, unitId, context)` makes the answer: USE_WINDOW_STRATAGEM
 * for a window, USE_REACTIVE_STRATAGEM for an offer folded into the shooting reactive dialog.
 */
export function offerButtons(state: State, player: number, windowId: string, offer: Dict, act: (sid: string, uid: string, context: Dict | null) => Action): PromptOption[] {
  const options: PromptOption[] = [];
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
        action: act(sid, uid, Object.keys(context).length > 0 ? context : null),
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
  return options;
}

/** The open stratagem / event window as a StratagemDialog request (BasePhase._window_pending). */
export function windowRequest(state: State): DecisionRequest | null {
  const pend = (base(state as never) as Dict)._window_pending as Dict | undefined;
  if (!isDict(pend) || Object.keys(pend).length === 0) return null;
  const player = Number(pend.player ?? 0);
  const windowId = String(pend.window_id ?? '');
  const options: PromptOption[] = [];
  for (const offer of (pend.offers ?? []) as Dict[]) {
    options.push(...offerButtons(state, player, windowId, offer, (sid, uid, context) => ({ type: 'USE_WINDOW_STRATAGEM', player, window_id: windowId, stratagem_id: sid, target_unit_id: uid, ...(context !== null ? { context } : {}) })));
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

/** 11e FIRE OVERWATCH's stratagem id (15.08: a movement_phase_end window offer). */
export const FIRE_OVERWATCH_ID = 'fire_overwatch_11e';

/**
 * Godot's "Skip Overwatch" HUD toggle (Main.tscn AutoDeclineOverwatch, ON by default; Main.gd:16354-16366): a
 * stratagem window loses its FIRE OVERWATCH offers; a window left with none is declined for the player at once
 * (no prompt), the rest show without them. `decline` is that DECLINE_WINDOW_STRATAGEM; `req` the request to show.
 */
export function skipOverwatch(req: DecisionRequest): { req: DecisionRequest | null; decline: Action | null } {
  if (req.dialog !== 'StratagemDialog' || !req.key.startsWith('window:')) return { req, decline: null };
  const kept = req.options.filter((o) => String(o.action.stratagem_id ?? '') !== FIRE_OVERWATCH_ID);
  if (kept.length === req.options.length) return { req, decline: null };
  if (kept.length === 0) return { req: null, decline: req.decline?.action ?? null };
  return { req: { ...req, options: kept }, decline: null };
}

/**
 * The HUD's "▶  Roll them now" (CommandController.start_battle_shock_sequence(…, end_phase_after = true)): close the
 * question, let the player roll the tests, then END_COMMAND once the last one is rolled (hud.ts).
 */
export const BS_ROLL_NOW = '__UI_BS_ROLL_NOW__';
/** BattleShockSequenceDialog's "Roll the rest for me" (CommandController._on_bs_auto_resolve_requested, hud.ts). */
export const BS_ROLL_REST = '__UI_BS_ROLL_REST__';

/**
 * BattleShockSequenceDialog's "Roll the rest for me" (BattleShockSequenceDialog.gd:676, CommandController
 * ._on_bs_auto_resolve_requested): the HUD rolls every remaining test back to back, declining a Command Re-roll pause
 * so the roll stands (hud.ts).
 */
function withRollRest(r: DecisionRequest): DecisionRequest {
  if (r.dialog !== 'BattleShockSequenceDialog' || !r.options.some((o) => o.action.type === 'BATTLE_SHOCK_TEST')) return r;
  return { ...r, options: [...r.options, { id: 'roll_rest', label: 'Roll the rest for me', tone: 'neutral', action: { type: BS_ROLL_REST, player: r.player } }] };
}

/** Group the phase handler's offers by the dialog their action types belong to (confirm / board-less UI dialogs excluded). */
export function phaseRequests(ctx: EngineContext, state: State, available?: AvailableFn): DecisionRequest[] {
  return phaseRequestsRaw(ctx, state, available).map(withRollRest);
}

function phaseRequestsRaw(ctx: EngineContext, state: State, available?: AvailableFn): DecisionRequest[] {
  // Game over: ScoringPhase still offers DISCARD_SECONDARY / END_SCORING (the engine copies it), but Godot's UI
  // asks nothing more — Main._on_phase_changed stops, the phase button returns "Game is complete, cannot advance
  // phase" and ScoringController's discard / hold / end handlers return early (ScoringController.gd:675-786).
  if (state.meta?.game_ended === true) return [];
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
  // FightController opens the dialog once, on the fighter's selection. FightPhase keeps offering the template
  // while the activation runs on (attacks confirmed and ROLL_DICE owed — e.g. after the defender answered the
  // enemy_targets_unit_fight window — the dice stages, the melee saves): re-raising it there re-sent ASSIGN +
  // CONFIRM in a loop (Y6) and, on a phone, covered the Roll dice button.
  const fl = (state.phase_state?.fight ?? {}) as Dict;
  const staged = isDict(fl.staged_fight_state) && Object.keys(fl.staged_fight_state).length > 0;
  const assigning = ((fl.confirmed_attacks ?? []) as unknown[]).length === 0 && !staged;
  if (ui !== undefined && assigning && fl.awaiting_melee_saves !== true) {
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
    // MissionDiscardDialog (Main._show_mission_discard_dialog): Godot's Score / Hold / Discard card list (missions.ts).
    // SecondaryMissionReviewDialog: missions.ts secondaryReviewRequest (from the drawn list, with Continue), not the bare offers.
    if (spec.id === 'SecondaryMissionReviewDialog') continue;
    if (spec.id === 'MissionDiscardDialog') {
      const md = missionDiscardRequest(ctx, state);
      if (md !== null) out.push(md);
      continue;
    }
    // Pile-in / consolidate: each offered unit as a board move (forms.ts; consolidation mode / objectives from the engine).
    if (spec.id === 'ConsolidateDialog' || spec.id === 'PileInDialog') {
      const build = spec.id === 'PileInDialog' ? pileInRequest : consolidateRequest;
      const step = fightStepTags(ctx, state, spec.id === 'PileInDialog' ? 'PILE_IN' : 'CONSOLIDATE', uses.map((a) => String(a.unit_id ?? '')));
      const opts = uses.flatMap((a) => (build(state, String(a.unit_id ?? ''), ctx)?.options ?? []).map((o) => (step.tags[String(a.unit_id ?? '')] ? { ...o, tag: step.tags[String(a.unit_id ?? '')] } : o)));
      if (opts.length > 0) uses = [];
      const d = decline[0];
      if (opts.length > 0) {
        // The moving unit's owner answers (Godot's FightController opens the dialog for the unit's player): in the
        // opponent's Fight phase the offered PILE_IN carries no player and `player` falls back to the active one.
        const mover = Number(opts[0].action.player ?? player);
        out.push({ key: `phase:${spec.id}:${mover}`, dialog: spec.id, variant: spec.variant, player: mover, title: spec.title, ...(step.waiting ? { waitingText: step.waiting(mover) } : {}), options: opts.map((o) => ({ ...o, group: unitLabel(state, String(o.action.unit_id)) })), decline: d === undefined ? undefined : { id: 'decline', label: String(d.description ?? titleCase(String(d.type))), tone: 'decline', action: { ...d, player: mover } as Action } });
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
      // Godot's battle-shock tests are a Command-panel section (CommandController: "▶ RESOLVE BATTLE-SHOCK" + a button per
      // unit), not a dialog opened at the phase start: a side-panel section, queued after the modal mission dialogs and,
      // among the panel sections, in phase order (the WAAAGH! block first, as before the panel ordering) — Z1, tutorial gap #12
      ...(spec.id === 'BattleShockSequenceDialog' ? { panel: true } : {}),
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
      // ChargePhase refuses a mode with no target in process_action, not validate: ask its own target query
      // (_closest_hi_target_11e) rather than dry-run the use, which rolls the 2D6 (a seed drawn from the
      // game's stream; in live play there may be none to give: AI4 G6/G7).
      if (!engineAccepts(ctx, state, { ...a, mode } as unknown as Action)) continue;
      if (closestHiTarget11e(state, uid, player, mode === 'into_the_fray' ? 6.0 : 12.0, mode !== 'into_the_fray') === '') continue;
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

/** Pending secondary interactions (Marked for Death, A Tempting Target, Beacon) answerable now, for which the phase accepts an answer. */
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
  // only the cards answerable now: the drawer's Command phase (the room refuses an answer at any other time)
  for (const p of answerableInteractions(state)) {
    if (p.mission_id === 'a_tempting_target') {
      const options: PromptOption[] = [];
      for (const o of (state.board?.objectives ?? []) as Dict[]) {
        const id = String(o.id ?? '');
        const a: Action = { type: 'RESOLVE_TEMPTING_TARGET', player: p.player, objective_id: id };
        if (valid(a)) options.push({ id, label: id.replace(/_/g, ' '), action: a, tone: 'primary' });
      }
      // PickObjectiveOnBoard (TemptingTargetDialog.gd:74-82, CommandController.gd:2318-2333): the click picks the marker.
      const boardPick: BoardPickSpec = {
        kind: 'objective',
        prompt: "Click an objective marker in No Man's Land to designate as the Tempting Target",
        wrongMsg: "That isn't an eligible No Man's Land objective — click one of the NML markers, or Cancel.",
        tooltip: "Click, then click an objective marker in No Man's Land on the battlefield",
      };
      if (options.length) out.push({ key: `secondary:${p.mission_id}:${p.player}`, dialog: 'TemptingTargetDialog', variant: 'choose', player: p.responder, title: 'A Tempting Target', body: `Player ${p.responder}: choose an objective in No Man's Land for Player ${p.player}'s mission`, options, boardPick });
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
        // PickAlphaOnBoard (MarkedForDeathDialog.gd:201-210, CommandController.gd:2233-2245): toggle until Done.
        boardPick: {
          kind: 'unit',
          prompt: 'Click enemy units to toggle as Alpha targets, then Done',
          wrongMsg: "That isn't an eligible enemy unit — click an enemy unit, or Done.",
          tooltip: 'Click, then click enemy units on the battlefield to toggle them as Alpha targets',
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

/** CoherencyRemovalDialog: networked, one per owner of a pending unit (each seat decides for its own units), P1 first; not networked (hot-seat / vs AI), one for the active player with every row. */
export function coherencyRemovalRequests(state: State, opts: { networked?: boolean } = {}): DecisionRequest[] {
  const sc = (state.phase_state?.scoring ?? {}) as Dict;
  const pending = (sc._awaiting_coherency_removal === true && Array.isArray(sc._coherency_removal_pending) ? sc._coherency_removal_pending : []) as Dict[];
  // Hot-seat / vs AI (not networked): Godot's ONE CoherencyRemovalDialog on the shared screen, every pending unit with its
  // "(Player N)" row, answered by the active player (the only owner when one player has units pending) (ScoringController.gd:797-811 filters by the local player only when
  // networked). Networked (default): one request per owner, each seat its own units.
  if (opts.networked === false) {
    // (the only owner's when one player has units pending — vs AI: the human's at the end of the AI's turn — else the active player's)
    const r = pending.length > 0 ? coherencyRemovalRequest(state) : null;
    return r === null ? [] : [r];
  }
  const owners = [...new Set(pending.map((e) => Number(e.player ?? 0)))].sort((x, y) => x - y);
  return owners.map((p) => coherencyRemovalRequest(state, p, [p])).filter((r): r is DecisionRequest => r !== null);
}

/** Every decision the state waits on, the open window first. */
export function pendingRequests(ctx: EngineContext, state: State, available?: AvailableFn): DecisionRequest[] {
  const w = windowRequest(state);
  // The Command-phase mission prompts (Condemn, relic markers, guards) last: Godot opens them once the
  // drawn-missions review is closed (CommandController._on_review_closed_recheck_condemn, :1814).
  const mr = movementRerollRequest(state);
  const ad = assaultDisembarkRequest(ctx, state);
  const ri = rapidIngressRequest(ctx, state) ?? rapidIngressPlacementRequest(ctx, state) ?? redeployPlacementRequest(ctx, state);
  // ScatterDialog (Grot Tanks' Scatter!: the reacting player's pick after an enemy move)
  const sc = scatterRequest(ctx, state);
  // The drawn-missions review first in the Command phase (CommandController opens it at set-up; Condemn / Beacon wait for it).
  const rv = secondaryReviewRequest(ctx, state);
  const all = [...(w ? [w] : []), ...coherencyRemovalRequests(state, { networked: ctx.seats?.networked === true || ctx.seats?.apart === true }), ...(rv ? [rv] : []), ...(mr ? [mr] : []), ...(ad ? [ad] : []), ...(ri ? [ri] : []), ...(sc ? [sc] : []), ...interactionRequests(ctx, state), ...codexRequests(ctx, state), ...shootingRequests(ctx, state), ...[meleeSavesRequest(ctx, state)].filter((r): r is DecisionRequest => r !== null), ...phaseRequests(ctx, state, available), ...missionRequests(ctx, state)];
  // Godot side-panel sections (DecisionRequest.panel) last: the modal dialogs open over them.
  return all.some((r) => r.panel === true) ? [...all.filter((r) => r.panel !== true), ...all.filter((r) => r.panel === true)] : all;
}

/**
 * CommandRerollDialog for `uid`'s roll. With `freeName` it is the FREE-ABILITY MODE (CommandRerollDialog.gd:13-55,
 * :78-178): a free unit-ability re-roll (Waaagh! advance, SM Swift Onslaught) that costs no CP; else the paid
 * Command Re-roll. Both answer USE / DECLINE_COMMAND_REROLL {actor_unit_id}.
 */
function rerollRequest(state: State, player: number, uid: string, freeName: string, dice: DiceBlockView[] | undefined): DecisionRequest {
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

/**
 * The advance re-roll pause from the STATE alone (a reload, a spectator joining): MovementPhase keeps it in
 * phase_state.movement (_awaiting_reroll_decision, _reroll_pending_unit_id, _reroll_pending_data {advance_roll,
 * free_ability}) and does not list it in its available actions, so only the BEGIN_ADVANCE result raised it.
 * The same request requestFromResult builds from that result.
 */
export function movementRerollRequest(state: State): DecisionRequest | null {
  const mv = (state.phase_state?.movement ?? {}) as Dict;
  if (mv._awaiting_reroll_decision !== true) return null;
  const uid = String(mv._reroll_pending_unit_id ?? '');
  if (uid === '') return null;
  const pend = (isDict(mv._reroll_pending_data) ? mv._reroll_pending_data : {}) as Dict;
  const player = Number((state.units?.[uid] as Dict | undefined)?.owner ?? state.meta?.active_player ?? 0);
  const dice = pend.advance_roll !== undefined ? [diceBlockView(state, { context: 'advance', n: 1, rolls: [Number(pend.advance_roll)] })] : undefined;
  return rerollRequest(state, player, uid, String(pend.free_ability ?? ''), dice);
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
/**
 * TankShockResultDialog (ChargeController._on_tank_shock_result :5115-5150, TankShockResultDialog.gd): after USE_TANK_SHOCK,
 * the D6s rolled (5+ = mortal wound), the mortal wounds, the casualties and the vehicle's Toughness, from the phase's
 * tank_shock_result signal; OK closes it (no engine action). Godot skips it when the charging player is an AI.
 */
export function tankShockResultRequest(state: State, data: Dict, player: number): DecisionRequest {
  const vehicle = String(data.vehicle_unit_id ?? '');
  const target = String(data.target_unit_id ?? '');
  const r = (isDict(data.result) ? data.result : data) as Dict;
  const rolls = (Array.isArray(r.dice_rolls) ? r.dice_rolls : []).map(Number);
  const mw = Number(r.mortal_wounds ?? 0);
  const cas = Number(r.casualties ?? 0);
  const lines = [
    `${unitLabel(state, vehicle)} rammed into ${unitLabel(state, target)}!`,
    `Roll ${Number(r.dice_count ?? rolls.length)}D6 (Toughness ${Number(r.toughness ?? 0)}, 5+ = mortal wound):`,
    mw > 0 ? `${mw} mortal wound${mw !== 1 ? 's' : ''} dealt!` : 'No mortal wounds dealt.',
  ];
  if (cas > 0) lines.push(`${cas} model${cas !== 1 ? 's' : ''} destroyed`);
  return {
    key: `tank-shock-result:${vehicle}:${target}`,
    dialog: 'TankShockResultDialog',
    variant: 'dice',
    player,
    title: 'TANK SHOCK Result',
    body: lines.join('\n'),
    options: [{ id: 'ok', label: 'OK', tone: 'primary', action: { type: '__UI_CANCEL__' } }],
    dice: [{ ...diceBlockView(state, { context: 'Tank Shock', unit_id: target, rolls, threshold: 5 }), summary: `5+ · ${mw} mortal wound${mw !== 1 ? 's' : ''}` }],
  };
}

export function requestFromResult(state: State, action: Action, result: Dict | undefined, ctx?: EngineContext, /** the dispatch's events (phase signals: tank_shock_result) */ events?: readonly Dict[]): DecisionRequest | null {
  if (!isDict(result)) return null;
  if (action.type === 'USE_TANK_SHOCK' && result.success !== false && events !== undefined) {
    const sig = events.find((e) => e.type === 'phase_signal' && e.name === 'tank_shock_result');
    const player = Number(action.player ?? state.meta?.active_player ?? 0);
    if (sig !== undefined && isDict(sig.data) && ctx?.seats?.isAi?.(player) !== true) {
      console.info(`[ui-kit prompt] TankShockResultDialog for P${player}: ${JSON.stringify((sig.data.result as Dict | undefined)?.dice_rolls ?? [])}`);
      return tankShockResultRequest(state, sig.data, player);
    }
  }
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
  // REPLACE_SECONDARY_MISSION accepted: the review stays open on the new cards (update_after_replacement), unless the
  // new card asks something first (Beacon, below / the state's requests).
  if (ctx !== undefined && action.type === 'REPLACE_SECONDARY_MISSION' && result.success === true) {
    const next = pendingRequests(ctx, state)[0];
    if (next === undefined || next.dialog === 'SecondaryMissionReviewDialog') return secondaryReviewAfterReplace(state, Number(action.player ?? state.meta?.active_player ?? 0));
  }
  // DISEMBARK_UNIT accepted (MovementPhase emits disembark_dialog_requested): the placement half of DisembarkDialog.
  if (ctx !== undefined && action.type === 'DISEMBARK_UNIT' && result.success !== false) {
    const place = disembarkPlacementRequest(ctx, state, String(action.actor_unit_id ?? ''), { combat: (action.payload as Dict | undefined)?.can_setup_tactical === false });
    if (place !== null) return place;
  }
  if (result.weapon_order_required === true) return weaponOrderRequest(state, action, result);
  const player = Number(action.player ?? state.meta?.active_player ?? 0);
  const dice = Array.isArray(result.dice) ? (result.dice as Dict[]).map((d) => diceBlockView(state, d)) : undefined;
  const unitOf = (): string => String(action.actor_unit_id ?? action.unit_id ?? (Array.isArray(result.dice) ? (result.dice[0] as Dict)?.unit_id : '') ?? '');
  if (result.awaiting_reroll === true) {
    const uid = unitOf();
    const pend = (state.phase_state?.movement?._reroll_pending_data ?? {}) as Dict;
    const freeName = String(result.free_ability_name ?? (String(pend.unit_id ?? '') === uid ? (pend.free_ability ?? '') : ''));
    return rerollRequest(state, player, uid, freeName, dice);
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
    // 15.03 "Select one CHARACTER model in your unit": with two of them, the player picks
    const characters = (Array.isArray(result.epic_challenge_characters) ? result.epic_challenge_characters : []) as Dict[];
    return {
      key: `result:epic:${uid}`,
      dialog: 'EpicChallengeDialog',
      variant: 'choose',
      player: p,
      title: 'Epic Challenge',
      body: `${unitLabel(state, uid)}: use EPIC CHALLENGE (1 CP) — ${characters.length > 1 ? 'one CHARACTER\'s' : 'its'} melee attacks gain [PRECISION]?`,
      options: characters.length > 1
        ? characters.map((c) => ({ id: `use:${String(c.unit_id)}`, label: `Epic Challenge: ${String(c.name)}`, tone: 'primary' as const, highlight: [String(c.unit_id)], action: { type: 'USE_EPIC_CHALLENGE', unit_id: uid, character_id: String(c.unit_id), player: p } }))
        : [{ id: 'use', label: 'Use Epic Challenge', tone: 'primary', highlight: [uid], action: { type: 'USE_EPIC_CHALLENGE', unit_id: uid, player: p } }],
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
  if (kind === 'command_reroll' || kind === 'ability_reroll') {
    // CommandRerollDialog.setup(..., roll_context): the roll's context line (context_text, e.g. "Advance roll: 3 (M 6" +
    // 3" = 9" total)") under the dice. From the event (a live decision_required, or the room's open decision after a
    // reload); a Command Re-roll the phase's offers do not cover is built from ev.data.
    const data = isDict(ev.data) ? ev.data : {};
    const rc = isDict(data.roll_context) ? data.roll_context : {};
    const text = String(rc.context_text ?? '');
    const uid = String(data.unit_id ?? rc.unit_id ?? '');
    let req = reqs.find((r) => r.dialog === id) ?? null;
    if (req === null && kind === 'command_reroll' && uid !== '') {
      const player = Number(ev.player ?? data.player ?? state.meta?.active_player ?? 0);
      const rolls = Array.isArray(rc.original_rolls) ? (rc.original_rolls as unknown[]).map(Number) : [];
      const dice = rolls.length > 0 ? [diceBlockView(state, { context: String(rc.roll_type ?? 'roll'), unit_id: uid, rolls })] : undefined;
      req = rerollRequest(state, player, uid, String(rc.free_ability_name ?? ''), dice);
    }
    if (req !== null && text !== '' && !(req.body ?? '').includes(text)) req = { ...req, body: req.body ? `${req.body}\n${text}` : text };
    if (req !== null) return req;
  }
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
          if (o.board) return `<button type="button" class="uk-btn uk-primary" data-uk-board="${req.options.indexOf(o)}"${o.highlight?.length ? ` data-uk-highlight="${esc(o.id)}"` : ''}${o.tag ? ` data-uk-tag="${esc(o.tag)}"` : ''}>${esc(o.label)}${o.tag ? ` <span class="uk-step-tag">[${esc(o.tag)}]</span>` : ''}</button>`;
          return actionButton(acts.push(o.action, o.then), o.label, { cls: o.tone === 'decline' ? 'uk-ghost' : o.tone === 'neutral' ? '' : 'uk-primary', title: o.detail, highlight: o.highlight?.length ? o.id : undefined, disabled: o.disabled });
        })
        .join('');
      return g ? `<fieldset class="uk-opt-group"><legend>${esc(g)}</legend>${btns}</fieldset>` : `<div class="uk-opt-row">${btns}</div>`;
    })
    .join('');
}

/**
 * ReactiveDecisionUI.add_examine_toggle's decision label for the windows that carry the "Examine Board"
 * toggle (StratagemDialog.gd:295 / :383, HeroicInterventionDialog.gd:198, FireOverwatchDialog.gd:142,
 * CounterOffensiveDialog.gd:145, RapidIngressDialog.gd:182), else null.
 */
export function examineLabel(req: DecisionRequest): string | null {
  switch (req.dialog) {
    case 'StratagemDialog': return req.key.startsWith('reactive:') ? 'Reactive Stratagem' : 'Stratagem';
    case 'HeroicInterventionDialog': return 'Heroic Intervention';
    case 'FireOverwatchDialog': return 'Fire Overwatch';
    case 'CounterOffensiveDialog': return 'Counter-Offensive';
    case 'RapidIngressDialog': return req.variant === 'board' ? null : 'Rapid Ingress'; // the set-up is on the board already
    default: return null;
  }
}

export function promptHtml(req: DecisionRequest | null, viewer: number, opts: { /** the host can pick on the board (UiEvents.boardPick) */ boardPick?: boolean } = {}): { html: string; actions: Action[]; highlight: { [k: string]: readonly string[] }; then: { [i: number]: readonly Action[] } } {
  const acts = new ActionList();
  const hl: { [k: string]: readonly string[] } = {};
  if (req === null) return { html: '', actions: [], highlight: hl, then: {} };
  const theirs = req.player !== viewer;
  const dice = req.dice?.length
    ? `<div class="uk-prompt-dice">${req.dice.map((b) => `<div class="uk-dice-block"><b>${esc(b.label)}</b> <span class="uk-muted">${esc(b.unit)}</span><div class="uk-dice">${b.rolls.map((r) => `<span class="uk-die${r.hit === true ? ' uk-hit' : r.hit === false ? ' uk-miss' : ''}">${r.value}</span>`).join('')}</div><div class="uk-tiny uk-muted">${esc(b.summary)}</div></div>`).join('')}</div>`
    : '';
  // "Pick on board" (see BoardPickSpec): one button, or one per assign row.
  const bp = !theirs && opts.boardPick === true && req.boardPick !== undefined ? req.boardPick : null;
  const pickBtn = (row: string): string => {
    if (bp === null) return '';
    const tip = typeof bp.tooltip === 'function' ? bp.tooltip(row) : bp.tooltip;
    return `<button type="button" class="uk-btn uk-board-pick" data-uk-board-pick="${esc(row)}"${tip ? ` title="${esc(tip)}"` : ''}>Pick on board</button>`;
  };
  let body = '';
  if (theirs) body = `<div class="uk-waiting">${esc(req.waitingText ?? `Waiting for Player ${req.player}…`)}</div>`;
  else if (req.variant === 'multi' && req.pick) {
    const on = new Set(req.pick.selected ?? []);
    // grouped: a heading per option group (FixedMissionSelectionDialog's categories) and each option's detail line.
    let grp: string | undefined;
    const boxes = req.options
      .map((o) => {
        const head = req.grouped === true && o.group !== undefined && o.group !== grp ? `<div class="uk-pick-group">${esc(o.group)}</div>` : '';
        if (req.grouped === true) grp = o.group ?? grp;
        const detail = req.grouped === true && o.detail ? `<div class="uk-tiny uk-muted">${esc(o.detail)}</div>` : '';
        return `${head}<label class="uk-check"><input type="checkbox" value="${esc(o.id)}" data-uk-pick${on.has(o.id) ? ' checked' : ''}> ${esc(o.label)}</label>${detail}`;
      })
      .join('');
    body = `<div class="uk-picks" data-uk-min="${req.pick.min}" data-uk-max="${req.pick.max}">${boxes}</div>${pickBtn('')}<div class="uk-tiny uk-warn" data-uk-problem></div><button type="button" class="uk-btn uk-primary" data-uk-submit="pick">${esc(req.pick.submitLabel ?? `Confirm (${req.pick.min}–${req.pick.max})`)}</button>`;
  } else if (req.variant === 'assign' && req.assign) {
    const a = req.assign;
    const sel = (row: string): string => `<select class="uk-sel" data-uk-assign="${esc(row)}">${(a.rowTargets?.[row] ?? a.targets).map((t) => `<option value="${esc(t.id)}"${a.selected?.[row] === t.id ? ' selected' : ''}>${esc(t.label)}</option>`).join('')}</select>`;
    let section: string | undefined;
    const tr = a.rows
      .map((r) => {
        const head = r.section !== undefined && r.section !== section ? `<tr class="uk-assign-section"><th colspan="2">${esc(r.section)}</th></tr>` : '';
        section = r.section ?? section;
        return `${head}<tr><th scope="row">${esc(r.label)}</th><td>${sel(r.id)}</td>${bp !== null ? `<td>${pickBtn(r.id)}</td>` : ''}</tr>`;
      })
      .join('');
    // Buttons that act at once (e.g. the formations form's codex rows) come above the form.
    body = `${req.options.length > 0 ? optionButtons(req, acts, hl) : ''}<table class="uk-table">${tr}</table><div class="uk-tiny uk-warn" data-uk-problem></div><button type="button" class="uk-btn uk-primary" data-uk-submit="assign">${esc(a.submitLabel ?? 'Confirm')}</button>`;
  } else body = optionButtons(req, acts, hl) + pickBtn('');
  if (!theirs && req.options.some((o) => o.board)) {
    body += `<div class="uk-board-move"><div class="uk-board-notes uk-tiny uk-muted" data-uk-board-notes></div><div class="uk-board-status uk-tiny" data-uk-board-status>Pick a move, then drag the models on the board.</div><button type="button" class="uk-btn" data-uk-submit="board-auto" style="display:none"></button><button type="button" class="uk-btn" data-uk-submit="board-reset" style="display:none">Reset Positions</button><button type="button" class="uk-btn" data-uk-submit="board-stay" style="display:none"></button><button type="button" class="uk-btn uk-primary" data-uk-submit="board" disabled>Confirm move</button></div>`;
  }
  const decline = !theirs && req.decline ? `<div class="uk-prompt-foot">${actionButton(acts.push(req.decline.action, req.decline.then), req.decline.label, { cls: 'uk-ghost' })}</div>` : '';
  // ReactiveDecisionUI: the "Examine Board" toggle above the answer buttons, the standing no-timer hint, and the
  // bar shown instead of the window while the player looks (mountPrompt toggles it; board clicks stay the host's to block).
  const ex = theirs ? null : examineLabel(req);
  const examine = ex === null
    ? ''
    : `<div class="uk-examine"><label class="uk-check uk-examine-toggle" title="Hide this window and look at the battlefield — pan and zoom freely. Nothing is decided while you look; toggle it back off (or press Escape) to return to this decision."><input type="checkbox" data-uk-examine> 🔍  Examine Board</label><div class="uk-tiny uk-muted">Look around the board before you choose — this window comes straight back.</div><div class="uk-tiny uk-window-hint">This window waits for you — nothing is declined automatically.</div></div>`;
  const bar = ex === null ? '' : `<div class="uk-examine-bar" role="status"><span>Examining the board — your ${esc(ex)} decision is on hold</span> <button type="button" class="uk-btn uk-primary" data-uk-examine-back>◀  Back to the ${esc(ex)} decision</button></div>`;
  const html = `${bar}<div class="uk-prompt uk-v-${req.variant}${theirs ? ' uk-theirs' : ''}" role="dialog" aria-label="${esc(req.title)}" data-uk-dialog="${esc(req.dialog)}" data-uk-variant="${req.variant}">
<header class="uk-prompt-head"><h3>${esc(req.title)}</h3><span class="uk-chip uk-info">Player ${req.player}</span></header>${req.body && !theirs ? `<p class="uk-prompt-body">${esc(req.body)}</p>` : ''}${theirs ? '' : dice}${body}${examine}${decline}</div>`;
  return { html, actions: acts.list, highlight: hl, then: acts.then };
}

/**
 * Mount the prompt for `req` (or, with no req, the first pending request of
 * the state). The multi / assign variants build their answer with the
 * request's submit() and hand it to onAction.
 */
/** The request may be raised on `viewer`'s screen: a local review (DecisionRequest.local) only on its own seat. */
export function shownTo(req: DecisionRequest, viewer: number): boolean {
  return req.local !== true || req.player === viewer;
}

export function mountPrompt(host: HTMLElement, model: UiModel, events: UiEvents = {}, req?: DecisionRequest | null, opts: { /** carry Examine Board over a re-mount: on again (no event) if the request is still this one */ examineKey?: string | null; /** "Pick on board" state held by a host that re-mounts the prompt (the HUD) */ pickState?: PromptPickState } = {}): Panel & { request(): DecisionRequest | null; setDraft(draft: BoardDraft | null): { valid: boolean; errors: string[] } | null; boardMove(): BoardMove | null; /** Examine Board is on */ examining(): boolean; /** the request it is on for */ examineKey(): string | null } {
  let current: DecisionRequest | null = null;
  let active: BoardMove | null = null;
  let draft: BoardDraft | null = null;
  const pick = (m: UiModel): DecisionRequest | null => (req !== undefined ? req : (pendingRequests(m.ctx, m.state, m.available).find((r) => shownTo(r, m.viewer)) ?? null));
  const p = mountPanel(
    host,
    'uk-prompt-panel',
    (m) => (current = pick(m)),
    (r) => promptHtml(r, model.viewer, { boardPick: events.boardPick !== undefined }),
    model,
    events,
  );
  // Pile in / consolidate without moving a model: the engine accepts empty movements (Y6, Z4-14); Confirm
  // stays usable before any drag when it does.
  const still = (): boolean => active !== null && (active.kind === 'pile_in' || active.kind === 'consolidate') && active.validate({}).valid;
  const status = (v0: { valid: boolean; errors: string[] } | null): void => {
    const stay = v0 === null && still();
    const v = stay ? { valid: true, errors: [] } : v0;
    const st = p.el.querySelector('[data-uk-board-status]');
    const ok = p.el.querySelector('[data-uk-submit="board"]');
    const notes = p.el.querySelector('[data-uk-board-notes]');
    if (notes) notes.textContent = active ? active.notes.join(' · ') : '';
    if (st) {
      st.textContent = stay ? 'Drag the models on the board, or Confirm to stay where they are.' : v === null ? (active ? 'Drag the models on the board.' : 'Pick a move, then drag the models on the board.') : v.valid ? 'Move is legal.' : v.errors.join(' · ');
      st.setAttribute('data-uk-valid', v === null ? '' : String(v.valid));
    }
    if (ok) {
      if (v?.valid) ok.removeAttribute('disabled');
      else ok.setAttribute('disabled', '');
    }
    // PileInDialog "Skip (No Movement)" / ConsolidateDialog "Confirm (No Models Move)" (PileInDialog.gd:94,
    // ConsolidateDialog.gd:115): the picked unit's move with no model moving, whatever is drafted
    // (FightController._on_pile_in_skipped / _on_consolidate_skipped send movements {}; never SKIP_PILE_IN)
    // Auto Pile In / Auto Consolidate (PileInDialog.gd:72-81, ConsolidateDialog.gd:94-99) with the host's solver;
    // Reset Positions (PileInDialog.gd:83-89) once a draft is up.
    const fight = active !== null && (active.kind === 'pile_in' || active.kind === 'consolidate');
    const au = p.el.querySelector('[data-uk-submit="board-auto"]') as HTMLElement | null;
    if (au) {
      au.style.display = fight && events.autoMove !== undefined ? '' : 'none';
      au.textContent = active?.kind === 'consolidate' ? 'Auto Consolidate' : 'Auto Pile In';
      au.title = active?.kind === 'consolidate' ? 'Move every model toward the closest enemy (or objective) automatically (up to 3"). Review the preview, then Confirm.' : 'Move every model toward the closest enemy automatically (up to 3"). Review the preview, then Confirm.';
    }
    const rs = p.el.querySelector('[data-uk-submit="board-reset"]') as HTMLElement | null;
    if (rs) rs.style.display = fight && draft !== null && Object.keys(draft).length > 0 ? '' : 'none';
    const sk = p.el.querySelector('[data-uk-submit="board-stay"]') as HTMLElement | null;
    if (sk) {
      const on = still();
      sk.style.display = on ? '' : 'none';
      sk.textContent = active?.kind === 'consolidate' ? 'Confirm (No Models Move)' : 'Skip (No Movement)';
    }
  };
  const activate = (m: BoardMove | null): void => {
    const prev = active;
    const prevDraft = draft;
    active = m;
    draft = null;
    for (const b of p.el.querySelectorAll('[data-uk-board]')) b.classList.toggle('uk-active', current?.options[Number(b.getAttribute('data-uk-board'))]?.board === m && m !== null);
    events.onBoardMove?.(m);
    // ConsolidateDialog's mode picker (FightController.set_consolidate_mode_11e): switching mode for the same unit keeps
    // the drafted models still legal under the new mode; only the illegal ones go back.
    if (m !== null && prev !== null && m !== prev && m.keepLegal && prev.unitId === m.unitId && prev.kind === m.kind && prevDraft !== null && Object.keys(prevDraft).length > 0) {
      const { kept } = m.keepLegal(prevDraft);
      if (Object.keys(kept).length > 0) {
        draft = { ...kept };
        events.onMoveDraft?.({ ...kept });
        status(m.validate(draft));
        return;
      }
    }
    status(null);
  };
  // Examine Board (ReactiveDecisionUI.set_examining): kept while the same request is up; a new request ends it.
  let examining: string | null = null;
  const setExamining = (on: boolean): void => {
    const key = on && current !== null ? current.key : null;
    if (key === examining) return;
    examining = key;
    p.el.classList.toggle('uk-examining', key !== null);
    const box = p.el.querySelector('input[data-uk-examine]') as HTMLInputElement | null;
    if (box) box.checked = key !== null;
    events.onExamine?.(key !== null, current !== null ? examineLabel(current) : null);
  };
  p.el.addEventListener('change', (e) => {
    const box = (e.target as HTMLElement | null)?.closest?.('input[data-uk-examine]') as HTMLInputElement | null;
    if (box !== null) setExamining(box.checked);
  });
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && examining !== null) setExamining(false);
  };
  p.el.ownerDocument.addEventListener('keydown', onKey as EventListener);
  // "Pick on board" (CommandController._begin_board_pick): the prompt hides while the board picks ("reshow") and
  // shows again when the pick ends. The state outlives a re-mount (the HUD re-mounts the prompt on every update):
  // the board's callbacks act on the live mount, and the picks made are re-applied over each render.
  const ps: PromptPickState = opts.pickState ?? { picking: null, held: null };
  const liveEl = (): HTMLElement => ps.live?.el ?? p.el;
  const liveReq = (): DecisionRequest | null => (ps.live ? ps.live.request() : current);
  const setPicking = (key: string | null): void => {
    ps.picking = key;
    liveEl().classList.toggle('uk-board-picking', key !== null);
  };
  const applyHeld = (): void => {
    const el = liveEl();
    const req = liveReq();
    if (ps.held === null || req === null || ps.held.key !== req.key) return;
    if (ps.held.ticks) for (const x of el.querySelectorAll('input[data-uk-pick]')) (x as HTMLInputElement).checked = ps.held.ticks.has((x as HTMLInputElement).value);
    for (const [row, id] of Object.entries(ps.held.rows ?? {})) {
      for (const sel of el.querySelectorAll('select[data-uk-assign]')) if (sel.getAttribute('data-uk-assign') === row) (sel as HTMLSelectElement).value = id;
    }
  };
  const startPick = (row: string): void => {
    const req = current;
    const spec = req?.boardPick;
    if (req == null || spec === undefined || events.boardPick === undefined || req.player !== model.viewer) return;
    const key = req.key;
    const multi = req.variant === 'multi' && req.pick !== undefined;
    const assign = req.variant === 'assign' && req.assign !== undefined;
    const eligible = spec.eligible !== undefined
      ? [...spec.eligible]
      : assign
        ? (req.assign!.rowTargets?.[row] ?? req.assign!.targets).map((t) => t.id).filter((id) => id !== '')
        : req.options.filter((o) => o.disabled !== true).map((o) => o.id);
    const prompt = typeof spec.prompt === 'function' ? spec.prompt(row) : spec.prompt;
    console.info(`[ui-kit prompt] Pick on board armed: ${req.dialog} kind=${spec.kind} multi=${multi}${assign ? ` row=${row}` : ''} eligible=${eligible.length}`);
    setPicking(key);
    events.boardPick({
      kind: spec.kind,
      prompt,
      eligible,
      multi,
      ...(spec.wrongMsg !== undefined ? { wrongMsg: spec.wrongMsg } : {}),
      onPick: (id: string): string | void => {
        const cur = liveReq();
        if (cur === null || cur.key !== key || !eligible.includes(id)) return;
        const prev = ps.held?.key === key ? ps.held : null;
        if (multi) {
          // MarkedForDeathDialog._on_alpha_unit_toggled / Condemn's toggled cap: a pick past max is ignored.
          const boxes = [...liveEl().querySelectorAll('input[data-uk-pick]')] as HTMLInputElement[];
          const box = boxes.find((x) => x.value === id);
          const max = cur.pick!.max;
          if (box !== undefined && (box.checked || boxes.filter((x) => x.checked).length < max)) box.checked = !box.checked;
          const ticks = new Set(boxes.filter((x) => x.checked).map((x) => x.value));
          ps.held = { key, ticks, ...(prev?.rows ? { rows: prev.rows } : {}) };
          console.info(`[ui-kit prompt] Pick on board: ${id} -> ${ticks.size} / ${max} selected`);
          return `${ticks.size} / ${max} selected`;
        }
        if (assign) {
          // CommandController._assign_guard_from_board: the row's picker takes the unit.
          ps.held = { key, ...(prev?.ticks ? { ticks: prev.ticks } : {}), rows: { ...(prev?.rows ?? {}), [row]: id } };
          applyHeld();
          console.info(`[ui-kit prompt] Pick on board: row ${row} -> ${id}`);
          return;
        }
        const o = cur.options.find((x) => x.id === id && x.disabled !== true);
        if (o === undefined) return;
        console.info(`[ui-kit prompt] Pick on board: ${id} -> ${String(o.action.type)}`);
        events.onAction?.(o.action);
        for (const f of o.then ?? []) events.onAction?.(f);
      },
      onEnd: (cancelled: boolean): void => {
        console.info(`[ui-kit prompt] Pick on board ended (${cancelled ? 'cancelled' : 'done'})`);
        if (ps.picking === key) setPicking(null);
      },
    });
  };
  /** After a render: this mount is the live one; a pick for another request is disarmed. */
  const afterRender = (): void => {
    ps.live = { el: p.el, request: () => current };
    applyHeld();
    if (ps.picking !== null && current?.key !== ps.picking) {
      console.info(`[ui-kit prompt] Pick on board disarmed: ${ps.picking} is no longer the prompt`);
      setPicking(null);
      events.endBoardPick?.();
    } else p.el.classList.toggle('uk-board-picking', ps.picking !== null);
  };
  p.el.addEventListener('click', (e) => {
    if ((e.target as HTMLElement | null)?.closest?.('[data-uk-examine-back]')) {
      setExamining(false);
      return;
    }
    const pb = (e.target as HTMLElement | null)?.closest?.('[data-uk-board-pick]') as HTMLElement | null;
    if (pb !== null) {
      startPick(pb.getAttribute('data-uk-board-pick') ?? '');
      return;
    }
    const bb = (e.target as HTMLElement | null)?.closest?.('[data-uk-board]') as HTMLElement | null;
    if (bb !== null && current !== null) {
      activate(current.options[Number(bb.getAttribute('data-uk-board'))]?.board ?? null);
      return;
    }
    const t = (e.target as HTMLElement | null)?.closest?.('[data-uk-submit]') as HTMLElement | null;
    if (t === null || current === null) return;
    if (t.getAttribute('data-uk-submit') === 'board-auto') {
      if (active === null || events.autoMove === undefined) return;
      const m = active;
      let d: BoardDraft | null = null;
      try {
        d = events.autoMove(m);
      } catch (err) {
        console.warn('[ui-kit prompt] Auto move solver failed:', err);
      }
      console.info(`[ui-kit prompt] Auto ${m.kind} for ${m.unitId}: ${d === null ? 'none' : Object.keys(d).length} model(s) moved`);
      if (d === null || Object.keys(d).length === 0) {
        // PileInDialog._on_auto_pile_in_pressed: an empty result leaves the draft as it was
        const st = p.el.querySelector('[data-uk-board-status]');
        if (st) {
          st.textContent = `Auto ${m.kind === 'consolidate' ? 'consolidate' : 'pile-in'}: no legal move (models already in base contact or no enemy in reach)`;
          st.setAttribute('data-uk-valid', '');
        }
        return;
      }
      draft = { ...d };
      events.onMoveDraft?.({ ...d });
      status(m.validate(draft));
      return;
    }
    if (t.getAttribute('data-uk-submit') === 'board-reset') {
      if (active === null) return;
      draft = null;
      events.onMoveDraft?.({});
      status(null);
      return;
    }
    if (t.getAttribute('data-uk-submit') === 'board-stay') {
      if (active !== null && still()) events.onAction?.(active.action({}));
      return;
    }
    if (t.getAttribute('data-uk-submit') === 'board') {
      if (active === null) return;
      const d = draft ?? (still() ? {} : null);
      if (d === null || !active.validate(d).valid) return;
      for (const a of active.sequence?.(d) ?? [active.action(d)]) events.onAction?.(a);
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
  if (opts.examineKey != null && (current as DecisionRequest | null)?.key === opts.examineKey) {
    examining = opts.examineKey;
    p.el.classList.add('uk-examining');
    const box = p.el.querySelector('input[data-uk-examine]') as HTMLInputElement | null;
    if (box) box.checked = true;
  }
  afterRender();
  // One board move: it is active from the start (the board can begin dragging at once).
  const boards = (current as DecisionRequest | null)?.options.filter((o) => o.board) ?? [];
  if (boards.length === 1 && current !== null && (current as DecisionRequest).player === model.viewer) activate(boards[0].board!);
  return {
    el: p.el,
    update(m) {
      p.update(m);
      p.el.hidden = current === null;
      // The request the pick was for went away (answered, or another decision came first): disarm the board.
      afterRender();
      status(draft && active ? active.validate(draft) : null);
      // The re-render reset the toggle: keep looking at the same request, stop for a new one.
      if (examining !== null && current?.key === examining) {
        const box = p.el.querySelector('input[data-uk-examine]') as HTMLInputElement | null;
        if (box) box.checked = true;
      } else if (examining !== null) setExamining(false);
    },
    destroy() {
      if (active !== null) events.onBoardMove?.(null);
      // A prompt of its own (no caller-held state) ends its pick; a re-mounted one hands it to the next mount.
      if (opts.pickState === undefined && ps.picking !== null) events.endBoardPick?.();
      if (ps.live?.el === p.el) ps.live = undefined;
      if (examining !== null) events.onExamine?.(false, null);
      p.el.ownerDocument.removeEventListener('keydown', onKey as EventListener);
      p.destroy();
    },
    examining: () => examining !== null,
    examineKey: () => examining,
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

// Interaction layer over the SVG board (plan Phase 5.2 / 5.3), DOM only,
// framework-free. Everything a player can do comes from the engine:
//   * the panel lists the engine's available actions (selected unit's +
//     the phase's own) as buttons, plus what a result asks for next
//     (re-roll prompt, the shooting sequence) — APPLY_SAVES / APPLY_MELEE_SAVES
//     become an engine ALLOCATE_SAVES ("Roll saves");
//   * click a unit -> select (an attached character selects its bodyguard);
//     units that can act are marked; eligible targets are highlighted:
//       SHOOTING  active shooter -> get_eligible_targets; click one = quick-assign
//       CHARGE    a unit that can declare -> eligible charge targets; click to
//                 toggle, then "Declare charge"
//       FIGHT     the selected fighter's attack targets; pick one, then a weapon
//   * drag a unit -> ghost validated live by an engine trial (green / red +
//     reason), dispatched on drop:
//       MOVEMENT  BEGIN_NORMAL_MOVE (unless a move is in progress: advance /
//                 fall back begun from the panel) + STAGE_MODEL_MOVE (bodyguard +
//                 attached characters) + CONFIRM_UNIT_MOVE
//       CHARGE    APPLY_CHARGE_MOVE + COMPLETE_UNIT_CHARGE (after the roll)
//       FIGHT     PILE_IN / CONSOLIDATE when the engine asks for it
//   * a pending stratagem window -> prompt: use an offer on a target / decline;
//   * dice / results panel from the dispatch results; Undo = rebuild.
// Every outcome is mirrored in data-* attributes for tests.

import { actionUnit, availableActionsFor, describeAction } from './actions.ts';
import { distanceHtml, inches, isMoveType, markMainButton, moveSwitchHtml, panelHtml } from './panel-layout.ts';
import type { AvailableActions } from './actions.ts';
import * as F from './flows.ts';
import type { BoardSession, Verdict } from './session.ts';
import { baseShape, DEFAULT_COLORS, esc, renderBoardSvg } from './svg.ts';
import { TouchLens } from './loupe.ts';
import { boardToView, normRotation, rotateBoardMarkup } from './rotate.ts';
import { touchPick } from './touch-target.ts';
import { boardUnderOverlay, coverTop } from './cover.ts';
import type { BoardRotation } from './rotate.ts';
import { custodesStepRoute, keyDisplay, unitCardHtml, unitCardView, windowRequest } from '@w40k/ui-kit';
import type { HotkeyBinding, PromptOption } from '@w40k/ui-kit';
import type { PlannerHooks, PlannerPointerEvent } from './planner-session.ts';
import { BoardKeys } from './key-bindings.ts';
import type { BoardLayer, BoardTheme } from './svg.ts';
import { baseView, boardView, borderColor, stagedPositions } from './view.ts';
import { arrivalPositions, deployAction, deploymentExtras, footprintPx, formationPositions } from './setup.ts';
import { gameOverHtml, gameOverView, scoreHtml, scoreView } from './hud.ts';
import type { EngineContext } from '@w40k/engine/core';
import { confirmedPaths, confirmedPathsSvg, engagementRings, engagementRingsSvg, groupDragPreview, movePreview, movePreviewSvg } from './move-preview.ts';
import { PX_PER_INCH } from './markup.ts';
import { pivotCostPreview, reinforcementExclusionBubbles, reinforcementPlacementPreview, unitMovePreview } from '@w40k/engine/preview/movement';
import { chargeModelDrop } from '@w40k/engine/preview/charge';
import { placement, setupQueries } from '@w40k/engine/phases/setup';
import type { GroupDragPreview, MovePreview } from './move-preview.ts';
import { orks } from '@w40k/engine/codex';
import { hoverForecast, previewEnv, weaponRows } from '@w40k/engine/preview/shooting';
import { explainTargetIneligibility } from '@w40k/engine/targeting';
import { chargeTargetIneligibilityReason, chargeTargetsWithin12 } from '@w40k/engine/rules/charge';
import type { HoverForecast, WeaponRow } from '@w40k/engine/preview/shooting';
import { HOVER_FORECAST_STYLE, hoverForecastHtml, placeCard } from './hover-forecast.ts';
import { fightEligibleMeleeTargets, fightSequenceListData, fightStepPanelData } from '@w40k/engine/phases/fight';
import { fightBannerHtml, fightBannerView, fightSequenceHtml, fightSequenceRows, fightStepHtml, fightStepView, PhaseDamageTally, stepFilterEmptyHint, stepListHeader, stepRowMatches, subphaseTransitionText, TRANSITION_OVERLAY_MS } from './fight-panels.ts';
import { AttackAssignmentModel, attackDialogClick, attackDialogHtml } from './attack-dialog.ts';
import { losOverview, losOverviewSvg, MEASURE_MODE_HINT, MeasuringTape, measuringTapeSvg } from './hotkeys.ts';
import { coherencyMarkers, coherencyWarningSvg } from './coherency-warning.ts';
import { aiChargeMoveActions, compactChargeMoveActions, withInferredTargets } from './charge-fallback.ts';
import { attachedCharacterIds } from '@w40k/engine/rules';
import { damageFeedbackSvg, damageFx, fxSnapshot, liveFx } from './damage-feedback.ts';
import type { DamageFx, FxSnapshot } from './damage-feedback.ts';
import { SHOT_EFFECT_MS, TargetChipLetters, shootingAids, shootingAidsOverSvg, shootingAidsUnderSvg, shotEffectSvg, shotLines } from './shooting-aids.ts';
import type { ShotEffect } from './shooting-aids.ts';
import { engagementUnderSvg, fightMoveAids, fightMoveSvg, fighterEngagementRings, persistentEngagementRings } from './engagement.ts';
import type { FightMoveDraft } from './engagement.ts';
import { snapSpotOverlaps, snapToBaseContact, CHARGE_ARROW_FADE_S, CHARGE_ARROW_HOLD_S, chargeArrows, chargeArrowsSvg, chargeDirection, chargeDirectionSvg, chargeEnvelope, chargeEnvelopeSvg, chargeHopInches, chargeMoveRingsSvg, chargeReadoutSvg, chargeTrajectories, chargeTrajectoriesSvg, lastChargeRoll } from './charge-aids.ts';
import { modelDistance } from '@w40k/engine/geometry';
import type { ChargeArrowEffect } from './charge-aids.ts';
import { clampAfterPivot, fightDraftKeyOf, fightDraftModel, fightDragAdjust, fightPivotCosts, splitFightDraft } from './fight-drag.ts';
import { HOVER_DWELL_MS, HOVER_DWELL_TOLERANCE_PX, hoverCardAt, tokenHoverCard } from './token-hover.ts';
import type { TokenHoverCard } from './token-hover.ts';
import { ensureUnitColors, setUnitColor, setUnitLabel, storedUnitColor, unitLabel, unitPalette } from './unit-visuals.ts';
import type { FightDragAdjust } from './fight-drag.ts';
import * as DD from './deploy-draft.ts';
import { specialWeaponModels } from './token-markers.ts';
import { isStrategicReservesPlacement, reservesBand, reservesBandSvg } from './reserves-band.ts';
import { infiltratorExclusion, infiltratorLineSvg, infiltratorsDistanceInches } from './infiltrator-line.ts';
import { disembarkRangePoints, disembarkRangeSvg } from './disembark-range.ts';
import { disembarkFitPositions } from './disembark-fit.ts';
import { AI_SHOT_TOTAL_MS, aiHighlightAfter, aiHighlightSvg, aiShotsFrom, aiShotsSvg, modelPositions, slideAnimation, slideRemainingMs, slideWrapperPointerEvents, tokenSlides } from './ai-turn.ts';
import type { AiHighlight, AiShot, TokenSlide } from './ai-turn.ts';
import { FLASH_TOTAL_MS, objectiveControlOf, objectiveFlashes, objectiveFlashSvg } from './objective-markers.ts';
import type { ObjectiveFlash } from './objective-markers.ts';
import { auraRings, auraRingsSvg, boardRectPx, coverIcons, coverIconsSvg, gridSvg, losProbe, losProbeSvg, threatRings, threatSvg, threatViewer } from './toggles.ts';
import type { AuraRing, ProbeSight } from './toggles.ts';
import type { LosLine } from './hotkeys.ts';
import { acceptSuggestion, buildBreakdown, canAcceptSuggestion, cardBoardSignature, hasDeferredMove, observeHumanAction, overlaySummary, previewOf, requestSuggestion, REVIEW_HINT, suggestionCardHtml, suggestionDriver, suggestionOverlaySvg } from './suggest.ts';
import { buildCase, CASE_DIR } from './ai-test-cases.ts';
import { aiCaseRead, aiCaseWrite, downloadText } from './storage.ts';
import type { AiDriver } from '@w40k/ai/driver/loop';
import type { AiData, Suggestion } from './suggest.ts';
import { VisionMap, visionMapUnits } from './vision-map.ts';
import type { BoardStyle } from './board-surface.ts';
import type { UnitColorMode, UnitStyle } from './unit-styles.ts';

/** CommandController._setup_waaagh_subsection: the description (GameConstants.edition >= 11, else the 10e one). */
const WAAAGH_TEXT_11E = 'Once per battle. All Ork units with the Waaagh! ability are riled up until the end of the next turn: 5+ invulnerable save, ranged attacks have [ASSAULT], advancing does not prevent charging.';
const WAAAGH_TEXT_10E = 'Once per battle. All Ork units gain: Advance and Charge, +1 Strength and +1 Attack (melee), 5+ invulnerable save.';
/** CommandController._setup_plant_waaagh_banner_subsection. */
const BANNER_TEXT = 'Once per battle per unit. Grants Waaagh! effects, 4+ invuln, OC 5.';

/**
 * ChargeController._update_confirm_button_emphasis: Confirm Charge Moves pulses (modulate to _CONFIRM_PULSE_BRIGHT and
 * back, 0.55 s each way) while a staged move waits for it; a reduced-motion browser rests it at its brightest.
 */
const CONFIRM_PULSE_STYLE = '<style>@keyframes w40k-confirm-pulse { 0%, 100% { filter: none; } 50% { filter: brightness(1.35) sepia(0.15); } } @media (prefers-reduced-motion: reduce) { #confirm-charge[data-pulse] { animation: none !important; filter: brightness(1.35); } }</style>';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON (state, bundles, actions), as in @w40k/ai
type Dict = { [key: string]: any };
const SVGNS = 'http://www.w3.org/2000/svg';
/** Game Log lines shown (newest first, the panel scrolls); Godot keeps 800 on web and scrolls its panel. */
const GAME_LOG_LINES = 40;

export interface BoardUIOptions {
  /**
   * Row 75: the key bindings (KeybindingManager: ui-kit HotkeyBinding, by action id), all of them or only the changed
   * ones; Godot's defaults for the rest. A Settings screen that rebinds calls BoardUI.setBindings.
   */
  bindings?: readonly HotkeyBinding[];
  /**
   * How far a zoomed-in camera may pan past the board edge, as a fraction of the view's own size (default 0: exactly to
   * the edge). The calc's board passes 0.25 (boardview setView: x within [-0.25 w, W - 0.75 w]); an axis the whole
   * board fits in stays centred either way.
   */
  panMargin?: number;
  board: HTMLElement;
  panel: HTMLElement;
  /** LiveSession, or any BoardSession (e.g. a networked adapter: pending, no undo). */
  session: BoardSession;
  /** Extra HUD caption. */
  caption?: () => string;
  /** The battlefield surface (renderBoardSvg's `surface`); default 'grass', Godot's default board style (setBoardSettings changes it). */
  surface?: 'flat' | BoardStyle;
  /** TerrainVisual's scatter props (renderBoardSvg's `scatter`); default true, as SettingsService.show_terrain_scatter. */
  scatter?: boolean;
  /** W12-B: SettingsService.unit_visual_style / unit_color_display_mode / colorblind_mode != "none" (renderBoardSvg's options). */
  unitStyle?: UnitStyle;
  unitColorMode?: UnitColorMode;
  colorblind?: boolean;
  /** W12-B: SettingsService.animation_speed (0.25-3): the Confirm Charge Moves pulse runs 1.1 s / speed (ChargeController 0.55 / speed a half). */
  animationSpeed?: number;
  /** The map's look (renderBoardSvg's `theme`, BoardTheme): none = today's output (C1: the calc's boards draw with calcTheme). */
  theme?: BoardTheme;
  /** PlayerTurnBorder: the screen-edge frame in the active player's colour (default true; false for a host that draws its own). */
  turnBorder?: boolean;
  /**
   * Called with an action-list button's action before the board runs it: true = the host handled it (e.g. Y5's
   * DISEMBARK_UNIT -> the ui-kit disembark dialog: transport warnings, Combat Disembark), and the board does nothing.
   */
  beforeRun?: (action: Dict) => boolean;
  /**
   * A tap on a unit while a stratagem window waits answers it (default true): its only option for that unit at
   * once, else the panel narrows to the unit's cards (Custodes ka'tah stances at fight start, ability cards).
   */
  windowTaps?: boolean;
  /** Board -> host: the window was narrowed to a unit (kit: the ui-kit prompt follows it). */
  onWindowPick?: (unitId: string) => void;
  /** Host overlay layers drawn on every render (renderBoardSvg `layers`); change them with setLayers. */
  layers?: readonly BoardLayer[];
  /** Called after every state change (dispatch / undo). */
  onChange?: () => void;
  /** Board -> host: the selection changed (ui-kit panels follow it). */
  onSelect?: (unitId: string | null) => void;
  /**
   * ShootingController.auto_assign_single_target (default true): with exactly one eligible target every usable weapon
   * is aimed at it when the shooter is selected; the tutorial's lessons turn it off.
   */
  autoAssignSingleTarget?: boolean;
  /** Show the score / VP HUD at the top of the panel (default true). */
  hud?: boolean;
  /**
   * Who ends a phase: 'host' (its own phase bar, as @w40k/ui-kit's: no END_* buttons in the panel) or 'panel' (the
   * panel's Next row has them). Default: 'host' with hud === false (the game app), else 'panel'. A host that hides the
   * score HUD but has no phase bar of its own (the what-if option builder) passes 'panel'.
   */
  phaseEnds?: 'panel' | 'host';
  /** beginMove: every change of the draft (null when the move ends) — the host forwards it to hud.setDraft. */
  onDraft?: (draft: BoardDraft | null) => void;
  /**
   * Board -> host: the player cancelled a placed move (Escape during a disembark / reserves set-up:
   * DisembarkController.gd:444 _cancel_disembark). The host closes its prompt (and, for a READIED BRAWLERS
   * assault disembark, sends SKIP_ASSAULT_DISEMBARK as MovementController._on_disembark_canceled does).
   * Without it Escape leaves the move alone (the host's prompt would be left without a board).
   */
  onMoveCancel?: (spec: BoardMoveSpec) => void;
  /**
   * Show the board's own prompts: stratagem window, decision_required, result
   * follow-ups (default true). false when the host shows them elsewhere
   * (@w40k/ui-kit's prompt panel: windowRequest / requestFromEvent / requestFromResult).
   */
  prompts?: boolean;
  /**
   * The actions Godot's ShootingController makes by itself for the local human seat (default true):
   * the auto-selected next shooter, the one-weapon RESOLVE_WEAPON_SEQUENCE (flows.shootingAutoAction).
   */
  autoActions?: boolean;
  /**
   * TouchInputAdapter's on-screen toolbar over the board (zoom, Fit, Tape, LoS, Info, Esc: the keys a phone does not
   * have); default: on a coarse pointer (a touchscreen), as Godot's activates on a touch device.
   */
  touchToolbar?: boolean;
  /** The Shooting phase's hover forecast card (Godot HoverForecast, T05) beside the cursor over an eligible target (default true). */
  hoverForecast?: boolean;
  /**
   * The AI data (@w40k/ai aiDataFrom of packages/ai/src/data/generated/ai-data.json), loaded on the first
   * suggestion: turns on Godot's on-demand AI suggestion (K / "Suggest (K)", Main._on_ai_suggestion_pressed).
   */
  /** The game's AI seats (vs AI: 2; watch: both): the K card does not re-ask for their decisions (Main._refresh_ai_suggestion_after_action). */
  isAiSeat?: (player: number) => boolean;
  aiData?: () => Promise<AiData>;
  /**
   * The view's rotation (Godot's Main.rotate_board_view), clockwise: 0 | 90 | 180 | 270. View only - the
   * state, actions, saves and sync never see it. Change it with setRotation().
   */
  rotation?: number;
  /** A magnifier beside a dragging finger (loupe.ts). Default off. */
  touchLens?: boolean;
  /**
   * Extra raw attributes on the board's root <svg> (e.g. a host's own id, as the Combat Calc's board: id="board-svg").
   * The board owns class / viewBox / data-*: don't repeat those (a duplicate attribute is dropped by the parser).
   */
  svgAttrs?: string;
  /** How far out the camera zooms: below 1 the whole board is in view with room round it, centred (the Combat Calc: 1 / 1.6). Default 1 (Godot: the fit view). */
  minZoom?: number;
  /** The map's opacity (its theme's map group), asked at each draw: the calc fades it over a table photo. Default 1. */
  mapOpacity?: () => number;
  /** The deployment zones drawn in every phase, as in Deployment (the Combat Calc's planner board); else Godot's (Z toggles them). */
  zonesAlways?: boolean;
  /** Board -> host: the player turned the view (the Board button / V): the new rotation, e.g. to keep it for next time. */
  onRotate?: (deg: number) => void;
  /**
   * The Board turn button (Godot's TouchInputAdapter "Board": rotate_board_view(PI / 2)) in the panel's view controls
   * on a desktop (the touch toolbar has it on a touch screen). Default true.
   */
  rotateButton?: boolean;
  /** The build's version (40k/data/version_history.json releases[0]): an AI test case's game_version. */
  gameVersion?: string;
}

/** ToastManager.ERROR_DURATION (5 s). */
const ERROR_TOAST_MS = 5000;
type DragKind = 'move' | 'charge' | 'hi' | 'PILE_IN' | 'CONSOLIDATE' | 'draft' | 'scout';

/** Model positions a board move proposes, px: `index` (or `charId:index`) -> position; disembark: model order. */
/** `rotation`: a pile-in / consolidate model's new facing (FightController current_model_rotations), when it was turned. */
export type BoardDraft = { [modelKey: string]: { x: number; y: number; rotation?: number } };

/**
 * A move the HOST asks the board for (ui-kit 'board' DecisionRequest.board,
 * agreed with Y5): the board only drafts positions; `validate` is the engine
 * handler's own verdict on the full action, `action(draft)` the action the host
 * dispatches on its Confirm.
 */
export interface BoardMoveSpec {
  kind: 'pile_in' | 'consolidate' | 'disembark' | 'reinforcement' | 'sweeping_advance' | 'acrobatic_escape' | 'redeploy';
  unitId: string;
  player: number;
  maxInches?: number;
  notes?: string[];
  objective?: string;
  validate(draft: BoardDraft): { valid: boolean; errors: string[] };
  action(draft: BoardDraft): Dict;
}

/**
 * CommandController._begin_board_pick (gap sweep row 93): a mission prompt's "Pick on board" (Condemn, A Tempting Target,
 * Beacon, Guard, …): the host hides its dialog and arms the board; a click on an eligible unit / objective calls onPick
 * (single: the pick ends; multi: the banner shows onPick's status until Done); any other click shows wrongMsg; Cancel
 * (or Esc) ends it. onEnd(cancelled) lets the host re-show its dialog (`reshow`).
 */
export interface BoardPickSpec {
  kind: 'unit' | 'objective';
  prompt: string;
  /** The ids that may be picked (none: any unit / objective). */
  eligible?: readonly string[];
  multi?: boolean;
  wrongMsg?: string;
  /** Called with the picked id; a multi pick's return value is shown after the prompt. */
  onPick(id: string): string | void;
  onEnd?(cancelled: boolean): void;
}

/** Offered actions the board does by other means (declare: target picking; charge move: drag; staging: drag). */
/** MovementController's per-unit move buttons (#unitMoveHtml), not repeated among the unit's actions. */
const UNIT_MOVE_BUTTONS = new Set(['UNDO_LAST_MODEL_MOVE', 'RESET_UNIT_MOVE']);
// (CONFIRM_REDEPLOY: the host's redeploy prompt drafts the models on the board and sends each SET_REDEPLOY_MODEL_POS
// then CONFIRM_REDEPLOY on its Confirm — ui-kit redeployPlacementRequest; a bare CONFIRM with nothing staged is refused)
const DRAG_ONLY = new Set(['DECLARE_CHARGE', 'APPLY_CHARGE_MOVE', 'STAGE_MODEL_MOVE', 'CONFIRM_UNIT_MOVE', 'DEPLOY_UNIT', 'PLACE_REINFORCEMENT', 'PLACE_RAPID_INGRESS_REINFORCEMENT', 'SWEEPING_ADVANCE', 'DECLINE_SWEEPING_ADVANCE', 'ACROBATIC_ESCAPE', 'DECLINE_ACROBATIC_ESCAPE', 'SET_REDEPLOY_MODEL_POS', 'CONFIRM_REDEPLOY']);
/** The fight's escape moves (SweepingAdvanceDialog / Acrobatic Escape): drafted by a drag, sent on Confirm (#escapeHtml). */
const ESCAPES: { readonly [type: string]: { decline: string; kind: 'sweeping_advance' | 'acrobatic_escape'; title: string } } = {
  SWEEPING_ADVANCE: { decline: 'DECLINE_SWEEPING_ADVANCE', kind: 'sweeping_advance', title: 'SWEEPING ADVANCE' },
  ACROBATIC_ESCAPE: { decline: 'DECLINE_ACROBATIC_ESCAPE', kind: 'acrobatic_escape', title: 'ACROBATIC ESCAPE' },
};
/** The footer's words for a unit's own action; undefined keeps the engine's description. */
function unitActionLabel(a: Dict, name: (unitId: string) => string): string | undefined {
  const who = name(actionUnit(a));
  if (a.type === 'SELECT_SHOOTER') return `Shoot with ${who}`;
  if (a.type === 'SKIP_UNIT' && /^Skip shooting/.test(String(a.description ?? ''))) return 'Skip shooting';
  if (a.type === 'SELECT_FIGHTER') return `Fight with ${who}`;
  if (a.type === 'SKIP_CHARGE') return 'Skip charge';
  return undefined;
}
/** ShootingController's "instead of shooting" buttons (Perform Action, Start Action, Burn Objective). */
const INSTEAD_OF_SHOOTING = new Set(['PERFORM_SECONDARY_ACTION', 'START_ACTION', 'BURN_OBJECTIVE']);
/** Reserves arrival (MovementPhase, Rapid Ingress): set up by pointer placement like a deployment. */
const REINFORCE = new Set(['PLACE_REINFORCEMENT', 'PLACE_RAPID_INGRESS_REINFORCEMENT']);
const IN_RESERVES = 7;
/** Host-requested moves set up by pointer placement (the formation follows the pointer; a click places it): disembark, a reserves set-up (ui-kit 'reinforcement': Rapid Ingress). */
const placedKind = (kind: BoardMoveSpec['kind'] | undefined): boolean => kind === 'disembark' || kind === 'reinforcement';
const DEPLOYMENT = 1;

interface Drag {
  unitId: string;
  kind: DragKind;
  /** Shift-drag: only the grabbed model (`${unitId}/${modelId}`). */
  only: ReadonlySet<string> | null;
  x0: number;
  y0: number;
  dx: number;
  dy: number;
  moved: boolean;
  verdict: Verdict | null;
  /** MOVEMENT: the grabbed model (measured for the ruler / clamp / readouts) and the move state it is measured on. */
  grab?: { src: string; modelId: string; from: { x: number; y: number } } | null;
  moveState?: { state: Dict; ctx: EngineContext } | null;
  preview?: MovePreview | null;
  /** MOVEMENT group drag (a model of the multi-selection grabbed): `only` is the group. */
  group?: boolean;
  /** A whole-unit MOVEMENT drag (Shift / touch long-press) made a group of every model: cleared again unless a partial drop leaves some picked. */
  implicitGroup?: boolean;
  groupPreview?: GroupDragPreview | null;
  /** A group drop that is refused as a whole: the members that can be placed (partial placement), else null. */
  placeable?: ReadonlySet<string> | null;
  /** CHARGE drag (ChargeController._update_model_drag): the grabbed model's charge key, the magnetic snap held, the readout. */
  chargeKey?: string;
  chargeSnap?: { dx: number; dy: number; target: string } | null;
  chargeInfo?: { at: { x: number; y: number }; roll: number; used: number; terrain: number } | null;
  /** PILE_IN / CONSOLIDATE drag (gap sweep rows 60 / 61): the models picked when the drag began, and the last adjustment. */
  only0?: ReadonlySet<string> | null;
  fightAdj?: FightDragAdjust | null;
  /** The pointer's own displacement at the drop (board px), before any snap / clamp / lock adjusts the move. */
  pointerLen?: number;
}

interface DiceEntry {
  type: string;
  log: string;
  rows: F.DiceRow[];
}

export class BoardUI {
  readonly opts: BoardUIOptions;
  selected = '';
  /** CHARGE: targets toggled for the selected unit's declaration. */
  chosen = new Set<string>();
  /** FIGHT: the selected fighter's attack targets (SELECT_FIGHTER result) and the one picked. */
  fight: { fighter: string; targets: string[]; target: string } | null = null;
  /** Last dispatch result + its actor (follow-ups) and the action that produced it. */
  lastResult: Dict | null = null;
  lastAction: Dict | null = null;
  lastActor = '';
  /** Recent dice / results, newest first. */
  dice: DiceEntry[] = [];
  /** GameEventLog lines from this board's dispatches (game_log / game_log_entry events), newest first; a session with its own gameLog (networked) is shown instead. */
  gameLog: F.GameLogLine[] = [];
  /** Last drag outcome. */
  last: { unitId: string; dx: number; dy: number; verdict: Verdict; dispatched: boolean; only?: ReadonlySet<string> | null; preview?: MovePreview | null } | null = null;
  /** Last refusal of a button / click (the engine's reason). */
  error = '';
  /** DEPLOYMENT: the unit being placed (its formation follows the pointer; a click deploys it). */
  placing = '';
  /**
   * Main._reinforcement_placement_type (P2-80): the rules a Deep Strike unit arriving from Strategic Reserves is set up
   * with, chosen in DeepStrikePlacementDialog ('deep_strike' / 'strategic_reserves'); '' = the unit's own reserve_type.
   */
  placementType = '';
  /** Extra highlights from the host (e.g. a ui-kit stratagem's targets). */
  highlights: string[] = [];
  /** setHighlights' redraw: the panel is left as it is when its markup did not change */
  #keepSamePanel = false;
  /** the panel markup last written */
  #panelHtml = '';
  /** A stratagem window answered on the board: the unit whose cards the panel is narrowed to ('' = all). */
  windowPick = '';
  #windowKey = '';
  /** decision_required prompts raised by the last steps, while the engine still accepts an answer. */
  decisions: F.Decision[] = [];
  #placeAt: { x: number; y: number; verdict: Verdict | null } | null = null;
  /** Per-model deployment (DeploymentController temp_positions): the placed unit's draft, until Confirm Deploy. */
  #draft: DD.DeployDraft | null = null;
  /** The unit being placed and the phase it was placed in (a placement ends with its phase; Y1 g70 seq 103). */
  #placingSeen: { unit: string; phase: number } | null = null;
  #draftStep: { step: DD.DeployStep; verdict: DD.StepVerdict | null } | null = null;
  /** A placed model of the draft picked up to move (DeploymentController repositioning_model / reposition_model_index). */
  #lift: { index: number; rot: number } | null = null;
  /** The pointer while the ghost is held outside the exclusion zone (GhostVisual clamp_origin_world), null when it tracks the pointer. */
  #clampOrigin: DD.V | null = null;
  /**
   * SettingsService.placement_clamp_to_exclusion (default on): a reserves arrival / Infiltrators placement aimed inside a
   * stand-off bubble is held on its boundary (DeploymentController._clamped_placement_position).
   */
  placementClamp = true;
  /**
   * SettingsService.drag_clamp_to_max_range (default on): a model dragged further than it can move is held on its range
   * circle (MovementController._clamp_move_to_budget, movePreview's `clamp`); off: the drag follows the cursor.
   */
  dragClamp = true;
  /** SettingsService.los_debug_check_out_of_range (default on): the LoS overview (L) also checks enemies out of weapon reach. */
  losCheckOutOfRange = true;
  /** beginMove: the requested move, its committed draft and the draft under the pointer. */
  #move: { spec: BoardMoveSpec; draft: BoardDraft; live: BoardDraft | null } | null = null;
  /**
   * MOVEMENT multi-select (MovementController selected_models): group keys (`${source unit}/${model}`) of
   * `groupUnit`'s models and its attached characters'. Ctrl/Cmd-click toggles a model, Shift-drag on empty
   * board (or the Box select button) box-selects, Ctrl+A selects all; dragging a selected model moves the group.
   */
  group = new Set<string>();
  groupUnit = '';
  /** Touch: the next drag on empty board draws a selection box (desktop: Shift-drag). */
  boxArmed = false;
  /** SHOOTING: the weapon picked in the weapon tree (its next target click assigns only it), '' = quick-assign every weapon. */
  selectedWeapon = '';
  #weaponFor = '';
  /** SHOOTING: the weapon tree's last note ("... is already aimed at ...", "... can't fire on ..."). */
  shootNote: { text: string; tone: string } | null = null;
  /** SHOOTING saves allocated by hand (AllocationGroupOverlay): the previewed batch and the defender's picks (virtual model indices). */
  #manualSaves: { preview: F.SavesPreview; picks: Array<Set<number>> } | null = null;
  /** AllocationGroupOverlay step 1 (Z2 gap row 108): the defender orders the 05.03 groups before the dice are rolled. */
  #allocOrder: { seed: number; rows: Array<{ targetId: string; groups: F.AllocationGroupRow[] }>; lists: string[][] } | null = null;
  /** Test seam: the next manual allocation's seed (default: a fresh random one, as the overlay's _fresh_seed). */
  nextSavesSeed: number | null = null;
  /** CHARGE: the last Snap to Contact's note, '' when none. */
  chargeNote = '';
  /** The last group drop's note ("Placed 3 of 5 models — ..."), '' when none. */
  groupNote = '';
  #box: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** A reactive move's press on the board (ShootingController._ork11e_handle_move_input): from one of its models = drag, elsewhere = click. */
  #rdrag: { x0: number; y0: number; onUnit: boolean; dx: number; dy: number; moved: boolean; info: Dict | null } | null = null;
  /** A placed move's (disembark / reinforcement) ghost model picked up after the click placement: its draft key and grab offset. */
  #ghostGrab: { key: string; ox: number; oy: number } | null = null;
  /**
   * ChargeController's staged charge move (AI2 parity gap 10): drags and Snap to Contact place the charging models
   * (per_model_paths keys -> end point); "Confirm Charge Moves" sends ONE APPLY_CHARGE_MOVE, "Undo Last Model" sends
   * the last placed model back to where it stands (one model per press, _moved_model_order.pop_back(), also after a Snap). Each placement must pass the per-model checks (preview chargeModelDrop: distance, overlap, terrain, board);
   * the whole formation (coherency, every target engaged, 11.04) is judged at Confirm, as in Godot.
   */
  /** The staged charge: per model its end and the waypoints before it (`via`: gap sweep row 47, a placed model picked up again continues its move); `rot`: Q / E turns (row 46). */
  #chargeStage: { unitId: string; from: { [k: string]: { x: number; y: number } }; ends: { [k: string]: { x: number; y: number } }; via: { [k: string]: { x: number; y: number }[] }; order: string[]; rot?: { [k: string]: number } } | null = null;
  /** Touch long-press (the touch twin of Shift-drag): a finger held still on a model before dragging moves that model only. */
  #holdTimer: ReturnType<typeof setTimeout> | null = null;
  /** How long a finger must rest on a model before its drag is a single-model drag (ms). */
  static readonly HOLD_MS = 450;
  #drag: Drag | null = null;
  #down: { unitId: string; x: number; y: number; toggle?: { unit: string; key: string }; objective?: string; additive?: boolean } | null = null;
  #raf = 0;
  #buttons: Dict[] = [];
  /** History lengths before each user step (one Undo = one step). */
  #steps: number[] = [];
  #av: AvailableActions | null = null;
  /** the primary coherency markers last drawn (a new set pans to them) */
  #coherencyKey = '';
  /** DamageFeedbackVisual (parity #4): the effects playing, the models they were diffed against, the expiry timer */
  fx: DamageFx[] = [];
  #fxSnap: FxSnapshot | null = null;
  #fxTimer: ReturnType<typeof setTimeout> | null = null;
  // board parity #5 (shooting-aids.ts): the activation's chip letters and the shooting line's transient effect
  #targetChipBadges = new TargetChipLetters();
  /** board parity #7: the charge arrows on show (ChargeArrowVisual: held 4 s, faded over 1 s) and what drew them. */
  #chargeFx: ChargeArrowEffect | null = null;
  #chargeKey = '';
  // board parity #12 (toggles.ts): A aura rings (snapshot when shown, Main._refresh_aura_rings), G 1" grid,
  // Tab-held threat view (Shooting: a tap < 0.2 s still cycles the shooter), X-held LoS probe, cover shields (setting)
  auraOn = false;
  #auraRings: AuraRing[] = [];
  gridOn = false;
  /** The last refused board click's reason (rows 29 / 34), for tests. */
  clickWarning = '';
  /** CommandController board pick (row 93): the armed pick, null when none. */
  boardPick: BoardPickSpec | null = null;
  #bpEl: HTMLElement | null = null;
  /** LeftRosterStrip (row 83, B): open or not. */
  rosterStripOn = false;
  #rsEl: HTMLElement | null = null;
  /** Main._show_unit_context_menu (row 68): the unit the open right-click menu is for ('' when closed). */
  contextMenuUnit = '';
  #cmEl: HTMLElement | null = null;
  /** C1's planner hooks: the pointer id of a gesture the host's tool took on 'down' (its moves and up go to the host). */
  #hostGesture: number | null = null;
  /** Row 75: the key bindings every board key goes through (Godot's defaults + BoardUIOptions.bindings). */
  #keys = new BoardKeys();
  /** Row 68: the open Change Color popup / Change Label dialog (UnitColorPickerPopup / Main._show_unit_label_dialog). */
  #visEl: HTMLElement | null = null;
  /** The last right-click was the tape's or the deploy lift's (Main._handle_right_click order): no menu for it. */
  #rightTaken = false;
  /** PlayerTurnBorder (row 89): the player whose colour the screen edge shows, and its element. */
  turnBorderPlayer = 0;
  #tbEl: HTMLElement | null = null;
  /** Main._show_token_hover (row 67): the stats card on screen, null when none. */
  tokenHoverShown: TokenHoverCard | null = null;
  #thEl: HTMLElement | null = null;
  #thPending: { unit: string; model: string; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The last pile-in / consolidate drag adjustment (locked models, the cap clamp, the snap): for the hint and tests. */
  fightDrag: FightDragAdjust | null = null;
  /** SettingsService.show_unit_labels (N): the unit name plates under the models. */
  unitLabelsOn = true;
  /** Main._deployment_zones_toggled_on (Z), kept for the phase it was pressed in: a phase change hides the zones again. */
  #zonesShownIn: string | null = null;
  #toastEl: HTMLElement | null = null;
  #toastTimer: ReturnType<typeof setTimeout> | null = null;
  threatHeld = false;
  #tabTap: { timer: ReturnType<typeof setTimeout> } | null = null;
  probeHeld = false;
  #probeTarget: { x: number; y: number } | null = null;
  #probeSights: ProbeSight[] = [];
  #probeScreen: { x: number; y: number } | null = null;
  #lastPointer: { cx: number; cy: number; x: number; y: number } | null = null;
  /** SettingsService.show_terrain_cover_labels (Settings > Visual > Terrain Cover Labels; off by default). */
  coverLabels = false;
  #shotKey = '';
  #shotFx: ShotEffect | null = null;
  /** parity #8: objective control at the last render, and the control-change flashes running (started at, ms) */
  #objControl: Map<string, number> | null = null;
  #objFlashes: Array<ObjectiveFlash & { at: number }> = [];
  /** parity #9: the special-weapon models of the state last drawn (resolved on a copy; keyed by the state hash) */
  /**
   * parity #10: the seats an AI plays (the game app sets it for vs AI): their actions get Main's T7-52 highlight.
   * The AI targeting line follows the engine's ai_shooting_visual signal, whoever plays; the token slide every move
   * but the local player's own drag.
   */
  aiSeats: readonly number[] = [];
  #seenHistory = -1;
  #aiHighlight: AiHighlight | null = null;
  #aiShots: Array<AiShot & { at: number }> = [];
  #prevPositions: Map<string, { x: number; y: number }> | null = null;
  #slideDrag: unknown = null;
  /** the slides still running (started at, ms): re-applied on every render until they end */
  #slides: Array<TokenSlide & { at: number }> = [];
  #specialKey = '';
  #special: ReadonlySet<string> = new Set();
  #layers: readonly BoardLayer[] = [];
  /**
   * RulerTool (T31, RulerTool.gd): the ruler_tool key (R) arms it, Shift = private (Godot: not broadcast to peers; drawn
   * thinner and fainter); a board drag draws a line with its live length in inches (distance / PX_PER_INCH, "%.1f\"");
   * Esc exits. Armed, it owns board presses (Main checks it before the other board tools). Local only on the web.
   */
  ruler: { active: boolean; private: boolean; from: { x: number; y: number } | null; to: { x: number; y: number } | null; dragging: boolean } = { active: false, private: false, from: null, to: null, dragging: false };

  /** MeasuringTapeManager (T toggles the click-to-measure tool, Y clears, ESC cancels / exits). */
  readonly tape = new MeasuringTape();
  /** Held-L sight-line overview (LoSDebugVisual.debug_enabled + overview_lines). */
  losHeld = false;
  losLines: LosLine[] = [];
  /** The open AI suggestion card (AISuggestionBreakdownPanel) and its board overlay; null when closed. */
  suggestion: Suggestion | null = null;
  suggestionStatus = '';
  /** The board the card was drawn for: state hash + history length (the hash leaves out some writes, e.g. SKIP_CHARGE's). */
  #suggestionHash = '';
  /** Main._ai_card_pick_signature: the board signature the card was drawn for. */
  #suggestionSig = '';
  #suggestionRefreshing = false;
  #aiData: AiData | null = null;
  /** The AI driver suggestions run on (over the session's context and live state; rebuilt when either is replaced). */
  #aiDriver: AiDriver | null = null;
  /** The current #move is the board's own fight draft (startFightDraft), not a host-requested one. */
  #fightDraft = false;
  /** FightController's Phase Damage tally / scoreboard (fight-panels.ts), one per Fight phase */
  readonly #tally = new PhaseDamageTally();
  /** the step section's filter text and the player whose half it belongs to (_configure_step_filter) */
  #stepFilter = { player: 0, text: '' };
  /** the last subphase_transition seen (FightPhaseStateBanner.show_subphase_transition) and the events already read */
  #transition: { text: string; to: string; at: number } | null = null;
  #transitionSeen: { events: unknown; n: number } = { events: null, n: 0 };
  /** FightController current_model_rotations for the fight draft: draft key -> the model's new facing (changed ones only). */
  #fightRot: { [key: string]: number } = {};
  /** FightController.pile_in_last_touched_model: the draft key Q / E turn. */
  #fightLast = '';
  /** FightController._start_model_rotation_pile_in: the right-drag pivot in progress. */
  #frot: { key: string; cx: number; cy: number; a0: number; start: number } | null = null;
  /** The card's ◀ / ▶ order (AISuggestionBreakdownPanel._cycle_order). */
  #cycle: string[] = [];
  /** The card's open sections (AISuggestionBreakdownPanel._expanded: "dev", "notes_closed", "opt:R:I"); reset per suggestion. */
  #aiExpanded = new Set<string>();
  /** The option under the pointer (hover_option -> AISuggestionBoardOverlay.preview_candidate), or null. */
  #aiHover: { ri: number; ci: number } | null = null;
  /** The card's review row (Body/Review): the note being typed (NoteEdit), ReviewStatus, the last saved case's files. */
  aiReview: { note: string; status: string; ok: boolean | null; files: string[] } = { note: '', status: REVIEW_HINT, ok: null, files: [] };
  /** The datasheet modal's unit (Main: datasheet_modal, I — the selected unit, else the hovered one); '' when closed. */
  datasheetUnit = '';
  /** The unit under the pointer (Main._hovered_unit_id_or_empty). */
  #hoverUnit = '';
  /** The vision map panel (VisionMapPanel, Shift+L) is open; its map (VisionMapOverlay) for the picked unit, if any. */
  visionPanel = false;
  visionMap: VisionMap | null = null;
  #visionHash = -1;

  constructor(opts: BoardUIOptions) {
    this.#keys = new BoardKeys(opts.bindings ?? []);
    this.opts = opts;
    this.#layers = opts.layers ?? [];
    this.#rot = normRotation(opts.rotation ?? 0);
    if (this.#rot) opts.board.dataset.rot = String(this.#rot);
    // TouchInputAdapter: the board owns its touches (no browser pinch / scroll over it); two fingers pan and pinch-zoom
    // the camera, the wheel zooms it (capture: a gesture never reaches the one-finger handlers below)
    opts.board.style.touchAction = 'none';
    opts.board.addEventListener('pointerdown', (e) => this.#touchDown(e), { capture: true });
    opts.board.addEventListener('pointermove', (e) => this.#touchMove(e), { capture: true });
    for (const t of ['pointerup', 'pointercancel'] as const) {
      opts.board.addEventListener(t, (e) => this.#touchUp(e), { capture: true });
      // (a lift whose target a render detached reaches the window only)
      opts.board.ownerDocument?.defaultView?.addEventListener(t, (e) => {
        if (e.pointerType === 'touch' && this.#touches.has(e.pointerId) && !opts.board.contains(e.target as Node)) this.#touchUp(e);
      });
    }
    opts.board.addEventListener('wheel', (e) => this.#wheel(e), { passive: false });
    opts.board.addEventListener('pointerdown', (e) => this.#pointerDown(e));
    opts.board.addEventListener('pointermove', (e) => {
      this.#pointerMove(e);
      if (opts.touchLens === true && e.pointerType === 'touch' && e.isPrimary) this.#lensFollow(e);
    });
    opts.board.addEventListener('pointerup', (e) => this.#pointerUp(e));
    // the right button is a board tool (rotation, tape cancel, lift cancel), as in Godot: no browser context menu over the board
    opts.board.addEventListener('contextmenu', (e) => e.preventDefault());
    opts.board.addEventListener('pointerleave', () => {
      this.#hideForecast();
      this.#resetTokenHover();
    });
    // DeploymentController._input: MOUSE_BUTTON_WHEEL_UP / _DOWN turn the ghost +/-15° while placing (_rotate_active_ghost)
    opts.board.addEventListener('wheel', (e) => this.#deployWheel(e), { passive: false });
    // Escape cancels a drag in progress (MovementController: the ghost and ruler go, nothing is staged)
    opts.board.ownerDocument?.addEventListener('keyup', (e) => this.#toolKeyUp(e));
    // ThreatOverlay._notification / Main: focus lost while a key is held -> the held views stand down
    opts.board.ownerDocument?.defaultView?.addEventListener('blur', () => {
      this.#panKeys.clear(); // KeybindingManager._notification: a key held while the window loses focus must not stay down
      if (this.threatHeld || this.#tabTap) this.setThreat(false);
      if (this.probeHeld) this.setProbe(false);
    });
    opts.board.ownerDocument?.addEventListener('keydown', (e) => {
      if (this.#toolKeyDown(e)) return;
      if (this.#shootKeyDown(e)) return;
      if (this.#deployKeyDown(e)) return;
      // MovementController._input mid-drag: SHIFT drops a corner, ENTER drops the model at the ghost
      if (this.#drag?.kind === 'move' && !e.repeat && !(e.target instanceof HTMLElement && /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) {
        if (e.key === 'Shift') {
          this.dropWaypoint();
          return;
        }
        if (e.key === 'Enter') {
          if (this.commitDrag()) e.preventDefault();
          return;
        }
      }
      if (this.#viewKeyDown(e)) return;
      if (e.key === 'Escape' && this.boardPick) this.endBoardPick(true);
      else if (e.key === 'Escape' && this.#drag) {
        this.#rrot = null;
        this.cancelDrag();
      }
      else if (e.key === 'Escape' && this.#box) this.#cancelBox();
      else if (e.key === 'Escape' && this.#ghostGrab && this.#move) {
        // a picked-up ghost model goes back where it was placed
        this.#ghostGrab = null;
        this.#move.live = null;
        this.render();
      } else if (e.key === 'Escape' && this.#move && placedKind(this.#move.spec.kind) && this.opts.onMoveCancel) this.cancelMove();
      else if (e.key === 'Escape' && this.#rdrag) {
        this.#rdrag = null;
        this.render();
      }
      // MovementController: Escape clears the multi-selection, select_all (Ctrl+A) selects the whole unit
      else if (e.key === 'Escape' && this.group.size > 0) this.clearGroup();
      else if (this.#keys.is(e, 'select_all') && !this.#drag && this.#groupable() !== '' && !(e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) {
        e.preventDefault();
        this.selectAllModels();
      }
      // MovementController rotate_left / rotate_right (Q / E, 15°)
      else if ((this.#keys.is(e, 'rotate_left') || this.#keys.is(e, 'rotate_right')) && (this.session.phase === F.Phase.MOVEMENT || this.#drag?.kind === 'charge' || this.#fightMove()) && !(e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))) {
        if (this.rotate(this.#keys.is(e, 'rotate_left') ? -1 : 1)) e.preventDefault();
      }
      // MovementController toggle_take_to_skies (default J)
      else if (this.#keys.is(e, 'toggle_take_to_skies') && !this.#drag && this.session.phase === F.Phase.MOVEMENT && this.selected) {
        const u = F.actingUnit(this.state, this.selected);
        if (this.canFly(u) && !F.activeMove(this.state, u)?.mode_locked) this.setTakeToSkies(u, !this.takesToSkies(u));
      }
    });
    opts.panel.addEventListener('click', (e) => this.#panelClick(e));
    opts.panel.addEventListener('input', (e) => this.#panelInput(e));
    // SplitFireSpin: every keystroke updates the value (Godot's update_on_text_changed: OK reads what was typed)
    opts.panel.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t?.id === 'SplitFireSpin' && this.#splitPicker) this.#splitPicker.n = Math.trunc(Number(t.value)) || this.#splitPicker.n;
    });
    // Main._handle_right_click -> _show_unit_context_menu (gap sweep row 68)
    opts.board.addEventListener('contextmenu', (e) => this.#contextMenu(e));
    // the card's NoteEdit: keep what is typed across re-renders (the panel is redrawn as a whole)
    opts.panel.addEventListener('input', (e) => {
      const t = e.target as HTMLInputElement;
      if (t?.id === 'ai-note') this.aiReview.note = t.value;
    });
    // the K card: the pointer over an option previews it on the board (AISuggestionBreakdownPanel meta_hover_started / _ended)
    opts.panel.addEventListener('mouseover', (e) => {
      // the weapon tree: hovering a row previews that weapon (_on_weapon_tree_gui_input -> _update_damage_preview)
      const row = (e.target as Element).closest?.('#weapon-tree .weapon-row[data-weapon]');
      const hw = row?.getAttribute('data-weapon') ?? '';
      if (hw !== this.#hoverWeapon && (row || (e.target as Element).closest?.('#weapon-tree') === null)) {
        this.#hoverWeapon = hw;
        // the ⚔ FORECAST follows the hovered row, else the picked weapon: swap that slot only (no panel redraw)
        const fw = row ? hw : this.selectedWeapon;
        if (fw !== this.#forecastWeapon) this.#swapForecast(fw);
      }
      const o = (e.target as Element).closest?.('[data-ai-opt]');
      const key = o?.getAttribute('data-ai-opt') ?? null;
      const cur = this.#aiHover ? `${this.#aiHover.ri}:${this.#aiHover.ci}` : null;
      if (key !== cur && (key !== null || cur !== null)) this.hoverSuggestionOption(key);
    });
    this.render();
  }

  get session(): BoardSession {
    return this.opts.session;
  }

  /** Swap the session (new game, loaded save) and reset the UI state. */
  setSession(session: BoardSession): void {
    this.opts.session = session;
    // another game: nothing to diff against yet
    this.fx = [];
    this.#fxSnap = null;
    this.selected = '';
    this.chosen.clear();
    this.fight = null;
    this.lastResult = null;
    this.dice = [];
    this.gameLog = [];
    this.last = null;
    this.error = '';
    this.placing = '';
    this.#placeAt = null;
    this.#move = null;
    this.#steps = [];
    this.decisions = [];
    this.group.clear();
    this.groupUnit = '';
    this.groupNote = '';
    this.boxArmed = false;
    this.#shootQueue = [];
    this.#shootAllPlan = null;
    this.#shootAllNote = '';
    // SHOOTING: the phase's active shooter stays the selected unit across a session swap (the hot-seat handoff back
    // from the defender's saves). Godot's ShootingController / ResolutionDock stay bound to active_shooter_id, so the
    // attacker still sees its Complete Shooting (or next weapon); with nothing selected the board hid it and a tap on
    // another unit re-selected past the unit, leaving it unshot (re-selectable).
    const shooter = F.activeShooter(session.state as Dict);
    const seat = Number(session.seat ?? 0);
    if (session.phase === F.Phase.SHOOTING && shooter !== '' && (!seat || Number(session.state.units?.[shooter]?.owner ?? 0) === seat)) this.selected = shooter;
    this.render();
  }

  // ------------------------------------------------------------------ view pan (a panel over the board: the phone's prompt)

  /** The view's vertical pan in board px (the SVG viewBox's y): 0 = the whole board from its top edge. */
  #pan = 0;
  /** How far the view can pan: the board height hidden under a covering panel at pan 0 (0: nothing covers it). */
  #maxPan = 0;
  /** Screen px per board px (the SVG's "meet" scale) at the last fit. */
  #scale = 1;
  #fitQueued = false;
  #panDrag: { x0: number; y0: number; lx: number; ly: number; moved: boolean } | null = null;
  /** The reveal key a manual pan was made under: the auto-reveal leaves the view alone until the key changes. */
  #userPan = '';
  /** Units a host asked to reveal (reveal()); [] = automatic. */
  #revealIds: string[] = [];

  /** Host -> board: bring these units into view above any panel covering the board (null / [] = automatic). */
  reveal(unitIds: readonly string[] | null): void {
    this.#revealIds = [...(unitIds ?? [])];
    this.#userPan = '';
    this.#queueFit();
  }

  /** The current view pan in board px (0 = none), for tests. */
  get viewPan(): number {
    return this.#pan;
  }

  #applyPan(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.#boardW <= 0) return;
    const W = this.#boardW;
    const H = this.#boardH;
    // zoomed (the camera): the viewBox is the board window W / z x H / z at (camX, camY); else the fit view, panned
    // (the zoomed window has the frame's aspect, so it fills the frame: no letterbox once zoomed in)
    const zf = this.#zoom !== 1 ? this.#frame() : null;
    if (zf) svg.setAttribute('viewBox', `${this.#camX} ${this.#camY} ${zf.r.width / (zf.s0 * this.#zoom)} ${zf.r.height / (zf.s0 * this.#zoom)}`);
    else svg.setAttribute('viewBox', `0 ${this.#pan} ${W} ${H}`);
    this.opts.board.dataset.pan = String(Math.round(this.#pan));
    this.opts.board.dataset.zoom = this.#zoom.toFixed(2);
  }

  // ------------------------------------------------------------------ view rotation (Main.rotate_board_view; rotate.ts)

  /** The view's rotation, clockwise (0 / 90 / 180 / 270): view only. */
  #rot: BoardRotation = 0;

  get viewRotation(): BoardRotation {
    return this.#rot;
  }

  /** Turn the view (view only: the state, actions and sync never see it); the camera starts fitted again. */
  setRotation(deg: number): void {
    const r = normRotation(deg);
    if (r === this.#rot) return;
    this.cancelDrag();
    this.#rot = r;
    this.#zoom = 1;
    this.#pan = 0;
    this.#userPan = '';
    this.opts.board.dataset.rot = String(r);
    this.render();
    this.#queueFit();
    console.log(`[board] view rotation ${r}°`);
  }

  /** A board point (px) in view coordinates (the camera's): the turned board's viewBox, or itself at rotation 0. */
  #toView(x: number, y: number): { x: number; y: number } {
    if (!this.#rot) return { x, y };
    const turned = this.#rot % 180 !== 0;
    return boardToView(this.#rot, turned ? this.#boardH : this.#boardW, turned ? this.#boardW : this.#boardH, x, y);
  }

  /**
   * The player's turn (Main.rotate_board_view(PI / 2): +90° clockwise, snapped to a quarter; the Board button, the
   * rotate_board key V): the view turns and the host hears it (onRotate).
   */
  rotateBoard(): void {
    this.setRotation(this.#rot + 90);
    this.opts.onRotate?.(this.#rot);
  }

  /** An action's key as bound now (a host's Settings may rebind it), e.g. 'V'; '' when unbound. */
  #keyName(id: string): string {
    return this.#keys.binding(id)?.key ?? '';
  }

  /** " (<key>)" for a tooltip, with its modifiers (Shift+V); '' when the action is unbound (GODOT DEFECT Y5-UI-V faithful: rotate_board). */
  #keyHint(id: string): string {
    const b = this.#keys.binding(id);
    return b === undefined || b.key === '' ? '' : ` (${keyDisplay(b)})`;
  }

  /** renderBoardSvg's markup with the host's svgAttrs on its root <svg>. */
  #withSvgAttrs(svg: string): string {
    const a = this.opts.svgAttrs;
    return a ? svg.replace(/^<svg\b/, `<svg ${a}`) : svg;
  }

  /** Where the board is drawn (and overlays go): the turned group, or the SVG itself at rotation 0. */
  #drawRoot(svg: Element): SVGGraphicsElement {
    return ((this.#rot ? svg.querySelector('g.w40k-rot') : null) ?? svg) as SVGGraphicsElement;
  }

  // ------------------------------------------------------------------ camera zoom (BoardCamera: wheel / pinch, +/- / Fit)

  /** The board's own size in px (the rendered viewBox's), the fit view's scale and the camera. */
  #boardW = 0;
  #boardH = 0;
  /** 1 = the fit view (Main's fit_view_board); up to MAX_ZOOM about a point (TouchInputAdapter pinch, the +/- buttons). */
  #zoom = 1;
  #camX = 0;
  #camY = 0;
  static readonly MAX_ZOOM = 6;
  /** BoardUIOptions.minZoom (at most 1). */
  get #minZoom(): number {
    return Math.min(1, Math.max(0.1, this.opts.minZoom ?? 1));
  }

  /** The camera zoom (1 = the whole board fitted). */
  get viewZoom(): number {
    return this.#zoom;
  }

  /** The svg's client rect and its "meet" letterbox offsets at the fit scale. */
  #frame(): { r: DOMRect; s0: number; ox: number; oy: number } | null {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.#boardW <= 0) return null;
    const r = svg.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    const s0 = Math.min(r.width / this.#boardW, r.height / this.#boardH);
    return { r, s0, ox: (r.width - this.#boardW * s0) / 2, oy: (r.height - this.#boardH * s0) / 2 };
  }

  /** Keep the zoomed window on the board (centred on an axis it is wider than). */
  #clampCam(): void {
    const f = this.#frame();
    if (!f) return;
    const w = f.r.width / (f.s0 * this.#zoom);
    const h = f.r.height / (f.s0 * this.#zoom);
    const W = this.#boardW;
    const H = this.#boardH + this.#maxPan;
    const k = Math.max(0, Number(this.opts.panMargin ?? 0) || 0);
    this.#camX = w >= W ? (W - w) / 2 : Math.max(-k * w, Math.min(W - w + k * w, this.#camX));
    this.#camY = h >= H ? (H - h) / 2 : Math.max(-k * h, Math.min(H - h + k * h, this.#camY));
  }

  /**
   * Zoom by `factor` keeping the board point under (clientX, clientY) where it is (BoardCamera zoom_at: the wheel, a
   * pinch about the fingers' centre, the +/- buttons about the view's centre). Back at 1 the fit view returns.
   */
  zoomAt(factor: number, clientX?: number, clientY?: number): void {
    const f = this.#frame();
    if (!f) return;
    const cx = clientX ?? f.r.left + f.r.width / 2;
    const cy = clientY ?? f.r.top + f.r.height / 2;
    const z0 = this.#zoom;
    const zr = Math.max(this.#minZoom, Math.min(BoardUI.MAX_ZOOM, z0 * factor));
    // back to exactly the fit view (1.25 * 0.8 rounding)
    const z1 = Math.abs(zr - 1) < 1e-6 ? 1 : zr;
    if (Math.abs(z1 - z0) < 1e-6) return;
    // the board point under (cx, cy) now: the fit view is letterboxed (ox, oy), the zoomed window fills the frame
    const bx = z0 !== 1 ? this.#camX + (cx - f.r.left) / (z0 * f.s0) : (cx - f.r.left - f.ox) / f.s0;
    const by = z0 !== 1 ? this.#camY + (cy - f.r.top) / (z0 * f.s0) : this.#pan + (cy - f.r.top - f.oy) / f.s0;
    this.#zoom = z1;
    this.#camX = bx - (cx - f.r.left) / (z1 * f.s0);
    this.#camY = by - (cy - f.r.top) / (z1 * f.s0);
    this.#clampCam();
    if (z1 === 1) {
      this.#zoom = 1;
      this.#pan = Math.max(0, Math.min(this.#maxPan, this.#camY));
    }
    this.#scale = f.s0 * this.#zoom;
    this.#userPan = this.#fitKey();
    this.#applyPan();
    this.#toolOverlays();
    this.#cameraEvent(z1 > z0 ? 'zoom_in' : 'zoom_out');
  }

  /**
   * The camera's input for a host (the tutorial's T1 checklist latches Godot's camera actions from real input):
   * a `w40k-camera` CustomEvent on the board host, detail { gesture: fit | fit_selection | zoom_in | zoom_out | pan_up | pan_down |
   * pan_left | pan_right, zoom }. pan_up = the view moves up the table (a finger dragged down).
   */
  #cameraEvent(gesture: string): void {
    const ev = typeof CustomEvent === 'function' ? new CustomEvent('w40k-camera', { detail: { gesture, zoom: this.#zoom } }) : null;
    if (ev) this.opts.board.dispatchEvent(ev);
  }

  /** Pan the camera by a screen-px drag (TouchInputAdapter's two-finger drag; one finger on empty board when zoomed). */
  panBy(dxClient: number, dyClient: number): void {
    const f = this.#frame();
    if (!f) return;
    if (this.#zoom === 1) {
      if (this.#maxPan <= 0) return;
      this.#pan = Math.max(0, Math.min(this.#maxPan, this.#pan - dyClient / f.s0));
    } else {
      this.#camX -= dxClient / (this.#zoom * f.s0);
      this.#camY -= dyClient / (this.#zoom * f.s0);
      this.#clampCam();
    }
    this.#userPan = this.#fitKey();
    this.#applyPan();
    if (Math.abs(dxClient) > 0.5 || Math.abs(dyClient) > 0.5) this.#cameraEvent(Math.abs(dyClient) >= Math.abs(dxClient) ? (dyClient > 0 ? 'pan_up' : 'pan_down') : dxClient > 0 ? 'pan_left' : 'pan_right');
  }

  // ------------------------------------------------------------------ the magnifier beside a dragging finger (loupe.ts)
  #lens = new TouchLens();
  /** From the finger to the centre of the model it picked up (CSS px): a forgiving tap starts beside it. */
  #lensOffset = { x: 0, y: 0 };

  /** A finger is moving a model or a measuring line now (not panning, not a tap yet). */
  #lensWanted(): boolean {
    if (this.#gesture || this.#panDrag || this.#box) return false;
    if (this.#drag?.moved || this.#ghostGrab || this.ruler.dragging || this.tape.isMeasuring) return true;
    if (this.#rdrag?.moved && this.#rdrag.onUnit) return true;
    return this.placing !== '' || (this.#move !== null && placedKind(this.#move.spec.kind));
  }

  #lensFollow(e: PointerEvent): void {
    const svg = this.opts.board.querySelector('svg') as SVGSVGElement | null;
    const m = svg?.getScreenCTM();
    if (!svg || !m || !this.#lensWanted()) return;
    const off = this.#drag ? this.#lensOffset : { x: 0, y: 0 };
    const v = new DOMPoint(e.clientX + off.x, e.clientY + off.y).matrixTransform(m.inverse());
    this.opts.board.dataset.fingerDrag = 'on';
    this.#lens.show(svg, this.#drawRoot(svg), { x: e.clientX, y: e.clientY, vx: v.x, vy: v.y, scale: Math.hypot(m.a, m.b) }, () => this.#dragReadout());
  }

  /** What the drag says beside its ghost: inches moved and left, a charge's roll, why it may not stop there. */
  #dragReadout(): string {
    const texts = this.opts.board.querySelectorAll('g.move-preview text, g.group-readout text, g.charge-readout text, g.ghost .ghost-reason');
    return [...new Set([...texts].map((t) => (t.textContent ?? '').trim()).filter((t) => t !== ''))].sort((a, b) => Number(/^\d/.test(b)) - Number(/^\d/.test(a))).slice(0, 3).join(' · ');
  }

  #lensOff(): void {
    delete this.opts.board.dataset.fingerDrag;
    this.#lens.hide();
  }

  // TouchInputAdapter (two fingers) and the wheel
  #touches = new Map<number, { x: number; y: number }>();
  /** The fingers of the two-finger gesture in progress (their moves / lifts never reach the board) and its baseline. */
  #gesture: { ids: Set<number>; cx: number; cy: number; dist: number } | null = null;

  #touchPair(): { cx: number; cy: number; dist: number } | null {
    const pts = [...this.#touches.values()].slice(0, 2);
    if (pts.length < 2) return null;
    return { cx: (pts[0].x + pts[1].x) / 2, cy: (pts[0].y + pts[1].y) / 2, dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) };
  }

  #touchDown(e: PointerEvent): void {
    if (e.pointerType !== 'touch' || (e.target as Element).closest?.('.touch-toolbar')) return;
    // the first finger of a new touch (isPrimary): nothing else is down, whatever lifts were missed (a lift over a node a
    // render replaced never reaches the board)
    if (e.isPrimary) {
      this.#touches.clear();
      if (this.#gesture) this.opts.board.dataset.gesture = '';
      this.#gesture = null;
    }
    this.#touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.#touches.size < 2 && !this.#gesture) return;
    e.stopImmediatePropagation();
    if (this.#gesture) {
      this.#gesture.ids.add(e.pointerId);
      return;
    }
    this.#lensOff();
    // TouchInputAdapter._begin_gesture: the second finger turns a pending one-finger action into a camera gesture
    if (this.#drag) this.cancelDrag();
    this.#panDrag = null;
    if (this.#box) this.#cancelBox();
    this.#rdrag = null;
    const pair = this.#touchPair()!;
    this.#gesture = { ids: new Set(this.#touches.keys()), ...pair };
    this.opts.board.dataset.gesture = 'on';
    console.info('[board] touch: two-finger gesture (pan / pinch-zoom)');
  }

  #touchMove(e: PointerEvent): void {
    if (e.pointerType !== 'touch' || !this.#touches.has(e.pointerId)) return;
    this.#touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = this.#gesture;
    if (!g || !g.ids.has(e.pointerId)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const pair = this.#touchPair();
    if (!pair) return;
    // TouchInputAdapter._on_drag (GESTURE): pan by the centroid's travel, zoom by the fingers' spread about it
    this.panBy(pair.cx - g.cx, pair.cy - g.cy);
    if (g.dist > 8 && pair.dist > 8) this.zoomAt(pair.dist / g.dist, pair.cx, pair.cy);
    Object.assign(g, pair);
  }

  #touchUp(e: PointerEvent): void {
    if (e.pointerType !== 'touch') return;
    this.#lensOff();
    this.#touches.delete(e.pointerId);
    const g = this.#gesture;
    if (!g || !g.ids.has(e.pointerId)) return;
    e.stopImmediatePropagation();
    g.ids.delete(e.pointerId);
    // the gesture ends with its last finger (a finger left down does not become a tap or a drag)
    if (g.ids.size === 0) {
      this.#gesture = null;
      this.opts.board.dataset.gesture = '';
    } else {
      const pair = this.#touchPair();
      if (pair) Object.assign(g, pair);
    }
  }

  /**
   * BoardCamera: the wheel zooms about the cursor (12% a notch). Main.gd _unhandled_input: during deployment placement
   * the wheel rotates the model being placed (DeploymentController; #deployWheel here) and does not also zoom the board
   * (`if deployment_controller.is_placing(): return`). A Ctrl+wheel (a trackpad pinch) is not a rotate: it still zooms.
   */
  #wheel(e: WheelEvent): void {
    if (e.ctrlKey && Math.abs(e.deltaY) < 1) return;
    if (this.deployDraft && !e.ctrlKey) return;
    e.preventDefault();
    this.zoomAt(e.deltaY < 0 ? 1.12 : 1 / 1.12, e.clientX, e.clientY);
  }

  // ------------------------------------------------------------------ touch toolbar (TouchInputAdapter._build_toolbar)

  #touchToolbarOn(): boolean {
    if (this.opts.touchToolbar !== undefined) return this.opts.touchToolbar;
    const win = this.opts.board.ownerDocument?.defaultView;
    return !!win?.matchMedia?.('(pointer: coarse)').matches;
  }

  /**
   * TouchInputAdapter._build_toolbar: buttons for the hotkeys a phone has no keys for. Godot's column (over the board's
   * left edge): ▾ (collapse), + / − (zoom), Fit, Board, Tape, ⟲ / ⟳, All, Multi, Undo, Info, R-tap, ?, Esc. Here a row
   * at the top of the board's panel (over the board it covered tokens near the edge: the Warboss in a board e2e):
   * +, −, Fit, Tape (T), LoS (a tap toggles the held-L overview), Info (I), Esc.
   * WEB DEVIATION (Z4, AI1 audit row 13): Godot's phone toolbar has no button for the other keyboard-only board tools,
   * so a phone could not reach them; they follow as toggles: Threat (Tab held: ThreatOverlay), Clear (Y), Vision
   * (Shift+L), Probe (X held: a tap on the board moves it), Rings (A), Grid (G), Hint (K, with the AI data).
   */
  #touchToolsHtml(): string {
    if (!this.#touchToolbarOn()) return '';
    const tools: Array<[string, string, string, boolean, boolean]> = [
      ['zoom-in', '+', 'Zoom in', false, this.#zoom >= BoardUI.MAX_ZOOM],
      ['zoom-out', '−', 'Zoom out', false, this.#zoom <= this.#minZoom],
      ['fit', 'Fit', 'Fit the whole board on screen', false, false],
      // TouchInputAdapter._build_toolbar: "Board" (rotate_board_view(PI / 2)), after Fit
      ...(this.opts.rotateButton === false ? [] : [['board-rotate', 'Board', `Rotate the board view 90°${this.#keyHint('rotate_board')}`, false, false] as (typeof tools)[number]]),
      ['tape', 'Tape', 'Measuring tape (tap again to close)', this.tape.measureModeActive, false],
      ['los', 'LoS', 'Line-of-sight overview (tap again to close)', this.losHeld, false],
      ['info', 'Info', "Open the selected unit's datasheet", this.datasheetUnit !== '', false],
      ['esc', 'Esc', 'Back / close dialog', false, false],
      ['threat', 'Threat', "Threat view: every enemy unit's shooting (yellow) and 12\" charge (red) reach (Tab held)", this.threatHeld, false],
      ['clear', 'Clear', 'Clear the measurements (Y)', false, this.tape.measurements.length === 0],
      ['vision', 'Vision', 'Vision map: what a unit can see (Shift+L)', this.visionPanel, false],
      ['probe', 'Probe', 'Line-of-sight probe: tap the board to see which models see that point (X held)', this.probeHeld, false],
      ['rings', 'Rings', 'Aura rings (A)', this.auraOn, false],
      ['grid', 'Grid', '1" grid (G)', this.gridOn, false],
      ...(this.opts.aiData ? [['hint', 'Hint', 'AI suggestion (K)', false, false] as (typeof tools)[number]] : []),
    ];
    const btn = ([id, text, tip, on, off]: (typeof tools)[number]): string =>
      `<button type="button" data-ui="touch-${id}" data-touch="${id}" title="${esc(tip)}"${on ? ' aria-pressed="true" class="on"' : ''}${off ? ' disabled' : ''} style="min-width:44px;min-height:40px;font-weight:600">${esc(text)}</button>`;
    return `<div id="touch-tools" class="touch-toolbar" role="toolbar" aria-label="Touch controls" style="display:flex;flex-wrap:wrap;gap:6px;margin:4px 0">${tools.map(btn).join('')}</div>`;
  }

  /** A toolbar button (TouchInputAdapter: trigger_action / _zoom_step / _tap_key), by id. */
  touchTool(id: string): void {
    console.info(`[board] touch toolbar: ${id}`);
    if (id === 'zoom-in') this.zoomAt(1.25);
    else if (id === 'zoom-out') this.zoomAt(1 / 1.25);
    else if (id === 'fit') this.fitBoard();
    else if (id === 'board-rotate') {
      this.rotateBoard();
      return;
    } else if (id === 'tape') this.tape.toggleMeasureMode();
    else if (id === 'los') this.setLosOverview(!this.losHeld);
    else if (id === 'info') this.datasheetUnit = this.datasheetUnit !== '' ? '' : this.selected && this.state.units?.[this.selected] ? this.selected : '';
    else if (id === 'esc') this.opts.board.ownerDocument.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    else if (id === 'threat') this.setThreat(!this.threatHeld);
    else if (id === 'clear') this.tape.clearAll();
    else if (id === 'vision') this.toggleVisionPanel();
    else if (id === 'probe') {
      // X held -> a toggle: the probe starts at the middle of the board in view, a tap on the board moves it there
      const on = !this.probeHeld;
      this.#probeByTap = on;
      const svg = this.opts.board.querySelector('svg') as SVGSVGElement | null;
      const r = svg?.getBoundingClientRect();
      const m = svg ? this.#drawRoot(svg).getScreenCTM() : null;
      const mid = on && r && m ? new DOMPoint(r.left + r.width / 2, r.top + r.height / 2).matrixTransform(m.inverse()) : null;
      this.setProbe(on, mid ? { x: mid.x, y: mid.y } : null);
    } else if (id === 'rings') this.setAuraRings(!this.auraOn);
    else if (id === 'grid') this.setGrid(!this.gridOn);
    else if (id === 'hint') {
      if (this.opts.aiData) void this.suggest();
      return;
    }
    this.render();
  }

  /** The LoS probe was turned on from the touch row: a tap on the board moves it (a phone has no cursor / X key). */
  #probeByTap = false;

  /** Main.fit_view_board ("Fit"): the whole board, the automatic reveal back in charge. */
  fitBoard(): void {
    this.#zoom = 1;
    this.#userPan = '';
    this.#pan = 0;
    this.#applyPan();
    this.#queueFit();
    this.#toolOverlays();
    this.#cameraEvent('fit');
  }

  #queueFit(): void {
    if (this.#fitQueued || typeof requestAnimationFrame !== 'function') return;
    this.#fitQueued = true;
    requestAnimationFrame(() => {
      this.#fitQueued = false;
      this.#fitView();
    });
  }

  /** What the automatic reveal is for: changes when the requested move / highlights / selection / phase change. */
  #fitKey(): string {
    return [this.session.phase, this.#move?.spec.unitId ?? '', this.highlights.join(','), this.#revealIds.join(','), this.selected].join('|');
  }

  /** The units the view should show: the host's reveal() list, else a requested move's unit, else the highlights, else the selection, else the units the engine offers actions to now. */
  #revealTargets(): string[] {
    if (this.#revealIds.length) return this.#revealIds;
    if (this.#move) return [this.#move.spec.unitId];
    if (this.highlights.length) return this.highlights;
    if (this.selected) return [this.selected];
    const seat = this.session.seat;
    const out = new Set<string>();
    for (const a of this.available().actions) {
      const u = actionUnit(a);
      if (u && this.state.units?.[u] && (!seat || Number(this.state.units[u].owner) === seat)) out.add(F.actingUnit(this.state, u));
    }
    return [...out];
  }

  /**
   * Fit the view to what covers the board (Y6's phone fight e2e: the prompt panel sat over the lower board, and the
   * unit to tap / drag was under it, with no way to pan). The covered height is found with elementFromPoint (any host
   * element over the SVG); the view then pans (the viewBox's y) so the reveal targets sit above it. A drag on empty
   * board pans by hand within the same range.
   */
  #fitView(): void {
    // never under a drag (the dragged unit / the view would jump); the drop's render fits again
    if (this.#drag || this.#panDrag || this.#rdrag || this.#box) return;
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.#boardW <= 0 || typeof document === 'undefined' || !document.elementFromPoint) return;
    const W = this.#boardW;
    const H = this.#boardH;
    const r = svg.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    const scale = Math.min(r.width / W, r.height / H);
    // the camera is the player's while zoomed (the automatic reveal waits for Fit)
    if (this.#zoom !== 1) {
      this.#scale = scale * this.#zoom;
      return;
    }
    const offX = (r.width - W * scale) / 2;
    const boardTop = r.top + (r.height - H * scale) / 2;
    const boardBottom = Math.min(boardTop + H * scale, typeof window !== 'undefined' ? window.innerHeight : Infinity);
    // the lowest screen y that is still the board in the column at screen x (anything else above the SVG covers it)
    // a screen point shows the board, or something the host put over it (cover.ts)
    const probe = (x: number, y: number): boolean => {
      const hit = document.elementFromPoint(x, y);
      // (a host's small floating button is no cover: the view would pan away from it)
      return !hit || svg.contains(hit) || hit === this.opts.board || hit.closest('[data-board-float]') !== null;
    };
    // the board under a full overlay (the game's in-game Settings menu): nothing to fit against, the camera stays
    const cols = [0.1, 0.3, 0.5, 0.7, 0.9].map((fx) => r.left + r.width * fx);
    // (a page header over the board's top edge, e.g. the calc's sticky tabs on a phone, is not a full overlay: cover.ts)
    if (boardUnderOverlay(probe, cols, Math.max(boardTop, r.top, 0), boardBottom)) {
      console.debug('[board] fit skipped: the board is under a full overlay');
      return;
    }
    const tops = new Map<number, number>();
    const visibleAt = (x: number): number => {
      const key = Math.round(x / 16);
      const hit0 = tops.get(key);
      if (hit0 !== undefined) return hit0;
      const cover = coverTop(probe, x, boardTop, boardBottom);
      tops.set(key, cover);
      return cover;
    };
    this.#scale = scale;
    this.#maxPan = Math.max(0, ...[0.1, 0.3, 0.5, 0.7, 0.9].map((fx) => (boardBottom - visibleAt(r.left + r.width * fx)) / scale));
    if (this.#maxPan < 1) {
      this.#maxPan = 0;
      if (this.#pan !== 0) {
        this.#pan = 0;
        this.#applyPan();
      }
      return;
    }
    const key = this.#fitKey();
    if (this.#userPan !== '' && this.#userPan === key) return;
    this.#userPan = '';
    // the pan that lifts every target model above what covers its own column (the lowest one decides)
    let pan = 0;
    const margin = 12 / scale;
    for (const u of this.#revealTargets()) {
      for (const id of [u, ...F.attachedCharacters(this.state, u)]) for (const m of (this.state.units?.[id]?.models ?? []) as Dict[]) {
        if (!m || m.alive === false || !m.position) continue;
        const rad = (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
        // (a turned view: the model's place in view coordinates)
        const vp = this.#toView(Number(m.position.x), Number(m.position.y));
        const x = r.left + offX + vp.x * scale;
        if (x < r.left || x > r.right) continue;
        const need = vp.y + rad + margin - (visibleAt(x) - boardTop) / scale;
        pan = Math.max(pan, need);
      }
    }
    pan = Math.min(pan, this.#maxPan);
    if (Math.abs(pan - this.#pan) > 0.5) {
      this.#pan = pan;
      this.#applyPan();
    }
  }

  /** Host -> board: extra highlights (null / [] clears). */
  setHighlights(unitIds: readonly string[] | null): void {
    const next = [...(unitIds ?? [])];
    if (next.join(',') === this.highlights.join(',')) return;
    this.highlights = next;
    // a highlight is a board-only change (ui-kit's hover over / out of a stratagem or a unit row): the panel keeps its
    // nodes when its markup is unchanged, so the button under the pointer is never replaced between the pointer
    // reaching it and the press (W13 follow-up to GX-charge-u-no-declare-charge-button-after-a-target)
    this.#keepSamePanel = true;
    try {
      this.render();
    } finally {
      this.#keepSamePanel = false;
    }
  }

  // ------------------------------------------------------------------ host-requested moves (ui-kit 'board' prompts)

  /** Start (spec) or end (null) a host-requested move: drags / placement then only draft positions (onDraft), nothing is dispatched. */
  beginMove(spec: BoardMoveSpec | null): void {
    this.#move = spec ? { spec, draft: {}, live: null } : null;
    this.#fightRot = {};
    this.#fightLast = '';
    this.#frot = null;
    if (spec) this.selected = spec.unitId;
    this.placing = '';
    this.#draft = null;
    this.#draftStep = null;
    this.#lift = null;
    // a reserves set-up ('reinforcement': ui-kit's Rapid Ingress card) runs the per-model arrival draft, as Godot's
    // Main._begin_rapid_ingress_placement -> DeploymentController reinforcement mode; each draft goes to the host
    // (onDraft), whose Confirm sends spec.action(draft)
    // a disembark (DisembarkController) is set up the same way: one model per click
    if ((spec?.kind === 'reinforcement' && DD.ARRIVAL_PER_MODEL) || spec?.kind === 'disembark') this.placing = spec.unitId;
    this.render();
    this.opts.onDraft?.(spec ? {} : null);
  }

  /**
   * A placement (deployment, a reserves arrival) ends with the phase it was started in: Godot's DeploymentController /
   * reinforcement mode is torn down at the phase change, so a half-placed arrival left in Movement must not carry into
   * Charge, where select() would refuse every other unit ("Undo the placed models before switching units").
   */
  #endStalePlacement(): void {
    if (!this.placing) {
      this.#placingSeen = null;
      return;
    }
    const phase = this.session.phase;
    const seen = this.#placingSeen;
    if (seen && seen.unit === this.placing && seen.phase !== phase) {
      console.info(`[board] placement of ${this.placing} ended with phase ${seen.phase} (now ${phase})`);
      this.placing = '';
      this.#placeAt = null;
      this.#draft = null;
      this.#draftStep = null;
      this.#lift = null;
      this.#placingSeen = null;
      if (this.error === 'Undo the placed models before switching units') this.error = '';
      return;
    }
    this.#placingSeen = { unit: this.placing, phase };
  }

  /** The host's 'reinforcement' / 'disembark' move, set up model by model through the board's per-model draft. */
  #hostArrival(): boolean {
    const m = this.#move;
    return !!m && (m.spec.kind === 'reinforcement' || m.spec.kind === 'disembark') && this.placing === m.spec.unitId && this.deployDraft !== null;
  }

  /** The host spec's own verdict on the whole draft (the engine's CONFIRM_DISEMBARK / reserves check). */
  #hostVerdictHtml(): string {
    const m = this.#move;
    if (!m) return '';
    const v = m.spec.validate(m.draft);
    return `<span id="deploy-host-verdict" data-valid="${v.valid}" class="${v.valid ? 'hint' : 'bad'}">${v.valid ? 'legal' : esc(v.errors[0] ?? 'not legal')}</span>`;
  }

  /** The unit being placed is the host's disembark. */
  #hostDisembark(): boolean {
    const m = this.#move;
    return !!m && m.spec.kind === 'disembark' && this.placing === m.spec.unitId;
  }

  /** The arrival draft as the host's BoardDraft (model index -> {x, y}); hands it over when it changed. */
  #syncHostArrival(): void {
    const m = this.#move;
    const d = this.deployDraft;
    if (!m || !d || !this.#hostArrival()) return;
    const out: BoardDraft = {};
    if (d.disembark) {
      // CONFIRM_DISEMBARK payload.positions by model index (ui-kit's disembark BoardMove)
      d.slots.forEach((sl, i) => {
        const q = d.positions[i];
        if (q) out[String(sl.modelIdx)] = { x: q.x, y: q.y };
      });
    } else {
      const a = DD.draftAction(d, this.state);
      ((a.model_positions ?? []) as Array<{ x: number; y: number } | null>).forEach((q, i) => {
        if (q) out[String(i)] = { x: q.x, y: q.y };
      });
    }
    if (JSON.stringify(out) === JSON.stringify(m.draft)) return;
    m.draft = out;
    m.live = null;
    this.opts.onDraft?.({ ...out });
  }

  /**
   * Cancel the host-requested placed move (DisembarkController.cancel_placement: Escape, or the host's unit
   * switch): the host is told (onMoveCancel) and the move ends. False when there is none to cancel.
   */
  cancelMove(): boolean {
    const m = this.#move;
    if (!m || !placedKind(m.spec.kind)) return false;
    this.#ghostGrab = null;
    this.beginMove(null);
    this.opts.onMoveCancel?.(m.spec);
    return true;
  }

  /** The current draft of a host-requested move (null when none). */
  draft(): BoardDraft | null {
    return this.#move ? { ...this.#move.draft } : null;
  }

  /**
   * Replace the host-requested move's whole draft (PileInDialog "Auto Pile In": FightController
   * _load_ai_fight_movements_into_preview; `{}` = Reset Positions). Returns the spec's verdict on it.
   */
  loadMoveDraft(draft: BoardDraft): { valid: boolean; errors: string[] } {
    const m = this.#move;
    if (!m) return { valid: false, errors: ['no board move requested'] };
    m.draft = { ...draft };
    m.live = null;
    this.render();
    this.opts.onDraft?.(this.#out(m));
    return m.spec.validate(this.#out(m));
  }

  /** Draft a move by (dx, dy) of the unit (or `only` its models) — the drag path, also for tests. */
  draftMove(dx: number, dy: number, only: ReadonlySet<string> | null = null): { valid: boolean; errors: string[] } {
    const m = this.#move;
    if (!m) return { valid: false, errors: ['no board move requested'] };
    m.draft = this.#draftWith(dx, dy, only);
    m.live = null;
    this.render();
    this.opts.onDraft?.(this.#out(m));
    return m.spec.validate(this.#out(m));
  }

  /** Disembark / reserves set-up ('reinforcement'): place the formation centred at (x, y). */
  draftPlace(x: number, y: number): { valid: boolean; errors: string[] } {
    const m = this.#move;
    if (!m) return { valid: false, errors: ['no board move requested'] };
    m.draft = this.#placeDraft(x, y);
    m.live = null;
    this.render();
    this.opts.onDraft?.(this.#out(m));
    return m.spec.validate(this.#out(m));
  }

  /** Stop waiting for a long-press (the finger moved or lifted first). */
  #endHold(): void {
    if (this.#holdTimer !== null) clearTimeout(this.#holdTimer);
    this.#holdTimer = null;
  }

  /** The placed draft's model under board point `p` (a placed move: disembark / reinforcement), or ''. */
  #placedDraftKeyAt(p: { x: number; y: number }): string {
    const m = this.#move;
    if (!m || !placedKind(m.spec.kind)) return '';
    for (const [k, q] of Object.entries(m.draft)) {
      const model = this.state.units?.[m.spec.unitId]?.models?.[Number(k)];
      if (model && Math.hypot(q.x - p.x, q.y - p.y) <= footprintPx(model)) return k;
    }
    return '';
  }

  /** Move one placed ghost model (draft key `key`) to (x, y): the per-model fix after the click placement (gap 7). */
  draftModel(key: string, x: number, y: number): { valid: boolean; errors: string[] } {
    const m = this.#move;
    if (!m || !(key in m.draft)) return { valid: false, errors: ['no such drafted model'] };
    m.draft = { ...m.draft, [key]: { x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100 } };
    m.live = null;
    this.render();
    this.opts.onDraft?.(this.#out(m));
    return m.spec.validate(this.#out(m));
  }

  #draftWith(dx: number, dy: number, only: ReadonlySet<string> | null): BoardDraft {
    const m = this.#move!;
    if (m.spec.kind === 'pile_in' || m.spec.kind === 'consolidate') {
      // gap sweep rows 60 / 61 (FightController): locked models stay, the drag holds inside the cap, a single model snaps
      const pc = this.#fightMove() ? fightPivotCosts(this.session.ctx, this.state, m.spec.unitId, this.#fightRot) : null;
      const legal = (ddx: number, ddy: number, o: ReadonlySet<string> | null): boolean => m.spec.validate(this.#out(m, this.#draftAt(ddx, ddy, o))).valid;
      const adj = fightDragAdjust(this.session.ctx, this.state, m.spec.unitId, m.spec.kind, m.draft, dx, dy, only, pc, legal);
      dx = adj.dx;
      dy = adj.dy;
      only = adj.only;
      this.fightDrag = adj;
    }
    return this.#draftAt(dx, dy, only);
  }

  /** The fight draft with the models of `only` (null: the unit) moved by (dx, dy) from where they are drafted / stand. */
  #draftAt(dx: number, dy: number, only: ReadonlySet<string> | null): BoardDraft {
    const m = this.#move!;
    const type = m.spec.kind === 'consolidate' ? 'CONSOLIDATE' : 'PILE_IN';
    const moved = F.fightMoveAction(this.state, type, m.spec.unitId, dx, dy, only).movements as BoardDraft;
    const out: BoardDraft = { ...m.draft };
    for (const k of Object.keys(moved)) out[k] = m.draft[k] ? { x: m.draft[k].x + dx, y: m.draft[k].y + dy } : moved[k];
    return out;
  }

  #placeDraft(x: number, y: number): BoardDraft {
    const m = this.#move!;
    // a reserves set-up: the arrival formation (along the edge for Strategic Reserves), as the board's own reserves placement
    // a disembark: the click formation fitted wholly within range of the hull (parity gap 7, disembark-fit.ts)
    const pos = m.spec.kind === 'reinforcement' ? arrivalPositions(this.state, m.spec.unitId, x, y) : disembarkFitPositions(this.state, m.spec.unitId, x, y, m.spec.maxInches ?? 3);
    return Object.fromEntries(pos.map((p, i) => [String(i), p]));
  }

  /** The drafted models as a ghost (green / red with the spec's errors). */
  #draftGhost(): void {
    const m = this.#move;
    const svg = this.opts.board.querySelector('svg');
    if (!m || !svg) return;
    svg.querySelector('g.ghost.draft')?.remove();
    svg.querySelector('g.disembark-range')?.remove();
    // parity #11 (row 65): DisembarkController._draw_range_indicator — the transport's base + the set-up range, under the ghosts
    if (m.spec.kind === 'disembark') {
      const rg = document.createElementNS(SVGNS, 'g');
      rg.innerHTML = disembarkRangeSvg(disembarkRangePoints(this.state, m.spec.unitId, m.spec.maxInches ?? 3), String(this.state.units?.[m.spec.unitId]?.embarked_in ?? ''));
      const units = svg.querySelector('g.units');
      if (rg.firstElementChild && units?.parentNode) units.parentNode.insertBefore(rg.firstElementChild, units.nextSibling);
    }
    const draft0 = m.live ?? m.draft;
    // the fight draft: a model turned where it stands is drawn too (FightController._apply_pile_in_rotation redraws its token)
    const turned = this.#fightMove() ? this.#fightRot : {};
    const draft: BoardDraft = { ...draft0 };
    for (const k of Object.keys(turned)) {
      if (draft[k]) continue;
      const r = fightDraftModel(this.state, m.spec.unitId, k);
      if (r?.model.position) draft[k] = { x: Number(r.model.position.x), y: Number(r.model.position.y) };
    }
    const keys = Object.keys(draft);
    if (keys.length === 0) return;
    const v = m.spec.validate(this.#out(m, draft0));
    const colour = v.valid ? '#1ea84a' : '#e01e1e';
    const parts: string[] = [];
    // a reserves set-up (Main._begin_rapid_ingress_placement -> _show_deep_strike_exclusion): the no-go discs, as the board's own reserves placement
    if (m.spec.kind === 'reinforcement') {
      for (const b of reinforcementExclusionBubbles(this.state as never, m.spec.unitId)) {
        parts.push(`<circle class="exclusion" data-kind="${esc(b.kind)}" cx="${b.center.x}" cy="${b.center.y}" r="${b.radius_px}" fill="#e01e1e" fill-opacity="0.035" stroke="#e01e1e" stroke-opacity="0.3" stroke-width="2"/>`);
      }
    }
    for (const k of keys) {
      const sep = k.indexOf(':');
      const uid = sep < 0 ? m.spec.unitId : k.slice(0, sep);
      const idx = Number(sep < 0 ? k : k.slice(sep + 1));
      const model = this.state.units?.[uid]?.models?.[idx];
      if (!model) continue;
      const rot = k in turned ? turned[k] : Number(model.rotation ?? 0);
      const deg = (rot * 180) / Math.PI;
      const tr = deg !== 0 ? ` rotate(${deg.toFixed(2)})` : '';
      parts.push(`<g class="ghost-model" data-key="${esc(k)}"${k in turned ? ` data-rot="${deg.toFixed(0)}"` : ''} transform="translate(${draft[k].x} ${draft[k].y})${tr}">${baseShape(baseView(model), `fill="${colour}" fill-opacity="0.45" stroke="${colour}" stroke-width="3"`)}</g>`);
    }
    if (!v.valid && v.errors.length) {
      const first = draft[keys[0]];
      const reason = v.errors.join(', ');
      parts.push(`<text class="ghost-reason" data-reason="${esc(reason)}" x="${first.x}" y="${first.y - 50}" font-family="sans-serif" font-size="26" font-weight="700" fill="#e01e1e" stroke="#fff" stroke-width="5" paint-order="stroke">${esc(reason.length > 90 ? `${reason.slice(0, 88)}…` : reason)}</text>`);
    }
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', `ghost draft ${v.valid ? 'legal' : 'illegal'}`);
    g.setAttribute('data-unit', m.spec.unitId);
    g.setAttribute('data-valid', String(v.valid));
    g.setAttribute('pointer-events', 'none');
    g.innerHTML = parts.join('');
    this.#drawRoot(svg).appendChild(g);
  }

  // ------------------------------------------------------------------ deployment

  /** Start placing an undeployed unit (its formation follows the pointer). */
  startPlacing(unitId: string, placementType = ''): void {
    this.placing = unitId;
    this.placementType = placementType;
    this.selected = unitId;
    this.#placeAt = null;
    this.#draft = null;
    this.#draftStep = null;
    this.#lift = null;
    this.error = '';
    this.render();
  }

  /** The per-model draft while a unit is being deployed (null: none, or a reserves arrival, still set up as a formation). */
  get deployDraft(): DD.DeployDraft | null {
    if (!this.placing) return null;
    const arriving = this.placingReinforcement();
    if (arriving && !DD.ARRIVAL_PER_MODEL) return null;
    // a placement started elsewhere than startPlacing ("Deploy as 10", a host setting placing): a fresh draft
    const disembarking = this.#hostDisembark();
    if (!this.#draft || this.#draft.unitId !== this.placing || !!this.#draft.arrival !== (arriving && !disembarking) || !!this.#draft.disembark !== disembarking) {
      this.#draft = this.#freshDraft();
      this.#draftStep = null;
      this.#lift = null;
    }
    return this.#draft;
  }

  /** begin_deploy / Main._place_reinforcement_unit: the empty draft for the unit being placed. */
  #freshDraft(): DD.DeployDraft {
    if (this.#hostDisembark()) return DD.newDisembarkDraft(this.state, this.placing, this.#move?.spec.maxInches ?? 3);
    return this.placingReinforcement() ? DD.newArrivalDraft(this.state, this.placing, this.#placementTypeFor()) : DD.newDeployDraft(this.state, this.placing);
  }

  /** The deploy formation of the unit being placed (Main._on_formation_mode_changed -> set_formation_mode). */
  get deployMode(): DD.DeployMode {
    return this.#draft && this.#draft.unitId === this.placing ? this.#draft.mode : DD.DEFAULT_DEPLOY_MODE;
  }

  setDeployMode(mode: DD.DeployMode): void {
    if (!this.placing) return;
    const d = this.deployDraft;
    if (!d) return;
    this.#draft = DD.withMode(d, mode);
    this.#draftStep = null;
    this.#lift = null;
    this.render();
  }

  /** try_place_at / try_place_formation_at: the next model(s) at (x, y) board px, into the draft (nothing is dispatched). */
  placeModelAt(x: number, y: number): Verdict {
    const d = this.deployDraft;
    if (!d) return { valid: false, reason: 'no per-model placement in progress', failedAt: -1 };
    const { step } = this.#stepAt(d, x, y);
    const v = DD.judgeStep((a) => this.session.validate(a), this.state, d, step);
    if (!v.valid) {
      this.#draftStep = { step, verdict: v };
      this.error = v.reason || 'Formation placement is not legal here';
      this.render();
      return { valid: false, reason: this.error, failedAt: 0 };
    }
    this.#draft = DD.placeStep(d, step);
    this.#draftStep = null;
    this.error = DD.coherencyWarning(DD.coherencyStatus(this.state, this.#draft));
    this.render();
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** undo_last_model (Ctrl+Z / Undo): false when nothing is placed. */
  undoDeployModel(): boolean {
    const d = this.deployDraft;
    const u = d ? DD.undoLast(d) : null;
    if (!u) return false;
    this.#draft = u;
    this.#draftStep = null;
    this.#lift = null;
    this.error = '';
    this.render();
    return true;
  }

  /** reset_unit (Reset): every placed model comes back; the unit stays picked, the formation back to the default. */
  resetDeploy(): void {
    if (!this.deployDraft) return;
    this.#draft = this.#freshDraft();
    this.#draftStep = null;
    this.#lift = null;
    this.error = '';
    this.render();
  }

  /** _rotate_active_ghost (Q / E): the next model's facing, or the formation's. */
  rotateDeployGhost(angle: number): void {
    const d = this.deployDraft;
    if (!d) return;
    // a lifted model turns, not the next one (_rotate_active_ghost: the lift takes priority)
    if (this.#lift) this.#lift.rot += angle;
    else this.#draft = DD.rotateGhost(this.state, d, angle);
    if (this.#placeAt) this.#draftHover(this.#placeAt.x, this.#placeAt.y);
    else this.render();
  }

  /** confirm() -> _complete_deployment: one DEPLOY_UNIT with every placed model (refused while out of coherency). */
  confirmDeploy(): Verdict {
    const d = this.deployDraft;
    if (!d) return { valid: false, reason: 'no per-model placement in progress', failedAt: -1 };
    if (DD.placedCount(d) < d.positions.length) return { valid: false, reason: 'place every model first', failedAt: -1 };
    // the host's reserves set-up: its prompt's Confirm sends spec.action(draft), not the board
    if (this.#hostArrival()) return { valid: false, reason: 'confirm the set-up in the prompt', failedAt: -1 };
    const st = DD.coherencyStatus(this.state, d);
    if (!DD.draftCoherent(st)) {
      // DeploymentController.confirm: nothing is sent; _show_toast(_coherency_failure_message(), RED) -> ToastManager.show_error
      this.error = DD.coherencyFailureMessage(st);
      console.warn(`[board] ${this.error}`);
      this.render();
      this.#toast(this.error, 'error', ERROR_TOAST_MS);
      return { valid: false, reason: this.error, failedAt: 0 };
    }
    const unit = d.unitId;
    const out = this.runAll([DD.draftAction(d, this.state)]);
    if (out.valid) {
      this.placing = '';
      this.#placeAt = null;
      this.#draft = null;
      this.#draftStep = null;
      this.#lift = null;
      this.selected = '';
    }
    this.last = out.valid ? null : { unitId: unit, dx: 0, dy: 0, verdict: out, dispatched: false };
    this.render();
    return out;
  }

  /**
   * The unit card while a unit is being placed: Main._setup_formation_ui's "Deploy Formation:" toggles, and in Single /
   * Spread / Tight update_unit_card_buttons' "Models: p/t" with Undo / Reset (a model is down) and Confirm Deploy (all
   * are), the amber coherency banner (_on_coherency_warning_changed) and the rotate / undo keys.
   */
  #deployingHtml(): string {
    const mode = this.deployMode;
    const modes = DD.DEPLOY_MODES.map((m) => `<button data-ui="deploy-mode" data-mode="${m.mode}" aria-pressed="${m.mode === mode}"${m.mode === mode ? ' class="on"' : ''}>${esc(m.label)}</button>`).join(' ');
    // a disembark places one model per click (DisembarkController has no formations)
    const head = this.#hostDisembark() ? '' : `<div id="deploy-formation" class="bp-btns"><b>Deploy Formation</b> ${modes}</div>`;
    const d = this.deployDraft;
    if (!d) return `${head}<b>Placing</b> — move over your deployment zone, click to deploy. <button data-ui="cancel-place">Cancel</button>`;
    const placed = DD.placedCount(d);
    const total = d.positions.length;
    const warn = DD.coherencyWarning(DD.coherencyStatus(this.state, d));
    // rotate_left / rotate_right on screen (Godot: Q / E, the wheel, the pad's R3+LB/RB): a phone has no keys
    const turn = placed < total || this.#lift ? '<button data-ui="deploy-rotate" data-dir="-1" id="deploy-rotate-left" title="Rotate 15° left (Q)">⟲ 15°</button> <button data-ui="deploy-rotate" data-dir="1" id="deploy-rotate-right" title="Rotate 15° right (E)">⟳ 15°</button>' : '';
    const btns = [
      turn,
      placed > 0 ? '<button data-ui="deploy-undo" id="deploy-undo" title="Undo the last model (Ctrl+Z)">Undo</button>' : '',
      placed > 0 ? '<button data-ui="deploy-reset" id="deploy-reset">Reset</button>' : '',
      placed === total ? (this.#hostArrival() ? `<span class="hint" id="deploy-confirm-host">every model is down — confirm in the prompt</span> ${this.#hostVerdictHtml()}` : '<button data-ui="deploy-confirm" id="deploy-confirm">Confirm Deploy</button>') : '',
      '<button data-ui="cancel-place">Cancel</button>',
    ].filter(Boolean).join(' ');
    // ModelTypePickerPanel: one button per model type with its placed / total count, the picked one highlighted
    const types = d.picker ? DD.draftTypes(this.state, d) : [];
    const picker = types.length ? `<div id="deploy-types" class="bp-btns"><b>Place</b> ${types.map((t) => `<button data-ui="deploy-type" data-type="${esc(t.type)}" aria-pressed="${t.type === d.pickedType}"${t.type === d.pickedType ? ' class="on"' : ''}${t.placed === t.total ? ' disabled' : ''}>${esc(t.label)} ${t.placed}/${t.total}</button>`).join(' ')}</div>` : '';
    const waiting = d.picker && d.mode === 'SINGLE' && d.pickedType === '' && placed < total;
    const hint = waiting ? 'pick which models to place next' : this.#lift
      ? `moving model ${this.#lift.index + 1} — click to put it down (Q / E rotate; Esc / right-click: leave it where it was)`
      : `${placed < total ? (d.mode === 'SINGLE' ? 'click to place the next model (Q / E rotate)' : `click to place ${Math.min(DD.FORMATION_SIZE, total - placed)} models (Q / E rotate)`) : 'every model is down — Confirm Deploy'}${placed > 0 ? '; Shift+click (tap) a placed model to move it' : ''}`;
    return `${head}${picker}<div id="deploy-models" data-placed="${placed}" data-total="${total}"><b>Placing</b> — Models: ${placed}/${total} · ${esc(hint)}</div>${warn ? `<div id="coherency-banner" class="warn">WARNING ${esc(warn)}</div>` : ''}<div class="bp-btns">${btns}</div>`;
  }

  /** DeploymentController._unhandled_input: rotate_left / rotate_right (Q / E, 15°), undo_deployment (Ctrl+Z) while placing per model. */
  #wheelAcc = 0;

  /**
   * The wheel while placing (Godot: one ROTATE_STEP per wheel notch, up = +15°, down = -15°; the lifted model first).
   * A notch is one line-mode event or 50 px of pixel-mode delta (a trackpad's small deltas add up instead of spinning).
   */
  #deployWheel(e: WheelEvent): void {
    if (!this.deployDraft || e.ctrlKey) return;
    e.preventDefault();
    if (e.deltaMode !== 0) this.#wheelAcc = Math.sign(e.deltaY) * 50;
    else this.#wheelAcc += e.deltaY;
    while (Math.abs(this.#wheelAcc) >= 50) {
      const down = this.#wheelAcc > 0;
      this.#wheelAcc -= down ? 50 : -50;
      this.rotateDeployGhost(down ? -DD.ROTATE_STEP : DD.ROTATE_STEP);
    }
  }

  #deployKeyDown(e: KeyboardEvent): boolean {
    if (!this.deployDraft || e.altKey || e.repeat) return false;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return false;
    if (e.key === 'Escape' && this.#lift) {
      this.cancelDeployLift();
      // the board's in-progress tool took Escape: the game app's Escape -> in-game Settings (Main._run_pause_menu_cascade)
      // stands down for a prevented key, so one Escape does not also open Settings over the board
      e.preventDefault();
      return true;
    }
    if (this.#keys.is(e, 'undo_deployment')) {
      if (this.undoDeployModel()) e.preventDefault();
      return true;
    }
    if (e.ctrlKey || e.metaKey) return false;
    if (this.#keys.is(e, 'rotate_left') || this.#keys.is(e, 'rotate_right')) {
      this.rotateDeployGhost(this.#keys.is(e, 'rotate_left') ? -DD.ROTATE_STEP : DD.ROTATE_STEP);
      return true;
    }
    return false;
  }

  /** The model-type picker (ModelTypePickerPanel, MA-19): place this type next (a bodyguard's models or its leader). */
  pickDeployType(type: string): void {
    const d = this.deployDraft;
    if (!d || !d.picker) return;
    this.#draft = DD.pickType(d, type);
    this.#draftStep = null;
    this.render();
    if (this.#placeAt) this.#draftHover(this.#placeAt.x, this.#placeAt.y);
  }

  /** The placed model picked up to move ({index, rotation}), or null. */
  get deployLift(): { index: number; rotation: number } | null {
    return this.#lift && this.deployDraft ? { index: this.#lift.index, rotation: this.#lift.rot } : null;
  }

  /** _start_model_repositioning: pick placed model `index` up (Shift+click; a tap on a touch screen), at its current facing. */
  liftDeployModel(index: number): boolean {
    const d = this.deployDraft;
    if (!d || this.#lift || d.positions[index] == null) return false;
    this.#lift = { index, rot: d.rotations[index] ?? 0 };
    this.#draftStep = null;
    this.error = '';
    this.render();
    if (this.#placeAt) this.#draftHover(this.#placeAt.x, this.#placeAt.y);
    return true;
  }

  /** _end_model_repositioning: put the lifted model down at (x, y) when legal there ("Invalid position for repositioning": it goes back). */
  dropDeployModel(x: number, y: number): Verdict {
    const d = this.deployDraft;
    const l = this.#lift;
    if (!d || !l) return { valid: false, reason: 'no model lifted', failedAt: -1 };
    const { step } = this.#stepAt(d, x, y);
    const v = DD.judgeStep((a) => this.session.validate(a), this.state, d, step);
    this.#lift = null;
    this.#draftStep = null;
    if (v.valid) {
      this.#draft = DD.repositionModel(d, l.index, { x, y }, l.rot);
      this.error = DD.coherencyWarning(DD.coherencyStatus(this.state, this.#draft));
    } else this.error = `Invalid position for repositioning${v.reason ? ` (${v.reason})` : ''}`;
    this.render();
    return v.valid ? { valid: true, reason: '', failedAt: -1 } : { valid: false, reason: this.error, failedAt: 0 };
  }

  /** _cancel_model_repositioning (right-click / Escape): the lifted model stays where it was. */
  cancelDeployLift(): void {
    if (!this.#lift) return;
    this.#lift = null;
    this.#draftStep = null;
    this.render();
  }

  /** The draft's ghost(s) at the pointer, judged by the engine. */
  #draftHover(x: number, y: number): void {
    const d = this.deployDraft;
    if (!d) return;
    const l = this.#lift;
    void l;
    const { step, origin } = this.#stepAt(d, x, y);
    this.#clampOrigin = origin;
    this.#draftStep = { step, verdict: step.indices.length ? DD.judgeStep((a) => this.session.validate(a), this.state, d, step) : null };
    this.#draftOverlay();
  }

  /**
   * What a click at (x, y) places — the lifted model, the next model or the next formation — held outside the exclusion
   * zone when the clamp applies (DeploymentController._process / try_place_at / try_place_formation_at /
   * _end_model_repositioning all go through the same clamp, so preview and drop agree). `origin`: the pointer when held.
   */
  #stepAt(d: DD.DeployDraft, x: number, y: number): { step: DD.DeployStep; origin: DD.V | null } {
    const l = this.#lift;
    const step = l ? DD.liftStep(d, l.index, { x, y }, l.rot) : DD.nextStep(this.state, d, { x, y });
    const bubbles = this.#clampBubbles(d);
    if (!bubbles || step.indices.length === 0) return { step, origin: null };
    const judge = (st: DD.DeployStep): boolean => DD.judgeStep((a) => this.session.validate(a), this.state, d, st).valid;
    const ms = d.slots.map((sl) => (this.state.units?.[sl.unitId]?.models ?? [])[sl.modelIdx] ?? {});
    if (step.indices.length === 1) {
      const m = ms[step.indices[0]];
      const held = DD.clampedPosition(step.positions[0], bubbles(Number(m.base_mm ?? 32)), DD.extentPx(m), (p) => judge({ ...step, positions: [p] }));
      if (held.x === step.positions[0].x && held.y === step.positions[0].y) return { step, origin: null };
      return { step: { ...step, positions: [held] }, origin: { x, y } };
    }
    // a formation: the whole block shifted (_clamped_formation_anchor), all-or-nothing
    const shift = DD.clampedShift(step.positions, (i) => bubbles(Number(ms[step.indices[i]]?.base_mm ?? 32)), (shifted) => judge({ ...step, positions: shifted }));
    if (shift.x === 0 && shift.y === 0) return { step, origin: null };
    return { step: { ...step, positions: step.positions.map((p) => ({ x: p.x + shift.x, y: p.y + shift.y })) }, origin: { x, y } };
  }

  /** _placement_exclusion_bubbles for the draft (by the placed model's base), or null when no clamp applies. */
  #clampBubbles(d: DD.DeployDraft): ((baseMm: number) => DD.Bubble[]) | null {
    // a disembark has no stand-off to hold the ghost on (the Infiltrators bubble is a deployment rule)
    if (!this.placementClamp || d.disembark) return null;
    const edition = Number(this.session.ctx?.edition ?? 11);
    if (d.arrival) return (mm) => reinforcementExclusionBubbles(this.state as never, d.unitId, mm).map((b) => ({ center: { x: b.center.x, y: b.center.y }, radius_px: b.radius_px }));
    if (this.#hasInfiltrators(d.unitId)) {
      const owner = Number(this.state.units?.[d.unitId]?.owner ?? 1);
      return (mm) => DD.infiltratorBubbles(this.state, owner, mm, infiltratorsDistanceInches(edition));
    }
    return null;
  }

  /** _placement_clamp_label: "held at 8\"" (the stand-off holding the ghost). */
  #clampLabel(d: DD.DeployDraft): string {
    const edition = Number(this.session.ctx?.edition ?? 11);
    const standoff = d.arrival ? (edition >= 11 ? 8 : 9) : infiltratorsDistanceInches(edition);
    return `held at ${standoff}"`;
  }

  /** The draft on the board: placed models, coherency circles, ghost(s), the nearest-model line and distance. */
  #draftOverlay(): void {
    const svg = this.opts.board.querySelector('svg');
    svg?.querySelector('g.deploy-draft')?.remove();
    const d = this.deployDraft;
    if (!svg || !d) return;
    svg.querySelector('g.ghost.placement')?.remove();
    const g = document.createElementNS(SVGNS, 'g');
    const st = DD.coherencyStatus(this.state, d);
    g.setAttribute('class', 'deploy-draft');
    g.setAttribute('data-unit', d.unitId);
    g.setAttribute('data-mode', d.mode);
    g.setAttribute('data-placed', String(DD.placedCount(d)));
    g.setAttribute('data-coherent', String(DD.draftCoherent(st) && st.incoherent.length === 0));
    const ds = this.#draftStep;
    g.setAttribute('data-valid', ds?.verdict ? String(ds.verdict.valid) : '');
    g.setAttribute('pointer-events', 'none');
    const owner = Number(this.state.units?.[d.unitId]?.owner ?? 1);
    g.setAttribute('data-lifted', this.#lift ? String(this.#lift.index) : '');
    // the facings (radians) a host can check the way TutorialManager's T2 rotate_wagon does: model 0's placed rotation
    // (temp_rotations[0], '' while it is not down), the next ghost's (_initial_deploy_rotation_for) and the default
    // enemy-facing (BoardState.get_default_facing_for_player)
    g.setAttribute('data-model0-rotation', d.positions[0] ? String(d.rotations[0] ?? 0) : '');
    g.setAttribute('data-ghost-rotation', String(DD.ghostRotation(this.state, d)));
    g.setAttribute('data-default-rotation', String(DD.defaultFacing(this.state, owner)));
    g.setAttribute('data-arrival', String(!!d.arrival));
    g.setAttribute('data-disembark', String(!!d.disembark));
    // a reserves arrival: the no-go discs (DeploymentController._placement_exclusion_bubbles), as the formation ghost shows them
    const discs = d.arrival ? reinforcementExclusionBubbles(this.state as never, d.unitId).map((b) => `<circle class="exclusion" data-kind="${esc(b.kind)}" cx="${b.center.x}" cy="${b.center.y}" r="${b.radius_px}" fill="#e01e1e" fill-opacity="0.035" stroke="#e01e1e" stroke-opacity="0.3" stroke-width="2"/>`).join('') : '';
    const tether = this.#clampOrigin && ds?.step.positions[0] ? DD.clampTetherSvg(ds.step.positions[0], this.#clampOrigin, this.#clampLabel(d)) : '';
    g.setAttribute('data-held', String(!!this.#clampOrigin));
    // a disembark: DisembarkController._draw_range_indicator (the hull + the set-up range), under the models
    const range = d.disembark ? disembarkRangeSvg(disembarkRangePoints(this.state, d.unitId, d.disembark.range), d.disembark.transportId) : '';
    g.innerHTML = range + discs + tether + DD.deployDraftSvg(this.state, d, owner === 2 ? '#c0392b' : '#2e6bd6', ds?.step ?? null, ds?.verdict ?? null, this.#lift?.index ?? -1);
    this.#drawRoot(svg).appendChild(g);
  }

  /** The placed unit arrives from reserves (PLACE_REINFORCEMENT / PLACE_RAPID_INGRESS_REINFORCEMENT offered), else it deploys. */
  placingReinforcement(): boolean {
    if (this.placing === '') return false;
    if (F.rapidIngressPending(this.state)?.unitId === this.placing) return true;
    return this.#unitActions(this.placing).some((a) => REINFORCE.has(String(a.type)));
  }

  /** The action that sets the placed unit up with its formation centred at (x, y): DEPLOY_UNIT, or the reserves arrival (Y3's reinforcementPlacementPreview builds it). */
  #placeAction(x: number, y: number): Dict {
    if (!this.placingReinforcement()) return deployAction(this.state, this.placing, x, y);
    const rot = this.#arrivalFacing();
    const pos = arrivalPositions(this.state, this.placing, x, y, rot, this.#placementTypeFor());
    return reinforcementPlacementPreview(this.session.ctx, this.state as never, this.placing, pos, { rotations: pos.map(() => rot), placementType: this.#placementTypeFor() }).action;
  }

  /**
   * The facing a reserves arrival's formation is judged and sent at: the per-model ghost's own (the draft's last placed
   * model, else the enemy-facing default), so a spot the whole-unit verdict calls legal is one where clicking each
   * model of the formation is legal too (Y1 cf_g01 seq 188: 6 Deffkopta ovals at rotation 0 vs the ghost's -20°).
   */
  #arrivalFacing(): number {
    const d = this.deployDraft;
    if (d && d.unitId === this.placing) return DD.ghostRotation(this.state, d);
    return DD.defaultFacing(this.state, Number(this.state.units?.[this.placing]?.owner ?? 1));
  }

  /** The placement_type the arrival carries: the DeepStrikePlacementDialog choice, for a PLACE_REINFORCEMENT only (Main's Rapid Ingress set-up sends none). */
  #placementTypeFor(): string | undefined {
    if (!this.placementType || F.rapidIngressPending(this.state)?.unitId === this.placing) return undefined;
    return this.#unitActions(this.placing).some((a) => a.type === 'PLACE_REINFORCEMENT') ? this.placementType : undefined;
  }

  /** GameState.unit_has_infiltrators (false when the query cannot read the unit). */
  #hasInfiltrators(unitId: string): boolean {
    try {
      return setupQueries.unitHasInfiltrators(this.session.ctx as never, this.state as never, unitId);
    } catch {
      return false;
    }
  }

  /**
   * Main._on_unit_selected (Main.gd:9873, P2-80): a unit in Strategic Reserves that has Deep Strike chooses which rules it
   * arrives with (DeepStrikePlacementDialog) before it is set up.
   */
  deepStrikeChoice(unitId: string): boolean {
    const u = this.state.units?.[unitId];
    if (!u || (u.reserve_type ?? 'strategic_reserves') !== 'strategic_reserves') return false;
    if (!this.#unitActions(unitId).some((a) => a.type === 'PLACE_REINFORCEMENT')) return false;
    try {
      return setupQueries.unitHasDeepStrike(this.session.ctx as never, this.state as never, unitId);
    } catch {
      return false;
    }
  }

  /**
   * The Rapid Ingress back-out (GODOT DEFECT Y3-5, fixed): the chosen unit stays in reserves, the CP is refunded and the
   * phase ends as after a plain decline. Offered only where the engine accepts DECLINE_RAPID_INGRESS once a unit has been
   * picked (Godot-faithful games refuse it: no button), whether the board or a host's move owns the set-up.
   */
  #riBackOut(player: number): boolean {
    try {
      return this.session.validate({ type: 'DECLINE_RAPID_INGRESS', player }).valid;
    } catch {
      return false;
    }
  }

  /** Cancel Rapid Ingress: any half-placed set-up of the unit is dropped, then DECLINE_RAPID_INGRESS is sent. */
  cancelRapidIngress(): Verdict {
    const ri = F.rapidIngressPending(this.state);
    if (!ri || !this.#riBackOut(ri.player)) return { valid: false, reason: 'no Rapid Ingress to cancel', failedAt: -1 };
    // the back-out is phase-level: a host's set-up move of the unit (the RapidIngressDialog card's) ends first (onMoveCancel)
    if (this.#move?.spec.unitId === ri.unitId) this.cancelMove();
    if (this.placing === ri.unitId) {
      this.placing = '';
      this.#placeAt = null;
      this.#draft = null;
      this.#draftStep = null;
      this.#lift = null;
    }
    const out = this.runAll([{ type: 'DECLINE_RAPID_INGRESS', player: ri.player }]);
    this.render();
    return out;
  }

  /** The placed unit's reserves-arrival formation centred at (x, y) board px, at the per-model ghost's facing: the spots to click one model at a time. */
  arrivalFormation(x: number, y: number): Array<{ x: number; y: number }> {
    return this.placing ? arrivalPositions(this.state, this.placing, x, y, this.#arrivalFacing(), this.#placementTypeFor()) : [];
  }

  /** The verdict for setting the placed unit up centred at (x, y) board px (a reserves arrival: the phase validator's own per-model errors). */
  placementVerdict(x: number, y: number): Verdict {
    if (!this.placing) return { valid: false, reason: 'no unit being placed', failedAt: -1 };
    if (this.placingReinforcement()) {
      const rot = this.#arrivalFacing();
      const pos = arrivalPositions(this.state, this.placing, x, y, rot, this.#placementTypeFor());
      const p = reinforcementPlacementPreview(this.session.ctx, this.state as never, this.placing, pos, { rotations: pos.map(() => rot), placementType: this.#placementTypeFor() });
      if (!p.valid) return { valid: false, reason: p.errors.join('; '), failedAt: 0 };
      // Confirm refuses an arrival out of coherency (DeploymentController.confirm), which the phase's validator does not
      // check: neither does a formation the board calls legal
      const ms = (this.state.units[this.placing].models ?? []) as Dict[];
      const coh = placement.checkUnitCoherency(ms.map((m, i) => ({ ...m, position: pos[i], rotation: rot, alive: true })) as never);
      return coh.coherent ? { valid: true, reason: '', failedAt: -1 } : { valid: false, reason: `out of coherency: ${coh.offenders.length} model(s) not within 2" of another model or 9" of every other model`, failedAt: 0 };
    }
    return this.session.trial([deployAction(this.state, this.placing, x, y)]);
  }

  /** Deploy the placed unit at (x, y) board px (a click on the board; also the e2e path). */
  placeAt(x: number, y: number): Verdict {
    const unit = this.placing;
    if (!unit) return { valid: false, reason: 'no unit being placed', failedAt: -1 };
    const v = this.placementVerdict(x, y);
    if (!v.valid) {
      this.#placeAt = { x, y, verdict: v };
      this.error = v.reason;
      this.render();
      return v;
    }
    const action = this.#placeAction(x, y);
    this.placing = '';
    this.#placeAt = null;
    const out = this.runAll([action]);
    this.last = out.valid ? null : { unitId: unit, dx: 0, dy: 0, verdict: out, dispatched: false };
    this.selected = '';
    this.render();
    return out;
  }

  get state(): Dict {
    return this.session.state;
  }

  /** The fight attack choice, while its fighter is the engine's active fighter (null otherwise). */
  activeFight(): { fighter: string; targets: string[]; target: string } | null {
    if (this.session.phase !== F.Phase.FIGHT) return null;
    const fid = String(this.state.phase_state?.fight?.active_fighter_id ?? '');
    if (fid === '') return null;
    const f = this.fight;
    // The targets now (the engine's _request_attack_assignment list, from the state). A cached activation is kept
    // only while it is this one: the same unit fighting again later (next round, Fights Last ...) must not reuse an
    // old target list (Y1: g72 R5, a stale Stormboyz offered while the room asked for the Big Mek).
    const d = F.fightAttackTargets(this.session.ctx, this.state, this.available().actions);
    if (f && f.fighter === fid && (!d || (d.targets.length === f.targets.length && d.targets.every((t) => f.targets.includes(t))))) return f;
    // No SELECT_FIGHTER result here (a networked session gets the room's state, not the result; or a reload).
    if (!d) return null;
    this.fight = { ...d, target: f && f.fighter === fid && d.targets.includes(f.target) ? f.target : '' };
    return this.fight;
  }

  /**
   * The engine's available actions now (cached per render). A session bound to a seat (networked)
   * gets only that seat's: unit actions of its own units (the room refuses the others anyway).
   */
  available(): AvailableActions {
    if (this.#av) return this.#av;
    const av = this.session.availableActions?.() ?? availableActionsFor(this.session.ctx, this.state);
    // the game is over: Main's exclusive GameOverDialog takes every input (the phase still lists END_SCORING / DISCARD)
    if (gameOverView(this.state, 0, this.session.gameOver?.() ?? null)) return (this.#av = { ...av, actions: [] });
    let actions = F.seatActions(this.state, av.actions, this.session.seat);
    // a reactive move owns the phase (ShootingPhase._ork11e_validate_reactive_move_gate): keep only what it accepts
    if (F.reactivePending(this.state)) actions = actions.filter((a) => this.session.validate(a).valid);
    return (this.#av = { ...av, actions });
  }

  // ------------------------------------------------------------------ steps

  /** Dispatch one action as a user step; records dice and the result. */
  run(action: Dict): boolean {
    // Main._on_phase_action_pressed (MOVEMENT): End Movement auto-confirms every moved-but-unconfirmed unit first
    if (String(action.type) === 'END_MOVEMENT' && this.session.phase === F.Phase.MOVEMENT && !this.session.free) {
      const pending = F.pendingUnconfirmedMoves(this.state);
      if (pending.length > 0) {
        if (!this.#step(() => this.#autoConfirm(pending))) return false;
        // a confirm that opened a window (Fire Overwatch ...): answer it, then End Movement again (END_MOVEMENT is refused meanwhile)
        if (F.pendingWindow(this.state)) return true;
      }
    }
    // ScoringController's removal button: once the removals restore coherency, the turn the player asked for is finished (#runAutoActions)
    if (String(action.type) === 'REMOVE_MODEL_FOR_COHERENCY') this.#coherencyEndTurn = true;
    // A networked room's open decision for this seat (A Tempting Target / Marked for Death, re-rolls, ...)
    // is answered with session.decide: the room then sets the action's acting player (the opponent's
    // mission for a when-drawn interaction). A host prompt (@w40k/ui-kit, kit mode: prompts off) hands
    // its answer here; a plain submit would be refused ("Player ID mismatch").
    const open = this.session.openDecisions?.() ?? [];
    const d = open.find((x) => x.responses.length > 0 && x.responses.includes(String(action.type)));
    if (d && this.session.decide) {
      const { description: _d, ...clean } = stripUi(action);
      this.session.decide(d.id, clean);
      this.render();
      this.opts.onChange?.();
      return true;
    }
    return this.#step(() => {
      const r = this.session.dispatch(stripUi(action));
      if (!r.success) {
        this.error = `${String(action.type)}: ${r.error ?? 'refused'}`;
        return false;
      }
      this.#record(action, (r.result ?? {}) as Dict);
      // this seat's END_* raised the 03.03 choice: the turn it asked for ends once the removals restore coherency
      if ((r.result as Dict | undefined)?.trigger_coherency_removal === true) this.#coherencyEndTurn = true;
      // the 03.03 prompt stays open while units remain incoherent (ScoringController._recheck_coherency_removal re-opens it)
      const stillIncoherent = this.state.phase_state?.scoring?._awaiting_coherency_removal === true;
      this.decisions = this.decisions.filter((d) => !F.answersDecision(d, action) || (d.kind === 'coherency_removal' && stillIncoherent));
      // an accepted Advance waits for its move (the player answers the Command Re-roll): the driver stages it on unit_move_begun
      if (this.#aiDriver && hasDeferredMove(this.#aiDriver)) observeHumanAction(this.#aiDriver, r as unknown as Dict);
      if (String(action.type) === 'CONFIRM_DISEMBARK') this.#afterDisembark(String(action.actor_unit_id ?? ''));
      return true;
    });
  }

  /**
   * MovementController._post_disembark_ui_update: a disembarked unit that may still move (no flags.cannot_move: its
   * transport has not moved) is selected, and _announce_post_disembark_move says so for 6 s ("X disembarked — it can
   * still move. Pick Move, Advance, or Stay Still in the movement panel.").
   */
  #afterDisembark(unitId: string): void {
    const u = this.state.units?.[unitId];
    if (!u || u.flags?.cannot_move === true) {
      console.info(`[board] MovementController: Disembarked unit ${unitId} cannot move (transport already moved)`);
      return;
    }
    this.selected = unitId;
    const name = String(u.meta?.display_name ?? u.meta?.name ?? unitId);
    this.showMoveNote(`${String(u.meta?.name ?? name)} disembarked — it can still move. Pick Move, Advance, or Stay Still in the movement panel.`);
  }

  /** A movement notice (Godot ToastManager.show_toast, 6 s). */
  moveNote = '';
  #moveNoteTimer: ReturnType<typeof setTimeout> | null = null;
  showMoveNote(text: string, ms = 6000): void {
    this.moveNote = text;
    console.info(`[board] toast: ${text}`);
    if (this.#moveNoteTimer) clearTimeout(this.#moveNoteTimer);
    this.#moveNoteTimer = setTimeout(() => {
      this.#moveNoteTimer = null;
      this.moveNote = '';
      this.render();
    }, ms);
  }

  /**
   * MovementController._show_unit_switch_dialog (UnitSwitchConfirmDialog): a board click on another friendly unit while
   * the selected unit has an unconfirmed (staged) move asks first — "Switch to X" (the switch auto-confirms the move)
   * or "Keep Y". A pick from the units list switches without asking (_on_unit_selected auto-confirms).
   */
  /** UnitSwitchConfirmDialog: MovementController (an unconfirmed move) or ShootingController (staged target assignments, `kind: 'shoot'`). */
  switchAsk: { from: string; to: string; kind?: 'shoot' } | null = null;

  /** The UNITS (MOVE / DISEMBARK) list (MovementController._refresh_unit_list) for the seat that moves. */
  #moveUnitsHtml(av: AvailableActions): string {
    if (av.phase !== F.Phase.MOVEMENT || this.session.free) return '';
    const st = this.state;
    const seatP = this.session.seat || Number(st.meta?.active_player ?? 0);
    if (seatP !== Number(st.meta?.active_player ?? 0)) return '';
    const rows: string[] = [];
    const added = new Set<string>();
    const name = (id: string): string => this.#name(id);
    let moved = 0;
    let total = 0;
    const reinf = av.actions.filter((a) => a.type === 'PLACE_REINFORCEMENT' && String(a.unit_id ?? '') !== '');
    for (const a of reinf) {
      const id = String(a.unit_id);
      if (added.has(id)) continue;
      if (added.size === 0) rows.push('<li class="hdr">Reinforcements</li>');
      added.add(id);
      rows.push(`<li><button data-ui="select" data-unit="${esc(id)}" data-status="reinforcement" class="${id === this.selected ? 'on' : ''}">${esc(String(a.description ?? name(id)))}</button></li>`);
    }
    if (added.size > 0) rows.push('<li class="hdr">On the board</li>');
    const moving = this.selected ? F.actingUnit(st, this.selected) : '';
    for (const a of av.actions) {
      const id = String(a.actor_unit_id ?? '');
      if (id === '' || added.has(id)) continue;
      added.add(id);
      const u = st.units?.[id] ?? {};
      const md = F.activeMove(st, id);
      let status = !md ? 'not_moved' : md.completed === true ? 'completed' : id === moving ? 'moving' : 'not_moved';
      let tag = status === 'moving' ? 'Moving' : status === 'completed' ? 'Moved' : 'To move';
      let inside = '';
      if (u.embarked_in != null && String(u.embarked_in) !== '') {
        inside = `Inside ${String(st.units?.[String(u.embarked_in)]?.meta?.name ?? u.embarked_in)}`;
        tag = a.type === 'DISEMBARK_UNIT' ? 'Disembark' : a.type === 'DISEMBARK_BLOCKED' ? 'Cannot disembark' : 'Inside';
        status = a.type === 'DISEMBARK_BLOCKED' ? 'blocked' : 'embarked';
      }
      const leaders = ((u.attachment_data?.attached_characters ?? []) as string[]).map((c) => String(st.units?.[c]?.meta?.name ?? c));
      const label = `${name(id)}${leaders.length ? ` + ${leaders.join(', ')}` : ''}`;
      if (inside === '') {
        total += 1;
        if (status === 'completed') moved += 1;
      }
      rows.push(`<li><button data-ui="select" data-unit="${esc(id)}" data-status="${status}" class="${id === moving ? 'on' : ''}"${status === 'blocked' ? ' disabled' : ''}><span>${esc(label)}${inside ? `<small>${esc(inside)}</small>` : ''}</span> <em>${tag}</em></button></li>`);
    }
    // the units done this turn stay in the list (the engine offers them nothing more), so it reads as the turn's checklist
    const ap = Number(st.meta?.active_player ?? 0);
    if (rows.length > 0) {
      for (const [id, u] of Object.entries((st.units ?? {}) as Dict)) {
        if (added.has(id) || Number(u?.owner ?? 0) !== ap || u?.flags?.moved !== true || F.actingUnit(st, id) !== id) continue;
        if ((u.embarked_in != null && String(u.embarked_in) !== '') || !((u.models ?? []) as Dict[]).some((m) => m.alive !== false && m.position != null)) continue;
        moved += 1;
        total += 1;
        rows.push(`<li><button data-ui="select" data-unit="${esc(id)}" data-status="completed" class="${id === moving ? 'on' : ''}"><span>${esc(name(id))}</span> <em>${u.flags?.remained_stationary === true ? 'Stayed still' : 'Moved'}</em></button></li>`);
      }
    }
    if (rows.length === 0) return '';
    return `<div id="move-units"><div class="bp-row"><b>Units</b> <span>${moved} of ${total} moved</span></div><ul class="move-units">${rows.join('')}</ul></div>`;
  }

  /** MOVEMENT, the picked unit is done (or none is picked): the footer's main button goes to the next unit that can move. */
  #nextUnitHtml(av: AvailableActions): string {
    if (av.phase !== F.Phase.MOVEMENT || this.session.free || this.placing || this.deployDraft) return '';
    const st = this.state;
    const seatP = this.session.seat || Number(st.meta?.active_player ?? 0);
    if (seatP !== Number(st.meta?.active_player ?? 0) || (this.session.ctx.seats?.isAi?.(seatP) ?? false)) return '';
    const cur = this.selected && st.units?.[this.selected] ? F.actingUnit(st, this.selected) : '';
    if (cur !== '' && F.activeMove(st, cur)?.completed !== true) return '';
    const next = av.actions.find((a) => isMoveType(a.type) && String(a.actor_unit_id ?? '') !== cur && !F.activeMove(st, String(a.actor_unit_id ?? '')) && !st.units?.[String(a.actor_unit_id ?? '')]?.embarked_in);
    if (!next) return '';
    const id = String(next.actor_unit_id);
    return `<div id="next-unit" class="bp-btns"><button data-ui="next-unit" data-unit="${esc(id)}" id="next-unit-go">Next: ${esc(this.#name(id))}</button></div>`;
  }

  /** The staged models that are out of unit coherency (03.03), as group keys: what "Select those models" picks. */
  #offenders(unitId: string): string[] {
    const st = this.state;
    const at = stagedPositions(st);
    const keys = F.allGroupKeys(st, unitId);
    const models = keys.map((k) => {
      const i = k.indexOf(':');
      const src = k.slice(0, i);
      const m = ((st.units?.[src]?.models ?? []) as Dict[]).find((x) => String(x.id) === k.slice(i + 1)) ?? {};
      const p = at.get(k);
      return { ...m, id: k, position: p ? { x: p.x, y: p.y } : m.position, ...(p && p.rotation !== null ? { rotation: p.rotation } : {}) };
    });
    try {
      return placement.checkUnitCoherency(models).offenders;
    } catch (err) {
      console.warn('[board] coherency query failed', err);
      return [];
    }
  }

  /** Dispatch a sequence as one user step (all or nothing). */
  runAll(actions: Dict[]): Verdict {
    let v: Verdict = { valid: false, reason: 'nothing to do', failedAt: -1 };
    this.#step(() => {
      const before = this.session.history.length;
      v = this.session.dispatchAll(actions.map(stripUi));
      if (!v.valid) {
        this.error = v.reason;
        return false;
      }
      // the dice a drop rolled (CONFIRM_UNIT_MOVE's SHW MOBILE gamble, a charge roll ...) go to the dice panel
      for (const { action, result } of this.session.lastResults ?? []) {
        const rows = F.diceRows(result);
        if (rows.length > 0) this.dice.unshift({ type: String(action.type), log: String(result.log_text ?? ''), rows });
      }
      this.dice = this.dice.slice(0, 8);
      // ChargeController: COMPLETE_UNIT_CHARGE follows the charge move once nothing waits on it (in the same user step)
      const charged = actions.find((a) => a.type === 'APPLY_CHARGE_MOVE');
      if (charged) {
        this.#pendingComplete = String(charged.actor_unit_id ?? '');
        // (a networked seat only sent the move: its result, and any window it opens, arrive later -> render's check)
        if (!this.session.pending && this.#chargeCompleteReady() === 'now') {
          const c = { type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: this.#pendingComplete };
          this.#pendingComplete = '';
          const r = this.session.dispatch(c);
          if (!r.success) this.error = `COMPLETE_UNIT_CHARGE: ${r.error ?? 'refused'}`;
        }
      }
      return this.session.history.length > before;
    });
    return v;
  }

  /**
   * The charger whose COMPLETE_UNIT_CHARGE is still to be sent (ChargeController._pending_complete_unit_id). The board
   * sent APPLY_CHARGE_MOVE and COMPLETE_UNIT_CHARGE as one batch, so a stratagem window the move opens
   * (unit_ended_charge_move: IMPENDING KRUNCH, ...) refused COMPLETE and rolled the move back (Z3's hot-seat e2e). Now
   * COMPLETE follows once no window, Tank Shock or Heroic Intervention decision waits (Godot's recorded order: APPLY ->
   * USE_WINDOW_STRATAGEM -> DECLINE_TANK_SHOCK -> COMPLETE_UNIT_CHARGE).
   */
  #pendingComplete = '';
  #completeQueued = false;

  /** 'now': COMPLETE_UNIT_CHARGE may be sent; 'wait': a window / decision is pending; 'drop': the charge is no longer open. */
  #chargeCompleteReady(): 'now' | 'wait' | 'drop' {
    const u = this.#pendingComplete;
    const st = this.state;
    if (u === '' || this.session.phase !== F.Phase.CHARGE) return 'drop';
    const l = (st.phase_state?.charge ?? {}) as Dict;
    if (String(l.current_charging_unit ?? '') !== u) return 'drop';
    const hiPending = l.heroic_intervention_pending_charge && typeof l.heroic_intervention_pending_charge === 'object' && Object.keys(l.heroic_intervention_pending_charge).length > 0;
    if (F.pendingWindow(st) || l.awaiting_tank_shock || l.awaiting_heroic_intervention || hiPending) return 'wait';
    return this.session.validate({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: u }).valid ? 'now' : 'wait';
  }

  /** After a window / decision the charge move waited on is answered: send the charger's COMPLETE_UNIT_CHARGE. */
  #completeChargeIfReady(): void {
    if (this.#pendingComplete === '' || this.session.pending) return;
    const ready = this.#chargeCompleteReady();
    if (ready === 'drop') this.#pendingComplete = '';
    if (ready !== 'now') return;
    const u = this.#pendingComplete;
    this.#pendingComplete = '';
    this.run({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: u });
  }

  #step(fn: () => boolean): boolean {
    const n = this.session.history.length;
    this.error = '';
    const ok = fn();
    if (ok && this.session.history.length > n) this.#steps.push(n);
    if (ok && this.#move) {
      this.#move = null;
      this.opts.onDraft?.(null);
    }
    this.#av = null;
    if (ok) {
      // the player log (GameEventLog): newest first, the last 12 lines
      if (this.session.gameLog === undefined) this.gameLog = [...F.gameLogLines(this.session.lastEvents as Dict[] | undefined).reverse(), ...this.gameLog].slice(0, GAME_LOG_LINES);
      const fresh = [...F.decisionsFrom(this.session.lastEvents), ...this.#beginDecisions];
      const key = (d: F.Decision) => `${d.kind}|${d.player}|${String(d.data.unit_id ?? d.data.vehicle_unit_id ?? '')}`;
      const keep = this.decisions.filter((d) => !fresh.some((f) => key(f) === key(d)));
      this.decisions = [...fresh, ...keep];
    }
    this.render();
    if (ok) this.opts.onChange?.();
    return ok;
  }

  /** A mode lock waiting for its move to begin (a stratagem window opened on the BEGIN_*): MovementController._ork11e_deferred_mode_lock. */
  #deferredLock: { unitId: string; mode: string } | null = null;
  /** The decisions a BEGIN_* raised before its LOCK_MOVEMENT_MODE was sent (kept for the prompt panel). */
  #beginDecisions: F.Decision[] = [];

  /**
   * MovementController._on_confirm_mode_pressed: BEGIN_* then LOCK_MOVEMENT_MODE {mode}, one user step;
   * while a stratagem window the BEGIN_* opened is pending, the lock waits until the move has begun.
   */
  #beginLocked(begin: Dict, mode: string): void {
    const unitId = String(begin.actor_unit_id ?? begin.unit_id ?? '');
    this.#step(() => {
      const r = this.session.dispatch(stripUi(begin));
      if (!r.success) {
        this.error = `${String(begin.type)}: ${r.error ?? 'refused'}`;
        return false;
      }
      this.#record(begin, (r.result ?? {}) as Dict);
      const beginResult = this.lastResult;
      const beginDecisions = F.decisionsFrom((r.events ?? this.session.lastEvents) as Dict[] | undefined);
      if (F.pendingWindow(this.state)) this.#deferredLock = { unitId, mode };
      else if (this.#lockMode(unitId, mode)) {
        // the BEGIN_*'s own prompts (the advance roll's Command Re-roll) stay: the lock answers nothing
        this.lastResult = beginResult;
        this.lastAction = begin;
        this.#beginDecisions = beginDecisions;
      }
      return true;
    });
    this.#beginDecisions = [];
  }

  /** LOCK_MOVEMENT_MODE when the phase accepts it now (Godot sends it and the phase may refuse it). */
  #lockMode(unitId: string, mode: string): boolean {
    const lock = { type: 'LOCK_MOVEMENT_MODE', actor_unit_id: unitId, payload: { mode } };
    if (!this.session.validate(lock).valid) return false;
    const r = this.session.dispatch(lock);
    if (r.success) this.#record(lock, (r.result ?? {}) as Dict);
    return r.success;
  }

  #autoBusy = false;

  // ------------------------------------------------------------------ Shoot All Remaining (ShootingController T5-UX3)

  /** The plan awaiting the player's confirmation (the "Shoot All Remaining" dialog), or null. */
  #shootAllPlan: F.AutoShootEntry[] | null = null;
  /** The open melee AttackAssignmentDialog (one per activation: the fighter at the state it opened on). */
  #aad: { key: string; model: AttackAssignmentModel; player: number; breakdown: boolean } | null = null;
  /** SHOOT actions still to dispatch (_auto_shoot_queue). */
  #shootQueue: Dict[] = [];
  #pumping = false;
  /** "No remaining units with valid targets." etc. */
  #shootAllNote = '';

  /** _on_shoot_all_remaining_pressed: the plan, to confirm (or a note when there is none). */
  shootAllRemaining(): F.AutoShootEntry[] {
    const plan = F.autoShootPlan(this.session.ctx, this.state, this.available().actions);
    this.#shootAllPlan = plan.length ? plan : null;
    this.#shootAllNote = plan.length ? '' : 'No remaining units with valid targets.';
    this.render();
    return plan;
  }

  /** _execute_auto_shoot: queue one SHOOT per unit; they go one at a time, whenever the phase is free (windows, saves answered). */
  confirmShootAll(): void {
    const plan = this.#shootAllPlan ?? [];
    this.#shootAllPlan = null;
    this.#shootQueue = plan.map((e) => ({ type: 'SHOOT', actor_unit_id: e.unitId, payload: { assignments: e.assignments } }));
    this.#shootAllNote = plan.length ? `Auto-shooting ${plan.length} remaining unit(s)...` : '';
    this.render();
  }

  /** _dispatch_next_auto_shoot: the next SHOOT once no window / follow-up / save waits and the phase offers shooters again. */
  /**
   * FightResolutionDock memory: Fast Roll (the dock answers every later staged pause of this activation itself,
   * _fast_finishing) and the terminal `complete` summary ("Melee attacks resolved — N enemy models destroyed.", Done ✔)
   * after the activation ended engine-side (staged_fight_state cleared; the casualties from its attacks_resolved).
   */
  /** AbilityChoiceDialog ("Attacker Choices — <weapon>"): the ASSIGN_TARGET waiting for the attacker's choices. */
  #abilityChoice: { action: Dict; lethal: boolean; weapon: string; dw: boolean; lh: boolean } | null = null;
  /** SplitFirePicker (ShootingController._open_split_fire_picker / _open_move_fire_picker): n = SplitFireSpin's value */
  #splitPicker: { p: F.SplitFirePicker; n: number; weapon: string } | null = null;
  /**
   * ShootingController.assignment_history (T5-UX4, "Undo Last"): the active shooter's assignments in order; a weapon-tree
   * commit is its slice {weapon, target}, a quick-assign the whole weapon (target ''). Kept per shooter.
   */
  #assignHistory: { shooter: string; entries: { weapon: string; target: string; name: string }[] } = { shooter: '', entries: [] };
  /** "Same target for all: Apply to N Remaining Weapons" (last_assigned_target_id + AutoTargetContainer's visibility) */
  #applyAll: { shooter: string; target: string; visible: boolean } = { shooter: '', target: '', visible: false };
  /** ShowAllUnitsCheckbox (SettingsService shooting_show_all_units, kept in localStorage) */
  #showAllShooters = (() => {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem('w40k.shooting_show_all_units') === 'true';
    } catch {
      return false;
    }
  })();
  /** a shooter-list row picked that the phase will not select (no eligible target) */
  #noTargetPick = '';
  #shooterMemo: { key: string; list: { rows: F.ShooterRow[]; hidden: number } } | null = null;
  /** the weapon row under the pointer ('' = none: the picked weapon's forecast shows) */
  #hoverWeapon = '';
  /** the weapon the ⚔ FORECAST was last drawn for; null while the weapon tree is not on screen */
  #forecastWeapon: string | null = null;
  #forecastShooter = '';
  #forecastPending = false;
  #forecastMemo: { key: string; card: F.ForecastCard | null; combined: ReturnType<typeof F.combinedForecast> } | null = null;
  /** the shooter whose sole-target auto-assign ran (once per selection) */
  #autoAssignFor = '';
  #qaMemo: { key: string; labels: { [targetId: string]: { label: string; tooltip: string } } } | null = null;
  /** _report_no_eligible_targets, once per shooter selection (and state) */
  #noTargets: { key: string; report: { header: string; lines: string[] } } | null = null;
  /** GrenadeTargetDialog: open (step 1: the GRENADES unit; with `unit`: step 2, the enemy within 8"); null = closed. */
  #grenade: { unit: string } | null = null;
  /** GrenadeResultDialog acknowledged (OK) for the history length it was shown at. */
  #grenadeAck = -1;
  #fightFast = '';
  #fightDock: { fighterId: string; header: string; rows: F.FightDockRow[]; spectating: boolean; player: number } | null = null;
  #fightDone: { header: string; rows: F.FightDockRow[]; casualties: number; player: number } | null = null;
  #fightPumping = false;
  /** the history length Fast Roll last continued at (one attempt per step) */
  #fightFastAt = -1;

  /** _on_fast_pressed / _pause_should_stop with _fast_finishing: auto-continue the fighter's staged pauses. */
  #pumpFightFast(): void {
    if (this.#fightFast === '' || this.#fightPumping || this.session.pending) return;
    const p = this.session.phase === F.Phase.FIGHT ? F.fightStagePause(this.session.ctx, this.state) : null;
    if (p === null || p.fighterId !== this.#fightFast) {
      // the activation ended (or another fighter's): fast rolling stops; the saves step keeps it on
      if (p === null && !(this.state.phase_state?.fight?.awaiting_melee_saves === true)) this.#fightFast = '';
      return;
    }
    if (p.primary === null || F.pendingWindow(this.state)) return;
    // only the seat that continues (the fighter's owner; an AI swing: the defender), and once per step: a refused
    // continue must not be retried in a loop (a microtask loop would hang the page)
    const seat = this.session.seat;
    if (seat && seat !== p.player && !p.spectating) return;
    const at = this.session.history.length;
    if (this.#fightFastAt === at) return;
    this.#fightFastAt = at;
    this.#fightPumping = true;
    try {
      // deferred: a render is in progress (the next one re-enters here for the following pause)
      queueMicrotask(() => {
        this.#fightPumping = false;
        const q = F.fightStagePause(this.session.ctx, this.state);
        if (q && q.primary && q.fighterId === this.#fightFast && this.session.validate(q.primary.action).valid) this.run(q.primary.action);
      });
    } catch (err) {
      this.#fightPumping = false;
      throw err;
    }
  }

  /** Track the dock across renders: remember it while a pause shows, turn it into the `complete` summary when the activation ends. */
  #trackFightDock(p: F.FightStagePause | null): void {
    if (p !== null) {
      this.#fightDone = null;
      this.#fightDock = { fighterId: p.fighterId, header: p.header, rows: p.rows, spectating: p.spectating, player: p.player };
      return;
    }
    // FightResolutionDock lives in FightController's panel, freed with the controller when the Fight phase ends: the
    // `complete` summary (MELEE RESOLUTION … Done ✔) does not follow the game into the next phase (W13 follow-up)
    if (this.session.phase !== F.Phase.FIGHT) {
      if (this.#fightDone !== null || this.#fightDock !== null) console.info(`[board] fight dock cleared: phase ${this.session.phase} is not the Fight phase`);
      this.#fightDone = null;
      this.#fightDock = null;
      return;
    }
    const d = this.#fightDock;
    if (d === null) return;
    const L = this.state.phase_state?.fight ?? {};
    if (this.session.phase === F.Phase.FIGHT && L.awaiting_melee_saves === true) return;
    this.#fightDock = null;
    // FightPhase._staged_fight_finish: attacks_resolved per assignment carries the activation's casualties
    const ev = ((this.session.lastEvents ?? []) as Dict[]).find((e) => e?.type === 'attacks_resolved' && e.melee === true && String(e.unitId ?? '') === d.fighterId);
    if (ev === undefined) return;
    this.#fightDone = { header: d.header, rows: d.rows.map((r) => ({ ...r, glyph: '✔' as const })), casualties: Number((ev.result as Dict | undefined)?.casualties ?? 0), player: d.player };
  }

  #pumpShootAll(): void {
    if (this.#pumping || this.#shootQueue.length === 0 || this.session.pending) return;
    this.#pumping = true;
    try {
      while (this.#shootQueue.length) {
        const st = this.state;
        if (this.session.phase !== F.Phase.SHOOTING) {
          this.#shootQueue = [];
          break;
        }
        if (F.pendingWindow(st) || F.reactivePending(st)) break;
        const offered = availableActionsFor(this.session.ctx, st).actions;
        if (!offered.some((a) => a.type === 'SELECT_SHOOTER' || a.type === 'END_SHOOTING')) break;
        const a = this.#shootQueue.shift()!;
        const v = this.session.validate(a);
        if (!v.valid) {
          console.warn(`[board] Shoot All: ${String(a.actor_unit_id)} skipped — ${v.reason}`);
          continue;
        }
        this.run(a);
      }
      if (this.#shootQueue.length === 0 && this.#shootAllNote.startsWith('Auto-shooting')) this.#shootAllNote = 'Auto-shoot complete.';
    } finally {
      this.#pumping = false;
    }
  }

  /** The Shoot All Remaining button / confirmation / progress (the active player's Shooting phase). */
  /** _report_no_eligible_targets: why nothing can be targeted (range / line of sight / Hidden ...), once per unit and state */
  #noTargetsHtml(unitId: string): string {
    const key = `${unitId}:${this.session.history.length}`;
    if (this.#noTargets?.key !== key) {
      let report = { header: `✗ ${this.#name(unitId)} has no eligible targets:`, lines: [] as string[] };
      try {
        report = F.noTargetReport(this.session.ctx, this.state, unitId);
      } catch (err) {
        console.warn('[board] no-target reasons failed', err);
      }
      this.#noTargets = { key, report };
      console.log(`[board] ShootingController: ${unitId} has no eligible targets — ${JSON.stringify(report.lines)}`);
    }
    const r = this.#noTargets.report;
    return `<div id="no-targets" class="bad" data-unit="${esc(unitId)}"><b>${esc(r.header)}</b><ul>${r.lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul></div>`;
  }

  /** the SELECT SHOOTER list, once per state and filter */
  #shooterListHtml(): string {
    const key = `${this.session.history.length}:${this.session.hash}:${this.#showAllShooters}`;
    if (this.#shooterMemo?.key !== key) {
      let list: { rows: F.ShooterRow[]; hidden: number } = { rows: [], hidden: 0 };
      try {
        list = F.shooterList(this.session.ctx, this.state, this.#showAllShooters);
      } catch (err) {
        console.warn('[board] shooter list failed', err);
      }
      this.#shooterMemo = { key, list };
    }
    const { rows, hidden } = this.#shooterMemo.list;
    if (rows.length === 0 && hidden === 0) return '';
    const label = !this.#showAllShooters && hidden > 0 ? `Show all units (${hidden} hidden)` : 'Show all units';
    // a listed unit picked that cannot be selected to shoot (no eligible target): say why (_report_no_eligible_targets)
    const nt = this.#noTargetPick;
    const ntHtml = nt && rows.some((r) => r.id === nt && r.tag === '') && F.activeShooter(this.state) !== nt && !this.#unitActions(nt).some((a) => a.type === 'SELECT_SHOOTER') ? this.#noTargetsHtml(nt) : '';
    return `<div id="shooter-list"><b>SELECT SHOOTER</b> <label title="Off: list only units that can shoot at an eligible target (or perform a mission action). On: show every unit that could shoot, even with no target in range / line of sight."><input type="checkbox" id="ShowAllUnitsCheckbox" data-ui="show-all-shooters"${this.#showAllShooters ? ' checked' : ''}> <span id="ShowAllUnitsLabel">${esc(label)}</span></label><div id="UnitSelector">${rows.map((r) => `<button data-ui="shooter-row" data-unit="${esc(r.id)}" data-tag="${r.tag}" class="shooter-row${r.tag === 'ACTIVE' ? ' on' : ''}"${r.tag === 'SHOT' || r.tag === 'ACTION' ? ' style="opacity:0.6"' : ''}>${esc(r.label)}</button>`).join(' ')}</div>${ntHtml}</div>`;
  }

  #shootAllHtml(av: AvailableActions): string {
    if (av.phase !== F.Phase.SHOOTING || F.pendingWindow(this.state) || F.reactivePending(this.state)) return this.#shootQueue.length ? `<div id="shoot-all" data-running="true" data-left="${this.#shootQueue.length}"><button disabled>Auto-shooting...</button> ${this.#shootQueue.length} unit(s) to go</div>` : '';
    if (this.#shootQueue.length) return `<div id="shoot-all" data-running="true" data-left="${this.#shootQueue.length}"><button disabled>Auto-shooting...</button> ${this.#shootQueue.length} unit(s) to go</div>`;
    const plan = this.#shootAllPlan;
    if (plan) {
      const lines = plan.map((e) => `<li data-unit="${esc(e.unitId)}" data-target="${esc(e.targetId)}">${esc(e.unitName)} (${e.assignments.length} weapon(s)) → ${esc(e.targetName)}</li>`).join('');
      return `<div id="shoot-all-confirm" data-count="${plan.length}"><b>Shoot All Remaining</b><div>Auto-shoot the following units at their nearest targets?</div><ul>${lines}</ul><div class="hint">All weapons will be assigned to the nearest eligible target.</div><button data-ui="shoot-all-go" id="shoot-all-go">Shoot All</button> <button data-ui="shoot-all-cancel">Cancel</button></div>`;
    }
    if (!av.actions.some((a) => a.type === 'SELECT_SHOOTER')) return this.#shootAllNote ? `<div id="shoot-all" class="hint">${esc(this.#shootAllNote)}</div>` : '';
    return `<div id="shoot-all"><button data-ui="shoot-all" id="shoot-all-remaining" title="Auto-shoot all remaining eligible units at their nearest targets">Shoot All Remaining</button>${this.#shootAllNote ? ` <span class="hint">${esc(this.#shootAllNote)}</span>` : ''}</div>`;
  }

  /** The automatic action the room last refused, keyed by the history length it was sent at (see #runAutoActions). */
  #autoRefused = '';
  #autoSent = '';

  /** The controller's own actions (ShootingController auto-select / single-weapon auto-start), for the local human seat. */
  /** A 03.03 removal was sent from this board: END_TURN follows once the phase reports every unit coherent. */
  #coherencyEndTurn = false;

  #runAutoActions(): void {
    if (this.opts.autoActions === false || this.#autoBusy || this.#drag || this.placing || this.session.pending) return;
    const s = this.session;
    const isHuman = (p: number): boolean => (s.seat ? p === s.seat : !(s.ctx.seats?.isAi?.(p) ?? false));
    this.#autoBusy = true;
    try {
      // ScoringController._recheck_coherency_removal (ScoringController.gd:949-971): after the removals, while units remain
      // incoherent the dialog stays; once the phase clears the gate, the ACTIVE player re-sends END_TURN (the turn they asked for)
      // (the flag waits for the active seat: an owner's removals made from the other seat, hot-seat or online)
      if (this.#coherencyEndTurn) {
        if (s.phase !== F.Phase.SCORING) this.#coherencyEndTurn = false;
        else if (this.state.phase_state?.scoring?._awaiting_coherency_removal !== true && (!s.seat || s.seat === Number(this.state.meta?.active_player ?? 0))) {
          this.#coherencyEndTurn = false;
          const end = { type: 'END_TURN' };
          if (s.validate(end).valid) {
            const r = s.dispatch(end);
            if (r.success) {
              this.#record(end, (r.result ?? {}) as Dict);
              this.#av = null;
              const fresh = F.decisionsFrom(r.events as Dict[] | undefined);
              if (fresh.length) this.decisions = [...fresh, ...this.decisions];
              this.opts.onChange?.();
            }
            if (s.pending) return;
          }
        }
      }
      // MovementController._on_unit_move_begun: the deferred mode lock, once the window is answered and the move began
      const dl = this.#deferredLock;
      if (dl && !F.pendingWindow(this.state)) {
        this.#deferredLock = null;
        if (F.activeMove(this.state, dl.unitId)) this.#lockMode(dl.unitId, dl.mode);
      }
      for (let i = 0; i < 4; i++) {
        const a = F.shootingAutoAction(s.ctx, this.state, isHuman);
        if (!a || !s.validate(a).valid) break;
        // an automatic action the room refused (a network session: dispatch only submits; the refusal is its
        // lastRejection) is not re-sent until the game moves on: each refresh would re-send it for ever (G3 run:
        // CONTINUE_SEQUENCE refused by an engine error, 16 times a second)
        const key = `${s.history.length}|${JSON.stringify(a)}`;
        const refusedNow = (): boolean => (s as { lastRejection?: { actionType: string } | null }).lastRejection?.actionType === String(a.type);
        if (key === this.#autoRefused) break;
        // (the refusal of the previous send may come after it — the room was busy and queued it)
        if (key === this.#autoSent && refusedNow()) {
          this.#autoRefused = key;
          break;
        }
        this.#autoSent = key;
        const r = s.dispatch(a);
        if (!r.success) break;
        if (refusedNow()) {
          this.#autoRefused = key;
          break;
        }
        this.#record(a, (r.result ?? {}) as Dict);
        this.#av = null;
        if (r.events) {
          const fresh = F.decisionsFrom(r.events as Dict[]);
          if (fresh.length) this.decisions = [...fresh, ...this.decisions];
        }
        if (String(a.type) === 'SELECT_SHOOTER') this.selected = String(a.actor_unit_id);
        if (s.pending) return;
      }
      if (!s.pending) this.#autoAssignSole(isHuman);
    } finally {
      this.#autoBusy = false;
    }
  }

  /**
   * ShootingController's sole-target auto-assign, once per shooter selection: held while a stratagem window is open
   * (RV-4, flushed once it closes); the shooter's owner only (an AI seat aims its own guns); off with
   * autoAssignSingleTarget false (the tutorial's lessons).
   */
  #autoAssignSole(isHuman: (p: number) => boolean): void {
    if (this.opts.autoAssignSingleTarget === false || this.session.phase !== F.Phase.SHOOTING) return;
    const st = this.state;
    const shooter = F.activeShooter(st);
    if (shooter === '') {
      this.#autoAssignFor = '';
      return;
    }
    if (this.#autoAssignFor === shooter || F.pendingWindow(st)) return;
    this.#autoAssignFor = shooter;
    if (!isHuman(Number(st.units?.[shooter]?.owner ?? 0))) return;
    let acts: Dict[] = [];
    try {
      acts = F.soleTargetAutoAssigns(this.session.ctx, st, shooter);
    } catch (err) {
      console.warn('[board] sole-target auto-assign failed', err);
      return;
    }
    if (acts.length === 0) return;
    const names = new Map(weaponRows(this.session.ctx, st, shooter).map((r) => [r.weapon_id, r.name]));
    const v = this.session.dispatchAll(acts.map(stripUi));
    if (!v.valid) {
      console.log(`[board] ShootingController: sole-target auto-assign refused: ${v.reason}`);
      return;
    }
    for (const a of acts) {
      const w = String(a.payload?.weapon_id ?? '');
      this.#remember(w, '', names.get(w) ?? w);
    }
    this.#av = null;
    console.log(`[board] ShootingController: auto-assigned ${acts.length} weapon(s) of ${shooter} to the sole eligible target ${String(acts[0].payload?.target_unit_id ?? '')}`);
  }

  #record(action: Dict, result: Dict): void {
    this.lastResult = result;
    this.lastAction = action;
    this.lastActor = actionUnit(action) || String(action.unit_id ?? '') || F.activeShooter(this.state) || this.lastActor;
    const rows = F.diceRows(result);
    const log = String(result.log_text ?? action._log_text ?? '');
    if (rows.length > 0 || log !== '') this.dice.unshift({ type: String(action.type), log, rows });
    this.dice = this.dice.slice(0, 8);
    if (result.attack_targets) {
      // SELECT_FIGHTER (or the Epic Challenge decision after it): the fighter's attack targets
      this.fight = { fighter: String(result.attack_unit_id ?? action.unit_id ?? ''), targets: Object.keys(result.attack_targets), target: '' };
      this.selected = this.fight.fighter;
    }
    if (action.type === 'DECLARE_CHARGE') this.chosen.clear();
  }

  undo(): void {
    if (this.session.history.length === 0 || this.session.canUndo === false) return;
    const to = this.#steps.length ? this.#steps.pop()! : this.session.history.length - 1;
    this.session.undo(this.session.history.length - to);
    this.last = null;
    this.groupNote = '';
    this.#shootQueue = [];
    this.#shootAllPlan = null;
    this.#shootAllNote = '';
    this.lastResult = null;
    this.fight = null;
    this.error = '';
    this.#av = null;
    this.render();
    this.opts.onChange?.();
  }

  // ------------------------------------------------------------------ board clicks

  /** the quick-assign labels, once per shooter and state (each costs an attack preview per weapon in range) */
  #quickAssign(shooter: string, targets: string[]): { [targetId: string]: { label: string; tooltip: string } } {
    const key = `${shooter}:${this.session.history.length}:${targets.join(',')}`;
    if (this.#qaMemo?.key !== key) {
      let labels: { [targetId: string]: { label: string; tooltip: string } } = {};
      try {
        labels = F.quickAssignLabels(this.session.ctx, this.state, shooter);
      } catch (err) {
        console.warn('[board] quick-assign labels failed', err);
      }
      this.#qaMemo = { key, labels };
    }
    return this.#qaMemo.labels;
  }

  /** the active shooter's target chip letters, first-seen order (_refresh_target_chips) */
  // (one letter map: the board's shooting-aids TargetChipLetters, parity #5, so the panel and the shooting line agree)
  #targetChipLetters(): Map<string, string> {
    const shooter = F.activeShooter(this.state);
    return F.updateChipLetters(this.state, this.#targetChipBadges.forShooter(shooter).letters);
  }

  /** the active shooter's last_assigned_target_id / Apply-to-All visibility (a new shooter starts hidden) */
  #applyState(): { shooter: string; target: string; visible: boolean } {
    const shooter = F.activeShooter(this.state);
    if (this.#applyAll.shooter !== shooter) this.#applyAll = { shooter, target: '', visible: false };
    return this.#applyAll;
  }

  /** _commit_split_assignment + _post_assign_ui_update: the last target; "Apply to All" shows while a weapon is unaimed */
  #afterSliceCommit(target: string): void {
    const a = this.#applyState();
    a.target = target;
    if (F.applyToAllCount(this.session.ctx, this.state, a.shooter) > 0) a.visible = true;
  }

  /** _on_apply_to_all_pressed: the last target for every weapon not aimed yet (bearers that reach it, engine-valid) */
  applyToAll(): boolean {
    const a = this.#applyState();
    const st = this.state;
    const acts = a.target === '' ? [] : F.applyToAllActions(this.session.ctx, st, a.shooter, a.target);
    if (acts === null) {
      console.log('[board] ERROR: No valid target to apply');
      return false;
    }
    const v = acts.length > 0 ? this.runAll(acts) : { valid: true };
    if (!v.valid) return false;
    const names = new Map(weaponRows(this.session.ctx, st, a.shooter).map((r) => [r.weapon_id, r.name]));
    for (const x of acts) {
      const w = String(x.payload?.weapon_id ?? '');
      this.#remember(w, '', names.get(w) ?? w);
    }
    a.visible = false;
    this.shootNote = { text: `✓ Applied target ${this.#name(a.target)} to ${acts.length} weapons`, tone: 'info' };
    console.log(`[board] ShootingController: Apply to All -> ${a.target}: ${acts.length} weapon(s)`);
    this.render();
    return true;
  }

  /** the active shooter's assignment_history (a new shooter starts empty) */
  #history(): { weapon: string; target: string; name: string }[] {
    const shooter = F.activeShooter(this.state);
    if (this.#assignHistory.shooter !== shooter) this.#assignHistory = { shooter, entries: [] };
    return this.#assignHistory.entries;
  }

  /** assignment_history.push_back: a slice (target set) or a whole weapon (target ''; erase(weapon_id) first drops its older whole-weapon entry) */
  #remember(weapon: string, target: string, name: string): void {
    const h = this.#history();
    if (target === '') {
      const i = h.findIndex((e) => e.weapon === weapon && e.target === '');
      if (i >= 0) h.splice(i, 1);
    }
    h.push({ weapon, target, name });
  }

  /**
   * The newest history entry that still has something to clear (an entry whose slice the per-weapon ✕ or a Move
   * already removed is dropped), or null.
   */
  #undoEntry(): { weapon: string; target: string; name: string } | null {
    const h = this.#history();
    const pend = (this.state.phase_state?.shooting?.pending_assignments ?? []) as Dict[];
    while (h.length > 0) {
      const e = h[h.length - 1];
      if (pend.some((p) => String(p.weapon_id) === e.weapon && (e.target === '' || String(p.target_unit_id) === e.target))) return e;
      h.pop();
    }
    return null;
  }

  /** _on_undo_last_pressed: CLEAR_ASSIGNMENT of the newest slice (or of the whole weapon for a quick-assign) */
  undoLastAssignment(): boolean {
    const e = this.#undoEntry();
    if (!e) return false;
    this.#history().pop();
    const payload: Dict = { weapon_id: e.weapon };
    if (e.target !== '') payload.target_unit_id = e.target;
    console.log(`[board] ShootingController: [SPLIT-FIRE] Undoing assignment for weapon=${e.weapon} target=${e.target}`);
    this.shootNote = { text: e.target !== '' ? `↩ Undid ${e.name} → ${this.#name(e.target)}` : `↩ Undid assignment for ${e.name}`, tone: 'info' };
    const ok = this.run({ type: 'CLEAR_ASSIGNMENT', actor_unit_id: F.activeShooter(this.state), payload });
    // last_assigned_target_id from the remaining history; none left: "Apply to All" hidden
    const ap = this.#applyState();
    const prev = this.#history().at(-1);
    if (prev) ap.target = prev.target !== '' ? prev.target : String(((this.state.phase_state?.shooting?.pending_assignments ?? []) as Dict[]).find((p) => String(p.weapon_id) === prev.weapon)?.target_unit_id ?? '');
    else {
      ap.target = '';
      ap.visible = false;
    }
    this.render();
    return ok;
  }

  /**
   * _commit_split_assignment: the lead actions (a Move's CLEAR / keeper re-assigns) go now, then the ASSIGN_TARGET;
   * an 11e [DEVASTATING WOUNDS] weapon asks the attacker's choices for it first (_prompt_ability_choices).
   */
  #assignWithChoices(lead: Dict[], assign: Dict, weaponName: string): void {
    const choice = F.abilityChoicesFor(this.state, String(assign.payload?.weapon_id ?? ''));
    const remember = (): void => {
      this.#remember(String(assign.payload?.weapon_id ?? ''), String(assign.payload?.target_unit_id ?? ''), weaponName);
      this.#afterSliceCommit(String(assign.payload?.target_unit_id ?? ''));
      this.render();
    };
    if (!choice) {
      if (this.runAll([...lead, assign]).valid) remember();
      return;
    }
    if (lead.length > 0 && !this.runAll(lead).valid) return;
    this.#abilityChoice = { action: assign, lethal: choice.lethal, weapon: weaponName, dw: true, lh: false };
    this.render();
  }


  /** SplitFireSpin's value: what is typed in the box (when present), else the kept value; clamped 1..max */
  #splitSpinValue(sp: { p: F.SplitFirePicker; n: number }): number {
    const el = this.opts.panel.querySelector?.('#SplitFireSpin') as HTMLInputElement | null;
    const typed = el ? Math.trunc(Number(el.value)) : NaN;
    const n = Number.isFinite(typed) && typed !== 0 ? typed : sp.n;
    return Math.max(1, Math.min(sp.p.max, n));
  }

  /** A click on a unit (also the e2e path). */
  /**
   * ChargeController._try_click_select_target / the ELIGIBLE TARGETS list (gap sweep row 35): Ctrl / Cmd / Shift + click
   * adds or removes a target, a plain click picks that one alone. A touch has no modifier key, so a tap stays additive
   * (web deviation, .llm/web-deviations-fragments/z2-touch-charge-targets.md).
   */
  additivePick(e: Event): boolean {
    const m = e as MouseEvent & { pointerType?: string };
    // a touch tap, or any tap on a touch-first device (the touch toolbar's own test: pointer: coarse)
    return !!(m.ctrlKey || m.metaKey || m.shiftKey) || m.pointerType === 'touch' || this.#touchToolbarOn();
  }

  /**
   * A row of the Charge targets list: its own target id (F.chargeRowPick, ChargeController's ItemList), not resolved to
   * a bodyguard as a board tap is. Outside a charge declaration (no armed charger, not a listed target) it is a unit click.
   */
  clickChargeRow(target: string, additive = false): void {
    if (this.session.phase !== F.Phase.CHARGE || !this.selected || !this.#canDeclare(this.selected) || !this.#targets().includes(target)) {
      this.clickUnit(target, additive);
      return;
    }
    const next = F.chargeRowPick([...this.chosen], target, additive);
    this.chosen.clear();
    for (const t of next) this.chosen.add(t);
    console.info(`[board] ChargeController: target row ${target}${additive ? ' (toggle)' : ''} -> selected [${next.join(', ')}]`);
    this.render();
  }

  /** A click on a unit (board token or panel row); `additive`: a charge-target pick adds instead of replacing (row 35). */
  clickUnit(clicked: string, additive = false): void {
    const st = this.state;
    const phase = this.session.phase;
    // a stratagem / ka'tah / ability window waits: a tap on one of its units answers it (windowTap)
    if (this.windowTap(clicked)) return;
    // Marked for Death: a tap picks the unit at the current step (MarkedForDeathDialog's board pick)
    if (this.markedForDeath() && this.markedForDeathPick(F.actingUnit(st, clicked))) return;
    // SHOOTING: an eligible target of the active shooter -> quick-assign
    const shooter = F.activeShooter(st);
    if (phase === F.Phase.SHOOTING && shooter && clicked !== shooter && this.#targets().includes(clicked)) {
      // a weapon picked in the weapon tree: only it (ShootingController._select_target_for_current_weapon)
      if (this.selectedWeapon && this.#weaponFor === shooter) {
        const row = weaponRows(this.session.ctx, st, shooter).find((r) => r.weapon_id === this.selectedWeapon);
        const o = F.weaponAssign(this.session.ctx, st, shooter, this.selectedWeapon, clicked, { weapon: row?.name ?? this.selectedWeapon, target: this.#name(clicked) });
        this.shootNote = o.message ? { text: o.message, tone: o.tone } : null;
        if (o.picker) {
          // some / all bearers aimed elsewhere: ask how many to send / move (the closest go)
          console.log(`[board] SplitFirePicker ${o.picker.kind} ${o.picker.weaponId} -> ${o.picker.targetId} max=${o.picker.max} default=${o.picker.defaultN}`);
          this.#abilityChoice = null;
          this.#splitPicker = { p: o.picker, n: o.picker.defaultN, weapon: row?.name ?? this.selectedWeapon };
          this.render();
        } else if (o.action) this.#assignWithChoices([], o.action, row?.name ?? this.selectedWeapon);
        else this.render();
        return;
      }
      const acts = F.shootingAssignActions(this.session.ctx, st, shooter, clicked);
      if (acts.length === 0) this.#fail(`no weapon of ${shooter} can be assigned to ${clicked}`);
      else if (this.runAll(acts).valid) {
        const names = new Map(weaponRows(this.session.ctx, st, shooter).map((r) => [r.weapon_id, r.name]));
        for (const a of acts) {
          const w = String(a.payload?.weapon_id ?? '');
          this.#remember(w, '', names.get(w) ?? w);
        }
        // _on_quick_assign_all_to_target: the last target; "Apply to All" hidden
        const ap = this.#applyState();
        ap.target = clicked;
        ap.visible = false;
        this.render();
      }
      return;
    }
    // SHOOTING: a click on a friendly unit that can shoot selects it as the shooter at once (gap sweep row 27,
    // ShootingController._try_click_select_shooter); while the current shooter has staged assignments Godot asks first
    // (row 28, UnitSwitchConfirmDialog: "<shooter>'s staged target assignments will be discarded.")
    if (phase === F.Phase.SHOOTING) {
      const u = F.actingUnit(st, clicked);
      const sel = u !== shooter ? this.available().actions.find((a) => a.type === 'SELECT_SHOOTER' && actionUnit(a) === u) : undefined;
      const staged = shooter !== '' && ((st.phase_state?.shooting?.pending_assignments ?? []) as unknown[]).length > 0;
      if (sel && staged) {
        console.info(`[board] ShootingController: Click-to-select ${u} while ${shooter} has staged assignments — asking player`);
        this.switchAsk = { from: shooter, to: u, kind: 'shoot' };
        this.render();
        return;
      }
      const act = sel && !staged ? F.asDispatchable(sel) : null;
      if (act) {
        console.info(`[board] click-to-select shooter ${u}`);
        this.select(u);
        this.run(act);
        return;
      }
    }
    // SHOOTING: an enemy the shooter cannot target (ShootingController._handle_board_click, gap sweep row 29): say why
    if (phase === F.Phase.SHOOTING && shooter && this.#isEnemyOf(shooter, clicked) && !this.#targets().includes(F.actingUnit(st, clicked))) {
      let why = '';
      try {
        why = explainTargetIneligibility(shooter, F.actingUnit(st, clicked), st as never, previewEnv(this.session.ctx, st).targeting as never).reason;
      } catch (err) {
        console.warn('[board] target ineligibility query failed', err);
      }
      this.#warnClick(why || 'Target cannot be shot');
      return;
    }
    // CHARGE: toggle a target of the selected unit (an attached character is charged through its bodyguard)
    if (phase === F.Phase.CHARGE && this.selected && this.#canDeclare(this.selected) && this.#targets().includes(F.actingUnit(st, clicked))) {
      const t = F.actingUnit(st, clicked);
      if (additive) {
        if (this.chosen.has(t)) this.chosen.delete(t);
        else this.chosen.add(t);
      } else {
        // a plain click: that target alone (ItemList.select(idx, true) clears the others)
        this.chosen.clear();
        this.chosen.add(t);
      }
      this.render();
      return;
    }
    // CHARGE: an enemy the armed charger cannot charge (ChargeController._try_click_select_target, row 34): say why
    if (phase === F.Phase.CHARGE && this.selected && this.#canDeclare(this.selected) && this.#isEnemyOf(this.selected, clicked)) {
      const t = F.actingUnit(st, clicked);
      let why = chargeTargetIneligibilityReason(this.selected, t, st);
      if (why === '') why = `${this.#name(t)} is not in this unit's target list`;
      this.#warnClick(why);
      return;
    }
    // FIGHT: pick the attack target
    const fight = this.activeFight();
    if (fight && fight.targets.includes(clicked)) {
      fight.target = clicked;
      this.render();
      return;
    }
    // MovementController._try_select_unit_from_board: switching away from a unit with an unconfirmed move asks first
    const to = F.actingUnit(st, clicked);
    if (phase === F.Phase.MOVEMENT && !this.session.free && this.selected) {
      const from = F.actingUnit(st, this.selected);
      const own = Number(st.units?.[to]?.owner ?? 0) === Number(st.meta?.active_player ?? -1);
      const listed = this.available().actions.some((a) => actionUnit(a) === to);
      if (from !== to && own && listed && F.pendingUnconfirmedMove(st, from)) {
        console.info(`[board] MovementController: Click-to-select ${to} while ${from} has an unconfirmed move — asking player`);
        this.switchAsk = { from, to };
        this.render();
        return;
      }
    }
    this.select(to);
  }

  /**
   * The open stratagem window's options as @w40k/ui-kit builds them for its StratagemDialog (windowRequest:
   * per card and target, with the variant / secondary choice in the action's context — Custodes ka'tah
   * cards, Master of Ka'tahs, Sword of the Throne's mark, …), or null when no window waits. Narrowed to
   * `windowPick` when set.
   */
  windowOptions(): { key: string; player: number; title: string; options: PromptOption[]; all: PromptOption[]; decline: Dict | null } | null {
    const req = windowRequest(this.state as never);
    if (!req) {
      this.#windowKey = '';
      this.windowPick = '';
      return null;
    }
    if (req.key !== this.#windowKey) {
      this.#windowKey = req.key;
      this.windowPick = '';
    }
    const pick = this.windowPick;
    const options = pick ? req.options.filter((o) => targetOf(o) === pick) : req.options;
    return { key: req.key, player: req.player, title: req.title, options, all: req.options, decline: (req.decline?.action ?? null) as Dict | null };
  }

  /** Units the open window lets the player tap: its targets, and once narrowed to a target its secondary picks (units). */
  windowTapTargets(): string[] {
    const w = this.windowOptions();
    if (!w) return [];
    const out = new Set<string>();
    for (const o of w.all) if (targetOf(o)) out.add(targetOf(o));
    if (this.windowPick) for (const o of w.options) if (secondaryOf(o) && this.state.units?.[secondaryOf(o)]) out.add(secondaryOf(o));
    return [...out];
  }

  /** The window options (narrowed to the picked unit, if any) whose secondary is objective `objectiveId`. */
  #objectiveOptions(objectiveId: string): PromptOption[] {
    const w = this.windowOptions();
    if (!w) return [];
    return (this.windowPick ? w.options : w.all).filter((o) => secondaryObjective(secondaryOf(o)) === objectiveId);
  }

  /** Objectives a tap can answer now (ringed on the board, as window-target units are). */
  windowObjectiveTargets(): string[] {
    const w = this.windowOptions();
    if (!w || this.opts.windowTaps === false) return [];
    const ids = new Set<string>();
    for (const o of this.windowPick ? w.options : w.all) {
      const id = secondaryObjective(secondaryOf(o));
      if (id && this.#objectiveOptions(id).length === 1) ids.add(id);
    }
    return [...ids];
  }

  /**
   * A tap on objective marker `objectiveId` while a window waits (Z4 U3): the one option whose secondary is that
   * objective is used (true = handled); with several (more than one unit can use it), tap the unit first.
   */
  windowTapObjective(objectiveId: string): boolean {
    if (this.opts.windowTaps === false) return false;
    const m = this.#objectiveOptions(objectiveId);
    if (m.length !== 1) return false;
    this.run(m[0].action as Dict);
    return true;
  }

  /**
   * A tap on `clicked` while a stratagem window waits (true = handled). Narrowed to a target: a tap on one of
   * its secondary units picks that option. Otherwise: the unit's options — one answers at once, several
   * (DACATARAI / KAPTARIS on one unit, or a card with a choice to make) narrow the panel to that unit.
   */
  windowTap(clicked: string): boolean {
    if (this.opts.windowTaps === false) return false;
    const w = this.windowOptions();
    if (!w) return false;
    const ids = [clicked, F.actingUnit(this.state, clicked)];
    if (this.windowPick) {
      const m = w.options.filter((o) => ids.includes(secondaryOf(o)));
      if (m.length === 1) {
        this.run(m[0].action as Dict);
        return true;
      }
    }
    const mine = w.all.filter((o) => ids.includes(targetOf(o)));
    if (mine.length === 0) return false;
    if (mine.length === 1) {
      this.run(mine[0].action as Dict);
      return true;
    }
    this.windowPick = targetOf(mine[0]);
    this.select(F.actingUnit(this.state, this.windowPick));
    this.opts.onWindowPick?.(this.windowPick);
    return true;
  }

  /**
   * FightController._cus11e_route_step_unit (FightController.gd:2798, :2974): choosing a unit to pile in / consolidate
   * first sends CUS11E_SELECT_PILE_IN_UNIT / _CONSOLIDATION_UNIT when its owner has a card for the
   * unit_selected_to_pile_in / _consolidate window (Custodes LIGHTNING WRATH / EMPEROR'S DOMAIN, SM TACTICAL FOCUS) —
   * ui-kit custodesStepRoute. Once per unit and step (FightPhase _cus11e_step_asked). true: a window is now open, so
   * the move waits for it.
   */
  routeStepUnit(unitId: string): boolean {
    if (this.session.phase === F.Phase.MOVEMENT) return this.#beginOnSelect(unitId);
    if (this.session.phase !== F.Phase.FIGHT || this.#move) return false;
    const kind = this.#dragKind(unitId);
    if (kind !== 'PILE_IN' && kind !== 'CONSOLIDATE') return false;
    const step = kind === 'PILE_IN' ? 'pile_in' : 'consolidate';
    if (this.state.phase_state?.fight?._cus11e_step_asked?.[`${step}:${unitId}`]) return false;
    const route = custodesStepRoute(this.session.ctx as never, this.state as never, step, unitId);
    if (!route) return false;
    const owner = Number(this.state.units?.[unitId]?.owner ?? 0);
    if (this.session.seat && this.session.seat !== owner) return false;
    // only where the phase takes it (the 11e Pile In / Consolidate step): otherwise the move starts at once
    if (!this.session.validate(route as Dict).valid) return false;
    if (!this.run(route as Dict)) return false;
    return F.pendingWindow(this.state) !== null;
  }

  /**
   * MovementController._on_unit_selected (MovementController.gd:1323): selecting a unit with no move in progress sends
   * BEGIN_NORMAL_MOVE at once, so a unit_selected_to_move window it opens (Custodes CALISTUS on a readied unit) is
   * answered before the drag. The board folds BEGIN into the drag instead, which would pause on that window, so it
   * sends BEGIN on selection only when BEGIN opens a window. true: a window is open, so the move waits for it.
   */
  #beginOnSelect(unitId: string): boolean {
    if (this.#move || !unitId) return false;
    const st = this.state;
    if (F.pendingWindow(st)) return false;
    if (F.movementReactiveMove(st) || F.activeMove(st, unitId) || st.units?.[unitId]?.embarked_in) return false;
    if (this.#dragKind(unitId) !== 'move') return false;
    if (this.session.seat && this.session.seat !== Number(st.units?.[unitId]?.owner ?? 0)) return false;
    const begin: Dict = { type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId };
    const t = this.session.trialState?.([begin]);
    if (!t?.verdict.valid || !F.pendingWindow(t.state as Dict)) return false;
    if (!this.run(begin)) return false;
    return F.pendingWindow(this.state) !== null;
  }

  select(unitId: string): void {
    // Main._deploy_try_switch_unit: a half-placed unit is not left stranded
    const dd = this.deployDraft;
    if (dd && unitId !== this.placing && DD.placedCount(dd) > 0) {
      this.error = 'Undo the placed models before switching units';
      this.render();
      return;
    }
    // MovementController.select_unit: switching to a different unit auto-confirms the previous unit's staged move
    // (a free planner session stages nothing to confirm: PlannerSession takes the drop's STAGEs as the move)
    if (unitId !== this.selected && this.selected && this.session.phase === F.Phase.MOVEMENT && !this.session.free) {
      const prev = F.actingUnit(this.state, this.selected);
      if (prev !== F.actingUnit(this.state, unitId) && F.pendingUnconfirmedMove(this.state, prev)) this.#step(() => this.#autoConfirm([prev]));
    }
    if (unitId && unitId !== this.selected) this.routeStepUnit(unitId);
    // the calc planner owns the selection: a select is a tap on the host (PlannerHooks.tapUnit), unless already its pick
    const pl = this.#planner();
    if (pl?.hooks.tapUnit && pl.hooks.selected && unitId && pl.hooks.selected() !== pl.tokenOf(unitId)) {
      pl.hooks.tapUnit(pl.tokenOf(unitId));
      pl.refresh();
    }
    const changed = unitId !== this.selected;
    if (changed) {
      this.chosen.clear();
      this.last = null;
      if (this.groupUnit && F.actingUnit(this.state, unitId) !== this.groupUnit) this.clearGroup(false);
      if (this.placing && this.placing !== unitId) this.placing = '';
    }
    this.selected = unitId;
    this.error = '';
    this.render();
    if (changed) this.opts.onSelect?.(unitId || null);
  }

  /** Move `unitId` by (dx, dy) board px as a drop would (also the e2e path). */
  dragUnit(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null = null): Verdict {
    if (this.routeStepUnit(unitId)) {
      const v = { valid: false, reason: 'a stratagem window opened for this unit first — answer it, then move', failedAt: -1 };
      this.selected = unitId;
      this.render();
      return v;
    }
    const kind = this.#dragKind(unitId);
    if (!kind) {
      const v = { valid: false, reason: 'the engine offers no move for this unit now', failedAt: -1 };
      this.last = { unitId, dx, dy, verdict: v, dispatched: false };
      this.render();
      return v;
    }
    if (kind === 'charge' || kind === 'hi') return this.#stageChargeDrag(unitId, dx, dy, only);
    const v = this.#trial(kind, unitId, dx, dy, only);
    let dispatched = false;
    let out = v;
    if (v.valid) {
      out = this.runAll(this.#dragActions(kind, unitId, dx, dy, only));
      dispatched = out.valid;
    }
    this.last = { unitId, dx, dy, verdict: out, dispatched, only };
    this.selected = unitId;
    this.render();
    return out;
  }

  // ------------------------------------------------------------------ MOVEMENT multi-select (group drag)

  /**
   * The unit a group may be made of now: the selected unit's acting unit while it can move (MOVEMENT), or pile in /
   * consolidate (FIGHT: a touch screen has no Shift-drag, so Box select / Select all pick the models that move); '' otherwise.
   */
  #groupable(): string {
    if (!this.selected) return '';
    const u = F.actingUnit(this.state, this.selected);
    return groupKind(this.session.phase, this.#dragKind(u)) || (this.#fightDraft && this.#move?.spec.unitId === u) ? u : '';
  }

  /** Replace the multi-selection (keys of `unitId`'s and its attached characters' models; others are dropped). */
  setGroup(unitId: string, keys: Iterable<string>): void {
    const ok = new Set(F.allGroupKeys(this.state, unitId));
    this.group = new Set([...keys].filter((k) => ok.has(k)));
    this.groupUnit = this.group.size ? unitId : '';
    this.groupNote = '';
    this.render();
  }

  /** Ctrl/Cmd-click (MovementController _handle_multi_select_click): add or remove one model. */
  toggleGroupModel(unitId: string, key: string): void {
    const next = this.groupUnit === unitId ? new Set(this.group) : new Set<string>();
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (this.selected === '' || F.actingUnit(this.state, this.selected) !== unitId) this.select(unitId);
    this.setGroup(unitId, next);
  }

  /**
   * MovementController._on_unit_move_confirmed (MovementController.gd:2147-2153): "The confirmed unit's multi-selection
   * dies with its move — a selection that outlives the confirm ... group-drags the wrong models". Whatever confirmed it
   * (End This Unit's Move, a unit switch's auto-confirm, End Movement, a networked room), a group whose unit's move is
   * completed is let go.
   */
  #dropConfirmedGroup(): void {
    if (!this.groupUnit || this.session.phase !== F.Phase.MOVEMENT || this.session.free) return;
    if (F.activeMove(this.state, this.groupUnit)?.completed !== true) return;
    console.info(`[board] MovementController: ${this.groupUnit}'s move is confirmed — its model selection is cleared`);
    this.group.clear();
    this.groupUnit = '';
    this.groupNote = '';
  }

  /** MovementController._select_all_unit_models (Ctrl+A). */
  selectAllModels(): void {
    const u = this.#groupable();
    if (u) this.setGroup(u, F.allGroupKeys(this.state, u));
  }

  /** MovementController._select_models_in_box: the selected unit's models with their centre in the box (board px corners). */
  selectBox(a: { x: number; y: number }, b: { x: number; y: number }): string[] {
    const u = this.#groupable();
    if (!u) return [];
    const keys = F.modelsInBox(this.state, u, a, b);
    this.setGroup(u, keys);
    return keys;
  }

  clearGroup(render = true): void {
    this.group.clear();
    this.groupUnit = '';
    this.groupNote = '';
    if (render) this.render();
  }

  /** Touch: arm (or disarm) a selection box for the next drag on empty board. */
  armBoxSelect(on = !this.boxArmed): void {
    this.boxArmed = on && this.#groupable() !== '';
    this.render();
  }

  /** The members of a refused group drop that can be placed (each alone, then together), or an empty set. */
  #placeable(unitId: string, dx: number, dy: number, members: readonly string[]): Set<string> {
    const ok = new Set(members.filter((k) => this.#trial('move', unitId, dx, dy, new Set([k])).valid));
    if (ok.size === 0 || ok.size === members.length) return ok.size === members.length ? new Set() : ok;
    return this.#trial('move', unitId, dx, dy, ok).valid ? ok : new Set();
  }

  /**
   * The drop of a board drag: a group drag through dragGroup (whole group, else the members that fit, the rest stay
   * picked), anything else through dragUnit. A whole-unit drag's implicit group is let go again unless a partial drop
   * left models behind (they stay picked with the note, as after a Ctrl+A group drag).
   */
  #dropDrag(d: Drag): void {
    const dx = Math.round(d.dx * 100) / 100;
    const dy = Math.round(d.dy * 100) / 100;
    // Y1 cf_g01 #769: a pile-in / consolidate drag whose pointer is let go where it started (the red ghost pulled back) is
    // no move — sent, it was a CONSOLIDATE with every model where it stood, and the unit's consolidation was gone (Godot's
    // _end_model_drag_pile_in sends nothing: the move goes out on Confirm). The pointer's own path decides: a real drag the
    // board shrinks to nothing (every model locked in base contact, 12.08) still goes out as the unit's move in place.
    if ((d.kind === 'PILE_IN' || d.kind === 'CONSOLIDATE') && d.pointerLen !== undefined && d.pointerLen < 0.5 && Math.hypot(dx, dy) < 0.5) {
      console.info(`[board] FightController: ${d.kind.toLowerCase()} drag of ${d.unitId} let go where it started: no move sent`);
      this.fightDrag = null;
      this.render();
      return;
    }
    if (!d.group) {
      this.dragUnit(d.unitId, dx, dy, d.only);
      return;
    }
    this.dragGroup(dx, dy);
    if (d.implicitGroup && !this.groupNote.startsWith('Placed ')) {
      const note = this.groupNote;
      this.group.clear();
      this.groupUnit = '';
      this.groupNote = '';
      if (note) this.error = note;
      this.render();
    }
  }

  /**
   * Drop the group by (dx, dy) board px (MovementController._end_group_drag): the whole group if it can go;
   * else partial placement (the members that can be placed move, the rest stay selected); else refused.
   */
  dragGroup(dx: number, dy: number): Verdict {
    const unitId = this.groupUnit;
    const members = [...this.group];
    if (!unitId || members.length === 0) return { valid: false, reason: 'no models selected', failedAt: -1 };
    const all = new Set(members);
    // a charge / Heroic Intervention group (row 45): the picked models are staged together, nothing is sent
    const kind = this.#dragKind(unitId);
    if (kind === 'charge' || kind === 'hi') {
      const out = this.dragUnit(unitId, dx, dy, all);
      this.groupNote = out.valid ? '' : `No model in the group can be placed there (${out.reason})`;
      this.render();
      return out;
    }
    const whole = this.#trial('move', unitId, dx, dy, all);
    const part = whole.valid ? all : this.#placeable(unitId, dx, dy, members);
    const out = this.dragUnit(unitId, dx, dy, part.size ? part : all);
    if (out.valid && this.last?.dispatched && part.size && part.size < members.length) {
      const blocked = members.filter((k) => !part.has(k));
      this.group = new Set(blocked);
      this.groupNote = `Placed ${part.size} of ${members.length} models — ${blocked.length} couldn't be placed there (${whole.reason})`;
      this.render();
    } else {
      this.groupNote = out.valid ? '' : `No model in the group can be placed there (${out.reason})`;
      this.render();
    }
    return out;
  }

  // ------------------------------------------------------------------ reactive move (Ork11eReactiveMovePanel)

  /** The reactive move this seat makes now (a window follow-up: GRAB IT, Mobile Hunter, ...), or null (none, or the other seat's / an AI's). */
  reactiveMove(): F.ReactiveMove | null {
    const rm = F.reactiveMove(this.state);
    if (!rm) return null;
    const s = this.session;
    if (s.seat) return rm.player === s.seat ? rm : null;
    return s.ctx.seats?.isAi?.(rm.player) ? null : rm;
  }

  /**
   * The phase's move info (ShootingPhase.ork11e_reactive_move_info / SMCodexAMovement.fight_move_info) for the
   * models where they are now, or for a translation from the origin: the result of a trial STAGE.
   */
  reactiveInfo(t?: { x: number; y: number }): Dict | null {
    const rm = F.reactiveMove(this.state);
    if (!rm) return null;
    const tr = this.session.trialState?.([t ? F.reactiveStageAction(rm, t) : F.reactiveStageCurrent(this.state, rm)]);
    return (tr?.result?.ork11e_reactive_move as Dict | undefined) ?? null;
  }

  /** Stage the move at a translation from its origin (a drag: current translation + the drag; a click: the point - the origin's centre). */
  reactiveStage(t: { x: number; y: number }): boolean {
    const rm = this.reactiveMove();
    return rm ? this.run(F.reactiveStageAction(rm, t)) : false;
  }

  /** A press on one of the moving unit's models (its base + 4px, as ShootingController tests it). */
  #onReactiveUnit(rm: F.ReactiveMove, p: { x: number; y: number }): boolean {
    for (const key of Object.keys(rm.origin)) {
      const i = key.lastIndexOf(':');
      const m = (this.state.units?.[key.slice(0, i)]?.models ?? [])[Number(key.slice(i + 1))];
      if (!m?.position) continue;
      const r = (Number(m.base_mm ?? 32) / 2) * (40 / 25.4) + 4;
      if (Math.hypot(Number(m.position.x) - p.x, Number(m.position.y) - p.y) <= r) return true;
    }
    return false;
  }

  /** The origin (dashed), the reach around its centre and, while dragging, the models at origin + translation (green / red + the phase's reason). */
  #reactiveOverlay(): void {
    const svg = this.opts.board.querySelector('svg');
    const rm = F.reactiveMove(this.state);
    if (!svg || !rm) return;
    svg.querySelector('g.reactive-move')?.remove();
    const c = F.reactiveOriginCentre(rm);
    const out: string[] = [`<g class="reactive-move" data-unit="${esc(rm.unitId)}" data-player="${rm.player}" data-max="${rm.maxInches}" pointer-events="none">`];
    out.push(`<circle class="reactive-reach" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${(rm.maxInches * 40).toFixed(1)}" fill="#ffd400" fill-opacity="0.06" stroke="#ffd400" stroke-width="4" stroke-dasharray="14 8"/>`);
    const base = (key: string): number => {
      const i = key.lastIndexOf(':');
      const m = (this.state.units?.[key.slice(0, i)]?.models ?? [])[Number(key.slice(i + 1))];
      return (Number(m?.base_mm ?? 32) / 2) * (40 / 25.4);
    };
    // where each model started (its token's outline, dashed)
    const token = (k: string): { tok: Element | null; at: { x: number; y: number } | null } => {
      const i = k.lastIndexOf(':');
      const uid = k.slice(0, i);
      const m = (this.state.units?.[uid]?.models ?? [])[Number(k.slice(i + 1))];
      return { tok: m ? svg.querySelector(`g.unit[data-unit="${cssEsc(uid)}"] g.model[data-model="${cssEsc(String(m.id))}"]`) : null, at: m?.position ? { x: Number(m.position.x), y: Number(m.position.y) } : null };
    };
    for (const [k, o] of Object.entries(rm.origin)) {
      const { tok, at } = token(k);
      const shape = tok?.querySelector('circle,ellipse,rect');
      if (!shape || !at) {
        out.push(`<circle class="reactive-origin" data-key="${esc(k)}" cx="${o.x.toFixed(1)}" cy="${o.y.toFixed(1)}" r="${base(k).toFixed(1)}" fill="none" stroke="#ffd400" stroke-width="3" stroke-dasharray="6 5"/>`);
        continue;
      }
      const c = shape.cloneNode(true) as Element;
      c.setAttribute('class', 'reactive-origin');
      c.setAttribute('data-key', k);
      c.setAttribute('fill', 'none');
      c.setAttribute('stroke', '#ffd400');
      c.setAttribute('stroke-width', '3');
      c.setAttribute('stroke-dasharray', '6 5');
      out.push(`<g transform="translate(${(o.x - at.x).toFixed(2)} ${(o.y - at.y).toFixed(2)})"><g transform="${tok!.getAttribute('transform') ?? ''}">${c.outerHTML}</g></g>`);
    }
    const d = this.#rdrag;
    if (d && d.onUnit && d.moved) {
      const t = F.clampTranslation(rm, { x: rm.translation.x + d.dx, y: rm.translation.y + d.dy });
      const ok = d.info ? !!d.info.valid : null;
      const col = ok === null ? '#888' : ok ? '#1ea84a' : '#e01e1e';
      out.push(`<g class="ghost reactive-ghost ${ok === null ? 'pending' : ok ? 'legal' : 'illegal'}" data-valid="${ok === null ? '' : String(ok)}" data-moved="${d.info ? Number(d.info.moved_inches ?? 0).toFixed(2) : ''}">`);
      // each model's own token (oval / rectangular bases too), shifted to origin + translation
      for (const [k, o] of Object.entries(rm.origin)) {
        const i = k.lastIndexOf(':');
        const uid = k.slice(0, i);
        const m = (this.state.units?.[uid]?.models ?? [])[Number(k.slice(i + 1))];
        const tok = m ? svg.querySelector(`g.unit[data-unit="${cssEsc(uid)}"] g.model[data-model="${cssEsc(String(m.id))}"]`) : null;
        const dx = o.x + t.x - Number(m?.position?.x ?? o.x);
        const dy = o.y + t.y - Number(m?.position?.y ?? o.y);
        if (!tok) {
          out.push(`<circle class="ghost-model" data-key="${esc(k)}" cx="${(o.x + t.x).toFixed(1)}" cy="${(o.y + t.y).toFixed(1)}" r="${base(k).toFixed(1)}" fill="${col}" fill-opacity="0.45" stroke="${col}" stroke-width="3"/>`);
          continue;
        }
        const c = tok.cloneNode(true) as SVGGElement;
        c.querySelector('g.marks')?.remove(); // the token's markers are not the ghost's
        c.removeAttribute('data-model');
        c.setAttribute('class', 'ghost-model');
        c.setAttribute('data-key', k);
        for (const sh of Array.from(c.querySelectorAll('circle,ellipse,rect'))) {
          sh.setAttribute('fill', col);
          sh.setAttribute('fill-opacity', '0.45');
          sh.setAttribute('stroke', col);
          sh.setAttribute('stroke-width', '3');
          sh.removeAttribute('stroke-dasharray');
        }
        for (const tx of Array.from(c.querySelectorAll('text'))) tx.remove();
        out.push(`<g transform="translate(${dx.toFixed(2)} ${dy.toFixed(2)})">${c.outerHTML}</g>`);
      }
      if (d.info) {
        const txt = d.info.valid ? `${Number(d.info.moved_inches ?? 0).toFixed(1)}" of ${Number(rm.maxInches).toFixed(0)}"` : ((d.info.violations ?? []) as string[]).join('; ');
        out.push(`<text class="ghost-reason" x="${(c.x + t.x + 30).toFixed(1)}" y="${(c.y + t.y - 50).toFixed(1)}" font-family="sans-serif" font-size="24" font-weight="700" fill="${col}" stroke="#fff" stroke-width="5" paint-order="stroke">${esc(txt.length > 90 ? `${txt.slice(0, 88)}…` : txt)}</text>`);
      }
      out.push('</g>');
    }
    out.push('</g>');
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = out.join('');
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** ChargeController._on_auto_path_charge (Snap to Contact): the unit's models to the nearest declared target, in one step. */
  snapToContact(unitId: string): Verdict {
    if (this.#hiFor(unitId)) return this.#snapHeroicIntervention(unitId);
    // ChargeController._on_auto_path_charge snaps models_to_move: only the models not placed yet (a drag or an earlier
    // snap placed the others; _stage_auto_path_placement erased them). Placed models stay; the rest snap around them.
    const staged = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    if (staged && Object.keys(staged.ends).length > 0) {
      const work = structuredClone(this.state) as Dict;
      for (const { key, src, m } of this.#chargeRows(unitId)) {
        const e = staged.ends[key];
        const wm = e ? ((work.units[src].models ?? []) as Dict[]).find((x) => String(x.id) === String(m.id)) : null;
        if (wm && e) wm.position = { x: e.x, y: e.y };
      }
      const rr = F.snapToContact(this.session.ctx, work, unitId);
      const ends = { ...staged.ends };
      let added = 0;
      for (const [k, path] of Object.entries((rr.actions?.[0]?.payload?.per_model_paths ?? {}) as Dict)) {
        if (k in ends) continue;
        const last = (path as unknown[])[(path as unknown[]).length - 1] as unknown;
        ends[k] = Array.isArray(last) ? { x: Number(last[0]), y: Number(last[1]) } : { x: Number((last as Dict).x), y: Number((last as Dict).y) };
        added++;
      }
      if (added > 0) this.#setStage(unitId, ends);
      this.chargeNote = added > 0 ? `Snapped ${added} more model(s); the ${Object.keys(staged.ends).length} already placed stay — Confirm Charge Moves to make it` : 'No unplaced model could snap toward the charge targets';
      this.render();
      return { valid: added > 0, reason: added > 0 ? '' : this.chargeNote, failedAt: -1 };
    }
    const r = F.snapToContact(this.session.ctx, this.state, unitId);
    const snap = r.actions ? r.actions.filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE') : null;
    // the per-model snap can leave a formation the phase refuses as a whole (coherency, every target engaged, 11.04):
    // then the AI's legal charge formation (AIDecisionMaker._compute_charge_move), when the phase takes it (G5)
    if (!snap || !this.session.trial(snap).valid) {
      // then a compact block around the target (web, for formations neither mover gets right: an attached CHARACTER, 11.04)
      const refusal = (apply: Dict): string | null => {
        const t = this.session.trial([apply]);
        return t.valid ? null : String(t.reason ?? 'refused');
      };
      const ai = aiChargeMoveActions(this.session.ctx, this.state, unitId, (apply) => refusal(apply) === null);
      let aiMove = ai ? ai.filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE') : null;
      if (!aiMove || !this.session.trial(aiMove).valid) {
        const cc = compactChargeMoveActions(this.session.ctx, this.state, unitId, refusal);
        aiMove = cc ? cc.filter((a) => a.type !== 'COMPLETE_UNIT_CHARGE') : null;
      }
      if (aiMove && this.session.trial(aiMove).valid) {
        const n = this.#stageApplyAction(unitId, aiMove[0]);
        this.chargeNote = `Snapped into a legal charge formation (${n} model(s)) — Confirm Charge Moves to make it`;
        this.render();
        return { valid: true, reason: '', failedAt: -1 };
      }
    }
    if (!snap) {
      this.chargeNote = 'No model can move toward the charge targets';
      this.render();
      return { valid: false, reason: this.chargeNote, failedAt: -1 };
    }
    // every placement was refused (G5 desktop t8: the spots in engagement range within the roll are taken by other
    // models): say so and point at Skip Charge, instead of sending a move the phase refuses
    const sv = this.session.trial(snap);
    if (!sv.valid) {
      const canSkip = this.session.validate({ type: 'SKIP_CHARGE', actor_unit_id: unitId }).valid;
      this.chargeNote = `No legal charge move found for this roll (${sv.reason}). Drag the models yourself${canSkip ? ', or Skip Charge' : ''}.`;
      this.render();
      return { valid: false, reason: sv.reason, failedAt: sv.failedAt };
    }
    this.#stageApplyAction(unitId, snap[0]);
    this.chargeNote = `Snapped ${r.contact.length} model(s) into contact${r.closest.length ? `, ${r.closest.length} as close as possible` : ''}${r.unplaced.length ? `, ${r.unplaced.length} could not move` : ''} — Confirm Charge Moves to make it`;
    this.render();
    return { valid: true, reason: '', failedAt: -1 };
  }

  /** Snap to Contact for a Heroic Intervention (ChargeController _on_auto_path_charge with is_hi_move): stage, then Confirm. */
  #snapHeroicIntervention(unitId: string): Verdict {
    const staged = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const work = structuredClone(this.#chargeCheckState(unitId)) as Dict;
    for (const { key, src, m } of this.#chargeRows(unitId)) {
      const e = staged?.ends[key];
      const wm = e ? ((work.units[src].models ?? []) as Dict[]).find((x) => String(x.id) === String(m.id)) : null;
      if (wm && e) wm.position = { x: e.x, y: e.y };
    }
    const r = F.snapToContact(this.session.ctx, work, unitId);
    const ends = { ...(staged?.ends ?? {}) };
    let added = 0;
    for (const [k, path] of Object.entries((r.actions?.[0]?.payload?.per_model_paths ?? {}) as Dict)) {
      if (k in ends) continue;
      const last = (path as unknown[])[(path as unknown[]).length - 1] as unknown;
      ends[k] = Array.isArray(last) ? { x: Number(last[0]), y: Number(last[1]) } : { x: Number((last as Dict).x), y: Number((last as Dict).y) };
      added++;
    }
    if (added > 0) this.#setStage(unitId, ends);
    const v = added > 0 ? this.session.trial([this.#chargeApply(unitId, ends)]) : null;
    this.chargeNote = added === 0 ? 'No model can move toward the Heroic Intervention targets' : `Snapped ${added} model(s)${v && !v.valid ? ` — not legal yet (${v.reason})` : ''} — Confirm Charge Moves to make the Heroic Intervention`;
    this.render();
    return { valid: added > 0, reason: added > 0 ? '' : this.chargeNote, failedAt: -1 };
  }

  // ------------------------------------------------------------------ staged charge move (ChargeController)

  /** The live Charge / Used / Left readout next to the grabbed model of a charge drag (row 43). */
  #chargeReadout(d: Drag): void {
    const svg = this.opts.board.querySelector('svg');
    svg?.querySelector('g.charge-readout')?.remove();
    const ci = d.chargeInfo;
    if (!svg || !ci || !d.moved) return;
    const g = document.createElementNS(SVGNS, 'g');
    g.innerHTML = chargeReadoutSvg(ci.at, ci.roll, ci.used, ci.terrain);
    const el = g.firstElementChild;
    if (el) {
      if (d.chargeSnap) el.setAttribute('data-snapped', d.chargeSnap.target);
      this.#drawRoot(svg).appendChild(el);
    }
  }

  /** The charging unit's and its attached characters' models: per_model_paths key, model, its unit. */
  #chargeRows(unitId: string): Array<{ key: string; src: string; m: Dict }> {
    const out: Array<{ key: string; src: string; m: Dict }> = [];
    for (const id of [unitId, ...attachedCharacterIds(unitId, this.state as never).map(String)])
      for (const m of ((this.state.units?.[id]?.models ?? []) as Dict[])) if (m && m.alive !== false && m.position) out.push({ key: id === unitId ? String(m.id) : `${id}:${String(m.id)}`, src: id, m });
    return out;
  }

  /** The staged end points after moving the picked models (`only`: flows group keys; null: the bodyguard) by (dx, dy). */
  #stageEnds(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null): { [k: string]: { x: number; y: number } } {
    const st = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const out = { ...(st?.ends ?? {}) };
    for (const { key, src, m } of this.#chargeRows(unitId)) {
      if (only ? !only.has(`${src}/${String(m.id)}`) : src !== unitId) continue;
      const at = out[key] ?? { x: Number(m.position.x), y: Number(m.position.y) };
      out[key] = { x: Math.round((at.x + dx) * 100) / 100, y: Math.round((at.y + dy) * 100) / 100 };
    }
    return out;
  }

  /**
   * ChargeController per_model_paths (row 47): where the model stands, the waypoints of its earlier hops, the spot it
   * was placed at when it is moved on from there, then `e`.
   */
  #chargePath(unitId: string, key: string, origin: { x: number; y: number }, e: { x: number; y: number }): Array<{ x: number; y: number }> {
    const st = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const pts = [origin, ...(st?.via[key] ?? [])];
    const placed = st?.ends[key];
    if (placed && (placed.x !== e.x || placed.y !== e.y)) pts.push(placed);
    pts.push(e);
    return pts;
  }

  /** The inches a model has already moved along its staged path (each hop with its terrain penalty). */
  #chargeSpent(unitId: string, key: string, origin: { x: number; y: number }): number {
    const st = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const placed = st?.ends[key];
    if (!placed) return 0;
    const pts = [origin, ...(st?.via[key] ?? []), placed];
    let total = 0;
    for (let i = 1; i < pts.length; i++) total += chargeHopInches(this.state, unitId, pts[i - 1], pts[i]);
    return total;
  }

  /** The Heroic Intervention move of `unitId` when that unit is the one counter-charging (row 48), else null. */
  #hiFor(unitId: string): { unitId: string; player: number; mode: string; distance: number; targets: string[] } | null {
    const hi = F.heroicInterventionMove(this.state);
    return hi && hi.unitId === unitId ? hi : null;
  }

  /**
   * The state the per-model charge checks read: for a Heroic Intervention (ChargeController is_hi_move) the counter-charge
   * as the unit's pending charge (its distance and targets), so chargeModelDrop / the snap measure it like a charge.
   */
  #chargeCheckState(unitId: string, base: Dict = this.state): Dict {
    const hi = this.#hiFor(unitId);
    if (!hi) return base;
    const work = structuredClone(base) as Dict;
    work.phase_state = work.phase_state ?? {};
    work.phase_state.charge = work.phase_state.charge ?? {};
    work.phase_state.charge.pending_charges = { ...(work.phase_state.charge.pending_charges ?? {}), [unitId]: { distance: hi.distance, targets: [...hi.targets], declared_targets: [...hi.targets] } };
    // the HI is the defender's move: the checks measure it for its player, not the player whose Charge phase it is
    work.meta = { ...(work.meta ?? {}), active_player: hi.player };
    return work;
  }

  /** APPLY_CHARGE_MOVE for staged end points (paths from where each model stands), with the inferred targets. */
  #chargeApply(unitId: string, ends: { [k: string]: { x: number; y: number } }, rot: { [k: string]: number } = this.#chargeRots(unitId, false)): Dict {
    const paths: Dict = {};
    // ChargeController._on_confirm_charge_moves: per_model_rotations beside the paths (a Q/E turn of a placed model)
    const rots: Dict = {};
    for (const { key, m } of this.#chargeRows(unitId)) {
      const e = ends[key];
      if (!e) continue;
      paths[key] = this.#chargePath(unitId, key, { x: Number(m.position.x), y: Number(m.position.y) }, e).map((q) => [q.x, q.y]);
      if (key in rot) rots[key] = rot[key];
    }
    const payload: Dict = { per_model_paths: paths };
    if (Object.keys(rots).length > 0) payload.per_model_rotations = rots;
    // ChargeController (is_hi_move): the same staged tools (paths and rotations), confirmed as APPLY_HEROIC_INTERVENTION_MOVE
    const hi = this.#hiFor(unitId);
    if (hi) return { type: 'APPLY_HEROIC_INTERVENTION_MOVE', actor_unit_id: unitId, player: hi.player, payload };
    return withInferredTargets(this.state, { type: 'APPLY_CHARGE_MOVE', actor_unit_id: unitId, payload });
  }

  /**
   * The charge-stage rotations (charge key -> absolute rotation): the staged turns, plus (withDrag) the Q/E turn of the
   * model being dragged now (ChargeController._rotate_dragging_model).
   */
  #chargeRots(unitId: string, withDrag = true): { [k: string]: number } {
    const st = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const out = { ...(st?.rot ?? {}) };
    if (!withDrag || this.#dragTurn.size === 0) return out;
    for (const { key, src, m } of this.#chargeRows(unitId)) {
      const turn = this.#dragTurn.get(`${src}/${String(m.id)}`);
      if (turn === undefined || turn === 0) continue;
      out[key] = (out[key] ?? Number(m.rotation ?? 0)) + turn;
    }
    return out;
  }

  /** The per-model check of a placement (staged models where they are placed), '' when every moved model passes. */
  #stageProblem(unitId: string, ends: { [k: string]: { x: number; y: number } }, moved: readonly string[]): string {
    const errs = this.#stageErrors(unitId, ends, moved);
    return errs.map((x) => x.detail).join(', ');
  }

  /** The first moved model's refusals (chargeModelDrop) with the other placed models where they are placed. */
  #stageErrors(unitId: string, ends: { [k: string]: { x: number; y: number } }, moved: readonly string[]): Array<{ category: string; detail: string }> {
    const work = structuredClone(this.#chargeCheckState(unitId)) as Dict;
    const rows = this.#chargeRows(unitId);
    for (const { key, src, m } of rows) {
      const e = ends[key];
      if (!e || moved.includes(key)) continue;
      const wm = (work.units[src].models as Dict[]).find((x) => String(x.id) === String(m.id));
      if (wm) wm.position = { x: e.x, y: e.y };
    }
    for (const key of moved) {
      const row = rows.find((r) => r.key === key);
      const e = ends[key];
      if (!row || !e) continue;
      const chk = chargeModelDrop(this.session.ctx, work as never, unitId, key, this.#chargePath(unitId, key, { x: Number(row.m.position.x), y: Number(row.m.position.y) }, e));
      if (!chk.ok) return chk.errors.map((x) => ({ category: String(x.category), detail: String(x.detail) }));
    }
    return [];
  }

  /** ChargeController._check_position_would_overlap for a snap: the drag's models at (dx, dy) overlap another model. */
  #stageOverlaps(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null): boolean {
    const before = this.#chargeStage?.unitId === unitId ? this.#chargeStage.ends : {};
    const ends = this.#stageEnds(unitId, dx, dy, only);
    const moved = Object.keys(ends).filter((k) => !before[k] || before[k].x !== ends[k].x || before[k].y !== ends[k].y);
    return this.#stageErrors(unitId, ends, moved).some((x) => x.category === 'OVERLAP');
  }

  /** A drop of the charging unit (or the picked models): placed when each moved model passes, else refused. */
  #stageChargeDrag(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null): Verdict {
    const before = this.#chargeStage?.unitId === unitId ? this.#chargeStage.ends : {};
    const ends = this.#stageEnds(unitId, dx, dy, only);
    const rot = this.#chargeRots(unitId);
    const moved = Object.keys(ends).filter((k) => !before[k] || before[k].x !== ends[k].x || before[k].y !== ends[k].y);
    const why = this.#stageProblem(unitId, ends, moved);
    if (why !== '') {
      const v = { valid: false, reason: why, failedAt: 0 };
      this.last = { unitId, dx, dy, verdict: v, dispatched: false, only };
      this.selected = unitId;
      this.render();
      return v;
    }
    this.#setStage(unitId, ends, {}, rot);
    this.last = null;
    this.selected = unitId;
    this.chargeNote = `${Object.keys(ends).length} model(s) placed — Confirm Charge Moves to make the charge`;
    this.render();
    return { valid: true, reason: '', failedAt: -1 };
  }

  /**
   * The verdict a drop here would get (#stageChargeDrag): each moved model's own checks (distance, overlap, walls,
   * terrain, direction, ending closer), not the whole formation's. The live charge / Heroic Intervention ghost shows it
   * (ChargeController colours the dragged model by _validate_charge_position): a whole-move trial judged a model moved
   * alone against its mates still at the start ("Unit coherency broken", g27 human-game seq 262: a 10" Heroic
   * Intervention could not be placed model by model). Coherency is the formation's, on Confirm Charge Moves.
   */
  #stageDropVerdict(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null): Verdict {
    const before = this.#chargeStage?.unitId === unitId ? this.#chargeStage.ends : {};
    const ends = this.#stageEnds(unitId, dx, dy, only);
    const moved = Object.keys(ends).filter((k) => !before[k] || before[k].x !== ends[k].x || before[k].y !== ends[k].y);
    const why = this.#stageProblem(unitId, ends, moved);
    return why === '' ? { valid: true, reason: '', failedAt: -1 } : { valid: false, reason: why, failedAt: 0 };
  }

  /** Stage a whole APPLY_CHARGE_MOVE (Snap to Contact, the fallbacks): its end points replace the staged ones. */
  #stageApplyAction(unitId: string, apply: Dict): number {
    const ends: { [k: string]: { x: number; y: number } } = {};
    const via: { [k: string]: Array<{ x: number; y: number }> } = {};
    const pt = (e: unknown): { x: number; y: number } => (Array.isArray(e) ? { x: Number(e[0]), y: Number(e[1]) } : { x: Number((e as Dict).x), y: Number((e as Dict).y) });
    for (const [k, path] of Object.entries((apply.payload?.per_model_paths ?? {}) as Dict)) {
      const pts = (path as unknown[]).map(pt);
      ends[k] = pts[pts.length - 1];
      via[k] = pts.slice(1, -1);
    }
    this.#setStage(unitId, ends, via);
    return Object.keys(ends).length;
  }

  /**
   * `replaceVia`: the waypoints of models placed whole (Snap); a model dragged on from its placed spot keeps that spot as a
   * waypoint. `rot`: the staged Q / E turns (kept for the models still placed when omitted).
   */
  #setStage(unitId: string, ends: { [k: string]: { x: number; y: number } }, replaceVia: { [k: string]: Array<{ x: number; y: number }> } = {}, rot?: { [k: string]: number }): void {
    // a placement (drop, Snap, a fallback) supersedes an earlier refused drop: its red ghost would hide the staged models
    this.last = null;
    const cur = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const prevRot = cur?.rot ?? {};
    const nextRot: { [k: string]: number } = {};
    for (const [k, r] of Object.entries(rot ?? prevRot)) if (k in ends) nextRot[k] = r;
    const prev = cur?.ends ?? {};
    const via: { [k: string]: Array<{ x: number; y: number }> } = { ...(cur?.via ?? {}) };
    for (const k of Object.keys(ends)) {
      if (k in replaceVia) via[k] = replaceVia[k];
      else if (prev[k] && (prev[k].x !== ends[k].x || prev[k].y !== ends[k].y)) via[k] = [...(via[k] ?? []), prev[k]];
    }
    const from: { [k: string]: { x: number; y: number } } = {};
    for (const { key, m } of this.#chargeRows(unitId)) from[key] = { x: Number(m.position.x), y: Number(m.position.y) };
    // ChargeController._moved_model_order: each model placed (or placed again) goes to the end, one key per model
    let order = [...(cur?.order ?? [])];
    for (const k of Object.keys(ends)) {
      if (prev[k] && prev[k].x === ends[k].x && prev[k].y === ends[k].y && prevRot[k] === nextRot[k]) continue;
      order = order.filter((x) => x !== k);
      order.push(k);
    }
    this.#chargeStage = { unitId, from, ends, via, order, ...(Object.keys(nextRot).length > 0 ? { rot: nextRot } : {}) };
  }

  /** The staged charge of the selected (or any) unit, for the panel and tests: the APPLY it would send, its verdict. */
  chargeStage(): { unitId: string; placed: number; apply: Dict; verdict: Verdict } | null {
    const s = this.#chargeStage;
    if (!s) return null;
    const apply = this.#chargeApply(s.unitId, s.ends);
    return { unitId: s.unitId, placed: Object.keys(s.ends).length, apply, verdict: this.session.trial([apply]) };
  }

  /** "Confirm Charge Moves": the staged formation as ONE APPLY_CHARGE_MOVE (the phase judges it). */
  confirmChargeStage(): boolean {
    const s = this.chargeStage();
    if (!s || s.placed === 0) return false;
    if (!s.verdict.valid) {
      this.error = s.verdict.reason;
      this.chargeNote = `Charge move refused: ${s.verdict.reason}`;
      this.render();
      return false;
    }
    this.#chargeStage = null;
    const v = this.runAll([s.apply]);
    this.chargeNote = v.valid ? 'Charge move made' : '';
    this.render();
    return v.valid;
  }

  /** "Undo Last Model" (_on_undo_last_charge_model): the last placed model goes back where it stands, one per press. */
  undoChargeStage(): void {
    const s = this.#chargeStage;
    if (!s) return;
    const key = s.order.pop();
    const ends = { ...s.ends };
    const via = { ...s.via };
    const rot = { ...(s.rot ?? {}) };
    if (key !== undefined) {
      delete ends[key];
      delete via[key];
      delete rot[key];
    }
    this.#chargeStage = Object.keys(ends).length ? { ...s, ends, via, order: s.order, rot } : null;
    this.chargeNote = '';
    this.render();
  }

  /** The staged models as ghosts at their placements (green: the phase would take the formation; amber: not yet). */
  #chargeStageGhost(ends?: { [k: string]: { x: number; y: number } }, drop: Verdict | null = null): void {
    const svg = this.opts.board.querySelector('svg');
    const s = this.#chargeStage;
    svg?.querySelector('g.ghost.charge-stage')?.remove();
    if (!svg || !s) return;
    const at = ends ?? s.ends;
    const rot = this.#chargeRots(s.unitId, ends !== undefined);
    const valid = this.session.trial([this.#chargeApply(s.unitId, at, rot)]).valid;
    const colour = valid ? '#1ea84a' : '#f0a020';
    // the models this drag carries: red when the drop would be refused (#stageDropVerdict)
    const carried = new Set(ends ? Object.keys(at).filter((k) => !s.ends[k] || s.ends[k].x !== at[k].x || s.ends[k].y !== at[k].y) : []);
    const parts: string[] = [];
    for (const { key, m } of this.#chargeRows(s.unitId)) {
      const e = at[key];
      if (!e) continue;
      const c = drop && !drop.valid && carried.has(key) ? '#e03030' : colour;
      const path = this.#chargePath(s.unitId, key, { x: Number(m.position.x), y: Number(m.position.y) }, e);
      parts.push(`<polyline class="charge-path" data-key="${esc(key)}" data-hops="${path.length - 1}" points="${path.map((q) => `${q.x},${q.y}`).join(' ')}" fill="none" stroke="${c}" stroke-width="3" stroke-dasharray="10 8" opacity="0.8"/>`);
      const deg = ((rot[key] ?? Number(m.rotation ?? 0)) * 180) / Math.PI;
      const turned = key in rot ? ` data-rot="${deg.toFixed(0)}"` : '';
      parts.push(`<g class="ghost-model" data-key="${esc(key)}"${turned}${carried.has(key) ? ' data-carried="true"' : ''} transform="translate(${e.x} ${e.y}) rotate(${deg.toFixed(2)})">${baseShape(baseView(m), `fill="${c}" fill-opacity="0.5" stroke="${c}" stroke-width="3"`)}</g>`);
    }
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', `ghost charge-stage ${valid ? 'legal' : 'pending'}`);
    g.setAttribute('data-unit', s.unitId);
    g.setAttribute('data-valid', String(valid));
    // during a drag: whether the drop would place the carried model(s) (data-valid: the whole formation, for Confirm)
    if (drop) {
      g.setAttribute('data-drop-valid', String(drop.valid));
      if (!drop.valid) g.setAttribute('data-drop-reason', drop.reason);
    }
    g.setAttribute('data-placed', String(Object.keys(at).length));
    g.setAttribute('pointer-events', 'none');
    g.innerHTML = parts.join('');
    this.#drawRoot(svg).appendChild(g);
  }

  // ------------------------------------------------------------------ Sweeping Advance / Acrobatic Escape (SweepingAdvanceDialog)

  /** The offered escape move (FightPhase SWEEPING_ADVANCE / ACROBATIC_ESCAPE) this seat makes, else null. */
  #escapeOffer(av: AvailableActions): Dict | null {
    if (av.phase !== F.Phase.FIGHT) return null;
    const a = av.actions.find((x) => ESCAPES[String(x.type)] !== undefined);
    if (!a) return null;
    const owner = Number(this.state.units?.[String(a.unit_id)]?.owner ?? 0);
    return !this.session.seat || this.session.seat === owner ? (a as Dict) : null;
  }

  /** The escape's action for a draft: its models' new positions (model index -> {x, y}); an empty draft is a move of 0". */
  #escapeAction(offer: Dict, draft: BoardDraft): Dict {
    const uid = String(offer.unit_id);
    // the unit's own models only (validateEscapeMove reads a key as a model index of unit_id)
    const movements = Object.fromEntries(Object.entries(draft).filter(([k]) => /^\d+$/.test(k)));
    return { type: String(offer.type), unit_id: uid, player: Number(this.state.units?.[uid]?.owner ?? 0), movements };
  }

  /** SweepingAdvanceDialog._ready: the move starts as a draft on the battlefield (drag the models; Reset; Confirm). */
  #escapeSpec(offer: Dict): BoardMoveSpec {
    const uid = String(offer.unit_id);
    const e = ESCAPES[String(offer.type)];
    return {
      kind: e.kind, unitId: uid, player: Number(this.state.units?.[uid]?.owner ?? 0), maxInches: Number(offer.move_distance ?? 0),
      validate: (d) => {
        const v = this.session.validate(this.#escapeAction(offer, d));
        return { valid: v.valid, errors: v.valid ? [] : [v.reason] };
      },
      action: (d) => this.#escapeAction(offer, d),
    };
  }

  /** Confirm Move / Fall Back (SweepingAdvanceDialog _on_confirm_pressed): the drafted positions. */
  confirmEscape(): boolean {
    const m = this.#move;
    if (!m || !(m.spec.kind === 'sweeping_advance' || m.spec.kind === 'acrobatic_escape')) return false;
    const a = m.spec.action(m.draft);
    const ok = this.run(a);
    if (ok) this.#move = null;
    this.render();
    return ok;
  }

  /**
   * A pile-in / consolidation drafted model by model (Y1: an AI move that moves 2+ models by different amounts): each
   * drag (the unit, a Shift-dragged model or the picked models) adds to the draft; Confirm sends one PILE_IN /
   * CONSOLIDATE with every drafted model's own end point. The engine validates the whole move on every change.
   */
  startFightDraft(unitId: string): boolean {
    const kind = this.#dragKind(unitId);
    if (kind !== 'PILE_IN' && kind !== 'CONSOLIDATE') return false;
    // FightController: the confirm sends the movements and (get_pile_in_rotations) the changed facings
    const action = (d: BoardDraft): Dict => {
      const { movements, rotations } = splitFightDraft(this.state, unitId, d);
      return { type: kind, actor_unit_id: unitId, unit_id: unitId, movements, ...(Object.keys(rotations).length > 0 ? { rotations } : {}) };
    };
    this.#fightRot = {};
    this.#fightLast = '';
    this.#frot = null;
    this.#move = {
      spec: {
        kind: kind === 'PILE_IN' ? 'pile_in' : 'consolidate', unitId, player: Number(this.state.units?.[unitId]?.owner ?? 0),
        validate: (d) => {
          const v = this.session.validate(action(d));
          return { valid: v.valid, errors: v.valid ? [] : [v.reason] };
        },
        action,
      },
      draft: {},
      live: null,
    };
    this.#fightDraft = true;
    this.selected = unitId;
    this.render();
    return true;
  }

  /** The fight draft's Confirm: dispatch the drafted pile-in / consolidation. */
  confirmFightDraft(): boolean {
    const m = this.#move;
    if (!m || !this.#fightDraft) return false;
    const ok = this.run(m.spec.action(this.#out(m)));
    if (ok) this.cancelFightDraft(false);
    this.render();
    return ok;
  }

  /** Leave the fight draft (nothing is dispatched). */
  cancelFightDraft(render = true): void {
    if (this.#fightDraft) this.#move = null;
    this.#fightRot = {};
    this.#fightLast = '';
    this.#frot = null;
    this.#fightDraft = false;
    this.clearGroup(false);
    if (render) this.render();
  }

  #escapeHtml(av: AvailableActions): string {
    const offer = this.#escapeOffer(av);
    const ours = this.#move && (this.#move.spec.kind === 'sweeping_advance' || this.#move.spec.kind === 'acrobatic_escape');
    if (!offer) {
      if (ours) this.#move = null;
      return '';
    }
    const uid = String(offer.unit_id);
    const e = ESCAPES[String(offer.type)];
    if (!ours || this.#move!.spec.unitId !== uid) {
      this.#move = { spec: this.#escapeSpec(offer), draft: {}, live: null };
      this.selected = uid;
    }
    const m = this.#move!;
    const name = this.#name(uid);
    const dist = Number(offer.move_distance ?? 0).toFixed(0);
    const engaged = offer.in_engagement === true;
    const line = e.kind === 'acrobatic_escape'
      ? `${esc(name)} may move up to ${dist}" (D6).`
      : engaged
        ? `${esc(name)} is within Engagement Range of enemy units. This unit may make a Fall Back move (up to ${dist}").`
        : `${esc(name)} is not within Engagement Range of any enemy. This unit may make a Normal Move (up to ${dist}").`;
    const v = m.spec.validate(this.#out(m));
    const moved = Object.keys(m.draft).length;
    const verb = e.kind === 'sweeping_advance' && engaged ? 'Fall Back' : 'Move';
    return `<div id="escape-move" data-type="${esc(String(offer.type))}" data-unit="${esc(uid)}" data-max="${dist}" data-moved="${moved}" data-valid="${v.valid}"><b>${e.title}: ${esc(name)}</b>${e.kind === 'sweeping_advance' ? ' <small>[ ONCE PER BATTLE ]</small>' : ''}<div>${line}</div>`
      + `<div class="hint">Drag models on the battlefield to move them${e.kind === 'sweeping_advance' ? (engaged ? ' — must end outside Engagement Range' : ' — cannot move within Engagement Range of enemies') : ''}.</div>`
      + `<div class="escape-status">${moved ? `${moved} model(s) moved` : 'no model moved yet (Confirm: a move of 0")'}${v.valid ? '' : ` — <span class="bad">${esc(v.errors.join('; '))}</span>`}</div>`
      + `<button data-ui="escape-confirm" id="escape-confirm"${v.valid ? '' : ' disabled'}>Confirm ${verb}</button> <button data-ui="escape-reset" id="escape-reset"${moved ? '' : ' disabled'}>Reset</button> <button data-ui="escape-decline" id="escape-decline">Decline</button></div>`;
  }

  // ------------------------------------------------------------------ manual wound allocation (AllocationGroupOverlay)

  /** Roll the pending save batches ahead (their seed goes with the ALLOCATE_SAVES) and show the pick step. */
  startManualSaves(): F.SavesPreview | null {
    const seed = this.nextSavesSeed ?? Math.floor(Math.random() * 0x7fffffff);
    this.nextSavesSeed = null;
    // AllocationGroupOverlay step 1: with more than one group the defender declares the order first (05.03); with one
    // there is no order decision, so the saves roll at once
    const ag = F.allocationGroups(this.session.ctx, this.state);
    if (ag.some((b) => b.groups.length > 1)) {
      this.#allocOrder = { seed, rows: ag.map((b) => ({ targetId: b.targetId, groups: b.groups })), lists: ag.map((b) => [...b.order]) };
      this.#manualSaves = null;
      console.info(`[board] AllocationGroupOverlay: order step — ${ag.map((b) => `${b.targetId}: ${b.order.join(' > ')}`).join('; ')}`);
      this.render();
      return null;
    }
    const preview = F.savesPreview(this.session.ctx, this.state, seed);
    this.#manualSaves = preview ? { preview, picks: preview.batches.map(() => new Set<number>()) } : null;
    this.render();
    return preview;
  }

  /**
   * AllocationGroupOverlay step 2 (_on_reroll_die_pressed / _on_keep_rolls_pressed): re-roll failed save die `die`
   * with the Command Re-roll (1 CP), or keep the rolls (null). The preview is rebuilt from the same seed with the
   * decision, so the dice shown are the ones ALLOCATE_SAVES {command_reroll: {die_index}} will roll.
   */
  rerollSaveDie(die: number | null): F.SavesPreview | null {
    const ms = this.#manualSaves;
    if (!ms || !ms.preview.batches.some((b) => b.step === 'reroll')) return null;
    if (die !== null && !ms.preview.batches[0].failedDice.includes(die)) return null;
    const preview = F.savesPreview(this.session.ctx, this.state, ms.preview.seed, die, ms.preview.orders);
    this.#manualSaves = preview ? { preview, picks: preview.batches.map(() => new Set<number>()) } : null;
    this.render();
    return preview;
  }

  /** AllocationGroupOverlay._on_move: group `index` of batch `bi` moves up (-1) or down (+1). */
  moveAllocGroup(bi: number, index: number, delta: -1 | 1): boolean {
    const a = this.#allocOrder;
    const list = a?.lists[bi];
    const j = index + delta;
    if (!a || !list || j < 0 || j >= list.length) return false;
    [list[index], list[j]] = [list[j], list[index]];
    console.info(`[board] AllocationGroupOverlay: order ${JSON.stringify(list)} valid=${F.allocationOrderCheck(this.session.ctx, this.state, bi, list).valid}`);
    this.render();
    return true;
  }

  /** "Confirm Order & Roll Saves" (_on_confirm_pressed): a legal order rolls the saves with it (ALLOCATE_SAVES `order`). */
  confirmAllocOrder(): F.SavesPreview | null {
    const a = this.#allocOrder;
    if (!a) return null;
    if (a.lists.some((l, bi) => !F.allocationOrderCheck(this.session.ctx, this.state, bi, l).valid)) return null;
    this.#allocOrder = null;
    const preview = F.savesPreview(this.session.ctx, this.state, a.seed, undefined, a.lists.map((l) => [...l]));
    this.#manualSaves = preview ? { preview, picks: preview.batches.map(() => new Set<number>()) } : null;
    this.render();
    return preview;
  }

  /** The group of batch `bi` that `vi` can be picked in (a candidate, not locked), '' when none. */
  #pickGroup(bi: number, vi: number): string {
    const b = this.#manualSaves?.preview.batches[bi];
    if (!b || b.step !== 'pick' || !b.candidates.includes(vi)) return '';
    return Object.keys(b.required).find((g) => b.members[g].includes(vi) && !b.locked[g].includes(vi)) ?? '';
  }

  #picked(bi: number, gid: string): number {
    const ms = this.#manualSaves!;
    return [...ms.picks[bi]].filter((p) => ms.preview.batches[bi].members[gid].includes(p)).length;
  }

  /** Toggle a casualty pick in batch `bi` (a candidate of a group that still needs picks; never a locked, pre-wounded model). */
  toggleSavePick(vi: number, bi = 0): void {
    const ms = this.#manualSaves;
    const gid = this.#pickGroup(bi, vi);
    if (!ms || gid === '') return;
    const b = ms.preview.batches[bi];
    if (ms.picks[bi].has(vi)) ms.picks[bi].delete(vi);
    else if (this.#picked(bi, gid) < b.required[gid] - b.locked[gid].length) ms.picks[bi].add(vi);
    else return;
    this.render();
  }

  /** The picks complete every group of every batch (Confirm removal enabled). */
  #picksComplete(): boolean {
    const ms = this.#manualSaves;
    if (!ms) return false;
    return ms.preview.batches.every((b, bi) => b.step !== 'pick' || Object.keys(b.required).every((g) => this.#picked(bi, g) === b.required[g] - b.locked[g].length));
  }

  /** Confirm removal (the picks) / Auto-pick (none) / Apply (no choice): ALLOCATE_SAVES with the previewed seed. */
  confirmManualSaves(auto = false): boolean {
    const ms = this.#manualSaves;
    if (!ms) return false;
    this.#manualSaves = null;
    return this.run(F.manualSavesAction(ms.preview, ms.picks.map((set) => (auto ? null : [...set]))));
  }

  #manualSavesHtml(av: AvailableActions): string {
    const owed = (av.phase === F.Phase.SHOOTING && av.actions.some((a) => a.type === 'APPLY_SAVES')) || (av.phase === F.Phase.FIGHT && av.actions.some((a) => a.type === 'APPLY_MELEE_SAVES'));
    if (!owed) {
      this.#manualSaves = null;
      this.#allocOrder = null;
      return '';
    }
    const ao = this.#allocOrder;
    if (ao) {
      const out: string[] = ['<div id="manual-saves" data-step="order">'];
      let ok = true;
      ao.rows.forEach((r, bi) => {
        const list = ao.lists[bi];
        const chk = F.allocationOrderCheck(this.session.ctx, this.state, bi, list);
        ok = ok && chk.valid;
        const byId = new Map(r.groups.map((g) => [g.id, g]));
        out.push(`<div class="alloc-order" data-batch="${bi}" data-target="${esc(r.targetId)}" data-valid="${chk.valid}"><b>ALLOCATION ORDER — ${esc(this.#name(r.targetId))}</b><div class="hint">Declare the allocation order (05.03). Damage is applied lowest save roll → highest against the current group.</div>`);
        list.forEach((gid, i) => {
          out.push(`<div class="alloc-row" data-group="${esc(gid)}" data-index="${i}">${i + 1}. ${esc(byId.get(gid)?.label ?? gid)} <button data-ui="alloc-up" data-batch="${bi}" data-index="${i}" title="Move up"${i === 0 ? ' disabled' : ''}>▲</button> <button data-ui="alloc-down" data-batch="${bi}" data-index="${i}" title="Move down"${i === list.length - 1 ? ' disabled' : ''}>▼</button></div>`);
        });
        if (!chk.valid) out.push(`<div class="bad alloc-error">Illegal order: ${esc(chk.errors.join('; '))}</div>`);
        out.push('</div>');
      });
      out.push(`<button data-ui="alloc-confirm" id="confirm-order"${ok ? '' : ' disabled'}>Confirm Order &amp; Roll Saves</button> <button data-ui="save-cancel">Cancel</button></div>`);
      return out.join('');
    }
    const ms = this.#manualSaves;
    if (!ms) return '<div id="manual-saves"><button data-ui="manual-saves" id="allocate-manually" title="Roll the saves, then choose which models are removed (AllocationGroupOverlay)">Allocate wounds manually</button></div>';
    const p = ms.preview;
    const anyReroll = p.batches.some((b) => b.step === 'reroll');
    const anyPick = p.batches.some((b) => b.step === 'pick');
    const out: string[] = [`<div id="manual-saves" data-step="${anyReroll ? 'reroll' : anyPick ? 'pick' : 'done'}" data-seed="${p.seed}" data-batches="${p.batches.length}">`];
    p.batches.forEach((b, bi) => {
      const dice = b.step === 'reroll'
        ? b.rolls.map((r, i) => (b.failedDice.includes(i) ? `<button class="die failed" data-ui="save-reroll" data-die="${i}" title="Failed save (rolled ${r}) — click to re-roll (1 CP)">${r}</button>` : `<span class="die passed" title="Passed save (rolled ${r})">${r}</span>`)).join('')
        : b.rolls.map((r, i) => `<span class="die${b.reroll?.die === i ? ' rerolled' : ''}">${r}</span>`).join('');
      out.push(`<div class="save-batch" data-batch="${bi}" data-step="${esc(b.step)}" data-target="${esc(b.targetId)}"><b>Saves for ${esc(this.#name(b.targetId))}</b> <span class="dice">${dice}</span>${b.step === 'reroll' ? '' : ` — ${b.failed} failed, ${b.casualties} casualt${b.casualties === 1 ? 'y' : 'ies'}`}`);
      if (b.reroll) out.push(`<div class="save-reroll-done" data-die="${b.reroll.die}" data-original="${b.reroll.original}" data-new="${b.reroll.new}">Command Re-roll (1 CP): die ${b.reroll.die + 1} ${b.reroll.original} → ${b.reroll.new}</div>`);
      if (b.step === 'reroll') {
        out.push('<div class="save-reroll-hint">COMMAND RE-ROLL (1 CP): click a failed save die to re-roll it, or keep the rolls.</div>');
      } else if (b.step === 'pick') {
        for (const gid of Object.keys(b.required)) {
          const need = b.required[gid] - b.locked[gid].length;
          const got = this.#picked(bi, gid);
          out.push(`<div class="save-group" data-group="${esc(gid)}" data-need="${need}" data-picked="${got}">Pick ${need} to remove (${got}/${need})${b.locked[gid].length ? ` · already wounded: ${b.locked[gid].map((v) => esc(b.models[v]?.label ?? String(v))).join(', ')}` : ''}: ${b.members[gid].filter((v) => b.candidates.includes(v) && !b.locked[gid].includes(v)).map((v) => `<button data-ui="save-pick" data-batch="${bi}" data-vi="${v}" class="${ms.picks[bi].has(v) ? 'on' : ''}">${esc(b.models[v]?.label ?? String(v))}</button>`).join(' ')}</div>`);
        }
      }
      out.push('</div>');
    });
    if (anyReroll) out.push('<button data-ui="save-keep" id="keep-rolls">Keep Rolls</button>');
    else out.push(anyPick ? `<button data-ui="save-confirm" id="confirm-removal"${this.#picksComplete() ? '' : ' disabled'}>Confirm removal</button> <button data-ui="save-auto" id="auto-pick">Auto-pick</button>` : '<button data-ui="save-confirm" id="confirm-removal">Apply</button>');
    out.push(' <button data-ui="save-cancel">Cancel</button></div>');
    return out.join('');
  }

  /** The pick step on the board: candidates ringed (picked ones red). */
  #savePickRings(): void {
    const svg = this.opts.board.querySelector('svg');
    const ms = this.#manualSaves;
    if (!svg || !ms) return;
    const cand: string[] = [];
    const picked: string[] = [];
    ms.preview.batches.forEach((b, bi) => {
      if (b.step !== 'pick') return;
      const key = (vi: number): string => `${b.models[vi]?.unitId}/${b.models[vi]?.modelId}`;
      for (const v of b.candidates) (ms.picks[bi].has(v) ? picked : cand).push(key(v));
    });
    if (cand.length + picked.length === 0) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = `<g class="save-picks" data-candidates="${cand.length}" data-picked="${picked.length}" pointer-events="none">${this.#ringsSvg(cand, '#ffd400')}${this.#ringsSvg(picked, '#e01e1e')}</g>`;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** Back-compat (5.2): a MOVEMENT drag. */
  moveUnit(unitId: string, dx: number, dy: number): Verdict {
    return this.dragUnit(unitId, dx, dy);
  }

  #fail(msg: string): void {
    this.error = msg;
    this.render();
  }

  /**
   * ChargeController._update_charge_requirement_hint (11e, 11.04 BEFORE MOVING: a target must be within the roll, base to
   * base): "Needs 2D6 ≥ X" to reach …", coloured by the odds, the per-target lines for a multi-charge, the 11.04 note.
   */
  #chargeRequirementHtml(unitId: string): string {
    const picked = [...this.chosen];
    if (picked.length === 0) return '';
    const near = chargeTargetsWithin12(unitId, this.state);
    let worstName = '';
    let worst = -1;
    const lines: string[] = [];
    for (const t of picked) {
      const d = Number(near[t]?.distance ?? 0);
      const name = String(near[t]?.name ?? this.#name(t));
      lines.push(`  • ${name} — ${d.toFixed(1)}" away, needs roll ≥ ${d.toFixed(1)}"`);
      if (d > worst) {
        worst = d;
        worstName = name;
      }
    }
    let colour = '#5fe36a';
    let tail = '';
    if (worst > 12) {
      colour = '#f25a5a';
      tail = '  ✖ beyond a 2D6 charge — this WILL fail';
    } else if (worst >= 11) {
      colour = '#f0803c';
      tail = '  ⚠ needs 11+ — very unlikely';
    } else if (worst >= 8) {
      colour = '#f0d84a';
      tail = '  ⚠ risky';
    }
    const verdict = picked.length === 1 ? `Needs 2D6 ≥ ${worst.toFixed(1)}" to reach ${worstName}${tail}` : `Needs 2D6 ≥ ${worst.toFixed(1)}" to reach ALL ${picked.length} targets (farthest: ${worstName})${tail}`;
    const more = picked.length > 1 ? `<div class="hint charge-req-lines" style="white-space:pre-line">${esc(lines.join('\n'))}\nA charge must end within engagement range of EVERY declared target.</div>` : '';
    return `<div id="charge-requirement" data-need="${worst.toFixed(1)}" data-colour="${colour}"><div class="charge-req-verdict" style="color:${colour}">${esc(verdict)}</div>${more}<div class="hint">11.04: a target must be within the roll itself (base to base) — targets beyond it are dropped.</div></div>`;
  }

  /**
   * ChargeController's charge_info_label for the selected unit (_update_button_states / _on_charge_roll_made, 11e):
   * Step 2 (pick a target) / Step 3 (declare), "Roll 2D6", "Success! Rolled N"…", and the 11.04 failure reasons.
   */
  #chargeStepHtml(unitId: string, moving: boolean): string {
    const st = this.state;
    const roll = lastChargeRoll(st, unitId);
    const total = Math.trunc(Number(roll?.total ?? 0));
    let text = '';
    let tone = 'step';
    // the HI counter-charge (_on_charge_path_tools_enabled): live Godot settles on the same step as a charge move
    const hi = this.#hiFor(unitId);
    if (hi && this.#dragKind(unitId) === 'hi') text = `Rolled ${hi.distance}": drag models into engagement range, or click 'Snap to Contact' (max ${hi.distance}" each)`;
    // live Godot after a successful roll: the label settles on "Use UI to move models…" and the top bar names the step
    else if (moving) text = `Rolled ${total}": drag models into engagement range, or click 'Snap to Contact' (max ${total}" each)`;
    else if (this.#unitActions(unitId).some((a) => a.type === 'CHARGE_ROLL')) text = "Click 'Roll 2D6' for charge distance";
    else if (this.#canDeclare(unitId)) {
      const n = this.chosen.size;
      text = n === 0 ? `Step 2: Click a target — a row below or the enemy on the board (${this.#touchToolbarOn() ? 'tap more to add them' : 'Ctrl+Click adds more'} for a multi-charge)` : n > 1 ? `Step 3: Click 'Declare Charge' to charge ALL ${n} selected targets` : "Step 3: Click 'Declare Charge' to proceed";
    } else if (roll && roll.charge_failed === true) {
      const d = Number(roll.min_distance ?? 0);
      tone = 'bad';
      text = d <= total + 0.01 ? `Failed! Rolled ${total}": the nearest target (${d.toFixed(1)}" away) is within the roll, but no model can reach 2" engagement range of it` : `Failed! Rolled ${total}" but the nearest target is ${d.toFixed(1)}" away — a charge target must be within the roll`;
    } else if (st.units?.[unitId]?.flags?.charged_this_turn === true) text = 'Charge complete! Select another unit to charge or end phase.';
    if (text === '') return '';
    return `<div id="charge-step" class="hint" data-tone="${tone}"${tone === 'bad' ? ' style="color:#f25a5a"' : ''}>${esc(text)}</div>`;
  }

  #chargeRolledTargetsHtml(unitId: string): string {
    const pend = ((this.state.phase_state?.charge?.pending_charges ?? {}) as Dict)[unitId] as Dict | undefined;
    if (!pend || pend.distance === undefined) return '';
    const near = chargeTargetsWithin12(unitId, this.state);
    const declared = ((pend.declared_targets ?? pend.targets ?? []) as unknown[]).map(String);
    const keep = new Set(((pend.selectable_targets ?? []) as unknown[]).map(String));
    const rows = Object.keys(near).map((t) => {
      const beyond = !keep.has(t);
      return `<span class="charge-row${declared.includes(t) ? ' on' : ''}" data-target="${esc(t)}" data-beyond="${beyond}">${esc(String(near[t].name ?? this.#name(t)))} (${Number(near[t].distance).toFixed(1)}")${beyond ? '  — beyond roll' : ''}</span>`;
    });
    return rows.length ? `<div id="charge-rolled-targets" class="hint"><b>Targets</b> (locked): ${rows.join(' · ')}</div>` : '';
  }

  #isEnemyOf(unitId: string, other: string): boolean {
    const a = this.state.units?.[unitId];
    const b = this.state.units?.[other];
    return !!a && !!b && other !== unitId && Number(a.owner) !== Number(b.owner);
  }

  /** ToastManager.show_warning + the red dice-log line: why a board click on an enemy was refused. */
  #warnClick(reason: string): void {
    console.info(`[board] click refused: ${reason}`);
    this.clickWarning = reason;
    this.dice.unshift({ type: 'CLICK_REFUSED', log: reason, rows: [] });
    this.dice = this.dice.slice(0, 8);
    this.render();
    this.#toast(reason, 'warn');
  }

  // ------------------------------------------------------------------ engine queries

  #unitActions(unitId: string): Dict[] {
    return this.available().actions.filter((a) => actionUnit(a) === unitId);
  }

  #canDeclare(unitId: string): boolean {
    return this.#unitActions(unitId).some((a) => a.type === 'DECLARE_CHARGE');
  }

  /** The units to highlight as targets now. */
  #targets(): string[] {
    const st = this.state;
    const phase = this.session.phase;
    try {
      if (phase === F.Phase.SHOOTING) {
        const sh = F.activeShooter(st);
        return sh ? F.shootingTargets(this.session.ctx, st, sh) : [];
      }
      if (phase === F.Phase.CHARGE && this.selected && this.#canDeclare(this.selected)) return F.chargeTargets(this.session.ctx, st, this.selected);
      if (phase === F.Phase.FIGHT) return this.activeFight()?.targets ?? [];
    } catch (e) {
      this.error = `target query failed: ${String(e)}`;
    }
    return [];
  }

  #dragKind(unitId: string): DragKind | null {
    const st = this.state;
    const u = st.units?.[unitId];
    if (!u) return null;
    if (this.#move) return !placedKind(this.#move.spec.kind) && this.#move.spec.unitId === unitId ? 'draft' : null;
    const phase = this.session.phase;
    // a free-placement session (the calc planner): any unit on the table drags, either side
    if (this.session.free) return phase === F.Phase.MOVEMENT && ((u.models ?? []) as Dict[]).some((m) => m.alive !== false && m.position) ? 'move' : null;
    const acts = this.#unitActions(unitId);
    if (phase === F.Phase.MOVEMENT) {
      // a reactive normal move (SWIFT AS THE EAGLE, SCARPER!, ...): only its unit moves, by its owner — often not the active player
      const mrm = F.movementReactiveMove(st);
      // a completed move is spent: Godot clears active_unit_id / active_mode on the confirm (MovementController.gd:2152) and a
      // moved unit offers no mode again, so _start_model_drag has nothing to drag (the phase would still take a STAGE:
      // _validate_stage_model_move does not look at `completed`, and nothing could confirm it afterwards)
      const am = F.activeMove(st, unitId);
      if (am?.completed === true) return null;
      if (mrm) return unitId === mrm.unitId && (!this.session.seat || this.session.seat === mrm.player) && am ? 'move' : null;
      if (Number(u.owner) !== Number(st.meta?.active_player)) return null;
      if (am) return 'move';
      return this.session.validate({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: unitId }).valid ? 'move' : null;
    }
    // ScoutController (24.32): the active player's Scout unit, dragged as a whole (BEGIN / SET_SCOUT_MODEL_DEST / CONFIRM)
    if (phase === F.Phase.SCOUT) {
      if (Number(u.owner) !== Number(st.meta?.active_player) || (this.session.seat && this.session.seat !== Number(u.owner))) return null;
      return F.activeScoutMove(st, unitId) || this.session.validate({ type: 'BEGIN_SCOUT_MOVE', unit_id: unitId }).valid ? 'scout' : null;
    }
    if (phase === F.Phase.CHARGE && acts.some((a) => a.type === 'APPLY_CHARGE_MOVE')) return 'charge';
    // Heroic Intervention (15.11): the defender's unit moves (its owner's seat), APPLY_HEROIC_INTERVENTION_MOVE on the drop
    const hi = phase === F.Phase.CHARGE ? F.heroicInterventionMove(st) : null;
    if (hi && hi.unitId === unitId && (!this.session.seat || this.session.seat === hi.player)) return 'hi';
    if (phase === F.Phase.FIGHT) {
      if (acts.some((a) => a.type === 'PILE_IN')) return 'PILE_IN';
      if (acts.some((a) => a.type === 'CONSOLIDATE')) return 'CONSOLIDATE';
    }
    return null;
  }

  #dragActions(kind: DragKind, unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null = null): Dict[] {
    const st = this.state;
    if (kind === 'scout') return F.scoutMoveActions(st, unitId, dx, dy, !F.activeScoutMove(st, unitId), only);
    if (kind === 'charge' || kind === 'hi') return [this.#chargeApply(unitId, this.#stageEnds(unitId, dx, dy, only), this.#chargeRots(unitId))];
    if (kind === 'PILE_IN' || kind === 'CONSOLIDATE') return [F.fightMoveAction(st, kind, unitId, dx, dy, only)];
    // MovementController: a drop STAGES the models (BEGIN_* when the unit is not moving yet + STAGE_MODEL_MOVE); the move
    // ends with "End This Unit's Move" (CONFIRM_UNIT_MOVE, #endUnitMoveHtml), or is auto-confirmed on a unit switch / End Movement
    const acts = this.#dragLegs.length > 0
      ? this.#pathActions(unitId, [...this.#dragLegs, { dx, dy }], only)
      : F.unitMoveActions(st, unitId, dx, dy, F.activeMove(st, unitId) ? null : 'BEGIN_NORMAL_MOVE', only, false, this.#dragTurn.size > 0 ? this.#dragTurn : undefined).map((a) => this.#withSkies(a));
    return this.#dragTurn.size > 0 ? this.#withPivotCost(unitId, acts) : acts;
  }

  /**
   * MovementController._check_and_apply_pivot_cost: a turn in a move that owes the unit's pivot value sends
   * APPLY_PIVOT_COST first (after the BEGIN_* that opens the move: its pivot_value comes with it).
   */
  #withPivotCost(unitId: string, acts: Dict[]): Dict[] {
    const begins = acts.length > 0 && String(acts[0].type).startsWith('BEGIN_');
    const move = begins ? (F.activeMove(this.session.trialState?.([acts[0]])?.state ?? {}, unitId) ?? null) : F.activeMove(this.state, unitId);
    const pay = F.pivotCostAction(move, unitId);
    if (!pay) return acts;
    return begins ? [acts[0], pay, ...acts.slice(1)] : [pay, ...acts];
  }

  /**
   * MovementController Q/E (rotate_left / rotate_right, 15°): during a MOVEMENT drag the carried model turns (the ghost
   * follows, the drop stages the turn); otherwise the selected unit's pivotable models (its group selection, else
   * all) turn where they stand (pad_rotate_model_in_place: STAGE_MODEL_MOVE at the same spot) — the move must be
   * under way. A round base without a flying stem does not pivot (_model_can_pivot). Returns whether it applied.
   */
  /**
   * MovementController right-drag rotation (rotating_model): Godot turns `selected_model`, which only a model drag sets
   * (_begin_drag_for_model .. _end_drag_session), so the right button turns the model being CARRIED: pressed while the
   * left drag is held (a chorded press, seen as a pointermove with buttons & 2) it turns the ghost round its centre,
   * released it hands back to the drag. A right-press with nothing carried is the unit menu's (Main._handle_right_click).
   */
  #rrot: { unitId: string; key: string; cx: number; cy: number; a0: number; turn: number } | null = null;

  /** _start_model_rotation for the carried model of a MOVEMENT drag (a pivotable base), at board point `p`. */
  #rrotStart(p: { x: number; y: number }): boolean {
    const d = this.#drag;
    if (!d || d.kind !== 'move' || !d.grab || this.session.free) return false;
    const m = ((this.state.units?.[d.grab.src]?.models ?? []) as Dict[]).find((x) => String(x.id) === d.grab!.modelId);
    if (!F.modelCanPivot(m)) return false;
    const key = `${d.grab.src}/${d.grab.modelId}`;
    // the ghost is the token (drawn at its staged spot, if any) moved by the drag
    const at = stagedPositions(this.state).get(`${d.grab.src}:${d.grab.modelId}`) ?? d.grab.from;
    const c = { x: at.x + d.dx, y: at.y + d.dy };
    this.#rrot = { unitId: d.unitId, key, cx: c.x, cy: c.y, a0: Math.atan2(p.y - c.y, p.x - c.x), turn: this.#dragTurn.get(key) ?? 0 };
    this.#rightTaken = true; // the rotation owns this right-press: no unit menu
    console.info(`[board] MovementController: Starting rotation for ${key} (right button while carrying it)`);
    return true;
  }

  /** MovementController._update_model_rotation: the mouse angle round the carried model's centre turns its ghost. */
  #rrotMove(p: { x: number; y: number }): void {
    const r = this.#rrot;
    const d = this.#drag;
    if (!r || !d) return;
    this.#dragTurn.set(r.key, r.turn + Math.atan2(p.y - r.cy, p.x - r.cx) - r.a0);
    d.verdict = this.#trial(d.kind, d.unitId, d.dx, d.dy, d.only);
    this.#ghost(d.unitId, d.dx, d.dy, d.verdict, d.only, d.placeable ?? null);
  }

  /** MovementController._end_model_rotation: the turn stays on the carried model (the drop stages it); the drag goes on from here. */
  #rrotEnd(p: { x: number; y: number } | null): void {
    const r = this.#rrot;
    const d = this.#drag;
    this.#rrot = null;
    if (!r) return;
    if (d && p) {
      d.x0 = p.x - d.dx;
      d.y0 = p.y - d.dy;
    }
    console.info(`[board] MovementController: Ended rotation of ${r.key}: ${(((this.#dragTurn.get(r.key) ?? 0) * 180) / Math.PI).toFixed(1)}°`);
  }

  /** A pile-in / consolidate move is open on the board (the host's PileInDialog / ConsolidateDialog move or the board's own draft). */
  #fightMove(): boolean {
    const k = this.#move?.spec.kind;
    return k === 'pile_in' || k === 'consolidate';
  }

  /**
   * The draft as handed to the spec / host: for a pile-in / consolidate move each turned model carries its `rotation`
   * (a model turned where it stands is added at its position), so the action sends `rotations` (get_pile_in_rotations).
   */
  #out(m: { spec: BoardMoveSpec; draft: BoardDraft }, draft: BoardDraft = m.draft): BoardDraft {
    if ((m.spec.kind !== 'pile_in' && m.spec.kind !== 'consolidate') || Object.keys(this.#fightRot).length === 0) return { ...draft };
    const out: BoardDraft = { ...draft };
    for (const [k, rot] of Object.entries(this.#fightRot)) {
      const at = out[k] ?? (() => {
        const p = fightDraftModel(this.state, m.spec.unitId, k)?.model.position;
        return p ? { x: Number(p.x), y: Number(p.y) } : null;
      })();
      if (at) out[k] = { x: at.x, y: at.y, rotation: rot };
    }
    return out;
  }

  /** _model_can_pivot for a fight-draft key, and not locked in base contact (_rotate_pile_in_model_by_angle). */
  #fightCanPivot(key: string): boolean {
    const m = this.#move;
    if (!m || !this.#fightMove()) return false;
    const r = fightDraftModel(this.state, m.spec.unitId, key);
    if (!r || !F.modelCanPivot(r.model)) return false;
    const aids = fightMoveAids(this.session.ctx, this.state, m.spec.unitId, m.spec.kind === 'consolidate' ? 'consolidate' : 'pile_in', null);
    return !aids?.models.find((x) => x.key === key)?.locked;
  }

  /** A pivot of fight-draft model `key` to `rot`: the cap clamp, then reverted when it overlaps (FightController). */
  #fightTurn(key: string, rot: number, revertTo: number | null): boolean {
    const m = this.#move;
    if (!m) return false;
    const r = fightDraftModel(this.state, m.spec.unitId, key);
    if (!r) return false;
    const was = { ...this.#fightRot };
    const wasDraft = m.draft;
    if (Math.abs(rot - Number(r.model.rotation ?? 0)) > 0.001) this.#fightRot = { ...this.#fightRot, [key]: rot };
    else {
      const { [key]: _drop, ...rest } = this.#fightRot;
      this.#fightRot = rest;
    }
    m.draft = clampAfterPivot(this.session.ctx, this.state, m.spec.unitId, m.spec.kind === 'consolidate' ? 'consolidate' : 'pile_in', m.draft, this.#fightRot, key);
    const v = m.spec.validate(this.#out(m));
    if (!v.valid && v.errors.some((x) => /overlap/i.test(x))) {
      console.info(`[board] FightController: Pivot causes overlap — reverting rotation for ${key}`);
      this.#fightRot = was;
      m.draft = wasDraft;
      if (revertTo !== null) this.#fightTurn(key, revertTo, null);
      this.error = `Turn refused: ${v.errors.find((x) => /overlap/i.test(x))}`;
      this.render();
      return false;
    }
    this.render();
    // the host's PileInDialog / ConsolidateDialog re-validates (update_rotations): the turn is in the draft it gets
    this.opts.onDraft?.(this.#out(m));
    return true;
  }

  /** FightController._rotate_pile_in_model_by_angle: Q / E turn the last-touched model of the fight draft 15°. */
  rotateFightModel(dir: -1 | 1): boolean {
    const m = this.#move;
    const key = this.#fightLast;
    if (!m || !this.#fightMove() || key === '' || !this.#fightCanPivot(key)) return false;
    const r = fightDraftModel(this.state, m.spec.unitId, key)!;
    const cur = this.#fightRot[key] ?? Number(r.model.rotation ?? 0);
    console.info(`[board] FightController: rotate ${key} ${dir > 0 ? '+' : '-'}15° (Q / E)`);
    return this.#fightTurn(key, cur + dir * F.ROTATE_STEP, null);
  }

  /** FightController._update_model_rotation_pile_in: the mouse angle round the drafted centre turns the ghost. */
  #frotMove(p: { x: number; y: number }): void {
    const f = this.#frot;
    const m = this.#move;
    if (!f || !m) return;
    const rot = f.start + (Math.atan2(p.y - f.cy, p.x - f.cx) - f.a0);
    this.#fightRot = { ...this.#fightRot, [f.key]: rot };
    this.#draftGhost();
  }

  /** FightController._end_model_rotation_pile_in: settle the cap (pivot cost) and revert an overlapping pivot. */
  #frotEnd(): void {
    const f = this.#frot;
    this.#frot = null;
    if (!f) return;
    const rot = this.#fightRot[f.key] ?? f.start;
    console.info(`[board] FightController: Ended pivot for ${f.key} — rotation ${rot.toFixed(2)} rad`);
    const r = this.#move ? fightDraftModel(this.state, this.#move.spec.unitId, f.key) : null;
    this.#fightTurn(f.key, rot, r ? Number(r.model.rotation ?? 0) : null);
  }

  rotate(dir: -1 | 1): boolean {
    if (this.session.free) return false;
    const d = this.#drag;
    if (d && d.kind === 'move') {
      const key = d.grab ? `${d.grab.src}/${d.grab.modelId}` : '';
      const m = d.grab ? ((this.state.units?.[d.grab.src]?.models ?? []) as Dict[]).find((x) => String(x.id) === d.grab!.modelId) : null;
      if (!key || !F.modelCanPivot(m)) return false;
      this.#dragTurn.set(key, (this.#dragTurn.get(key) ?? 0) + dir * F.ROTATE_STEP);
      console.info(`[board] MovementController: rotate ${key} ${dir > 0 ? '+' : '-'}15° during the drag (turn ${(((this.#dragTurn.get(key) ?? 0) * 180) / Math.PI).toFixed(0)}°)`);
      d.verdict = this.#trial(d.kind, d.unitId, d.dx, d.dy, d.only);
      this.#ghost(d.unitId, d.dx, d.dy, d.verdict, d.only, d.placeable ?? null);
      return true;
    }
    if (this.#fightMove() && (!d || d.kind === 'draft')) return this.rotateFightModel(dir);
    if (d && d.kind === 'charge') {
      // ChargeController._rotate_dragging_model: Q / E turn the dragged model 15° (non-circular bases only)
      const row = this.#chargeRows(d.unitId).find((r) => r.key === d.chargeKey);
      if (!row || String(row.m.base_type ?? 'circular') === 'circular') return false;
      const key = `${row.src}/${String(row.m.id)}`;
      this.#dragTurn.set(key, (this.#dragTurn.get(key) ?? 0) + dir * F.ROTATE_STEP);
      console.info(`[board] ChargeController: rotate ${row.key} ${dir > 0 ? '+' : '-'}15° during the charge drag (turn ${(((this.#dragTurn.get(key) ?? 0) * 180) / Math.PI).toFixed(0)}°)`);
      d.verdict = this.#stageDropVerdict(d.unitId, d.dx, d.dy, d.only);
      if (this.#chargeStage?.unitId === d.unitId) this.#chargeStageGhost(this.#stageEnds(d.unitId, d.dx, d.dy, d.only), d.verdict);
      else this.#ghost(d.unitId, d.dx, d.dy, d.verdict, d.only, d.placeable ?? null);
      return true;
    }
    if (this.session.phase !== F.Phase.MOVEMENT || !this.selected) return false;
    const unitId = F.actingUnit(this.state, this.selected);
    const mv = F.activeMove(this.state, unitId);
    if (!mv || mv.completed === true) return false;
    const all = F.pivotableKeys(this.state, unitId);
    const keys = this.groupUnit === unitId && this.group.size > 0 ? all.filter((k) => this.group.has(k)) : all;
    if (keys.length === 0) return false;
    const acts = this.#withPivotCost(unitId, F.rotateInPlaceActions(this.state, unitId, keys, dir * F.ROTATE_STEP));
    console.info(`[board] MovementController: rotate ${keys.join(', ')} ${dir > 0 ? '+' : '-'}15° in place`);
    const v = this.runAll(acts);
    if (!v.valid) this.error = `Rotate: ${v.reason}`;
    this.render();
    return v.valid;
  }

  // ------------------------------------------------------------------ Marked for Death (MarkedForDeathDialog)

  /** The two-step pick in progress: step 1 the opponent's Alpha targets (toggle), step 2 the drawer's Gamma. */
  #mfd: { alpha: Set<string>; step: 'alpha' | 'gamma' } | null = null;

  /** The pending Marked for Death this seat answers now (step 1: the opponent, step 2: the drawer), else null. */
  markedForDeath(): (F.MarkedForDeathPrompt & { step: 'alpha' | 'gamma'; alpha: string[] }) | null {
    const p = F.markedForDeathPrompt(this.state);
    if (!p) {
      this.#mfd = null;
      return null;
    }
    if (!this.#mfd) this.#mfd = { alpha: new Set(), step: p.required === 0 ? 'gamma' : 'alpha' };
    const step = this.#mfd.step;
    const who = step === 'alpha' ? p.opponent : p.drawer;
    // a networked room waits on ONE answer (RESOLVE_MARKED_FOR_DEATH) from the seat it asks: that seat makes both picks
    const asked = (this.session.openDecisions?.() ?? []).some((d) => d.responses.includes('RESOLVE_MARKED_FOR_DEATH'));
    if (this.session.seat && this.session.seat !== who && !asked) return null;
    return { ...p, step, alpha: [...this.#mfd.alpha] };
  }

  /** Step 1: toggle an Alpha target (up to the required count). Step 2: the Gamma target (any remaining unit) — sent at once. */
  markedForDeathPick(unitId: string): boolean {
    const p = this.markedForDeath();
    if (!p || !p.units.includes(unitId)) return false;
    const m = this.#mfd!;
    if (p.step === 'alpha') {
      if (m.alpha.has(unitId)) m.alpha.delete(unitId);
      else if (m.alpha.size < p.required) m.alpha.add(unitId);
      this.render();
      return true;
    }
    if (m.alpha.has(unitId)) return false;
    const ok = this.run(F.markedForDeathAction(p, [...m.alpha], unitId));
    if (ok) this.#mfd = null;
    return ok;
  }

  #mfdHtml(): string {
    const p = this.markedForDeath();
    if (!p) return '';
    const btn = (u: string, on: boolean, dis: boolean) => `<button data-ui="mfd-pick" data-unit="${esc(u)}" class="${on ? 'on' : ''}"${dis ? ' disabled' : ''}>${esc(this.#name(u))}</button>`;
    if (p.step === 'alpha') {
      return `<div id="mfd" data-step="alpha" data-player="${p.opponent}" data-required="${p.required}" data-picked="${p.alpha.length}"><b>Marked for Death — Player ${p.opponent}</b>`
        + `<div>Step 1: Select ${p.required} Alpha Target(s) from your units (Player ${p.drawer} drew Marked for Death). Tap them on the board or below.</div>`
        + `<div class="mfd-units">${p.units.map((u) => btn(u, p.alpha.includes(u), false)).join(' ')}</div>`
        + `<button data-ui="mfd-next" id="mfd-next"${p.alpha.length === p.required ? '' : ' disabled'}>Confirm Alpha Targets (${p.alpha.length}/${p.required})</button></div>`;
    }
    return `<div id="mfd" data-step="gamma" data-player="${p.drawer}"><b>Marked for Death — Player ${p.drawer}</b>`
      + `<div>Step 2: Select 1 Gamma Target from the opponent's remaining units (Alpha: ${p.alpha.map((u) => esc(this.#name(u))).join(', ') || 'none'}).</div>`
      + `<div class="mfd-units">${p.units.filter((u) => !p.alpha.includes(u)).map((u) => btn(u, false, false)).join(' ')}</div>`
      + `<button data-ui="mfd-back" id="mfd-back">Back</button></div>`;
  }

  // ------------------------------------------------------------------ Taktikal Know-wotz split (ORK11E_SPLIT_UNIT)

  /** Units whose "Deploy as 10" was chosen: the split is not offered again for them (this session, as Godot). */
  #splitDeclined = new Set<string>();

  /**
   * The unit the "Split Unit?" prompt is for: `unitId` when it is about to be deployed (DEPLOY_UNIT offered), its owner
   * may split it now (codex/orks/split.ts splitCandidates: an undeployed 10-model Taktikal Know-wotz / Combat Squads
   * unit, not a half) and the split was not declined; the AI never splits (Godot's AI does not). Else null.
   */
  splitOffer(unitId: string): string | null {
    if (!unitId || this.#splitDeclined.has(unitId) || !this.#unitActions(unitId).some((a) => a.type === 'DEPLOY_UNIT')) return null;
    const owner = Number(this.state.units?.[unitId]?.owner ?? 0);
    if (this.session.seat && this.session.seat !== owner) return null;
    return orks.splitCandidates(this.state as never, owner).includes(unitId) ? unitId : null;
  }

  /** "Split": ORK11E_SPLIT_UNIT, then back to the unit list (Godot does not auto-deploy after the split). */
  splitUnit(unitId: string): boolean {
    const owner = Number(this.state.units?.[unitId]?.owner ?? 0);
    const ok = this.run({ type: orks.ORK11E_SPLIT_UNIT, unit_id: unitId, player: owner });
    if (ok) {
      this.selected = '';
      this.render();
    }
    return ok;
  }

  /** "Deploy as 10": deploy normally (placement starts) and do not offer the split again for this unit. */
  declineSplit(unitId: string): void {
    this.#splitDeclined.add(unitId);
    this.placing = unitId;
    this.render();
  }

  // ------------------------------------------------------------------ Take to the skies (21.03)

  /** Ticks made before the unit's move began (MovementController folds them into the BEGIN_* payload). */
  #skies = new Set<string>();

  /** MovementController._unit_can_fly: a FLY unit at 11e. */
  canFly(unitId: string): boolean {
    const u = this.state.units?.[unitId];
    if (!u || Number(this.state.meta?.edition ?? 11) < 11) return false;
    const kw = (u.meta?.keywords ?? []) as string[];
    return kw.includes('FLY') || kw.includes('FLYING');
  }

  /** The unit's declaration: the active move's took_to_skies, else the pending tick. */
  takesToSkies(unitId: string): boolean {
    const md = F.activeMove(this.state, unitId);
    return md && !md.completed ? !!md.took_to_skies : this.#skies.has(unitId);
  }

  /** MovementController._on_take_to_skies_toggled: an active move gets SET_TAKE_TO_SKIES, else the tick rides the BEGIN_*. */
  setTakeToSkies(unitId: string, on: boolean): void {
    const md = F.activeMove(this.state, unitId);
    if (md && !md.completed) {
      if (!!md.took_to_skies !== on) this.run({ type: 'SET_TAKE_TO_SKIES', actor_unit_id: unitId, payload: { take_to_skies: on } });
      return;
    }
    if (on) this.#skies.add(unitId);
    else this.#skies.delete(unitId);
    this.render();
  }

  /**
   * A BEGIN_* (_on_confirm_mode_pressed / _on_fall_back_pressed / the drag's auto-begin) carries the pending ticks:
   * payload.take_to_skies, shw_mobile_gamble (ISS-073) and, on BEGIN_ADVANCE only, turbo_boost (Turbo Boostas).
   */
  #withSkies(a: Dict): Dict {
    const t = String(a.type);
    if (!['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(t)) return a;
    const u = String(a.actor_unit_id ?? a.unit_id ?? '');
    const extra: Dict = {};
    if (this.#skies.has(u) && this.canFly(u)) extra.take_to_skies = true;
    if (this.#shwGamble.has(u) && F.canShwMobileGamble(this.state, u)) extra.shw_mobile_gamble = true;
    if (t === 'BEGIN_ADVANCE' && this.#turbo.has(u) && F.canTurboBoost(this.state, u)) extra.turbo_boost = true;
    return Object.keys(extra).length ? { ...a, payload: { ...(a.payload ?? {}), ...extra } } : a;
  }

  // ------------------------------------------------------------------ SHW MOBILE gamble (24.35) / Turbo Boostas

  /** MovementController shw_gamble_checkbox / turbo_boost_checkbox: ticks that ride the unit's next BEGIN_*. */
  #shwGamble = new Set<string>();
  #turbo = new Set<string>();

  /** Not offered once the unit's mode is locked or its move is done (MovementController: eligible and not mode_locked). */
  #modeOpen(unitId: string): boolean {
    const md = F.activeMove(this.state, unitId);
    return !md || (!md.mode_locked && !md.completed);
  }

  /** The tick is offered while the mode is not locked and a BEGIN_* that would carry it is available. */
  shwGambleOffered(unitId: string): boolean {
    return F.canShwMobileGamble(this.state, unitId) && this.#modeOpen(unitId) && this.#unitActions(unitId).some((a) => ['BEGIN_NORMAL_MOVE', 'BEGIN_ADVANCE', 'BEGIN_FALL_BACK'].includes(String(a.type)));
  }

  turboOffered(unitId: string): boolean {
    return F.canTurboBoost(this.state, unitId) && this.#modeOpen(unitId) && this.#unitActions(unitId).some((a) => a.type === 'BEGIN_ADVANCE');
  }

  setShwGamble(unitId: string, on: boolean): void {
    if (on && this.shwGambleOffered(unitId)) this.#shwGamble.add(unitId);
    else this.#shwGamble.delete(unitId);
    this.render();
  }

  setTurbo(unitId: string, on: boolean): void {
    if (on && this.turboOffered(unitId)) this.#turbo.add(unitId);
    else this.#turbo.delete(unitId);
    this.render();
  }

  #trial(kind: DragKind, unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null = null): Verdict {
    return this.session.trial(this.#dragActions(kind, unitId, dx, dy, only));
  }

  // ------------------------------------------------------------------ pointer

  #point(e: PointerEvent): { x: number; y: number } | null {
    const svg = this.opts.board.querySelector('svg') as SVGSVGElement | null;
    // (turned: the w40k-rot group's CTM maps the screen to board coordinates)
    const m = svg ? this.#drawRoot(svg).getScreenCTM() : null;
    if (!svg || !m) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: p.y };
  }

  /**
   * What a finger means (touch-target.ts): the nearest model (or objective, when that is asked for) within a fingertip of it, else the element pressed. Only
   * for the first finger, and never while the tap is a place on the board: setting models down, a placed move, the box,
   * the ruler / tape / probe. The planner's hosts have their own grab area (PlannerHooks.grabAt).
   */
  #touchTarget(e: PointerEvent, tgt: Element): Element {
    if (e.pointerType !== 'touch' || !e.isPrimary || this.#planner()) return tgt;
    if (this.placing || this.deployDraft || this.boxArmed || this.ruler.active || this.tape.measureModeActive || this.probeHeld || placedKind(this.#move?.spec.kind)) return tgt;
    // an armed board pick (a mission's units or objectives) takes only what it asks for; otherwise a model, or an
    // objective a stratagem window offers. A model beside the marker must not take an objective's tap, nor the reverse.
    const pick = this.boardPick;
    const objectives = pick?.kind === 'objective';
    const eligible = (id: string): boolean => !pick?.eligible || pick.eligible.length === 0 || pick.eligible.includes(id);
    const useful = (m: Element): boolean => {
      const u = m.closest('g.unit');
      if (objectives) return eligible(m.getAttribute('data-objective') ?? '');
      if (pick) return eligible(u?.getAttribute('data-unit') ?? '');
      if (u === null) return true;
      return ['can-act', 'selected', 'target', 'chosen', 'window-target', 'highlight'].some((c) => u.classList.contains(c));
    };
    const MARKERS = 'circle.objective[data-objective]';
    const what = objectives ? MARKERS : pick ? 'g.unit g.model' : `g.unit g.model, ${MARKERS}.window-target`;
    // (a press squarely on something that is of use now needs no guess)
    const on = tgt.closest(what);
    if (on !== null && useful(on)) return tgt;
    // (a token still sliding to its place takes no presses, so no near ones either)
    const els = [...this.opts.board.querySelectorAll<SVGGraphicsElement>(what)].filter((m) => m.closest('g.token-slide[data-sliding]') === null);
    const at = touchPick(els.map((m) => {
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2, r: Math.min(r.width, r.height) / 2, useful: useful(m) };
    }), e.clientX, e.clientY);
    const m = els[at];
    if (!m || m.contains(tgt)) return tgt;
    console.debug(`[board] touch near ${m.closest('g.unit')?.getAttribute('data-unit') ?? m.getAttribute('data-objective') ?? ''} counts as on it`);
    return m;
  }

  #pointerDown(e: PointerEvent): void {
    this.#resetTokenHover();
    if (this.#plannerPointer('down', e)) return;
    // (a planner host's grab area: the press is on the base PlannerHooks.grabAt names)
    // (a finger near a model counts as on it: touch-target.ts)
    const tgt = this.#touchTarget(e, this.#plannerTarget(e));
    const g = tgt.closest('g.unit') as SVGGElement | null;
    const p = this.#point(e);
    if (!p) return;
    const held = e.pointerType === 'touch' ? tgt.closest('g.model')?.getBoundingClientRect() : undefined;
    this.#lensOffset = held ? { x: held.x + held.width / 2 - e.clientX, y: held.y + held.height / 2 - e.clientY } : { x: 0, y: 0 };
    // RulerTool.begin_drag: the armed ruler owns the press (right-click exits it)
    if (this.ruler.active) {
      if (e.button === 2) this.setRuler(false);
      else {
        this.ruler.from = p;
        this.ruler.to = p;
        this.ruler.dragging = true;
        this.#drawRuler();
      }
      this.#down = null;
      e.preventDefault();
      return;
    }
    // the probe turned on from the touch row: a tap puts it there (LineOfSightManager follows the cursor; a phone has none)
    if (this.probeHeld && this.#probeByTap && e.isPrimary) {
      this.#probeAt(p);
      this.#down = null;
      e.preventDefault();
      return;
    }
    // the armed measuring tape owns board clicks (Main: MeasuringTapeManager.handle_measure_click); right-click cancels
    if (this.tape.measureModeActive) {
      if (e.button === 2) {
        this.tape.cancelOrExit();
        this.#rightTaken = true;
      } else this.tape.click(p);
      this.#down = null;
      e.preventDefault();
      this.render();
      return;
    }
    // DeploymentController._unhandled_input: Shift+click a placed model of the unit being deployed picks it up (a tap on a
    // touch screen: no Shift; the pad's L3 in Godot); right-click puts a lifted model back where it was
    const dd = this.deployDraft;
    if (dd && this.#lift && e.button === 2) {
      this.cancelDeployLift();
      this.#rightTaken = true;
      this.#down = null;
      e.preventDefault();
      return;
    }
    // an armed board pick (row 93) owns the left click: no drag, the unit / objective under it is the pick
    if (this.boardPick) {
      const ug = tgt.closest('g.unit') as SVGGElement | null;
      this.#down = { unitId: ug?.getAttribute('data-unit') ?? '', x: p.x, y: p.y, objective: tgt.closest('[data-objective]')?.getAttribute('data-objective') ?? '' };
      e.preventDefault();
      return;
    }
    // a right / middle mouse press picks and drags nothing: a right-click opens the unit's menu (contextmenu, row 68).
    // Exception: in a pile-in / consolidate move a right-press on a pivotable model starts its pivot (FightController
    // _start_model_rotation_pile_in picks the model under the cursor), handled just below; any other right-press stops there.
    const rotPress = e.button === 2 && this.#fightMove();
    if (e.pointerType === 'mouse' && e.button !== 0 && !rotPress) {
      this.#down = null;
      return;
    }
    if (dd && !this.#lift && (e.shiftKey || e.pointerType === 'touch')) {
      const i = DD.placedModelAt(this.state, dd, p);
      if (i >= 0) {
        this.#placeAt = { x: p.x, y: p.y, verdict: null };
        this.liftDeployModel(i);
        this.#down = null;
        e.preventDefault();
        return;
      }
    }
    // ChargeController (row 47): a placed model is picked up where it now stands and continues its move
    const cs = this.#chargeStage;
    if (cs && e.isPrimary && !this.#move && (this.#dragKind(cs.unitId) === 'charge' || this.#dragKind(cs.unitId) === 'hi')) {
      for (const { key, src, m } of this.#chargeRows(cs.unitId)) {
        const at = cs.ends[key];
        if (!at || Math.hypot(at.x - p.x, at.y - p.y) > footprintPx(m)) continue;
        this.#down = null;
        this.selected = cs.unitId;
        this.#drag = { unitId: cs.unitId, kind: this.#dragKind(cs.unitId) ?? 'charge', only: new Set([`${src}/${String(m.id)}`]), x0: p.x, y0: p.y, dx: 0, dy: 0, moved: false, verdict: null, group: false, chargeKey: key, chargeSnap: null };
        this.opts.board.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    const clicked = g?.getAttribute('data-unit') ?? '';
    // FightController._start_model_rotation_pile_in: a right-press on a pivotable (unlocked) model of the fight draft
    // turns it with the mouse round its drafted centre; the release pays the pivot cost (_end_model_rotation_pile_in)
    if (e.button === 2 && this.#fightMove() && this.#move && clicked !== '') {
      const fu = this.#move.spec.unitId;
      const modelId = (e.target as Element).closest('g.model')?.getAttribute('data-model') ?? '';
      const key = F.actingUnit(this.state, clicked) === fu && modelId !== '' ? fightDraftKeyOf(this.state, fu, clicked, modelId) : '';
      const r = key ? fightDraftModel(this.state, fu, key) : null;
      if (r && this.#fightCanPivot(key)) {
        const at = this.#move.draft[key] ?? { x: Number(r.model.position.x), y: Number(r.model.position.y) };
        this.#frot = { key, cx: at.x, cy: at.y, a0: Math.atan2(p.y - at.y, p.x - at.x), start: this.#fightRot[key] ?? Number(r.model.rotation ?? 0) };
        this.#fightLast = key;
        console.info(`[board] FightController: Started pivoting model ${key} (base_type=${String(r.model.base_type ?? 'circular')})`);
        this.#rightTaken = true; // the pivot owns this right-press: no unit menu on its contextmenu
        this.#down = null;
        this.opts.board.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    // a right-press that started no rotation: as any other right / middle press, nothing more (the unit menu, row 68)
    if (e.pointerType === 'mouse' && e.button !== 0) {
      this.#down = null;
      return;
    }
    // the manual save pick step: a click on a candidate model toggles it (AllocationGroupOverlay _toggle_pick)
    const ms = this.#manualSaves;
    if (ms) {
      const mg = tgt.closest('g.model');
      const unit = mg?.closest('g.unit')?.getAttribute('data-unit') ?? '';
      const model = mg?.getAttribute('data-model') ?? '';
      for (let bi = 0; bi < ms.preview.batches.length; bi++) {
        const b = ms.preview.batches[bi];
        const vi = Object.keys(b.models).map(Number).find((v) => b.models[v].unitId === unit && b.models[v].modelId === model);
        if (vi === undefined) continue;
        const gid = this.#pickGroup(bi, vi);
        if (gid === '') continue;
        // a batch where this model is picked, or still needs picks
        if (!ms.picks[bi].has(vi) && this.#picked(bi, gid) >= b.required[gid] - b.locked[gid].length) continue;
        this.#down = null;
        e.preventDefault();
        this.toggleSavePick(vi, bi);
        return;
      }
    }
    // a placed move (disembark / reserves set-up): grabbing a placed ghost model drags that model alone (gap 7)
    if (this.#move && placedKind(this.#move.spec.kind) && !this.#hostArrival() && e.button !== 2) {
      const k = this.#placedDraftKeyAt(p);
      if (k !== '') {
        const q = this.#move.draft[k]!;
        this.#ghostGrab = { key: k, ox: p.x - q.x, oy: p.y - q.y };
        this.#down = null;
        this.opts.board.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }
    }
    // a reactive move owns the board (ShootingController._ork11e_handle_move_input): drag its unit, or click where its centre goes
    const rm = this.reactiveMove();
    if (rm) {
      this.#rdrag = { x0: p.x, y0: p.y, onUnit: this.#onReactiveUnit(rm, p), dx: 0, dy: 0, moved: false, info: null };
      this.#down = null;
      this.opts.board.setPointerCapture?.(e.pointerId);
      e.preventDefault();
      return;
    }
    this.#down = { unitId: clicked, x: p.x, y: p.y, objective: clicked === '' ? (tgt.closest('[data-objective]')?.getAttribute('data-objective') ?? '') : '', additive: this.additivePick(e) };
    if (clicked === '') {
      // MovementController drag-box: Shift-drag (or the armed Box select) on empty board selects the selected unit's models
      if ((e.shiftKey || this.boxArmed) && this.#groupable() !== '') {
        this.#box = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
        this.opts.board.setPointerCapture?.(e.pointerId);
        e.preventDefault();
        return;
      }
      // a drag on empty board pans the view while a panel covers part of it (the phone's prompt panel)
      // (and, zoomed in, the camera in both directions)
      // (the calc planner: a desktop left-drag on empty board pans too, as the calc's own board does)
      if ((this.#maxPan > 0 || this.#zoom !== 1 || this.session.free) && !this.placing && !this.#move) this.#panDrag = { x0: e.clientX, y0: e.clientY, lx: e.clientX, ly: e.clientY, moved: false };
      return;
    }
    const acting = F.actingUnit(this.state, clicked);
    // a Custodes / SM unit_selected_to_pile_in / _consolidate window opens before the move (routeStepUnit)
    if (this.routeStepUnit(acting)) {
      this.#down = null;
      this.selected = acting;
      this.render();
      e.preventDefault();
      return;
    }
    const kind = this.#dragKind(acting);
    if (!kind) return;
    const mg = tgt.closest('g.model');
    const key = F.groupKey(clicked, mg?.getAttribute('data-model') ?? '');
    // touch: while Box select is armed a tap on one of the unit's models picks / unpicks it (no Ctrl / Shift on a phone)
    if (this.boxArmed && mg && acting === this.#groupable()) {
      this.#down.toggle = { unit: acting, key };
      e.preventDefault();
      return;
    }
    // Ctrl/Cmd-click a model: toggle it in the multi-selection (no drag)
    if ((kind === 'move' || kind === 'charge') && mg && (e.ctrlKey || e.metaKey)) {
      this.#down.toggle = { unit: acting, key };
      e.preventDefault();
      return;
    }
    const picked = !!mg && !e.shiftKey && this.groupUnit === acting && this.group.has(key);
    const group = kind === 'move' && picked;
    // PILE_IN / CONSOLIDATE: a drag on a picked model moves the picked models (the fight move's own `only`)
    // a pile-in / consolidate move (PileInDialog / ConsolidateDialog, the board's own draft): FightController drags the ONE
    // model pressed (_start_model_drag_pile_in -> _model_id_at_pos); Shift-drag moves the whole unit (web-only extra,
    // .llm/web-deviations.md). MOVEMENT is the same (MovementController _handle_single_model_selection -> _start_model_drag
    // carries the model under the cursor): a plain drag moves that model, Shift-drag the whole unit as one group (with
    // the group's partial drop). Elsewhere a plain drag moves the unit and Shift-drag one model.
    // the calc's models mode (PlannerHooks.modelsOf): a drag on one of the named unit's bases moves that base alone
    const pl = this.#planner();
    const modelsMode = !!mg && !!pl?.hooks.modelsOf && pl.hooks.modelsOf() === pl.tokenOf(acting);
    const perModel = kind === 'draft' && this.#fightMove() && !!mg;
    const moveOne = kind === 'move' && !!mg && !picked && !this.session.free;
    let only = picked && (kind === 'move' || kind === 'PILE_IN' || kind === 'CONSOLIDATE' || kind === 'draft' || kind === 'charge') ? new Set(this.group) : perModel ? (e.shiftKey ? null : new Set([key])) : moveOne ? (e.shiftKey ? null : new Set([key])) : (e.shiftKey || modelsMode) && mg ? new Set([key]) : null;
    // Shift-drag in MOVEMENT: the whole unit, as a group of every model (a refused drop places the models that fit)
    const implicitGroup = moveOne && e.shiftKey;
    if (implicitGroup) {
      this.group = new Set(F.allGroupKeys(this.state, acting));
      this.groupUnit = acting;
      this.groupNote = '';
      only = new Set(this.group);
    }
    this.#drag = { unitId: acting, kind, only, x0: p.x, y0: p.y, dx: 0, dy: 0, moved: false, verdict: null, group: group || implicitGroup, implicitGroup };
    if (kind === 'draft' && this.#fightMove() && mg) this.#fightLast = fightDraftKeyOf(this.state, acting, clicked, mg.getAttribute('data-model') ?? '') || this.#fightLast;
    this.#dragTurn.clear();
    this.#dragLegs = [];
    this.#dragLegState = null;
    // touch: no Shift. A finger held on a model before it moves picks that model alone (AI2 tutorial gap 14: a phone
    // move of one model); moving sooner drags the whole unit as before. In a pile-in / consolidate move it is the other
    // way round (a plain drag is one model): the long-press takes the whole unit.
    this.#endHold();
    const holdToUnit = (perModel || moveOne) && !picked && !e.shiftKey;
    if (e.pointerType === 'touch' && mg && (only === null || holdToUnit)) {
      const drag = this.#drag;
      const held = mg as SVGGElement;
      this.#holdTimer = setTimeout(() => {
        this.#holdTimer = null;
        if (this.#drag !== drag || drag.moved) return;
        if (holdToUnit && kind === 'move') {
          // MOVEMENT long-press: the whole unit as one group (the touch twin of Shift-drag)
          this.group = new Set(F.allGroupKeys(this.state, acting));
          this.groupUnit = acting;
          this.groupNote = '';
          drag.only = new Set(this.group);
          drag.group = true;
          drag.implicitGroup = true;
        } else drag.only = holdToUnit ? null : new Set([key]);
        held.setAttribute('data-held', 'true');
        held.style.filter = 'drop-shadow(0 0 5px #ffd24a) drop-shadow(0 0 2px #ffd24a)';
        this.opts.board.dataset.held = key;
        console.info(holdToUnit ? `[board] long-press: the whole unit of ${key}` : `[board] long-press: ${key} picked alone`);
      }, BoardUI.HOLD_MS);
    }
    if (kind === 'move') this.#startMovePreview(this.#drag, clicked, mg?.getAttribute('data-model') ?? '');
    if (kind === 'charge' || kind === 'hi') {
      const mid = mg?.getAttribute('data-model') ?? '';
      const rows = this.#chargeRows(acting);
      const row = rows.find((r) => r.src === clicked && String(r.m.id) === mid) ?? rows[0];
      this.#drag.chargeKey = row?.key ?? '';
      this.#drag.chargeSnap = null;
    }
    this.opts.board.setPointerCapture?.(e.pointerId);
    e.preventDefault();
  }

  // ------------------------------------------------------------------ hover forecast (HoverForecast.gd, T05)

  /** The forecast on show (ShootingController.current_hover_forecast), null when hidden. */
  hoverForecastShown: HoverForecast | null = null;
  #hfKey = '';
  #hfFc: HoverForecast | null = null;
  #hfAnchor: { x: number; y: number } | null = null;
  #hfEl: HTMLDivElement | null = null;

  /**
   * ShootingController._build_hover_forecast for the unit under the cursor: the active shooter's (this seat's) forecast
   * against an eligible enemy unit (an attached CHARACTER is shot through its bodyguard, 19.03); null while the
   * saves or the declared shots are resolving (_hover_forecast_blocked), during a drag or a measurement.
   */
  hoverForecastFor(unitId: string): HoverForecast | null {
    if (this.opts.hoverForecast === false || unitId === '' || this.session.phase !== F.Phase.SHOOTING) return null;
    if (this.#drag || this.tape.isMeasuring || this.placing) return null;
    const st = this.state;
    const shooter = F.activeShooter(st);
    if (!shooter) return null;
    const owner = Number(st.units?.[shooter]?.owner ?? 0);
    if (this.session.seat && this.session.seat !== owner) return null;
    const body = String(st.units?.[unitId]?.attached_to ?? '');
    const target = body !== '' && st.units?.[body] ? body : unitId;
    if (Number(st.units?.[target]?.owner ?? 0) === owner) return null;
    if (F.shootingStagePause(this.session.ctx, st)) return null;
    if (this.available().actions.some((a) => a.type === 'APPLY_SAVES' || a.type === 'ALLOCATE_SAVES')) return null;
    const key = `${shooter}|${target}|${this.selectedWeapon}|${this.session.history.length}`;
    if (key === this.#hfKey) return this.#hfFc;
    this.#hfKey = key;
    this.#hfFc = F.shootingTargets(this.session.ctx, st, shooter).includes(target) ? hoverForecast(this.session.ctx, st, shooter, target, { activeShooterId: shooter, selectedWeaponId: this.selectedWeapon }) : null;
    if (this.#hfFc) console.info(`[board] T05 hover forecast ${shooter} -> ${target} with ${this.#hfFc.weapon_id} (${this.#hfFc.weapon_choice} of ${this.#hfFc.weapons_in_range}): ${this.#hfFc.expected_damage.toFixed(2)} dmg`);
    return this.#hfFc;
  }

  /** HoverForecast.show_forecast / move_to_anchor at the last mouse position, or hide_forecast when there is nothing to show. */
  #showForecast(): void {
    const fc = this.#hfAnchor ? this.hoverForecastFor(this.#hoverUnit) : null;
    if (!fc || !this.#hfAnchor) {
      this.#hideForecast();
      return;
    }
    const doc = this.opts.board.ownerDocument;
    if (!this.#hfEl || !this.#hfEl.isConnected) {
      this.#hfEl = doc.createElement('div');
      this.#hfEl.id = 'hover-forecast';
      this.#hfEl.setAttribute('style', HOVER_FORECAST_STYLE);
      doc.body.appendChild(this.#hfEl);
    }
    if (this.hoverForecastShown !== fc) {
      this.#hfEl.innerHTML = hoverForecastHtml(fc);
      this.#hfEl.dataset.target = fc.target_id;
      this.#hfEl.dataset.weapon = fc.weapon_id;
      this.hoverForecastShown = fc;
    }
    const win = doc.defaultView;
    const at = placeCard(this.#hfAnchor, { w: this.#hfEl.offsetWidth, h: this.#hfEl.offsetHeight }, { w: win?.innerWidth ?? 1280, h: win?.innerHeight ?? 800 });
    this.#hfEl.style.left = `${at.x}px`;
    this.#hfEl.style.top = `${at.y}px`;
  }

  /**
   * Main._check_token_hover: a mouse resting HOVER_DWELL_MS (within 4 px) on a token, with no button down, no drag and no
   * shooting forecast card up, shows that unit's stats card at the cursor (_show_token_hover); moving off hides it.
   */
  #tokenHoverMove(e: PointerEvent): void {
    if ((e.pointerType !== 'mouse' && e.pointerType !== '') || e.buttons !== 0 || this.#drag) {
      this.#resetTokenHover();
      return;
    }
    const mg = (e.target as Element).closest?.('g.model') as SVGGElement | null;
    const unit = mg?.closest('g.unit')?.getAttribute('data-unit') ?? '';
    const model = mg?.getAttribute('data-model') ?? '';
    if (unit === '' || mg?.classList.contains('dead')) {
      this.#resetTokenHover();
      return;
    }
    if (this.tokenHoverShown && this.tokenHoverShown.unitId === unit && this.tokenHoverShown.modelId === model) {
      this.#placeTokenHover(e.clientX, e.clientY);
      return;
    }
    const p = this.#thPending;
    if (p && p.unit === unit && p.model === model && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= HOVER_DWELL_TOLERANCE_PX) return;
    this.#resetTokenHover();
    const x = e.clientX;
    const y = e.clientY;
    this.#thPending = { unit, model, x, y, timer: setTimeout(() => {
      this.#thPending = null;
      if (this.#drag || this.hoverForecastShown) return;
      this.showTokenHover(unit, model, x, y);
    }, HOVER_DWELL_MS) };
  }

  /** Show the stats card of `unitId` (the hovered `modelId`) at client point (x, y): the dwell's end, or tests. */
  showTokenHover(unitId: string, modelId: string, x: number, y: number): TokenHoverCard | null {
    const card = tokenHoverCard(this.state, unitId, modelId, (this.session.ctx?.data as Dict | undefined)?.loadout);
    if (!card) return null;
    const doc = this.opts.board.ownerDocument;
    if (!this.#thEl || !this.#thEl.isConnected) {
      this.#thEl = doc.createElement('div');
      this.#thEl.id = 'token-hover';
      this.#thEl.setAttribute('style', 'position:fixed;z-index:55;max-width:340px;padding:8px 10px;border-radius:6px;background:rgba(18,18,24,0.94);border:1px solid #5a4a30;color:#ddd;font:13px/1.45 sans-serif;pointer-events:none');
      doc.body.appendChild(this.#thEl);
    }
    this.#thEl.innerHTML = card.html;
    this.#thEl.dataset.unit = unitId;
    this.#thEl.dataset.model = modelId;
    this.tokenHoverShown = card;
    this.#placeTokenHover(x, y);
    console.info(`[board] token hover card: ${unitId}${modelId ? `/${modelId}` : ''}`);
    return card;
  }

  #placeTokenHover(x: number, y: number): void {
    const el = this.#thEl;
    if (!el) return;
    const win = el.ownerDocument.defaultView;
    const at = hoverCardAt({ x, y }, { w: el.offsetWidth, h: el.offsetHeight }, { w: win?.innerWidth ?? 1280, h: win?.innerHeight ?? 800 });
    el.style.left = `${at.x}px`;
    el.style.top = `${at.y}px`;
  }

  /** Main._reset_token_hover: no card, no dwell running. */
  #resetTokenHover(): void {
    if (this.#thPending) clearTimeout(this.#thPending.timer);
    this.#thPending = null;
    if (this.#thEl) this.#thEl.remove();
    this.#thEl = null;
    this.tokenHoverShown = null;
  }

  /**
   * PlayerTurnBorder (Main._setup_player_turn_border, P2-44): a 6 px screen-edge frame in the active player's faction
   * border colour at 0.65 alpha; on a turn swap it flashes (18 px, 0.95 alpha) for 0.6 s (flash_turn_swap). Off with
   * BoardUIOptions.turnBorder: false.
   */
  #turnBorder(): void {
    if (this.opts.turnBorder === false || this.session.free) return;
    const player = Number(((this.state.meta ?? {}) as Dict).active_player ?? 0);
    if (!(player > 0)) return;
    const doc = this.opts.board.ownerDocument;
    const [r, g, b] = borderColor(this.state, player).map((c) => Math.round(c * 255));
    if (!this.#tbEl || !this.#tbEl.isConnected) {
      this.#tbEl = doc.createElement('div');
      this.#tbEl.id = 'turn-border';
      this.#tbEl.setAttribute('aria-hidden', 'true');
      this.#tbEl.setAttribute('style', 'position:fixed;inset:0;z-index:40;pointer-events:none');
      doc.body.appendChild(this.#tbEl);
      if (!doc.getElementById('turn-border-style')) {
        const st = doc.createElement('style');
        st.id = 'turn-border-style';
        // flash_turn_swap: 30% of 0.6 s out to the peak (ease-out), 15% held, 55% back (ease-in-out)
        st.textContent = '@keyframes w40k-turn-flash { 0% { box-shadow: inset 0 0 0 6px var(--tb-steady); } 30% { box-shadow: inset 0 0 0 18px var(--tb-peak); } 45% { box-shadow: inset 0 0 0 18px var(--tb-peak); } 100% { box-shadow: inset 0 0 0 6px var(--tb-steady); } } #turn-border { box-shadow: inset 0 0 0 6px var(--tb-steady); } #turn-border[data-flash="1"] { animation: w40k-turn-flash 0.6s ease-in-out 1; }';
        doc.head.appendChild(st);
      }
    }
    const el = this.#tbEl;
    el.style.setProperty('--tb-steady', `rgba(${r},${g},${b},0.65)`);
    el.style.setProperty('--tb-peak', `rgba(${r},${g},${b},0.95)`);
    el.dataset.player = String(player);
    el.dataset.color = `rgb(${r},${g},${b})`;
    if (this.turnBorderPlayer !== 0 && player !== this.turnBorderPlayer) {
      // restart the flash (Main._on_active_player_changed -> flash_turn_swap)
      el.dataset.flash = '0';
      void el.offsetWidth;
      el.dataset.flash = '1';
      console.info(`[board] turn border: flash for Player ${player}`);
    }
    this.turnBorderPlayer = player;
  }

  /**
   * Main._show_unit_context_menu: a right-click on a token opens a menu at the cursor: "Change Color" (the faction
   * palette, UnitColorPickerPopup), "Change Label" (the Custom Label dialog), "Unit Stats" (the datasheet card,
   * UnitStatsCardPopup) and, on a transport, "Embarked Units" with a row per passenger ("  Name  (alive/total)") that
   * opens its stats (row 68). Touch screens reach the colour / label from the army strip's row swatch and label.
   * A right-click that the tape or a lifted deploy model takes (pointerdown button 2) opens no menu.
   */
  #contextMenu(e: MouseEvent): void {
    const g = (e.target as Element).closest?.('g.unit') as SVGGElement | null;
    const uid = g?.getAttribute('data-unit') ?? '';
    // a right press during a drag (the carried model's rotation) or one a rotation took opens no menu
    const taken = this.#rightTaken || this.#drag !== null || this.#rrot !== null;
    this.#rightTaken = false;
    if (taken) e.preventDefault();
    if (uid === '' || !this.state.units?.[uid] || taken || this.tape.measureModeActive || this.#lift) {
      this.closeContextMenu();
      return;
    }
    e.preventDefault();
    this.openContextMenu(uid, e.clientX, e.clientY);
  }

  /** Open the right-click menu of `unitId` at client (x, y) (also for tests). */
  openContextMenu(unitId: string, x: number, y: number): void {
    this.#resetTokenHover();
    const st = this.state;
    const doc = this.opts.board.ownerDocument;
    this.closeContextMenu();
    const t = st.units?.[unitId] as Dict | undefined;
    const ids = ((t?.transport_data?.embarked_units ?? []) as unknown[]).map(String).filter((id) => st.units?.[id]);
    // Main._show_unit_context_menu (letter style, the default): Change Color / Change Label / Unit Stats
    const rows = [`<button data-ctx="color" data-unit="${esc(unitId)}">Change Color</button>`, `<button data-ctx="label" data-unit="${esc(unitId)}">Change Label</button>`, `<button data-ctx="stats" data-unit="${esc(unitId)}">Unit Stats</button>`];
    if (ids.length) {
      rows.push('<div class="ctx-sep">Embarked Units</div>');
      for (const id of ids) {
        const ms = (st.units[id].models ?? []) as Dict[];
        rows.push(`<button data-ctx="embarked" data-unit="${esc(id)}">  ${esc(this.#name(id))}  (${ms.filter((m) => m.alive !== false).length}/${ms.length})</button>`);
      }
    }
    const el = doc.createElement('div');
    el.id = 'unit-context-menu';
    el.setAttribute('role', 'menu');
    el.dataset.unit = unitId;
    el.setAttribute('style', `position:fixed;left:${x}px;top:${y}px;z-index:60;display:flex;flex-direction:column;min-width:150px;padding:4px;background:#1f1d24;border:1px solid #5a4a30;border-radius:4px;font:13px sans-serif`);
    el.innerHTML = rows.join('');
    for (const b of el.querySelectorAll<HTMLElement>('button')) b.setAttribute('style', 'all:unset;cursor:pointer;padding:4px 8px;color:#ddd;white-space:pre');
    for (const sep of el.querySelectorAll<HTMLElement>('.ctx-sep')) sep.setAttribute('style', 'padding:4px 8px 2px;color:#d49761;font-size:11px;border-top:1px solid #444;margin-top:2px');
    el.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest('button[data-ctx]') as HTMLElement | null;
      if (!b) return;
      // _on_unit_context_menu_pressed: Change Color -> the palette popup, Change Label -> the label dialog (at the cursor)
      if (b.dataset.ctx === 'color' || b.dataset.ctx === 'label') {
        const uid = String(b.dataset.unit);
        this.closeContextMenu();
        if (b.dataset.ctx === 'color') this.openColorPicker(uid, x, y);
        else this.openLabelDialog(uid, x, y);
        return;
      }
      // Unit Stats / an embarked row -> _show_unit_stats_card_popup
      this.datasheetUnit = String(b.dataset.unit);
      console.info(`[board] context menu: ${b.dataset.ctx} -> stats of ${this.datasheetUnit}`);
      this.closeContextMenu();
      this.render();
    });
    doc.body.appendChild(el);
    this.#cmEl = el;
    this.contextMenuUnit = unitId;
    // a click elsewhere or Esc closes it (PopupMenu)
    const off = (ev: Event): void => {
      if (ev instanceof KeyboardEvent && ev.key !== 'Escape') return;
      if (!(ev instanceof KeyboardEvent) && el.contains(ev.target as Node)) return;
      doc.removeEventListener('pointerdown', off, true);
      doc.removeEventListener('keydown', off, true);
      this.closeContextMenu();
    };
    doc.addEventListener('pointerdown', off, true);
    doc.addEventListener('keydown', off, true);
    console.info(`[board] context menu for ${unitId} (${ids.length} embarked)`);
  }

  /** The calc planner behind a PlannerSession (its hooks + token ids), or null for an engine session. */
  #planner(): { hooks: PlannerHooks; tokenOf(id: string): string; unitIdOf(tk: string): string; refresh(): void } | null {
    const s = this.session as unknown as { hooks?: PlannerHooks; tokenOf?: (id: string) => string; unitIdOf?: (tk: string) => string; refresh?: () => void };
    return this.session.free && s.hooks && typeof s.tokenOf === 'function' && typeof s.unitIdOf === 'function' && typeof s.refresh === 'function' ? (s as never) : null;
  }

  /** PlannerHooks.pointer's event: board inches and the unit / model under the pointer. */
  #plannerEvent(phase: PlannerPointerEvent['phase'], e: PointerEvent, p: { x: number; y: number }): PlannerPointerEvent {
    const pl = this.#planner()!;
    const t = phase === 'move' ? (e.target as Element) : this.#plannerTarget(e);
    const uid = (t.closest?.('g.unit') as Element | null)?.getAttribute('data-unit') ?? '';
    const mg = t.closest?.('g.model') as Element | null;
    const ev: PlannerPointerEvent = { phase, x: p.x / 40, y: p.y / 40, target: t };
    if (uid) {
      ev.unitTk = pl.tokenOf(uid);
      const mid = mg?.getAttribute('data-model') ?? '';
      const i = ((this.state.units?.[uid]?.models ?? []) as Dict[]).findIndex((m) => String(m.id) === mid);
      if (i >= 0) ev.modelIndex = i;
    }
    return ev;
  }

  /**
   * The element a press is on: the target itself on a unit's base (or with no PlannerHooks.grabAt), else the base of
   * the unit whose grab area the host says is there (the calc's formation band), else the target.
   */
  #plannerTarget(e: PointerEvent): Element {
    const t = e.target as Element;
    const pl = this.#planner();
    if (!pl?.hooks.grabAt || t.closest?.('g.unit')) return t;
    const p = this.#point(e);
    const hit = p ? pl.hooks.grabAt(p.x / 40, p.y / 40) : null;
    if (!hit) return t;
    const uid = pl.unitIdOf(hit.tk);
    const ug = uid ? this.opts.board.querySelector(`g.unit[data-unit="${uid}"]`) : null;
    if (!ug) return t;
    const mid = String((((this.state.units?.[uid]?.models ?? []) as Dict[])[hit.i] ?? {}).id ?? '');
    return ug.querySelector(`g.model[data-model="${mid}"]`) ?? ug.querySelector('g.model') ?? ug;
  }

  /** PlannerHooks.dragAt: the drag in progress (dx, dy board px), one base (`only` names one model) or the whole unit. */
  #plannerDragAt(unitId: string, dx: number, dy: number, only: ReadonlySet<string> | null | undefined): void {
    const pl = this.#planner();
    if (!pl?.hooks.dragAt) return;
    const models = (this.state.units?.[unitId]?.models ?? []) as Dict[];
    // (`only` holds F.groupKey(unit, model) keys)
    const one = only && only.size === 1 && only.size < models.length ? [...only][0]! : null;
    const i = one === null ? -1 : models.findIndex((m) => F.groupKey(unitId, String(m.id)) === one);
    const tk = pl.tokenOf(unitId);
    if (i >= 0) {
      const at = models[i]!.position as Dict;
      pl.hooks.dragAt(tk, i, (Number(at.x) + dx) / 40, (Number(at.y) + dy) / 40);
      return;
    }
    const u = pl.hooks.units().find((x) => x.tk === tk);
    if (u) pl.hooks.dragAt(tk, null, u.x + dx / 40, u.y + dy / 40);
  }

  /** The host tool's gesture (PlannerHooks.pointer): true when the host took the event. */
  #plannerPointer(phase: PlannerPointerEvent['phase'], e: PointerEvent): boolean {
    const pl = this.#planner();
    if (!pl?.hooks.pointer) return false;
    const p = this.#point(e);
    if (!p) return false;
    if (this.#hostGesture !== null && this.#hostGesture === e.pointerId) {
      pl.hooks.pointer(this.#plannerEvent(phase, e, p));
      if (phase === 'up') this.#hostGesture = null;
      e.preventDefault();
      return true;
    }
    if (!pl.hooks.pointer(this.#plannerEvent(phase, e, p))) return false;
    if (phase === 'down') {
      this.#hostGesture = e.pointerId;
      this.opts.board.setPointerCapture?.(e.pointerId);
      this.#down = null;
    }
    e.preventDefault();
    return true;
  }

  /** The host's selection / target (PlannerHooks.selected / target) as the board's. */
  #syncPlannerSelection(): void {
    const pl = this.#planner();
    if (!pl?.hooks.tapUnit || !pl.hooks.selected) return;
    const sel = pl.hooks.selected();
    this.selected = sel ? pl.unitIdOf(sel) : '';
  }

  /** Row 75: rebind the board's keys (KeybindingManager.set_binding; Godot's defaults for actions not given). */
  setBindings(bindings: readonly HotkeyBinding[]): void {
    this.#keys = new BoardKeys(bindings);
    console.info(`[board] key bindings: ${bindings.length} given`);
  }

  closeContextMenu(): void {
    if (this.#cmEl) this.#cmEl.remove();
    this.#cmEl = null;
    this.contextMenuUnit = '';
  }

  /**
   * Row 68, UnitColorPickerPopup: "Choose Color", the owner's faction palette as swatches (4 a row, the current one
   * outlined white); a swatch sets the squad's colour (GameState.set_unit_color) and closes; Esc or a click outside closes.
   */
  openColorPicker(unitId: string, x: number, y: number): void {
    const st = this.state;
    if (!st.units?.[unitId]) return;
    this.closeUnitVisualsDialog();
    const doc = this.opts.board.ownerDocument;
    const cur = storedUnitColor(st, unitId);
    const el = doc.createElement('div');
    el.id = 'unit-color-picker';
    el.dataset.unit = unitId;
    el.setAttribute('style', `position:fixed;left:${x}px;top:${y}px;z-index:61;padding:8px;background:rgba(20,20,26,0.95);border:2px solid #c9a24a;border-radius:6px;font:13px sans-serif`);
    const sw = unitPalette(st, unitId).map((c) => `<button class="swatch" data-color="${esc(c)}"${c === cur ? ' data-current="1"' : ''} title="#${esc(c)}" style="all:unset;cursor:pointer;width:28px;height:28px;border-radius:4px;background:#${esc(c)};box-sizing:border-box;${c === cur ? 'border:2px solid #fff' : ''}"></button>`);
    el.innerHTML = `<div style="text-align:center;color:#c9a24a;font-size:15px;margin-bottom:6px">Choose Color</div><div style="display:grid;grid-template-columns:repeat(4,28px);gap:4px">${sw.join('')}</div>`;
    el.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest('button.swatch') as HTMLElement | null;
      if (!b) return;
      setUnitColor(this.state, unitId, String(b.dataset.color));
      console.info(`[board] Set unit ${unitId} color to ${b.dataset.color}`);
      this.closeUnitVisualsDialog();
      this.render();
      this.opts.onChange?.(); // the host's panels (the army strip's swatch) follow
    });
    this.#mountUnitVisualsDialog(el, true);
  }

  /**
   * Row 68, Main._show_unit_label_dialog: "Custom Label", a field (max 6 characters, empty = the automatic letter) with
   * OK / Cancel; OK sets it (GameState.set_unit_label) and redraws the squad's letters.
   */
  openLabelDialog(unitId: string, x: number, y: number): void {
    const st = this.state;
    if (!st.units?.[unitId]) return;
    this.closeUnitVisualsDialog();
    const doc = this.opts.board.ownerDocument;
    const el = doc.createElement('div');
    el.id = 'unit-label-dialog';
    el.dataset.unit = unitId;
    el.setAttribute('style', `position:fixed;left:${x}px;top:${y}px;z-index:61;padding:12px;background:rgba(20,20,26,0.95);border:2px solid #cca64d;border-radius:6px;font:13px sans-serif;display:flex;flex-direction:column;gap:8px`);
    el.innerHTML = `<div style="text-align:center;color:#cca64d;font-size:18px">Custom Label</div><input id="unit-label-input" maxlength="6" placeholder="Enter label (leave empty for auto)" value="${esc(unitLabel(st, unitId))}" style="min-width:200px;height:30px;box-sizing:border-box"><div style="display:flex;justify-content:center;gap:8px"><button data-lbl="ok" style="min-width:60px;min-height:28px">OK</button><button data-lbl="cancel" style="min-width:60px;min-height:28px">Cancel</button></div>`;
    const input = el.querySelector('input') as HTMLInputElement;
    const ok = (): void => {
      setUnitLabel(this.state, unitId, input.value);
      console.info(`[board] Set unit ${unitId} label to '${input.value.slice(0, 6)}'`);
      this.closeUnitVisualsDialog();
      this.render();
      this.opts.onChange?.(); // the host's panels (the army strip's label) follow
    };
    el.addEventListener('click', (ev) => {
      const b = (ev.target as Element).closest('button[data-lbl]') as HTMLElement | null;
      if (!b) return;
      if (b.dataset.lbl === 'ok') ok();
      else this.closeUnitVisualsDialog();
    });
    input.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter') ok();
      else if (ev.key === 'Escape') this.closeUnitVisualsDialog();
    });
    this.#mountUnitVisualsDialog(el, false);
    input.focus();
    input.select();
  }

  closeUnitVisualsDialog(): void {
    if (this.#visEl) this.#visEl.remove();
    this.#visEl = null;
  }

  #mountUnitVisualsDialog(el: HTMLElement, closeOutside: boolean): void {
    const doc = this.opts.board.ownerDocument;
    doc.body.appendChild(el);
    this.#visEl = el;
    // kept on screen (web: opened from a phone's bottom sheet, the point can sit near the bottom / right edge)
    const win = doc.defaultView;
    const r = el.getBoundingClientRect();
    if (win && r.width > 0) {
      const left = Math.max(4, Math.min(r.left, win.innerWidth - r.width - 4));
      const top = Math.max(4, Math.min(r.top, win.innerHeight - r.height - 4));
      if (left !== r.left || top !== r.top) {
        el.style.left = `${Math.round(left)}px`;
        el.style.top = `${Math.round(top)}px`;
        console.info(`[board] unit visuals dialog kept on screen: (${Math.round(r.left)}, ${Math.round(r.top)}) -> (${Math.round(left)}, ${Math.round(top)})`);
      }
    }
    // UnitColorPickerPopup._input: Esc or a press outside closes it (the label dialog closes with its buttons / Esc)
    const off = (ev: Event): void => {
      if (this.#visEl !== el) {
        doc.removeEventListener('pointerdown', off, true);
        doc.removeEventListener('keydown', off, true);
        return;
      }
      if (ev instanceof KeyboardEvent && ev.key !== 'Escape') return;
      if (!(ev instanceof KeyboardEvent) && (!closeOutside || el.contains(ev.target as Node))) return;
      doc.removeEventListener('pointerdown', off, true);
      doc.removeEventListener('keydown', off, true);
      this.closeUnitVisualsDialog();
    };
    doc.addEventListener('pointerdown', off, true);
    doc.addEventListener('keydown', off, true);
  }

  /** Arm the board for a mission prompt's pick (CommandController._begin_board_pick). */
  beginBoardPick(spec: BoardPickSpec): void {
    this.endBoardPick(false);
    this.boardPick = spec;
    this.#boardPickBanner(spec.prompt);
    console.info(`[board] board-pick armed (kind=${spec.kind}, multi=${!!spec.multi})`);
  }

  /** CommandController._end_board_pick: disarm, drop the banner, tell the host (cancelled: Cancel / Esc). */
  endBoardPick(cancelled = true): void {
    const spec = this.boardPick;
    this.boardPick = null;
    this.#bpEl?.remove();
    this.#bpEl = null;
    if (spec) spec.onEnd?.(cancelled);
  }

  #boardPickBanner(text: string): void {
    const doc = this.opts.board.ownerDocument;
    const spec = this.boardPick;
    if (!spec) return;
    if (!this.#bpEl || !this.#bpEl.isConnected) {
      const el = doc.createElement('div');
      el.id = 'board-pick-banner';
      el.setAttribute('role', 'status');
      el.setAttribute('style', 'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:61;display:flex;gap:12px;align-items:center;padding:8px 14px;background:rgba(20,18,14,0.95);border:1px solid #d4a64a;border-radius:6px;font:600 14px sans-serif');
      el.addEventListener('click', (e) => {
        const b = (e.target as Element).closest('button[data-bp]') as HTMLElement | null;
        if (b) this.endBoardPick(b.dataset.bp === 'cancel');
      });
      doc.body.appendChild(el);
      this.#bpEl = el;
    }
    this.#bpEl.innerHTML = `<span id="board-pick-text" style="color:#d4a64a">${esc(text)}</span>${spec.multi ? '<button data-bp="done">Done</button>' : ''}<button data-bp="cancel">Cancel</button>`;
  }

  /** The armed pick's click (CommandController._unhandled_input): a unit or objective id ('' = empty board). */
  #boardPickClick(unitId: string, objectiveId: string): void {
    const spec = this.boardPick;
    if (!spec) return;
    const hit = spec.kind === 'objective' ? objectiveId : unitId;
    const ok = hit !== '' && (!spec.eligible || spec.eligible.length === 0 || spec.eligible.includes(hit));
    if (!ok) {
      this.#boardPickBanner(spec.wrongMsg ?? "That isn't a valid target — click again, or Cancel.");
      return;
    }
    const status = spec.onPick(hit);
    console.info(`[board] board-pick: ${hit}`);
    if (spec.multi) this.#boardPickBanner(spec.prompt + (status ? `  —  ${status}` : ''));
    else this.endBoardPick(false);
  }

  /** LeftRosterStrip.toggle_visible (B, KeybindingManager toggle_roster_strip). */
  toggleRosterStrip(on = !this.rosterStripOn): void {
    this.rosterStripOn = on;
    console.info(`[board] roster strip ${on ? 'shown' : 'hidden'} (B)`);
    this.#rosterStrip();
  }

  /**
   * T09 _t09_unit_has_acted = the phase's has_unit_acted_this_phase: Movement / Shooting the active player's unit with
   * flags.moved / has_shot; Charge units_that_charged / completed_charges or charged_this_turn; Fight units_that_fought
   * or has_fought; other phases never.
   */
  #actedThisPhase(id: string, u: Dict): boolean {
    const f = (u.flags ?? {}) as Dict;
    const ps = (this.state.phase_state ?? {}) as Dict;
    const mine = Number(u.owner) === Number(this.state.meta?.active_player);
    const has = (list: unknown): boolean => Array.isArray(list) && list.map(String).includes(id);
    switch (this.session.phase) {
      case F.Phase.MOVEMENT:
        return mine && !!f.moved;
      case F.Phase.SHOOTING:
        return mine && !!f.has_shot;
      case F.Phase.CHARGE:
        return has(ps.charge?.units_that_charged) || has(ps.charge?.completed_charges) || !!f.charged_this_turn;
      case F.Phase.FIGHT:
        return has(ps.fight?.units_that_fought) || !!f.has_fought;
      default:
        return false;
    }
  }

  /**
   * LeftRosterStrip (Main.gd:17793): a strip down the left edge (80 px from the top, 200 px short of the bottom) with a
   * card per unit, "Name (models)", dimmed once the unit has acted this phase (T09); a click frames the unit
   * (fit_view_to_selection), a double-click opens its datasheet (DatasheetModal.open_for). Godot's T38 filters
   * (all / can act / engaged / below half) have no on-screen control, so none here either.
   */
  #rosterStrip(): void {
    const doc = this.opts.board.ownerDocument;
    if (!this.rosterStripOn) {
      this.#rsEl?.remove();
      this.#rsEl = null;
      return;
    }
    if (!this.#rsEl || !this.#rsEl.isConnected) {
      const el = doc.createElement('div');
      el.id = 'roster-strip';
      el.setAttribute('style', 'position:fixed;left:0;top:80px;bottom:120px;width:240px;overflow-y:auto;z-index:45;display:flex;flex-direction:column;gap:4px;padding:4px;background:rgba(15,14,18,0.7)');
      el.addEventListener('click', (e) => {
        const b = (e.target as Element).closest('[data-unit]') as HTMLElement | null;
        if (b) this.fitSelection(String(b.dataset.unit));
      });
      el.addEventListener('dblclick', (e) => {
        const b = (e.target as Element).closest('[data-unit]') as HTMLElement | null;
        if (!b) return;
        this.datasheetUnit = String(b.dataset.unit);
        this.render();
      });
      doc.body.appendChild(el);
      this.#rsEl = el;
    }
    const units = Object.entries((this.state.units ?? {}) as Dict);
    this.#rsEl.innerHTML = units
      .map(([id, u]) => {
        const acted = this.#actedThisPhase(id, u as Dict);
        return `<button class="rs-card" data-unit="${esc(id)}" data-exhausted="${acted}" style="all:unset;cursor:pointer;padding:3px 6px;font:16px sans-serif;color:#eee;${acted ? 'opacity:0.45;background:rgba(40,40,40,0.6)' : ''}">${esc(String((u as Dict).meta?.name ?? id))} (${((u as Dict).models ?? []).length})</button>`;
      })
      .join('');
  }

  /** HoverForecast.hide_forecast (ShootingController._clear_hover_forecast). */
  #hideForecast(): void {
    if (this.#hfEl) this.#hfEl.remove();
    this.#hfEl = null;
    if (this.hoverForecastShown) console.info('[board] T05 hover forecast cleared');
    this.hoverForecastShown = null;
  }

  #pointerMove(e: PointerEvent): void {
    if (this.#plannerPointer('move', e)) return;
    // RulerTool.update_drag: the line follows the pointer, its length live
    if (this.ruler.dragging) {
      const p = this.#point(e);
      if (p) {
        this.ruler.to = p;
        this.#drawRuler();
      }
      return;
    }
    this.#tokenHoverMove(e);
    const hover = ((e.target as Element).closest?.('g.unit') as SVGGElement | null)?.getAttribute('data-unit') ?? '';
    const hoverChanged = hover !== this.#hoverUnit;
    this.#hoverUnit = hover;
    // ShootingController._set_hover_target: the forecast card follows a mouse resting on an eligible enemy unit
    if (e.pointerType === 'mouse' || e.pointerType === '') {
      this.#hfAnchor = { x: e.clientX, y: e.clientY };
      this.#showForecast();
    }
    const lp = this.#point(e);
    if (lp) this.#lastPointer = { cx: e.clientX, cy: e.clientY, x: lp.x, y: lp.y };
    // LineOfSightManager._process: the held probe follows the cursor once it moved 10 screen px
    if (this.probeHeld && lp && (!this.#probeScreen || Math.hypot(e.clientX - this.#probeScreen.x, e.clientY - this.#probeScreen.y) > 10)) {
      this.#probeScreen = { x: e.clientX, y: e.clientY };
      this.#probeAt(lp);
    }
    // ShootingController._handle_board_hover: the LoS line follows the cursor over the enemy units (parity #5)
    if (hoverChanged && this.session.phase === F.Phase.SHOOTING && F.activeShooter(this.state)) this.#toolOverlays();
    const pd = this.#panDrag;
    if (pd) {
      if (!pd.moved && Math.hypot(e.clientX - pd.x0, e.clientY - pd.y0) < 6) return;
      pd.moved = true;
      this.panBy(this.#zoom !== 1 ? e.clientX - pd.lx : 0, e.clientY - pd.ly);
      pd.lx = e.clientX;
      pd.ly = e.clientY;
      return;
    }
    if (this.tape.isMeasuring) {
      const p = this.#point(e);
      if (p && this.tape.move(p)) this.#toolOverlays();
      return;
    }
    // a chorded right press / release during a MOVEMENT drag (pointer events report it as a move with `buttons` changed)
    if (!this.#rrot && lp && (e.buttons & 2) && (e.buttons & 1) && this.#drag?.kind === 'move') this.#rrotStart(lp);
    if (this.#rrot) {
      if (!(e.buttons & 2)) this.#rrotEnd(lp);
      else {
        if (lp) this.#rrotMove(lp);
        return;
      }
    }
    if (this.#frot) {
      if (lp) this.#frotMove(lp);
      return;
    }
    const rd = this.#rdrag;
    if (rd) {
      const p = this.#point(e);
      if (!p) return;
      rd.dx = p.x - rd.x0;
      rd.dy = p.y - rd.y0;
      if (!rd.moved && Math.hypot(rd.dx, rd.dy) < 4) return;
      rd.moved = true;
      if (!rd.onUnit) return;
      this.#reactiveOverlay();
      if (!this.#raf) {
        this.#raf = requestAnimationFrame(() => {
          this.#raf = 0;
          const cur = this.#rdrag;
          const rm = F.reactiveMove(this.state);
          if (!cur || !rm) return;
          cur.info = this.reactiveInfo({ x: rm.translation.x + cur.dx, y: rm.translation.y + cur.dy });
          this.#reactiveOverlay();
        });
      }
      return;
    }
    if (this.#box) {
      const p = this.#point(e);
      if (!p) return;
      this.#box.x1 = p.x;
      this.#box.y1 = p.y;
      this.#boxOverlay();
      return;
    }
    const d = this.#drag;
    if (!d && this.#move && placedKind(this.#move.spec.kind) && !this.#hostArrival()) {
      const p = this.#point(e);
      if (!p) return;
      const gg = this.#ghostGrab;
      if (gg) {
        this.#move.live = { ...this.#move.draft, [gg.key]: { x: p.x - gg.ox, y: p.y - gg.oy } };
        this.#draftGhost();
        return;
      }
      // over a placed ghost model: show the placement (it can be picked up), not a new formation
      if (this.#placedDraftKeyAt(p) !== '') {
        if (this.#move.live) {
          this.#move.live = null;
          this.#draftGhost();
        }
        return;
      }
      this.#move.live = this.#placeDraft(p.x, p.y);
      this.#draftGhost();
      return;
    }
    if (d?.kind === 'draft') {
      const p = this.#point(e);
      if (!p || !this.#move) return;
      d.dx = p.x - d.x0;
      d.dy = p.y - d.y0;
      if (!d.moved && Math.hypot(d.dx, d.dy) < 4) return;
      this.#endHold();
      d.moved = true;
      this.#move.live = this.#draftWith(d.dx, d.dy, d.only);
      this.#draftGhost();
      this.#fightMoveLayer();
      return;
    }
    if (!d && this.placing && this.deployDraft) {
      const p = this.#point(e);
      if (!p) return;
      this.#placeAt = { x: p.x, y: p.y, verdict: null };
      if (!this.#raf) {
        this.#raf = requestAnimationFrame(() => {
          this.#raf = 0;
          const at = this.#placeAt;
          if (at && this.deployDraft) this.#draftHover(at.x, at.y);
        });
      }
      return;
    }
    if (!d && this.placing) {
      const p = this.#point(e);
      if (!p) return;
      this.#placeAt = { x: p.x, y: p.y, verdict: this.#placeAt?.verdict ?? null };
      this.#placementGhost();
      if (!this.#raf) {
        this.#raf = requestAnimationFrame(() => {
          this.#raf = 0;
          const at = this.#placeAt;
          if (!at || !this.placing) return;
          at.verdict = this.placementVerdict(at.x, at.y);
          this.#placementGhost();
        });
      }
      return;
    }
    if (!d) return;
    const p = this.#point(e);
    if (!p) return;
    d.dx = p.x - d.x0;
    d.dy = p.y - d.y0;
    if (!d.moved && Math.hypot(d.dx, d.dy) < 4) return;
    this.#endHold();
    d.moved = true;
    this.#snapDrag(d, e.ctrlKey);
    this.#measure(d);
    if (d.kind === 'charge' || d.kind === 'hi') this.#chargeReadout(d);
    if ((d.kind === 'charge' || d.kind === 'hi') && this.#chargeStage?.unitId === d.unitId) {
      // the drop verdict is the next frame's (for these ends): until then the ghost carries none, not the last spot's
      this.#chargeStageGhost(this.#stageEnds(d.unitId, d.dx, d.dy, d.only));
      if (!this.#raf) {
        this.#raf = requestAnimationFrame(() => {
          this.#raf = 0;
          const cur = this.#drag;
          if (!cur || this.#chargeStage?.unitId !== cur.unitId) return;
          cur.verdict = this.#stageDropVerdict(cur.unitId, cur.dx, cur.dy, cur.only);
          this.#chargeStageGhost(this.#stageEnds(cur.unitId, cur.dx, cur.dy, cur.only), cur.verdict);
        });
      }
      return;
    }
    this.#ghost(d.unitId, d.dx, d.dy, d.verdict, d.only, d.placeable ?? null);
    this.#overlay(d.preview ?? null, d);
    this.#plannerDragAt(d.unitId, d.dx, d.dy, d.only);
    if (!this.#raf) {
      this.#raf = requestAnimationFrame(() => {
        this.#raf = 0;
        const cur = this.#drag;
        if (!cur) return;
        // a charge / Heroic Intervention drop is judged model by model (#stageChargeDrag): the ghost says what the drop will do
        cur.verdict = cur.kind === 'charge' || cur.kind === 'hi' ? this.#stageDropVerdict(cur.unitId, cur.dx, cur.dy, cur.only) : this.#trial(cur.kind, cur.unitId, cur.dx, cur.dy, cur.only);
        // group: per-model fate (MovementController._update_group_drag colours each ghost)
        cur.placeable = cur.group && !cur.verdict.valid && cur.only ? this.#placeable(cur.unitId, cur.dx, cur.dy, [...cur.only]) : null;
        this.#ghost(cur.unitId, cur.dx, cur.dy, cur.verdict, cur.only, cur.placeable);
        this.#overlay(cur.preview ?? null, cur);
        if (cur.kind === 'PILE_IN' || cur.kind === 'CONSOLIDATE') this.#fightMoveLayer();
        if (cur.kind === 'charge') this.#chargeDirectionLayer(cur);
      });
    }
  }

  #pointerUp(e: PointerEvent): void {
    if (this.#plannerPointer('up', e)) return;
    // RulerTool.end_drag: the line stays until the next drag or the ruler is put away
    if (this.ruler.dragging) {
      this.ruler.dragging = false;
      console.info(`[board] RulerTool: ${this.rulerInches().toFixed(1)}" (${this.ruler.private ? 'private' : 'public'})`);
      return;
    }
    this.#endHold();
    delete this.opts.board.dataset.held;
    if (this.#rrot) {
      const p = this.#point(e);
      if (p && e.button === 2) this.#rrotMove(p);
      this.#rrotEnd(p);
      // the right button let go with the left still held: the drag goes on. A pointerup only comes with the LAST button
      // up, so a right release here after the left one (left let go mid-turn, seen as a pointermove) ends the drag too:
      // fall through to the drop (Godot: the left release ends the drag whatever the right button does)
      if (e.button === 2 && e.buttons & 1) return;
    }
    if (this.#frot) {
      const p = this.#point(e);
      if (p) this.#frotMove(p);
      this.#frotEnd();
      return;
    }
    const gg = this.#ghostGrab;
    if (gg) {
      this.#ghostGrab = null;
      const p = this.#point(e);
      if (p && this.#move) this.draftModel(gg.key, p.x - gg.ox, p.y - gg.oy);
      return;
    }
    const pd = this.#panDrag;
    this.#panDrag = null;
    if (pd?.moved) {
      this.#down = null;
      return;
    }
    const d = this.#drag;
    const down = this.#down;
    this.#drag = null;
    this.#down = null;
    if (this.#raf) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
    this.opts.board.releasePointerCapture?.(e.pointerId);
    const p = this.#point(e);
    const rd = this.#rdrag;
    if (rd) {
      this.#rdrag = null;
      const rm = this.reactiveMove();
      if (rm && p) {
        if (rd.onUnit && rd.moved) this.reactiveStage({ x: rm.translation.x + (p.x - rd.x0), y: rm.translation.y + (p.y - rd.y0) });
        else if (!rd.onUnit && !rd.moved) {
          const c = F.reactiveOriginCentre(rm);
          this.reactiveStage({ x: p.x - c.x, y: p.y - c.y });
        } else this.render();
      } else this.render();
      return;
    }
    if (this.#box) {
      const b = this.#box;
      if (p) {
        b.x1 = p.x;
        b.y1 = p.y;
      }
      this.#box = null;
      this.boxArmed = false;
      if (Math.hypot(b.x1 - b.x0, b.y1 - b.y0) < 4) this.clearGroup();
      else this.selectBox({ x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 });
      return;
    }
    if (down?.toggle) {
      this.toggleGroupModel(down.toggle.unit, down.toggle.key);
      return;
    }
    if (d?.kind === 'draft') {
      if (d.moved && p) this.draftMove(Math.round((p.x - d.x0) * 100) / 100, Math.round((p.y - d.y0) * 100) / 100, d.only);
      return;
    }
    if (placedKind(this.#move?.spec.kind) && p && !d && !this.#hostArrival()) {
      this.draftPlace(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100);
      return;
    }
    // a press turned with Q/E but not moved still drops (MovementController: the turn is staged where the model stands)
    if (d && (d.moved || (d.kind === 'move' && this.#dragTurn.size > 0))) {
      if (p && d.moved) {
        d.dx = p.x - d.x0;
        d.dy = p.y - d.y0;
        d.pointerLen = Math.hypot(d.dx, d.dy);
        this.#snapDrag(d, e.ctrlKey);
        this.#measure(d);
      }
      this.#dropDrag(d);
      this.#dragTurn.clear();
      this.#dragLegs = [];
      this.#dragLegState = null;
      if (this.last && !this.last.dispatched && d.preview) {
        this.last.preview = d.preview;
        this.#overlay(d.preview);
      }
      return;
    }
    if (!down) return;
    if (this.boardPick) {
      this.#boardPickClick(down.unitId, down.objective ?? '');
      return;
    }
    if (this.placing && p && this.deployDraft) {
      const x = Math.round(p.x * 100) / 100;
      const y = Math.round(p.y * 100) / 100;
      if (this.#lift) this.dropDeployModel(x, y);
      else this.placeModelAt(x, y);
      return;
    }
    if (this.placing && p) {
      this.placeAt(Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100);
      return;
    }
    // a card whose secondary is an objective (TELEPORT HOMER, SEEKER OF THE UNFOUND, IMPENETRABLE BASTION, …): tap the marker
    if (down.unitId === '' && down.objective && this.windowTapObjective(down.objective)) return;
    if (down.unitId === '') {
      this.selected = '';
      this.last = null;
      this.chosen.clear();
      this.render();
      return;
    }
    // the calc planner: a tap goes to the host (PlannerHooks.tapUnit; both taps of a double-tap), whose selection the board shows
    const pl = this.#planner();
    if (pl?.hooks.tapUnit) {
      pl.hooks.tapUnit(pl.tokenOf(down.unitId));
      pl.refresh();
      this.#syncPlannerSelection();
      this.render();
      return;
    }
    this.clickUnit(down.unitId, down.additive ?? false);
  }

  // ------------------------------------------------------------------ panel

  #panelClick(e: Event): void {
    const t = (e.target as HTMLElement).closest('[data-ui]') as HTMLElement | null;
    if (!t || (t as HTMLButtonElement).disabled) return;
    const ui = t.dataset.ui;
    const st = this.state;
    if (ui === 'undo') this.undo();
    else if (ui === 'board-rotate') this.rotateBoard();
    else if (ui === 'fight-draft') this.startFightDraft(String(t.dataset.unit ?? ''));
    // the step section's unit row (_on_pile_in_step_unit_chosen / _on_consolidation_unit_chosen): the unit is picked as a tap
    // picks it (a Custodes step window first, routeStepUnit); its move is then drafted on the battlefield
    else if (ui === 'fight-step-unit') this.select(String(t.dataset.unit ?? ''));
    else if (ui === 'fight-draft-confirm') this.confirmFightDraft();
    else if (ui === 'fight-draft-cancel') this.cancelFightDraft();
    else if (ui === 'fight-draft-reset' && this.#move) {
      this.#fightRot = {};
      this.#move.draft = {};
      this.#move.live = null;
      this.render();
    } else if (ui === 'datasheet-close') {
      this.datasheetUnit = '';
      this.render();
    } else if (ui === 'vision-unit') this.showVisionFor(String(t.dataset.unit ?? ''));
    else if (ui === 'vision-close') this.toggleVisionPanel(false);
    else if (ui === 'ai-suggest') void this.suggest();
    else if (ui === 'ai-link') this.suggestionLink(String(t.dataset.key ?? ''));
    else if (ui === 'ai-cycle') void this.cycleSuggestion(Number(t.dataset.step ?? 1));
    else if (ui === 'ai-close') this.closeSuggestion();
    else if (ui === 'ai-accept') void this.acceptSuggestion();
    else if (ui === 'ai-case') void this.saveSuggestionCase(t.dataset.verdict === 'good' ? 'good' : 'bad');
    else if (ui === 'ai-case-download') void this.downloadSuggestionCase();
    else if (ui === 'skies') this.setTakeToSkies(String(t.dataset.unit), (t as HTMLInputElement).checked);
    else if (ui === 'mfd-pick') this.markedForDeathPick(String(t.dataset.unit));
    else if (ui === 'mfd-next' && this.#mfd) {
      this.#mfd.step = 'gamma';
      this.render();
    }
    else if (ui === 'mfd-back' && this.#mfd) {
      this.#mfd.step = 'alpha';
      this.render();
    }
    else if (ui === 'split-unit') this.splitUnit(String(t.closest('[data-unit]')?.getAttribute('data-unit') ?? this.selected));
    else if (ui === 'split-decline') this.declineSplit(String(t.closest('[data-unit]')?.getAttribute('data-unit') ?? this.selected));
    else if (ui === 'shw') this.setShwGamble(String(t.dataset.unit), (t as HTMLInputElement).checked);
    else if (ui === 'turbo') this.setTurbo(String(t.dataset.unit), (t as HTMLInputElement).checked);
    else if (ui === 'box-select') this.armBoxSelect();
    else if (ui === 'manual-saves') this.startManualSaves();
    else if (ui === 'save-pick') this.toggleSavePick(Number(t.dataset.vi), Number(t.dataset.batch ?? 0));
    else if (ui === 'escape-confirm') this.confirmEscape();
    else if (ui === 'escape-reset' && this.#move) {
      this.#move.draft = {};
      this.#move.live = null;
      this.render();
    }
    else if (ui === 'escape-decline') {
      const offer = this.#escapeOffer(this.available());
      if (offer) {
        this.#move = null;
        this.run({ type: ESCAPES[String(offer.type)].decline, unit_id: String(offer.unit_id), player: Number(this.state.units?.[String(offer.unit_id)]?.owner ?? 0) });
      }
    }
    else if (ui === 'save-reroll') this.rerollSaveDie(Number(t.dataset.die));
    else if (ui === 'save-keep') this.rerollSaveDie(null);
    else if (ui === 'save-confirm') this.confirmManualSaves(false);
    else if (ui === 'save-auto') this.confirmManualSaves(true);
    else if (ui === 'alloc-up' || ui === 'alloc-down') this.moveAllocGroup(Number(t.dataset.batch ?? 0), Number(t.dataset.index ?? 0), ui === 'alloc-up' ? -1 : 1);
    else if (ui === 'alloc-confirm') this.confirmAllocOrder();
    else if (ui === 'save-cancel') {
      this.#allocOrder = null;
      this.#manualSaves = null;
      this.render();
    }
    else if (ui !== undefined && ui.startsWith('touch-')) this.touchTool(ui.slice(6));
    else if (ui === 'skip-charge') {
      // ChargeController._on_skip_charge_pressed: SKIP_CHARGE for the charging unit (e.g. after a roll no legal move can use)
      const u = String(t.closest('[data-unit]')?.getAttribute('data-unit') ?? this.selected);
      this.chargeNote = '';
      this.#chargeStage = null;
      this.run({ type: 'SKIP_CHARGE', actor_unit_id: u });
    }
    else if (ui === 'charge-confirm') this.confirmChargeStage();
    else if (ui === 'charge-undo-model') this.undoChargeStage();
    else if (ui === 'snap-contact') this.snapToContact(String(t.closest('[data-unit]')?.getAttribute('data-unit') ?? this.selected));
    else if (ui === 'weapon') {
      const w = String(t.dataset.weapon);
      this.selectedWeapon = this.selectedWeapon === w ? '' : w;
      this.shootNote = null;
      this.render();
    } else if (ui === 'clear-weapon') {
      this.shootNote = null;
      this.run({ type: 'CLEAR_ASSIGNMENT', actor_unit_id: F.activeShooter(st), payload: { weapon_id: String(t.dataset.weapon) } });
    } else if (ui === 'clear-assignments') {
      this.shootNote = null;
      // _on_clear_pressed: assignment_history.clear()
      if (this.run({ type: 'CLEAR_ALL_ASSIGNMENTS' })) {
        this.#history().length = 0;
        this.#applyAll = { shooter: F.activeShooter(this.state), target: '', visible: false };
        this.render();
      }
    } else if (ui === 'undo-assignment') this.undoLastAssignment();
    else if (ui === 'apply-all') this.applyToAll();
    else if (ui === 'weapon-order') {
      const wo = F.weaponOrderDialog(st, (id) => this.#name(id), (wid) => wid);
      const b = wo?.buttons[Number(t.dataset.i)];
      if (b) this.run(b.action);
    }
    else if (ui === 'show-all-shooters') {
      this.#showAllShooters = (t as HTMLInputElement).checked === true;
      try {
        if (typeof localStorage !== 'undefined') localStorage.setItem('w40k.shooting_show_all_units', String(this.#showAllShooters));
      } catch {
        /* storage unavailable: the toggle still applies to this page */
      }
      this.render();
    } else if (ui === 'shooter-row') {
      // _on_unit_selected: SELECT_SHOOTER for a unit the phase accepts; a unit that shot is only selected (reference)
      const id = String(t.dataset.unit ?? '');
      const sel = this.#unitActions(id).find((a) => a.type === 'SELECT_SHOOTER');
      this.selected = id;
      this.#noTargetPick = sel ? '' : id;
      if (sel && F.activeShooter(st) !== id) this.run(sel);
      else this.render();
    }
    else if (ui === 'shoot-all') this.shootAllRemaining();
    else if (ui === 'shoot-all-go') this.confirmShootAll();
    else if (ui === 'shoot-all-cancel') {
      this.#shootAllPlan = null;
      this.render();
    }
    else if (ui === 'rm') {
      const rm = this.reactiveMove();
      if (rm) this.run(F.reactiveMoveAction(rm, String(t.dataset.type)));
    }
    else if (ui === 'group-all') this.selectAllModels();
    else if (ui === 'rotate') this.rotate(t.dataset.dir === '-1' ? -1 : 1);
    else if (ui === 'switch-yes' && this.switchAsk?.kind === 'shoot') {
      // ShootingController._on_unit_switch_confirmed: the staged assignments go (CLEAR_ALL_ASSIGNMENTS), then the new shooter
      const to = this.switchAsk.to;
      console.info(`[board] ShootingController: Unit switch confirmed — clearing staged assignments and selecting ${to} as shooter`);
      this.switchAsk = null;
      const sel = this.available().actions.find((a) => a.type === 'SELECT_SHOOTER' && actionUnit(a) === to);
      const acts: Dict[] = [{ type: 'CLEAR_ALL_ASSIGNMENTS' }];
      if (sel) acts.push(F.asDispatchable(sel) ?? sel);
      this.select(to);
      this.runAll(acts);
      this.render();
    } else if (ui === 'switch-yes' && this.switchAsk) {
      const to = this.switchAsk.to;
      console.info(`[board] MovementController: Unit switch confirmed — selecting ${to}`);
      this.switchAsk = null;
      this.select(to);
    } else if (ui === 'switch-no') {
      this.switchAsk = null;
      this.render();
    }
    else if (ui === 'group-clear') this.clearGroup();
    else if (ui === 'select' || ui === 'next-unit') this.select(String(t.dataset.unit));
    else if (ui === 'pick-offenders') this.setGroup(String(t.dataset.unit), this.#offenders(String(t.dataset.unit)));
    else if (ui === 'room-decide') {
      const a = this.#buttons[Number(t.dataset.idx)];
      if (a && this.session.decide) {
        const { description: _d, ...clean } = a;
        this.session.decide(String(t.dataset.decision), clean);
        this.render();
        this.opts.onChange?.();
      }
    }
    else if (ui === 'place') this.startPlacing(String(t.dataset.unit), t.dataset.placement ?? '');
    else if (ui === 'cancel-rapid-ingress') this.cancelRapidIngress();
    else if (ui === 'cancel-place' && this.#hostArrival()) this.cancelMove();
    else if (ui === 'cancel-place') {
      this.placing = '';
      this.#placeAt = null;
      this.#draft = null;
      this.#draftStep = null;
      this.#lift = null;
      this.render();
    }
    else if (ui === 'deploy-mode') this.setDeployMode(String(t.dataset.mode) as DD.DeployMode);
    else if (ui === 'deploy-type') this.pickDeployType(String(t.dataset.type));
    else if (ui === 'deploy-undo') this.undoDeployModel();
    else if (ui === 'deploy-rotate') this.rotateDeployGhost(Number(t.dataset.dir) * DD.ROTATE_STEP);
    else if (ui === 'deploy-reset') this.resetDeploy();
    else if (ui === 'deploy-confirm') this.confirmDeploy();
    else if (ui === 'act') {
      const a = this.#buttons[Number(t.dataset.idx)];
      if (!a) return;
      if (this.opts.beforeRun?.(a)) {
        console.info(`[board] ${String(a.type)} handed to the host (beforeRun)`);
        return;
      }
      // BEGIN_ADVANCE is MovementController's "Confirm Movement Mode" (Advance): the move begins, then its mode is locked
      if (a.type === 'BEGIN_ADVANCE') this.#beginLocked(this.#withSkies(a), 'ADVANCE');
      else this.run(this.#withSkies(a));
    } else if (ui === 'shoot-target') this.clickUnit(String(t.dataset.target));
    else if (ui === 'charge-target') this.clickChargeRow(String(t.dataset.target), this.additivePick(e));
    else if (ui === 'declare-charge') this.run({ type: 'DECLARE_CHARGE', actor_unit_id: this.selected, payload: { target_unit_ids: [...this.chosen] } });
    else if (ui === 'fight-target') this.clickUnit(String(t.dataset.target));
    else if (ui === 'ability-confirm' || ui === 'ability-cancel') {
      // AbilityChoiceDialog: Confirm sends the choices; Cancel (canceled) still assigns, with the engine's defaults
      const c = this.#abilityChoice;
      this.#abilityChoice = null;
      if (!c) return;
      if (this.run(ui === 'ability-confirm' ? F.withAbilityChoices(c.action, c.dw, c.lethal ? c.lh : null) : c.action)) {
        this.#remember(String(c.action.payload?.weapon_id ?? ''), String(c.action.payload?.target_unit_id ?? ''), c.weapon);
        this.#afterSliceCommit(String(c.action.payload?.target_unit_id ?? ''));
        this.render();
      }
    } else if (ui === 'split-ok' || ui === 'split-cancel') {
      // SplitFirePicker: OK / Move commits the closest n (clamped 1..max); Cancel / close sends nothing
      const sp = this.#splitPicker;
      this.#splitPicker = null;
      if (!sp) return;
      if (ui === 'split-cancel') {
        this.render();
        return;
      }
      const acts = F.splitPickerActions(sp.p, this.#splitSpinValue(sp));
      console.log(`[board] SplitFirePicker ${sp.p.kind} confirmed n=${sp.n}: ${acts.map((a) => a.type).join(', ')}`);
      this.#assignWithChoices(acts.slice(0, -1), acts[acts.length - 1], sp.weapon);
    } else if (ui === 'split-step' && this.#splitPicker) {
      // the spin box arrows
      const sp = this.#splitPicker;
      sp.n = Math.max(1, Math.min(sp.p.max, this.#splitSpinValue(sp) + Number(t.dataset.d ?? 0)));
      this.render();
    } else if (ui === 'ability-toggle' && this.#abilityChoice) {
      // the dialog's check boxes: kept in the board (a re-render keeps them)
      const on = (t as HTMLInputElement).checked === true;
      if (t.dataset.k === 'lh') this.#abilityChoice.lh = on;
      else this.#abilityChoice.dw = on;
    } else if (ui === 'grenade-open') {
      this.#grenade = { unit: '' };
      this.render();
    } else if (ui === 'grenade-unit') {
      this.#grenade = { unit: String(t.dataset.unit ?? '') };
      this.render();
    } else if (ui === 'grenade-back') {
      this.#grenade = { unit: '' };
      this.render();
    } else if (ui === 'grenade-cancel') {
      this.#grenade = null;
      this.render();
    } else if (ui === 'grenade-throw') {
      const a = this.#buttons[Number(t.dataset.idx)];
      this.#grenade = null;
      if (a) this.run(a);
    } else if (ui === 'grenade-ok') {
      this.#grenadeAck = this.session.history.length;
      this.render();
    } else if (ui === 'fight-fast') {
      // FightResolutionDock._on_fast_pressed: this and every later staged pause of the activation auto-continue
      const p = F.fightStagePause(this.session.ctx, this.state);
      if (!p || !p.primary) return;
      this.#fightFast = p.fighterId;
      this.run(p.primary.action);
    } else if (ui === 'fight-done') {
      // the `complete` pause's Done ✔: the activation already ended engine-side, Done dismisses the summary
      this.#fightDone = null;
      this.render();
    }
    else if (ui !== undefined && ui.startsWith('aad-') && this.#aad) {
      if (ui === 'aad-breakdown') {
        this.#aad.breakdown = !this.#aad.breakdown;
        this.render();
        return;
      }
      const r = attackDialogClick(this.#aad.model, ui, t as never, this.#aad.player);
      if (r) this.run(r.action);
      else this.render();
    }
    else if (ui === 'attack' && this.activeFight()) this.run({ type: 'ASSIGN_ATTACKS', unit_id: this.activeFight()!.fighter, target_id: this.activeFight()!.target, weapon_id: String(t.dataset.weapon) });
    else if (ui === 'use-window' || ui === 'decline-window') {
      const w = F.pendingWindow(st);
      if (!w) return;
      if (ui === 'use-window' && t.dataset.idx !== undefined) this.run(this.#buttons[Number(t.dataset.idx)]);
      else this.run(ui === 'decline-window' ? F.declineWindowAction(w) : F.useWindowAction(w, String(t.dataset.stratagem), String(t.dataset.target), t.dataset.secondary));
    } else if (ui === 'window-all') {
      this.windowPick = '';
      this.render();
    }
  }

  // ------------------------------------------------------------------ drawing

  /** Replace the host overlay layers and redraw (a layer kept in the options would vanish on the next render otherwise). */
  setLayers(layers: readonly BoardLayer[]): void {
    this.#layers = layers;
    this.render();
  }

  /** Redraw board + panel from the session state. */
  render(): void {
    const { board } = this.opts;
    this.#forecastWeapon = null;
    this.#syncPlannerSelection();
    this.#endStalePlacement();
    this.#dropConfirmedGroup();
    this.#syncHostArrival();
    // _hover_forecast_still_valid: a new state (a shot assigned, the saves, the next shooter) re-checks the card
    if (this.#hfEl) this.#showForecast();
    // an action landed since the card was drawn: Main._on_action_for_ai_suggestion_card re-asks once the board settles
    if (this.suggestion && this.#suggestionHash !== this.#boardStamp()) this.#refreshSuggestionAfterAction();
    // deferred: a host may call render() while it is still delivering a result (an in-process room broadcasting to
    // its other seats); sending COMPLETE_UNIT_CHARGE from inside that call reorders the room's messages (Z3's online e2e)
    if (this.#pendingComplete !== '' && !this.#completeQueued) {
      this.#completeQueued = true;
      queueMicrotask(() => {
        this.#completeQueued = false;
        this.#completeChargeIfReady();
      });
    }
    this.#runAutoActions();
    this.#pumpShootAll();
    this.#pumpFightFast();
    this.#av = null;
    // a fight draft ends with its step (the phase moved on, or the unit's move is no longer offered: undo / another seat)
    if (this.#fightDraft && (this.session.phase !== F.Phase.FIGHT || !this.#unitActions(this.#move?.spec.unitId ?? '').some((a) => a.type === 'PILE_IN' || a.type === 'CONSOLIDATE'))) this.cancelFightDraft(false);
    const specialKey = `${this.session.hash}/${this.session.history.length}`;
    if (specialKey !== this.#specialKey) {
      this.#specialKey = specialKey;
      this.#special = specialWeaponModels(this.state, (this.session.ctx?.data as Dict | undefined)?.loadout);
    }
    this.#turnBorder();
    if (this.rosterStripOn) this.#rosterStrip();
    // row 68: every squad gets its token colour on first draw and keeps it in the state (Main.gd:9788, saved with it)
    ensureUnitColors(this.state);
    const plr = this.#planner();
    board.innerHTML = rotateBoardMarkup(this.#withSvgAttrs(renderBoardSvg(this.state, { unitVisuals: true, unitAttrs: plr?.hooks.unitAttrs ? (id: string) => plr.hooks.unitAttrs!(plr.tokenOf(id)) : undefined, modelAttrs: plr?.hooks.modelAttrs ? (id: string, i: number) => plr.hooks.modelAttrs!(plr.tokenOf(id), i) : undefined, caption: this.opts.caption?.(), layers: this.#layers, specialWeaponModels: this.#special, surface: this.opts.surface ?? 'grass', scatter: this.opts.scatter ?? true, unitStyle: this.opts.unitStyle, unitColorMode: this.opts.unitColorMode, colorblind: this.opts.colorblind, theme: this.opts.theme, labels: this.unitLabelsOn, objectiveLabels: true, zoneLook: this.opts.zonesAlways ? undefined : this.zoneLook(), mapOpacity: this.opts.mapOpacity?.() })), this.#rot);
    // the caption (<text class="hud">) is drawn over the battlefield's top-left corner: it must not take the press on a
    // model under it (g27 human-game seq 76: an Inceptor 0.9" from the top edge could not be grabbed — "no ghost")
    board.querySelector('svg text.hud')?.setAttribute('pointer-events', 'none');
    const vb0 = board.querySelector('svg')?.getAttribute('viewBox')?.split(/\s+/).map(Number);
    if (vb0 && vb0.length === 4) {
      this.#boardW = vb0[2];
      this.#boardH = vb0[3];
    }
    this.#objectiveFlashes();
    this.#aiTurn();
    this.#deployCamera();
    this.#applyPan();
    this.#queueFit();
    board.dataset.hash = String(this.session.hash);
    board.dataset.phase = String(this.session.phase);
    board.dataset.history = String(this.session.history.length);
    board.dataset.pending = String(this.session.pending === true);
    const targets = this.#targets();
    board.dataset.targets = targets.join(',');
    this.#mark(targets);
    this.#erOverlay();
    this.#trails();
    if (this.groupUnit && !groupKind(this.session.phase, this.#dragKind(this.groupUnit)) && !(this.#fightDraft && this.#move?.spec.unitId === this.groupUnit)) this.clearGroup(false);
    if (this.group.size) {
      const alive = new Set(F.allGroupKeys(this.state, this.groupUnit));
      for (const k of [...this.group]) if (!alive.has(k)) this.group.delete(k);
    }
    this.#groupRings();
    this.#reactiveOverlay();
    this.#bannerRings();
    this.#savePickRings();
    this.#toolOverlays(true);
    this.#drawRuler(); // RulerTool sits over the board (z 60): redrawn on top after a render
    if (this.deployDraft) this.#draftOverlay();
    else if (this.placing && this.#placeAt) this.#placementGhost();
    if (this.#move && !this.#hostArrival()) this.#draftGhost();
    // a staged charge whose unit can no longer make its charge move (made, skipped, phase over) is dropped
    if (this.#chargeStage && !this.#unitActions(this.#chargeStage.unitId).some((a) => a.type === 'APPLY_CHARGE_MOVE') && !this.#hiFor(this.#chargeStage.unitId)) this.#chargeStage = null;
    this.#chargeStageGhost();
    board.dataset.move = this.#move ? this.#move.spec.kind : '';
    board.dataset.placing = this.placing;
    if (this.last && !this.last.dispatched) {
      this.#ghost(this.last.unitId, this.last.dx, this.last.dy, this.last.verdict, this.last.only ?? null);
      this.#overlay(this.last.preview ?? null);
    }
    this.#panel(targets);
  }

  /**
   * Godot's board tool keys (KeybindingManager defaults; plain key, no modifier): T measuring tape,
   * Y clear measurements, ESC cancels / exits an armed tape (before the other ESC uses), L held =
   * sight-line overview. Keys typed into a form field are not ours. True when the key was consumed.
   */
  #toolKeyDown(e: KeyboardEvent): boolean {
    // the card's NoteEdit swallows every key but Escape (AISuggestionBreakdownPanel._unhandled_key_input)
    if (e.key === 'Escape' && this.suggestion && e.target instanceof HTMLElement && e.target.id === 'ai-note') {
      this.closeSuggestion();
      return true;
    }
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return false;
    // Main T31: the ruler_tool key (Shift ignored: Shift = private) arms the ruler; the shared ESC dismisses it first
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && this.#keys.is(e, 'ruler_tool')) {
      this.setRuler(true, e.shiftKey);
      e.preventDefault();
      return true;
    }
    if (e.key === 'Escape' && this.ruler.active) {
      this.setRuler(false);
      e.preventDefault();
      return true;
    }
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey;
    // KeybindingManager camera_pan_* (W/A/S/D + arrows, Main._process: held, 800 px/s / zoom). Not consumed: in Godot A also
    // toggles the aura rings and S / D keep their other uses, so the key goes on to them as there.
    const pan = !e.ctrlKey && !e.metaKey && !e.altKey ? this.#keys.pan(e) : undefined;
    if (pan) {
      this.#panKeys.add(pan);
      this.#panLoop();
      if (e.key.startsWith('Arrow')) e.preventDefault();
    }
    // Main fit_view_board (F) / fit_view_selection (Shift+F)
    if (!e.repeat && this.#keys.is(e, 'fit_view_selection')) {
      if (this.fitSelection()) return true;
    } else if (!e.repeat && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && this.#keys.is(e, 'fit_view_board')) {
      this.fitBoard();
      this.#cameraEvent('fit');
      return true;
    }
    // Main rotate_board (V): the view +90°. (Godot also binds V to toggle_vp_timeline, which Main._input checks first,
    // so in Godot the key opens the VP timeline; the web has no VP-timeline key, so V turns the board as its binding says)
    if (!e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey && this.#keys.is(e, 'rotate_board')) {
      this.rotateBoard();
      this.#cameraEvent('rotate');
      return true;
    }
    if (this.#toggleKeyDown(e, plain)) return true;
    // KeybindingManager zoom_in '=' / zoom_out '-' (ui-kit hotkeys.ts; Godot's cursor_focused_zoom): zoom about the
    // pointer when it rests on the board, else the frame's centre (Shift+= is '+' on most layouts)
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (this.#keys.is(e, 'zoom_in') || this.#keys.is(e, 'zoom_out'))) {
      const f = this.#frame();
      const lp = this.#lastPointer;
      const on = f && lp && lp.cx >= f.r.left && lp.cx <= f.r.right && lp.cy >= f.r.top && lp.cy <= f.r.bottom;
      this.zoomAt(this.#keys.is(e, 'zoom_out') ? 1 / 1.25 : 1.25, on ? lp.cx : undefined, on ? lp.cy : undefined);
      e.preventDefault();
      return true;
    }
    // Main T39: I opens the datasheet of the selected (else hovered) unit, again closes it; ESC closes it
    if (plain && !e.repeat && this.#keys.is(e, 'datasheet_modal')) {
      if (this.datasheetUnit !== '') this.datasheetUnit = '';
      else this.datasheetUnit = (this.selected && this.state.units?.[this.selected] ? this.selected : '') || this.#hoverUnit;
      this.render();
      return true;
    }
    if (e.key === 'Escape' && this.datasheetUnit !== '' && !this.tape.measureModeActive) {
      this.datasheetUnit = '';
      this.render();
      return true;
    }
    if (e.key === 'Escape' && this.tape.measureModeActive) {
      this.tape.cancelOrExit();
      this.render();
      return true;
    }
    // Main: los_vision_map (Shift+L) toggles the vision map panel; closing it drops the shading
    if (this.#keys.is(e, 'los_vision_map')) {
      if (!e.repeat) this.toggleVisionPanel();
      return true;
    }
    if (e.key === 'Escape' && this.suggestion) {
      this.closeSuggestion();
      return true;
    }
    if (plain && !e.repeat && this.#keys.is(e, 'ai_suggestion') && this.opts.aiData) {
      void this.suggest();
      return true;
    }
    if (!plain || e.repeat) return plain && (this.#keys.is(e, 'los_debug') || this.#keys.is(e, 'measuring_tape'));
    if (this.#keys.is(e, 'measuring_tape')) {
      this.tape.toggleMeasureMode();
      this.render();
      return true;
    }
    if (this.#keys.is(e, 'clear_measurements')) {
      this.tape.clearAll();
      this.render();
      return true;
    }
    if (this.#keys.is(e, 'los_debug')) {
      this.setLosOverview(true);
      return true;
    }
    return false;
  }

  /**
   * ShootingController._handle_shooting_keyboard_shortcut (T5-UX12, KeybindingManager shoot_* defaults), on the
   * buttons the panel shows (so a seat, a pause or a window that hides a button also stands the key down):
   * Space / Enter = the resolution's Continue while it is paused (B2), else Confirm Targets; N = skip the active
   * shooter (SKIP_UNIT); E = End Shooting Phase; Tab / Shift+Tab = the next / previous unit that can still shoot
   * (_keyboard_cycle_units over _pad_cycle_ring), selected and made the shooter (SELECT_SHOOTER). Keys typed into a form field, a
   * Space / Enter on a focused button (the browser presses it) and the datasheet card (Godot stands down) are not ours.
   */
  #shootKeyDown(e: KeyboardEvent): boolean {
    if (this.session.phase !== F.Phase.SHOOTING || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return false;
    const t = e.target instanceof HTMLElement ? e.target.tagName : '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t) || this.datasheetUnit !== '' || this.tape.measureModeActive || this.#drag) return false;
    const press = (sel: string): boolean => {
      const b = this.opts.panel.querySelector<HTMLButtonElement>(sel);
      if (!b || b.disabled) return false;
      b.click();
      return true;
    };
    if (this.#keys.is(e, 'shoot_confirm_targets') && !e.shiftKey) {
      if (t === 'BUTTON') return false;
      if (press('#shoot-stage-continue') || press('button[data-action-type="CONFIRM_TARGETS"]')) {
        e.preventDefault();
        return true;
      }
      return false;
    }
    if (this.#keys.is(e, 'shoot_cancel_target') && !e.shiftKey && this.#shootCancel()) {
      e.preventDefault();
      return true;
    }
    if (this.#keys.is(e, 'shoot_skip_unit') && !e.shiftKey) {
      const shooter = F.activeShooter(this.state);
      return shooter !== '' && press(`button[data-action-type="SKIP_UNIT"][data-unit="${CSS.escape(shooter)}"]`);
    }
    if (this.#keys.is(e, 'shoot_end_phase') && !e.shiftKey) return press('button[data-action-type="END_SHOOTING"]');
    if (this.#keys.is(e, 'shoot_cycle_eligible_unit')) {
      // (a plain Tab is a tap-or-hold, #toggleKeyDown; Shift+Tab cycles back at once)
      if (!this.#cycleShooter(e.shiftKey)) return false;
      e.preventDefault();
      return true;
    }
    return false;
  }

  /**
   * ShootingController shoot_cancel_target (Esc, row 31): the Split Fire picker open -> closed (its Cancel); the weapon order
   * asked -> back to the targets (cancel_weapon_order: CANCEL_WEAPON_ORDER); the dice rolling (the resolution dock up) ->
   * nothing, never a deselect mid-activation; else the shooter is deselected (_keyboard_deselect_shooter): its
   * assignments cleared (_on_clear_pressed: CLEAR_ALL_ASSIGNMENTS), the weapon pick, Undo history and "Apply to All"
   * dropped, the panel's selection cleared. false = not ours (the key goes on).
   */
  #shootCancel(): boolean {
    if (this.session.phase !== F.Phase.SHOOTING) return false;
    if (this.#splitPicker) {
      this.#splitPicker = null;
      this.render();
      return true;
    }
    const st = this.state;
    const L = (st.phase_state?.shooting ?? {}) as Dict;
    const rs = (L.resolution_state ?? {}) as Dict;
    const shooter = F.activeShooter(st);
    if (String(rs.phase ?? '') === 'awaiting_weapon_order') {
      const cancel: Dict = { type: 'CANCEL_WEAPON_ORDER', actor_unit_id: shooter };
      console.log('[board] T06: Keyboard shortcut — Esc on the weapon-order step (CANCEL_WEAPON_ORDER)');
      if (this.session.validate(cancel).valid) this.run(cancel);
      return true;
    }
    if (F.shootingStagePause(this.session.ctx, st) || ((L.confirmed_assignments ?? []) as unknown[]).length > 0) {
      console.log('[board] T06: Keyboard shortcut — Esc while the shot resolves: no-op');
      return true;
    }
    if (shooter === '') return false;
    const seat = Number(this.session.seat ?? 0);
    if (seat && Number(st.units?.[shooter]?.owner ?? 0) !== seat) return false;
    console.log(`[board] T5-UX12: Keyboard shortcut — Deselect Shooter (shoot_cancel_target) ${shooter}`);
    if (((L.pending_assignments ?? []) as unknown[]).length > 0) this.run({ type: 'CLEAR_ALL_ASSIGNMENTS' });
    this.#history().length = 0;
    this.#applyAll = { shooter, target: '', visible: false };
    this.#abilityChoice = null;
    this.selectedWeapon = '';
    this.selected = '';
    this.shootNote = { text: 'Deselected shooter (Esc)', tone: 'info' };
    // the dice-log line, where the player looks with nothing selected (the panel's note shows with the shooter only)
    this.#toast('Deselected shooter (Esc)');
    this.render();
    return true;
  }

  /** ShootingController._keyboard_cycle_units: the next / previous unit that can still shoot, made the shooter. */
  #cycleShooter(back: boolean): boolean {
    if (this.session.phase !== F.Phase.SHOOTING) return false;
    const offered = new Set(this.available().actions.filter((a) => a.type === 'SELECT_SHOOTER').map(actionUnit));
    const active = F.activeShooter(this.state);
    const ring = Object.keys((this.state.units ?? {}) as Dict).filter((u) => offered.has(u) || (u === active && active !== ''));
    if (ring.length === 0) {
      // row 32: the ring is empty — say so where the player looks (dice-log line + warning toast)
      this.shootNote = { text: 'No eligible units to cycle through', tone: 'info' };
      this.#toast('No units left to shoot — Start ends the phase', 'warn');
      this.render();
      return true;
    }
    const cur = ring.indexOf(active !== '' ? active : this.selected);
    const next = ring[back ? (cur > 0 ? cur - 1 : ring.length - 1) : (cur + 1) % ring.length];
    if (next === active) {
      // row 32: the armed shooter is the only unit left — a silent no-op reads as "the key is broken"
      this.#toast('No other units to cycle to');
      return true;
    }
    // _select_shooter_by_unit_id: the unit is selected and becomes the shooter (SELECT_SHOOTER)
    this.select(next);
    const sel = this.available().actions.find((a) => a.type === 'SELECT_SHOOTER' && actionUnit(a) === next);
    const act = sel ? F.asDispatchable(sel) : null;
    if (act) this.run(act);
    return true;
  }

  /** L released (any modifiers: the held overlay must not stick ON, Main T32). */
  static readonly PAN_KEYS: { [key: string]: 'up' | 'down' | 'left' | 'right' } = { w: 'up', arrowup: 'up', s: 'down', arrowdown: 'down', a: 'left', arrowleft: 'left', d: 'right', arrowright: 'right' };
  #panKeys = new Set<string>();
  #panRaf = 0;
  #panT = 0;

  /** Main._process's keyboard pan: while a pan key is held the camera moves at 800 screen px per second. */
  #panLoop(): void {
    if (this.#panRaf || typeof requestAnimationFrame !== 'function') return;
    this.#panT = performance.now();
    const step = (now: number): void => {
      if (this.#panKeys.size === 0) {
        this.#panRaf = 0;
        return;
      }
      const dt = Math.min(0.1, Math.max(0, (now - this.#panT) / 1000));
      this.#panT = now;
      const f = this.#frame();
      const v = 800 * dt * (f?.s0 ?? 1);
      const dx = (this.#panKeys.has('right') ? 1 : 0) - (this.#panKeys.has('left') ? 1 : 0);
      const dy = (this.#panKeys.has('down') ? 1 : 0) - (this.#panKeys.has('up') ? 1 : 0);
      if (dx || dy) this.panBy(-dx * v, -dy * v);
      this.#panRaf = requestAnimationFrame(step);
    };
    this.#panRaf = requestAnimationFrame(step);
  }

  /** Main.fit_view_selection (Shift+F): frame the selected unit (its models and a 3" margin). False with nothing selected. */
  fitSelection(unitId = this.selected): boolean {
    const f = this.#frame();
    const ms = ((this.state.units?.[unitId]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position);
    if (!f || ms.length === 0) return false;
    // (a turned view: the models' places in view coordinates, where the camera works)
    const vps = ms.map((m) => this.#toView(Number(m.position.x), Number(m.position.y)));
    const xs = vps.map((p) => p.x);
    const ys = vps.map((p) => p.y);
    const w = Math.max(...xs) - Math.min(...xs) + 240;
    const h = Math.max(...ys) - Math.min(...ys) + 240;
    const z = Math.max(1, Math.min(BoardUI.MAX_ZOOM, f.r.width / (w * f.s0), f.r.height / (h * f.s0)));
    this.#zoom = z;
    const vw = f.r.width / (f.s0 * z);
    const vh = f.r.height / (f.s0 * z);
    this.#camX = (Math.max(...xs) + Math.min(...xs)) / 2 - vw / 2;
    this.#camY = (Math.max(...ys) + Math.min(...ys)) / 2 - vh / 2;
    this.#clampCam();
    this.#userPan = this.#fitKey();
    this.#applyPan();
    this.#cameraEvent('fit_selection');
    this.#toolOverlays();
    return true;
  }

  #toolKeyUp(e: KeyboardEvent): void {
    const pk = this.#keys.pan(e);
    if (pk) this.#panKeys.delete(pk);
    if (this.#keys.is(e, 'los_debug') && this.losHeld) this.setLosOverview(false);
    // ThreatOverlay.handle_key_event key-up: the bound keycode alone decides (a Shift pressed meanwhile must not strand it)
    if (this.#keys.is(e, 'threat_overlay') || this.#keys.is(e, 'shoot_cycle_eligible_unit')) {
      if (this.#tabTap) {
        clearTimeout(this.#tabTap.timer);
        this.#tabTap = null;
        this.#cycleShooter(false); // a tap of the shared key: ShootingController's cycle, on the key-up
      } else if (this.threatHeld) this.setThreat(false);
    }
    // LineOfSightManager.end_los_calculation
    if (this.#keys.is(e, 'los_check') && this.probeHeld) this.setProbe(false);
  }

  /**
   * board parity #12 keys (KeybindingManager defaults): A toggle_aura_rings, G toggle_grid_overlay (Main._input),
   * Tab threat_overlay held (ThreatOverlay.handle_key_event; in the Shooting phase ShootingController hands the press
   * to begin_tap_or_hold: a tap < 0.2 s cycles the shooter on the key-up, a hold shows the view), X los_check held.
   */
  #toggleKeyDown(e: KeyboardEvent, plain: boolean): boolean {
    if (this.#keys.is(e, 'threat_overlay') && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault(); // repeats too: Tab must not walk the focus ring while held
      if (e.repeat || this.threatHeld || this.#tabTap) return true;
      if (this.session.phase === F.Phase.SHOOTING) {
        this.#tabTap = {
          timer: setTimeout(() => {
            this.#tabTap = null;
            this.setThreat(true);
          }, 200),
        };
      } else this.setThreat(true);
      return true;
    }
    if (!plain || e.repeat) return plain && (this.#keys.is(e, 'los_check') || this.#keys.is(e, 'toggle_aura_rings') || this.#keys.is(e, 'toggle_grid_overlay'));
    if (this.#keys.is(e, 'toggle_aura_rings')) {
      this.setAuraRings(!this.auraOn);
      return true;
    }
    if (this.#keys.is(e, 'toggle_grid_overlay')) {
      this.setGrid(!this.gridOn);
      return true;
    }
    if (this.#keys.is(e, 'los_check')) {
      this.setProbe(true);
      return true;
    }
    return false;
  }

  /** Main._toggle_aura_rings (the rings are built when shown and not rebuilt while on). */
  setAuraRings(on: boolean): void {
    this.auraOn = on;
    this.#auraRings = on ? auraRings(this.session.ctx, this.state) : [];
    console.info(`[board] aura rings ${on ? `shown (A): ${this.#auraRings.length}` : 'hidden (A)'}`);
    this.#toolOverlays();
  }

  /** Main._toggle_grid_overlay */
  setGrid(on: boolean): void {
    this.gridOn = on;
    console.info(`[board] grid overlay ${on ? 'shown' : 'hidden'}`);
    this.#toolOverlays();
  }

  /** SettingsService.toggle_unit_labels + Main._force_redraw_all_tokens (N). */
  setUnitLabels(on: boolean): void {
    this.unitLabelsOn = on;
    console.info(`[board] unit labels ${on ? 'shown' : 'hidden'} (N)`);
    this.render();
  }

  #zonePhaseKey(): string {
    const meta = (this.state.meta ?? {}) as Dict;
    return `${meta.battle_round ?? 0}/${meta.active_player ?? 0}/${this.session.phase}`;
  }

  /**
   * Main's per-phase zone visibility: Deployment and Scout show the active player's zone bright and the opponent's
   * dimmed (update_deployment_zone_visibility); Redeployment / Scout moves show both; every other phase hides them
   * until Z shows both (_toggle_deployment_zones), and the next phase hides them again.
   */
  zoneLook(): { [player: number]: 'active' | 'dimmed' | 'hidden' } | undefined {
    const ph = this.session.phase;
    const active = Number(((this.state.meta ?? {}) as Dict).active_player ?? 1);
    if (ph === F.Phase.DEPLOYMENT || ph === F.Phase.SCOUT) return { 1: active === 1 ? 'active' : 'dimmed', 2: active === 2 ? 'active' : 'dimmed' };
    if (ph === F.Phase.REDEPLOYMENT || ph === F.Phase.SCOUT_MOVES) return undefined;
    if (this.#zonesShownIn === this.#zonePhaseKey()) return { 1: 'active', 2: 'active' };
    return { 1: 'hidden', 2: 'hidden' };
  }

  /** Main._toggle_deployment_zones (Z). False in Deployment, where the zones are always shown. */
  toggleDeploymentZones(): boolean {
    if (this.session.phase === F.Phase.DEPLOYMENT) {
      console.info('[board] deployment zones are always visible during deployment (Z)');
      return false;
    }
    const key = this.#zonePhaseKey();
    const on = this.#zonesShownIn !== key;
    this.#zonesShownIn = on ? key : null;
    console.info(`[board] deployment zones toggled ${on ? 'ON' : 'OFF'} (Z)`);
    this.render();
    this.#toast(on ? 'Deployment zones shown (Z to hide)' : 'Deployment zones hidden (Z to show)');
    return true;
  }

  // ------------------------------------------------------------------ deployment camera (Main T5-UX10 / P2-40, gap-sweep row 65)

  /**
   * The seats whose deployments are announced on this board (Main._on_phase_action_for_deployment_log: the networked
   * opponent, set by an online host / guest; the AI seats are always announced). A hot-seat game sets none.
   */
  remoteSeats: readonly number[] = [];
  /** `D:<active player>` while deploying, '' otherwise; null before the first render (a loaded game: no focus). */
  #deployFocusKey: string | null = null;
  #seenDeploy = -1;
  #briefPan: { zoom: number; camX: number; camY: number; pan: number; timer: ReturnType<typeof setTimeout> } | null = null;

  /**
   * Per render: Main._on_phase_changed (entering Deployment) and _on_deployment_side_changed focus the active player's
   * zone (focus_on_deployment_zone); an announced seat's DEPLOY_UNIT toasts "<unit> deployed" (3 s) and pans there
   * briefly (focus_on_position_briefly). A game loaded mid-deployment is not focused (Godot: no phase change on load).
   */
  #deployCamera(): void {
    const meta = (this.state.meta ?? {}) as Dict;
    const deploying = this.session.phase === F.Phase.DEPLOYMENT;
    const active = Number(meta.active_player ?? 1);
    const key = deploying ? `D:${active}` : '';
    const prev = this.#deployFocusKey;
    this.#deployFocusKey = key;
    if (prev !== null && key !== '' && key !== prev) {
      console.info(`[board] T5-UX10: deployment ${prev === '' ? 'phase entered' : 'side changed'}, focusing Player ${active}'s zone`);
      this.focusDeploymentZone(active);
    }
    const hist = this.session.history;
    if (this.#seenDeploy < 0 || this.#seenDeploy > hist.length) this.#seenDeploy = hist.length;
    const fresh = hist.slice(this.#seenDeploy);
    this.#seenDeploy = hist.length;
    if (!deploying) return;
    for (const e of fresh) {
      const a = (e.recorded ?? e.action ?? {}) as Dict;
      if (String(a.type ?? '') !== 'DEPLOY_UNIT') continue;
      const u = this.state.units?.[String(a.unit_id ?? '')] as Dict | undefined;
      if (!u) continue;
      // the deploying seat: the room's sender, else the action's player, else the unit's owner (a local session)
      const by = Number(e.by ?? a.player ?? u.owner ?? 0);
      if (!this.aiSeats.includes(by) && !this.remoteSeats.includes(by)) continue;
      const name = String(u.meta?.name ?? a.unit_id);
      this.#toast(`${name} deployed`, 'info', 3000, '#e6b333');
      console.info(`[board] P2-40: opponent deployed ${name} (Player ${by})`);
      const m = ((u.models ?? []) as Dict[]).find((x) => x.alive !== false && x.position);
      if (m) this.focusOnPositionBriefly(Number(m.position.x), Number(m.position.y));
    }
  }

  /**
   * Main.focus_on_deployment_zone(player): the zone's bounding box with 20% padding fills the view, centred (Godot
   * clamps its zoom to 0.3..1.5; here the fit view is the floor and MAX_ZOOM the ceiling). False without a zone / view.
   */
  focusDeploymentZone(player: number): boolean {
    const f = this.#frame();
    const zone = (((this.state.board ?? {}) as Dict).deployment_zones ?? []).find((z: Dict) => Number(z.player) === player) as Dict | undefined;
    // (a turned view: the zone's corners in view coordinates, where the camera works, as fitSelection does)
    const poly = ((zone?.poly ?? zone?.polygon ?? []) as Dict[]).map((q) => this.#toView(Number(q.x) * 40, Number(q.y) * 40));
    if (!f || poly.length === 0) return false;
    const xs = poly.map((q) => q.x);
    const ys = poly.map((q) => q.y);
    const w = Math.max(1, Math.max(...xs) - Math.min(...xs)) * 1.2;
    const h = Math.max(1, Math.max(...ys) - Math.min(...ys)) * 1.2;
    const z = Math.max(1, Math.min(BoardUI.MAX_ZOOM, f.r.width / (w * f.s0), f.r.height / (h * f.s0)));
    this.#setCamera(z, (Math.max(...xs) + Math.min(...xs)) / 2, (Math.max(...ys) + Math.min(...ys)) / 2);
    this.opts.board.dataset.focusZone = String(player);
    this.#cameraEvent('focus_zone');
    return true;
  }

  /**
   * Main.focus_on_position_briefly(pos, hold 1.5 s): the view centres on the point (Godot's zoom clamped to 0.4..1.0
   * view units; its fit view is 0.3, so 4/3..10/3 of the fit view here), holds, then returns to the camera it had.
   */
  focusOnPositionBriefly(x: number, y: number, holdMs = 1500): void {
    const keep = this.#briefPan ?? { zoom: this.#zoom, camX: this.#camX, camY: this.#camY, pan: this.#pan };
    if (this.#briefPan) clearTimeout(this.#briefPan.timer);
    // (the camera works in view coordinates: a turned view centres the point's turned place)
    const v = this.#toView(x, y);
    this.#setCamera(Math.max(4 / 3, Math.min(10 / 3, this.#zoom)), v.x, v.y);
    this.opts.board.dataset.briefPan = `${Math.round(x)},${Math.round(y)}`;
    const timer = setTimeout(() => {
      this.#briefPan = null;
      this.#zoom = keep.zoom;
      this.#camX = keep.camX;
      this.#camY = keep.camY;
      this.#pan = keep.pan;
      this.opts.board.dataset.briefPan = '';
      this.#applyPan();
      this.#toolOverlays();
    }, holdMs + 500);
    this.#briefPan = { ...keep, timer };
  }

  /** The camera at zoom `z` centred on the VIEW point (cx, cy) (#toView of a board point; clamped to the board), as fitSelection sets it. */
  #setCamera(z: number, cx: number, cy: number): void {
    const f = this.#frame();
    if (!f) return;
    this.#zoom = Math.max(1, Math.min(BoardUI.MAX_ZOOM, z));
    this.#camX = cx - f.r.width / (f.s0 * this.#zoom) / 2;
    this.#camY = cy - f.r.height / (f.s0 * this.#zoom) / 2;
    this.#clampCam();
    // the fit view (a zone as wide as the board in a portrait frame): the view pans so the point is centred where it can
    if (this.#zoom <= 1) this.#pan = Math.max(0, Math.min(this.#maxPan, cy - f.r.height / f.s0 / 2));
    this.#scale = f.s0 * this.#zoom;
    this.#userPan = this.#fitKey();
    this.#applyPan();
    this.#toolOverlays();
  }

  /** ToastManager.show_toast: a short message over the board, gone after 2 s (or `ms`), in `color` when given. */
  #toast(text: string, tone: 'info' | 'warn' | 'error' = 'info', ms = 2000, color?: string): void {
    const doc = this.opts.board.ownerDocument;
    if (!this.#toastEl || !this.#toastEl.isConnected) {
      this.#toastEl = doc.createElement('div');
      this.#toastEl.id = 'board-toast';
      this.#toastEl.setAttribute('role', 'status');
      this.#toastEl.setAttribute('style', 'position:fixed;left:50%;top:72px;transform:translateX(-50%);z-index:60;padding:6px 14px;border-radius:6px;background:rgba(20,22,34,0.92);color:#c8c8ff;font:600 14px sans-serif;pointer-events:none');
      doc.body.appendChild(this.#toastEl);
    }
    this.#toastEl.textContent = text;
    this.#toastEl.dataset.tone = tone;
    // ToastManager.show_error: Color(1.0, 0.3, 0.3)
    this.#toastEl.style.color = color ?? (tone === 'error' ? 'rgb(255,77,77)' : tone === 'warn' ? '#ffb4a8' : '#c8c8ff');
    this.#toastEl.style.border = tone === 'error' || tone === 'warn' ? '1px solid #e05040' : 'none';
    this.#toastEl.style.maxWidth = '90vw';
    this.#toastEl.hidden = false;
    if (this.#toastTimer) clearTimeout(this.#toastTimer);
    this.#toastTimer = setTimeout(() => {
      if (this.#toastEl) this.#toastEl.hidden = true;
    }, ms);
  }

  /**
   * Main._input view toggles, after the phase keys (ShootingController takes N for Skip Unit while a unit is shooting):
   * N unit labels, Z deployment zones (Ctrl+Z stays the deployment undo).
   */
  #viewKeyDown(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return false;
    if (e.target instanceof HTMLElement && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return false;
    if (this.#keys.is(e, 'toggle_unit_labels')) {
      this.setUnitLabels(!this.unitLabelsOn);
      return true;
    }
    if (this.#keys.is(e, 'toggle_deploy_zones')) {
      this.toggleDeploymentZones();
      return true;
    }
    if (this.#keys.is(e, 'toggle_roster_strip')) {
      this.toggleRosterStrip();
      return true;
    }
    return false;
  }

  /** ThreatOverlay.set_active */
  setThreat(on: boolean): void {
    if (this.#tabTap) {
      clearTimeout(this.#tabTap.timer);
      this.#tabTap = null;
    }
    if (on === this.threatHeld) return;
    this.threatHeld = on;
    console.info(`[board] threat overlay ${on ? 'on' : 'off'}`);
    this.#toolOverlays();
  }

  /** LineOfSightManager.start_los_calculation (at the cursor) / end_los_calculation. */
  setProbe(on: boolean, at: { x: number; y: number } | null = null): void {
    this.probeHeld = on;
    if (!on) {
      this.#probeTarget = null;
      this.#probeSights = [];
      this.#probeScreen = null;
      this.#toolOverlays();
      return;
    }
    const lp = at ?? (this.#lastPointer ? { x: this.#lastPointer.x, y: this.#lastPointer.y } : null);
    this.#probeScreen = this.#lastPointer ? { x: this.#lastPointer.cx, y: this.#lastPointer.cy } : null;
    if (lp) this.#probeAt(lp);
    else this.#toolOverlays();
  }

  /**
   * The SettingsService values the board draws or measures with (the game app passes them at mount and on every
   * Settings change; a field left out keeps its value): board_style -> BoardVisual.set_board_style,
   * show_terrain_scatter -> TerrainVisual's scatter, drag_clamp_to_max_range, placement_clamp_to_exclusion,
   * los_debug_check_out_of_range, show_terrain_cover_labels. Redraws when the surface or the scatter changes.
   */
  setBoardSettings(s: { boardStyle?: BoardStyle | 'flat'; scatter?: boolean; dragClamp?: boolean; placementClamp?: boolean; losCheckOutOfRange?: boolean; coverLabels?: boolean; unitStyle?: UnitStyle; unitColorMode?: UnitColorMode; colorblind?: boolean; animationSpeed?: number }): void {
    // the token look repaints every idle token too (TokenVisual._on_unit_style_changed on unit_style_changed / unit_color_display_changed)
    const look = (s.unitStyle !== undefined && s.unitStyle !== (this.opts.unitStyle ?? 'letter')) || (s.unitColorMode !== undefined && s.unitColorMode !== (this.opts.unitColorMode ?? 'ring')) || (s.colorblind !== undefined && s.colorblind !== (this.opts.colorblind ?? false));
    const redraw = look || (s.boardStyle !== undefined && s.boardStyle !== (this.opts.surface ?? 'grass')) || (s.scatter !== undefined && s.scatter !== (this.opts.scatter ?? true)) || (s.animationSpeed !== undefined && s.animationSpeed !== (this.opts.animationSpeed ?? 1));
    if (s.boardStyle !== undefined) this.opts.surface = s.boardStyle;
    if (s.scatter !== undefined) this.opts.scatter = s.scatter;
    if (s.unitStyle !== undefined) this.opts.unitStyle = s.unitStyle;
    if (s.unitColorMode !== undefined) this.opts.unitColorMode = s.unitColorMode;
    if (s.colorblind !== undefined) this.opts.colorblind = s.colorblind;
    // SettingsService.set_animation_speed clamps to 0.25-3.0
    if (s.animationSpeed !== undefined && Number.isFinite(s.animationSpeed)) this.opts.animationSpeed = Math.min(3, Math.max(0.25, s.animationSpeed));
    if (s.dragClamp !== undefined) this.dragClamp = s.dragClamp;
    if (s.placementClamp !== undefined) this.placementClamp = s.placementClamp;
    if (s.losCheckOutOfRange !== undefined) this.losCheckOutOfRange = s.losCheckOutOfRange;
    console.info(`[board] settings: style ${this.opts.surface ?? 'grass'} scatter ${this.opts.scatter ?? true} dragClamp ${this.dragClamp} placementClamp ${this.placementClamp} losOutOfRange ${this.losCheckOutOfRange} units ${this.opts.unitStyle ?? 'letter'}/${this.opts.unitColorMode ?? 'ring'} colorblind ${this.opts.colorblind ?? false} animSpeed ${this.opts.animationSpeed ?? 1}`);
    if (s.coverLabels !== undefined) this.setCoverLabels(s.coverLabels);
    if (redraw) this.render();
  }

  /** RulerTool.set_active (+ is_private): arming clears no line; putting it away clears the line. */
  setRuler(on: boolean, isPrivate = false): void {
    this.ruler = on ? { ...this.ruler, active: true, private: isPrivate } : { active: false, private: false, from: null, to: null, dragging: false };
    this.opts.board.dataset.ruler = on ? (isPrivate ? 'private' : 'public') : '';
    console.info(`[board] RulerTool: ${on ? `armed (${isPrivate ? 'private' : 'public'})` : 'off'}`);
    this.#drawRuler();
  }

  /** RulerTool current_line.distance_inches (centre to centre, board px / PX_PER_INCH); 0 without a line. */
  rulerInches(): number {
    const r = this.ruler;
    return r.from && r.to ? Math.hypot(r.to.x - r.from.x, r.to.y - r.from.y) / PX_PER_INCH : 0;
  }

  /** RulerTool._render: the line (public 3 px opaque, private 2 px at 0.6) and its "%.1f\"" label at the end + (8, -8). */
  #drawRuler(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.ruler-tool')?.remove();
    const r = this.ruler;
    if (!r.active || !r.from || !r.to) return;
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', 'ruler-tool');
    g.setAttribute('pointer-events', 'none');
    const inches = this.rulerInches();
    g.setAttribute('data-private', String(r.private));
    g.setAttribute('data-inches', inches.toFixed(1));
    const col = 'rgb(242,242,242)';
    // Godot draws the line in board space and the Label at 20 px on screen: sizes in screen px over the board's zoom
    const k = 1 / Math.max(1e-6, Math.abs(svg.getScreenCTM?.()?.a ?? 1));
    const w = (r.private ? 2 : 3) * k;
    g.innerHTML = `<line x1="${r.from.x}" y1="${r.from.y}" x2="${r.to.x}" y2="${r.to.y}" stroke="rgb(20,20,20)" stroke-opacity="${r.private ? 0.4 : 0.7}" stroke-width="${w + 2 * k}"/>`
      + `<line x1="${r.from.x}" y1="${r.from.y}" x2="${r.to.x}" y2="${r.to.y}" stroke="${col}" stroke-opacity="${r.private ? 0.6 : 1}" stroke-width="${w}"/>`
      + `<text x="${r.to.x + 8 * k}" y="${r.to.y - 8 * k}" fill="${col}" font-size="${20 * k}" font-weight="600" paint-order="stroke" stroke="rgb(20,20,20)" stroke-width="${3 * k}">${inches.toFixed(1)}"</text>`;
    svg.appendChild(g);
  }

  /** SettingsService.show_terrain_cover_labels -> TerrainCoverOverlay.visible */
  setCoverLabels(on: boolean): void {
    this.coverLabels = on;
    this.#toolOverlays();
  }

  #probeAt(p: { x: number; y: number }): void {
    this.#probeTarget = { x: p.x, y: p.y };
    try {
      this.#probeSights = losProbe(this.session.ctx, this.state, this.#probeTarget);
    } catch (err) {
      this.#probeSights = [];
      console.warn('[board] LoS probe failed', err);
    }
    this.#toolOverlays();
  }

  /** Main._toggle_los_debug -> LoSDebugVisual.show_overview (the selected unit, else every active-player unit) / hide_overview. */
  setLosOverview(on: boolean): void {
    this.losHeld = on;
    this.losLines = on ? losOverview(this.session.ctx, this.state, this.selected && this.state.units?.[this.selected] ? this.selected : '', this.losCheckOutOfRange) : [];
    this.#toolOverlays();
  }

  /**
   * Main._setup_objectives' objective_control_changed hook: flash every objective whose controller changed since the
   * last render (not the first render: a loaded game does not flash), and drop the flashes when they are over.
   */
  #objectiveFlashes(): void {
    const cur = objectiveControlOf(this.state);
    const fresh = objectiveFlashes(this.#objControl, cur);
    this.#objControl = new Map(cur.map((o) => [o.id, o.controller]));
    if (fresh.length === 0) return;
    const at = Date.now();
    const ids = new Set(fresh.map((f) => f.id));
    this.#objFlashes = [...this.#objFlashes.filter((f) => !ids.has(f.id)), ...fresh.map((f) => ({ ...f, at }))];
    this.opts.board.dataset.objectiveFlash = fresh.map((f) => `${f.id}:${f.oldController}>${f.newController}`).join(',');
    setTimeout(() => {
      this.#objFlashes = this.#objFlashes.filter((f) => Date.now() - f.at < FLASH_TOTAL_MS);
      this.#toolOverlays();
    }, FLASH_TOTAL_MS + 20);
  }

  /**
   * parity #10, per render: Main._on_ai_action_taken's highlight for each new action an AI seat sent, the AI shooting
   * lines of the last dispatch's events, and the slide of every model the state moved without this board's drag.
   */
  #aiTurn(): void {
    const hist = this.session.history;
    if (this.#seenHistory < 0 || this.#seenHistory > hist.length) this.#seenHistory = hist.length; // first render / undo
    const fresh = hist.slice(this.#seenHistory);
    this.#seenHistory = hist.length;
    for (const e of fresh) {
      const by = Number(e.by ?? e.recorded?.player ?? e.action?.player ?? 0);
      // _on_ai_turn_ended: an action of another seat means the AI's turn (or reaction) is over
      if (!this.aiSeats.includes(by)) this.#aiHighlight = null;
      else this.#aiHighlight = aiHighlightAfter(this.#aiHighlight, e.recorded ?? e.action, this.session.phase);
    }
    this.opts.board.dataset.aiHighlight = this.#aiHighlight ? `${this.#aiHighlight.unitId}:${this.#aiHighlight.color}` : '';
    if (fresh.length > 0) {
      const shots = aiShotsFrom(this.state, fresh.flatMap((e) => e.signals ?? []));
      if (shots.length > 0) {
        const at = Date.now();
        this.#aiShots = [...this.#aiShots, ...shots.map((x) => ({ ...x, at }))];
        this.opts.board.dataset.aiShots = shots.map((x) => `${x.shooterId}>${x.targetId}`).join(',');
        setTimeout(() => {
          this.#aiShots = this.#aiShots.filter((x) => Date.now() - x.at < AI_SHOT_TOTAL_MS);
          this.#toolOverlays();
        }, AI_SHOT_TOTAL_MS + 20);
      }
    }
    // Main._tween_token_to: the tokens slide to where the state put them (not the unit this board just dropped)
    const cur = modelPositions(this.state);
    const dragged = new Set<string>();
    // only the drop that led to this render (this.last outlives it)
    if (this.last && this.last !== this.#slideDrag && this.last.dispatched && fresh.length > 0) dragged.add(this.last.unitId);
    this.#slideDrag = this.last;
    // only what actions moved (a host editing the state and re-rendering is no move: Godot tweens on action results)
    const fresh2 = fresh.length > 0 ? tokenSlides(this.#prevPositions, cur, dragged) : [];
    this.#prevPositions = cur;
    const now = Date.now();
    const moved = new Set(fresh2.map((x) => `${x.unitId}/${x.modelId}`));
    // a model moved again restarts from where it is drawn now (Godot's new tween replaces the old one)
    this.#slides = [...this.#slides.filter((x) => !moved.has(`${x.unitId}/${x.modelId}`) && now - x.at < x.durS * 1000), ...fresh2.map((x) => ({ ...x, at: now }))];
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    const t0 = typeof svg.getCurrentTime === 'function' ? svg.getCurrentTime() : 0;
    for (const sl of this.#slides) {
      const g = svg.querySelector(`g.model[data-unit="${CSS.escape(sl.unitId)}"][data-model="${CSS.escape(sl.modelId)}"]`);
      if (!g?.parentNode) continue;
      const wrap = document.createElementNS(SVGNS, 'g');
      wrap.setAttribute('class', 'token-slide');
      wrap.innerHTML = slideAnimation(sl, t0 - (now - sl.at) / 1000);
      // the sliding token is only drawn there: a press passes through it to what is under it until the slide ends
      // (Godot picks a token by the state positions; g70 fixed #514). Not on the calc's planner board (a free session):
      // its slides are the player's own undo / redo, the host picks the bases (PlannerHooks.grabAt), and a double-tap
      // on the base just put back must reach the host
      if (!this.session.free && slideWrapperPointerEvents(sl, sl.at, now) === 'none') {
        wrap.setAttribute('pointer-events', 'none');
        wrap.dataset.sliding = '1';
        setTimeout(() => {
          wrap.removeAttribute('pointer-events');
          delete wrap.dataset.sliding;
        }, slideRemainingMs(sl, sl.at, now));
      }
      g.parentNode.insertBefore(wrap, g);
      wrap.appendChild(g);
    }
    this.opts.board.dataset.slides = String(this.#slides.length);
    if (fresh2.length > 0) this.opts.board.dataset.slid = String(fresh2.length);
  }

  /**
   * The fight move in progress (FightController pile_in_active): a drafted / host-asked pile-in or consolidation,
   * else the selected unit while the engine offers it PILE_IN / CONSOLIDATE; `draft` = the models' current positions
   * (the drag's or the draft's), null when nothing has moved.
   */
  #fightMoveNow(): { unitId: string; kind: 'pile_in' | 'consolidate'; draft: FightMoveDraft | null; objective: string } | null {
    if (this.session.phase !== F.Phase.FIGHT) return null;
    const m = this.#move;
    if (m) {
      if (m.spec.kind !== 'pile_in' && m.spec.kind !== 'consolidate') return null;
      return { unitId: m.spec.unitId, kind: m.spec.kind, draft: { ...m.draft, ...(m.live ?? {}) }, objective: m.spec.objective ?? '' };
    }
    if (!this.selected || !this.state.units?.[this.selected]) return null;
    const unitId = F.actingUnit(this.state, this.selected);
    const kind = this.#dragKind(unitId);
    if (kind !== 'PILE_IN' && kind !== 'CONSOLIDATE') return null;
    const d = this.#drag;
    const draft = d && d.unitId === unitId && d.moved && d.kind === kind ? (F.fightMoveAction(this.state, kind, unitId, d.dx, d.dy, d.only).movements as FightMoveDraft) : null;
    return { unitId, kind: kind === 'PILE_IN' ? 'pile_in' : 'consolidate', draft, objective: '' };
  }

  /**
   * board parity #7 (ChargeController._update_visuals): the active charger's 12" envelope until its roll succeeds,
   * the trajectories + min roll while targets are picked and nothing is declared, and the charge arrows — the picked
   * targets, then the declared ones, then the roll's verdict (each change restarts the 4 s hold; an AI / remote
   * declaration plays the draw-in).
   */
  #chargeAids(): { under: string; over: string } {
    const none = { under: '', over: '' };
    if (this.session.phase !== F.Phase.CHARGE) {
      this.#chargeFx = null;
      this.#chargeKey = '';
      return none;
    }
    const st = this.state;
    const seat = this.session.seat || 0;
    const l = (st.phase_state?.charge ?? {}) as Dict;
    const pending = (l.pending_charges ?? {}) as Dict;
    const sel = this.selected && st.units?.[this.selected] ? F.actingUnit(st, this.selected) : '';
    const mine = (u: string): boolean => !seat || seat === Number(st.units?.[u]?.owner ?? 0);
    let under = '';
    let over = '';
    try {
      // the envelope: the selected charger while it may declare or its charge awaits the roll (not awaiting_movement)
      if (sel && mine(sel) && (this.#canDeclare(sel) || (pending[sel] && pending[sel].distance === undefined))) under = chargeEnvelopeSvg(chargeEnvelope(st, sel));
      // rows 81 / 82 (ChargeController._show_per_model_charge_ranges / _show_target_engagement_visuals): after the roll,
      // the charger's per-model reach rings round each origin and its targets' engagement-range rings
      const mover = sel && pending[sel] && pending[sel].distance !== undefined ? sel : '';
      if (mover && mine(mover) && this.#unitActions(mover).some((a) => a.type === 'APPLY_CHARGE_MOVE')) {
        const origins = this.#chargeRows(mover).map(({ m }) => ({ m, at: { x: Number(m.position.x), y: Number(m.position.y) } }));
        under += chargeMoveRingsSvg(st, mover, Number(pending[mover].distance), ((pending[mover].targets ?? []) as unknown[]).map(String), origins);
      }
      // trajectories + min roll: targets picked, not declared yet
      if (sel && this.chosen.size > 0 && this.#canDeclare(sel) && !pending[sel]) over += chargeTrajectoriesSvg(chargeTrajectories(st, sel, [...this.chosen]));
      // the arrows
      const cu = String(l.current_charging_unit ?? '') || Object.keys(pending)[0] || '';
      let unit = '', targets: string[] = [], roll: Dict | null = null, key = '';
      if (cu && pending[cu]) {
        unit = cu;
        targets = ((pending[cu].declared_targets ?? pending[cu].targets ?? []) as unknown[]).map(String);
        roll = pending[cu].distance !== undefined ? lastChargeRoll(st, cu) : null;
      } else {
        const log = (l.dice_log ?? []) as Dict[];
        const last = log.length ? log[log.length - 1] : null;
        if (last?.context === 'charge_roll' && last.charge_failed === true) {
          unit = String(last.unit_id);
          targets = ((last.targets ?? []) as unknown[]).map(String);
          roll = last;
        } else if (sel && this.chosen.size > 0) {
          unit = sel;
          targets = [...this.chosen];
        }
      }
      if (unit && targets.length) key = `${unit}|${targets.join(',')}|${pending[unit] ? 'declared' : 'picked'}|${roll ? `${roll.total}:${roll.charge_failed === true}` : ''}`;
      if (key !== this.#chargeKey) {
        this.#chargeKey = key;
        if (key) {
          const owner = Number(st.units?.[unit]?.owner ?? 0);
          const remote = !!pending[unit] && !roll && (this.session.ctx.seats?.isAi?.(owner) === true || (seat !== 0 && seat !== owner));
          const now = performance.now();
          this.#chargeFx = { key, unitId: unit, arrows: chargeArrows(st, unit, targets, roll), animate: remote, start: now, holdFrom: now };
          setTimeout(() => this.#toolOverlays(), (CHARGE_ARROW_HOLD_S + CHARGE_ARROW_FADE_S) * 1000 + 50);
        } else this.#chargeFx = null;
      }
      const now = performance.now();
      if (this.#chargeFx && (now - this.#chargeFx.holdFrom) / 1000 >= CHARGE_ARROW_HOLD_S + CHARGE_ARROW_FADE_S) this.#chargeFx = null;
      over += chargeArrowsSvg(this.#chargeFx, now);
    } catch (err) {
      console.warn('[board] charge aids failed', err);
      return none;
    }
    return { under, over };
  }

  /** board parity #7: ChargeDirectionVisual for the model grabbed in a charge drag (ChargeController._update_model_drag). */
  #chargeDirectionLayer(d: Drag): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.charge-direction')?.remove();
    const st = this.state;
    const pc = (st.phase_state?.charge?.pending_charges?.[d.unitId] ?? null) as Dict | null;
    const targets = ((pc?.selectable_targets?.length ? pc.selectable_targets : pc?.declared_targets ?? pc?.targets ?? []) as unknown[]).map(String);
    if (!targets.length) return;
    // the grabbed model: the unit's alive model nearest the press
    let best: Dict | null = null, bd = Infinity;
    for (const m of (st.units?.[d.unitId]?.models ?? []) as Dict[]) {
      if (m.alive === false || !m.position) continue;
      if (d.only && !d.only.has(`${d.unitId}/${String(m.id)}`)) continue;
      const dd = Math.hypot(Number(m.position.x) - d.x0, Number(m.position.y) - d.y0);
      if (dd < bd) {
        bd = dd;
        best = m;
      }
    }
    if (!best) return;
    const original = { x: Number(best.position.x), y: Number(best.position.y) };
    const html = chargeDirectionSvg(chargeDirection(st, String(best.id ?? ''), original, { x: original.x + d.dx, y: original.y + d.dy }, targets));
    if (!html) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = html;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** board parity #6: FightController._create_pile_in_visuals / _update_pile_in_visuals (+ PileInMovementVisual) over the tokens. */
  #fightMoveLayer(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.fight-move')?.remove();
    const fm = this.#fightMoveNow();
    if (!fm) return;
    let html = '';
    try {
      html = fightMoveSvg(fightMoveAids(this.session.ctx, this.state, fm.unitId, fm.kind, fm.draft, fm.objective));
    } catch (err) {
      console.warn('[board] fight move aids failed', err);
      return;
    }
    if (!html) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = html;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** The measuring tape and the held-L overview over the board (re-run after every render while held). */
  #toolOverlays(rebuild = false): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.measuring-tape')?.remove();
    svg.querySelector('g.los-overview')?.remove();
    svg.querySelector('g.coherency-warnings')?.remove();
    for (const g of svg.querySelectorAll('g.shooting-aids-under, g.los-line, g.shooting-line, g.engagement-under, g.charge-envelope, g.charge-trajectories, g.charge-arrows, g.charge-direction, g.tactical-grid, g.aura-rings, g.cover-shields, g.threat-overlay, g.los-probe')) g.remove();
    svg.querySelector('g.damage-feedback')?.remove();
    // DamageFeedbackVisual: a new state (a dispatch, a room result) is diffed against the last one for hits / kills
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (rebuild) {
      const snap = fxSnapshot(this.state);
      if (this.#fxSnap) this.fx = [...liveFx(this.fx, now), ...damageFx(this.#fxSnap, snap, now)];
      this.#fxSnap = snap;
    }
    this.fx = liveFx(this.fx, now);
    if (this.fx.length > 0 && this.#fxTimer === null) {
      this.#fxTimer = setTimeout(() => {
        this.#fxTimer = null;
        this.#toolOverlays();
      }, 500);
    }
    svg.querySelector('g.objective-flashes')?.remove();
    svg.querySelector('g.reserves-band')?.remove();
    // parity #11 (row 53): Main._show_strategic_reserves_zone while a Strategic Reserves arrival is set up (z -4: under the tokens)
    if (this.placing && this.placingReinforcement() && isStrategicReservesPlacement(this.state, this.placing, this.#placementTypeFor() ?? '')) {
      const rb = document.createElementNS(SVGNS, 'g');
      rb.innerHTML = reservesBandSvg(reservesBand(this.state, this.placing, Number(this.state.units?.[this.placing]?.owner ?? 0)));
      const units = svg.querySelector('g.units');
      if (rb.firstElementChild && units?.parentNode) units.parentNode.insertBefore(rb.firstElementChild, units);
    }
    svg.querySelector('g.infiltrator-line')?.remove();
    // parity #11 (row 51): DeploymentController._show_infiltrator_exclusion while a unit with Infiltrators is deployed
    if (this.placing && !this.placingReinforcement() && this.#hasInfiltrators(this.placing)) {
      const il = document.createElementNS(SVGNS, 'g');
      il.innerHTML = infiltratorLineSvg(infiltratorExclusion(this.state, Number(this.state.units?.[this.placing]?.owner ?? this.state.meta?.active_player ?? 1), Number(this.session.ctx?.edition ?? 11)), { state: this.state, edition: Number(this.session.ctx?.edition ?? 11) });
      const units = svg.querySelector('g.units');
      if (il.firstElementChild && units?.parentNode) units.parentNode.insertBefore(il.firstElementChild, units);
    }
    svg.querySelector('g.ai-highlight')?.remove();
    svg.querySelector('g.ai-shots')?.remove();
    {
      // parity #10: the AI unit's rings just under the tokens (z 9), the targeting lines above them
      const units = svg.querySelector('g.units');
      const hl = document.createElementNS(SVGNS, 'g');
      hl.innerHTML = aiHighlightSvg(this.state, this.#aiHighlight);
      if (hl.firstElementChild && units?.parentNode) units.parentNode.insertBefore(hl.firstElementChild, units);
      if (this.#aiShots.length > 0) {
        const begin = (typeof svg.getCurrentTime === 'function' ? svg.getCurrentTime() : 0) - (Date.now() - Math.min(...this.#aiShots.map((a) => a.at))) / 1000;
        const sh = document.createElementNS(SVGNS, 'g');
        sh.innerHTML = aiShotsSvg(this.#aiShots, begin);
        if (sh.firstElementChild) this.#drawRoot(svg).appendChild(sh.firstElementChild);
      }
    }
    if (this.#objFlashes.length > 0) {
      // ObjectiveVisual's flash ring (z 3 in the marker): over the objectives, under the tokens
      const now = Date.now();
      const begin = (typeof svg.getCurrentTime === 'function' ? svg.getCurrentTime() : 0) - (now - Math.min(...this.#objFlashes.map((f) => f.at))) / 1000;
      const fh = document.createElementNS(SVGNS, 'g');
      fh.innerHTML = objectiveFlashSvg(this.#objFlashes, begin);
      const units = svg.querySelector('g.units');
      if (fh.firstElementChild && units?.parentNode) units.parentNode.insertBefore(fh.firstElementChild, units);
      else if (fh.firstElementChild) this.#drawRoot(svg).appendChild(fh.firstElementChild);
    }
    if (rebuild && this.losHeld) this.losLines = losOverview(this.session.ctx, this.state, this.selected && this.state.units?.[this.selected] ? this.selected : '');
    const holder = document.createElementNS(SVGNS, 'g');
    svg.querySelector('g.ai-suggestion-overlay')?.remove();
    svg.querySelector('g.vision-map')?.remove();
    // the vision map sits under the tokens (VisionMapOverlay z_index -3), re-cast when the board changed (its world signature)
    if (this.visionMap) {
      if (rebuild && this.#visionHash !== this.session.hash) {
        this.visionMap = this.state.units?.[this.visionMap.sourceUnitId] ? new VisionMap(this.state, this.visionMap.sourceUnitId) : null;
        this.#visionHash = this.session.hash;
      }
      const vh = document.createElementNS(SVGNS, 'g');
      vh.innerHTML = this.visionMap?.svg() ?? '';
      const first = svg.querySelector('g.unit');
      if (vh.firstElementChild) {
        if (first?.parentNode) first.parentNode.insertBefore(vh.firstElementChild, first);
        else this.#drawRoot(svg).appendChild(vh.firstElementChild);
      }
    }
    // board parity #12: the G grid (z 1), A aura rings (z 1), cover shields (z 2) and the held threat view (z 4) under the tokens
    {
      const parts: string[] = [];
      if (this.gridOn) parts.push(gridSvg(this.session.ctx, this.state));
      if (this.auraOn && this.#auraRings.length) parts.push(auraRingsSvg(this.#auraRings));
      if (this.coverLabels) parts.push(coverIconsSvg(coverIcons(this.state), this.#scale));
      if (this.threatHeld) {
        const viewer = threatViewer(this.state, this.session.seat || 0, this.session.ctx.seats?.isAi);
        parts.push(threatSvg(threatRings(this.state, viewer), boardRectPx(this.state), this.#scale, viewer));
      }
      if (parts.length) {
        const th = document.createElementNS(SVGNS, 'g');
        th.innerHTML = parts.join('');
        const first = svg.querySelector('g.unit');
        while (th.firstElementChild) {
          if (first?.parentNode) first.parentNode.insertBefore(th.firstElementChild, first);
          else this.#drawRoot(svg).appendChild(th.firstElementChild);
        }
      }
    }
    // 03.03: ScoringController._spawn_coherency_markers while the removal choice is open (above the tokens)
    const coh = coherencyMarkers(this.state, this.session.seat || 0, (this.session.openDecisions?.() ?? []).find((d) => d.kind === 'coherency_removal') ?? null);
    const cohKey = coh.filter((k) => k.primary).map((k) => `${k.unitId}/${k.modelId}`).join(',');
    if (cohKey !== this.#coherencyKey) {
      this.#coherencyKey = cohKey;
      // ...and pans to the worst offender(s): a flashing ring is no help off-screen
      if (cohKey !== '') queueMicrotask(() => this.reveal([...new Set(coh.filter((k) => k.primary).map((k) => k.unitId))]));
    }
    // board parity #5: range circles / distance labels / target chips under the tokens, the hover LoS line and the
    // shooting line (_on_shooting_begun, a 4.4 s effect) above them
    const aids = shootingAids(this.session.ctx, this.state, { seat: this.session.seat || 0, hover: this.#hoverUnit, letters: this.#targetChipBadges });
    const under = shootingAidsUnderSvg(aids);
    if (under) {
      const uh = document.createElementNS(SVGNS, 'g');
      uh.innerHTML = under;
      const first = svg.querySelector('g.unit');
      if (uh.firstElementChild) {
        if (first?.parentNode) first.parentNode.insertBefore(uh.firstElementChild, first);
        else this.#drawRoot(svg).appendChild(uh.firstElementChild);
      }
    }
    // board parity #6: the persistent engaged rings + the active fighter's pulsing ER rings under the tokens
    // (PersistentEngagementOverlay z 5, FightController range_visual), the pile-in / consolidate aids over them
    const eu = engagementUnderSvg(persistentEngagementRings(this.state), this.session.phase === F.Phase.FIGHT ? fighterEngagementRings(this.state) : []);
    if (eu) {
      const eh = document.createElementNS(SVGNS, 'g');
      eh.innerHTML = eu;
      const first = svg.querySelector('g.unit');
      if (eh.firstElementChild) {
        if (first?.parentNode) first.parentNode.insertBefore(eh.firstElementChild, first);
        else this.#drawRoot(svg).appendChild(eh.firstElementChild);
      }
    }
    this.#fightMoveLayer();
    // board parity #7: the 12" envelope under the tokens; trajectories / min roll and the charge arrows over them
    const ca = this.#chargeAids();
    if (ca.under) {
      const ch = document.createElementNS(SVGNS, 'g');
      ch.innerHTML = ca.under;
      const first = svg.querySelector('g.unit');
      if (ch.firstElementChild) {
        if (first?.parentNode) first.parentNode.insertBefore(ch.firstElementChild, first);
        else this.#drawRoot(svg).appendChild(ch.firstElementChild);
      }
    }
    const sl = this.session.phase === F.Phase.SHOOTING ? shotLines(this.session.ctx, this.state) : null;
    if (sl && sl.key !== this.#shotKey) {
      const seat = this.session.seat || 0;
      this.#shotFx = { key: sl.key, shooter: sl.shooter, start: performance.now(), animate: !seat || seat === Number(this.state.meta?.active_player), lines: sl.lines };
      setTimeout(() => this.#toolOverlays(), SHOT_EFFECT_MS + 50);
    }
    this.#shotKey = sl?.key ?? '';
    const fxAge = this.#shotFx ? performance.now() - this.#shotFx.start : Infinity;
    if (this.#shotFx && fxAge >= SHOT_EFFECT_MS) this.#shotFx = null;
    const over = shootingAidsOverSvg(aids, this.#scale) + (this.#shotFx ? shotEffectSvg(this.#shotFx, fxAge) : '');
    holder.innerHTML = over + ca.over + (this.probeHeld ? losProbeSvg(this.#probeTarget, this.#probeSights) : '') + (this.suggestion ? suggestionOverlaySvg(this.state, this.suggestion.decision, this.#aiHover) : '') + coherencyWarningSvg(coh) + damageFeedbackSvg(this.fx, now) + (this.losHeld ? losOverviewSvg(this.losLines) : '') + measuringTapeSvg(this.tape);
    while (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
    this.opts.board.dataset.measuring = this.tape.measureModeActive ? (this.tape.isMeasuring ? 'line' : 'armed') : '';
    this.opts.board.dataset.los = this.losHeld ? String(this.losLines.length) : '';
  }

  /**
   * Main._on_ai_suggestion_pressed -> AIPlayer.request_suggestion: open (or refresh) the card with what the AI would
   * do for whoever owes the decision now. Pure preview: nothing is dispatched.
   */
  async suggest(focus = ''): Promise<Suggestion | null> {
    if (!this.opts.aiData) return null;
    this.#aiData ??= await this.opts.aiData();
    const drv = this.#driver();
    if (!drv) return null;
    this.suggestion = requestSuggestion(drv, focus);
    this.#aiExpanded = new Set();
    this.#aiHover = null;
    // show_breakdown: every new suggestion resets ReviewStatus (the note stays)
    this.aiReview = { ...this.aiReview, status: REVIEW_HINT, ok: null, files: [] };
    // AISuggestionBreakdownPanel._update_cycle_order: keep the AI's own order while cycling through it
    const mo = (this.suggestion.decision._ai_unit_order ?? {}) as Dict;
    const ids = ((mo.order ?? []) as Dict[]).map((e) => String(e.unit_id ?? ''));
    const acting = String(mo.acting_unit_id ?? '');
    if (mo.focused !== true || !this.#cycle.includes(acting) || ids.length !== this.#cycle.length) this.#cycle = ids;
    this.#suggestionHash = this.#boardStamp();
    if (this.session.ctx) this.#suggestionSig = cardBoardSignature(this.session.ctx, this.state).sig;
    this.render();
    return this.suggestion;
  }

  /**
   * Main._refresh_ai_suggestion_after_action: an action landed while the card is open. Never while a unit is mid-action
   * or the pick set is unchanged (the card stays as drawn); never for another seat's decision (Godot: the AI's own pick,
   * about to act; here also a networked opponent). Otherwise re-ask: the focused unit if it can still act, else the
   * AI's next pick, with "updated after <unit> acted" (meta.refreshed_after).
   */
  /** Changes on every landed action (Godot: PhaseManager.phase_action_taken). */
  #boardStamp(): string {
    return `${this.session.hash}:${this.session.history.length}`;
  }

  #refreshSuggestionAfterAction(): void {
    this.#suggestionHash = this.#boardStamp();
    const ctx = this.session.ctx;
    if (!ctx || !this.suggestion || this.#suggestionRefreshing) return;
    const bs = cardBoardSignature(ctx, this.state);
    const seat = Number(this.session.seat ?? 0);
    // the AI's own pick (it is about to act on it), or an online opponent's decision: the card stays as drawn
    const other = this.opts.isAiSeat?.(bs.decider) === true || (this.#networked && seat > 0 && bs.decider !== seat);
    if (bs.busy || bs.sig === this.#suggestionSig || other) {
      console.debug(`BoardUI: AI suggestion card kept (${bs.busy ? 'a unit is mid-action' : other ? `P${bs.decider}'s decision is not this board's` : 'same pick set'}; ${bs.sig.slice(0, 80)})`);
      return;
    }
    let focus = String(this.suggestion.meta.focus_unit_id ?? '');
    if (!bs.ids.includes(focus)) focus = ''; // the viewed unit has acted (or left the phase): the AI's next pick
    const last = this.session.history.at(-1) as Dict | undefined;
    const act = ((last?.recorded ?? last?.action ?? {}) as Dict);
    const uid = String(act.actor_unit_id ?? act.unit_id ?? '');
    const uname = uid === '' ? '' : String((this.state.units as Dict | undefined)?.[uid]?.meta?.name ?? uid);
    // Main.gd: "AI suggestion card refreshed (board changed: <sig>), after unit '<id>', focus='<id>'"
    console.info(`BoardUI: AI suggestion card refreshed (board changed: ${bs.sig.slice(0, 80)}), after unit '${uid}', focus='${focus}'`);
    this.#suggestionRefreshing = true;
    void this.suggest(focus).then((sg) => {
      this.#suggestionRefreshing = false;
      if (sg && uname !== '') {
        sg.meta.refreshed_after = uname;
        this.render();
      }
    }, () => {
      this.#suggestionRefreshing = false;
    });
  }

  /** The card's ◀ (-1) / ▶ (+1): the plan for the previous / next unit in the AI's order. */
  cycleSuggestion(step: number): Promise<Suggestion | null> {
    if (this.#cycle.length === 0) return Promise.resolve(this.suggestion);
    const acting = String(this.suggestion?.decision._ai_unit_order?.acting_unit_id ?? '');
    const i = this.#cycle.indexOf(acting);
    const n = this.#cycle.length;
    return this.suggest(this.#cycle[((((i >= 0 ? i : 0) + step) % n) + n) % n]);
  }

  /** The suggestion driver over the current session (its context and live state; the board's dispatch). */
  #driver(): AiDriver | null {
    if (!this.#aiData || !this.session.ctx) return null;
    const d = this.#aiDriver;
    if (d && d.state === (this.session.state as unknown) && d.engine === this.session.ctx) return d;
    this.#aiDriver = suggestionDriver(this.session.ctx, this.session.state, this.#aiData, (a) => {
      const x = this.session.dispatch(stripUi(a)) as unknown as Dict;
      if (x.success) this.#record(a, (x.result ?? {}) as Dict);
      return x;
    });
    return this.#aiDriver;
  }

  /** Online games refuse Accept (AIPlayer.can_accept_suggestion: NetworkManager.is_networked()). */
  get #networked(): boolean {
    return this.session.networked ?? this.session.canUndo === false;
  }

  /** Main._toggle_vision_map_panel / _close_vision_map_panel (closing clears the shading). */
  toggleVisionPanel(open = !this.visionPanel): void {
    this.visionPanel = open;
    if (!open) this.visionMap = null;
    this.render();
  }

  /** VisionMapPanel._on_row_selected: a unit id shades what it sees; '' (the Off row) clears. */
  showVisionFor(unitId: string): void {
    this.visionMap = unitId === '' ? null : new VisionMap(this.state, unitId);
    this.#visionHash = this.session.hash;
    this.render();
  }

  /** The card's close (✕ / Esc): the board overlay goes with it. */
  closeSuggestion(): void {
    this.suggestion = null;
    this.suggestionStatus = '';
    this.render();
  }

  /** The card's "✔ Accept" (AIPlayer.accept_suggestion): carry the suggestion out, then refresh to the next one. */
  async acceptSuggestion(): Promise<boolean> {
    const sg = this.suggestion;
    const drv = this.#driver();
    if (!sg || !drv) return false;
    const r = acceptSuggestion(drv, sg, this.#networked);
    this.error = r.success ? '' : (r.error ?? '');
    await this.suggest();
    this.suggestionStatus = r.success ? `✔ Done: ${r.description}${r.deferred ? ' (answer the re-roll: the planned positions are placed once the move begins)' : ''}` : `✘ ${r.error ?? 'refused'}`;
    this.render();
    this.opts.onChange?.();
    return r.success;
  }

  /**
   * "Good call" / "Bad call" on the card (Main._on_ai_suggestion_save_case -> AISuggestionTestCases.save_case): save the
   * position (.w40ksave + .meta) and the suggestion's case (.json, verdict + note + signature) into ai_test_cases/ (the
   * browser's IndexedDB: storage.ts aiCaseWrite), then show_case_saved. Nothing is dispatched.
   */
  async saveSuggestionCase(verdict: 'good' | 'bad', note = this.aiReview.note.trim()): Promise<{ ok: boolean; id?: string; json_path?: string; save_path?: string; error?: string }> {
    const sg = this.suggestion;
    let result: { ok: boolean; id?: string; json_path?: string; save_path?: string; error?: string };
    try {
      if (!sg) throw new Error('no suggestion to save');
      const built = await buildCase(this.state as Dict, sg.decision, sg.meta, verdict, note, { now: new Date(), gameVersion: this.opts.gameVersion ?? '', gzip: gzipBytes });
      for (const f of built.files) await aiCaseWrite(CASE_DIR + f.name, f.text);
      // print + DebugLogger.info("AI test case saved")
      console.info(`AISuggestionTestCases: saved ${verdict} case ${built.id} (${String(built.case.suggestion)})`, { id: built.id, verdict, signature: built.case.signature });
      result = { ok: true, id: built.id, json_path: `indexeddb://${CASE_DIR}${built.id}.json`, save_path: `indexeddb://${CASE_DIR}${built.id}.w40ksave` };
      this.aiReview = { note: '', status: `Saved test case ${built.id}\n${result.json_path}`, ok: true, files: built.files.map((f) => CASE_DIR + f.name) };
    } catch (e) {
      result = { ok: false, error: e instanceof Error ? e.message : String(e) };
      this.aiReview = { ...this.aiReview, status: `Could not save: ${result.error}`, ok: false };
    }
    console.info(`Main: AI test case save (${verdict}) -> ${JSON.stringify(result)}`);
    this.render();
    return result;
  }

  /** The card's "⬇ Download case files": the last saved case's files, to copy into 40k/tests/ai_cases/. */
  async downloadSuggestionCase(): Promise<number> {
    let n = 0;
    for (const p of this.aiReview.files) {
      const f = await aiCaseRead(p);
      if (!f) continue;
      downloadText(p.slice(CASE_DIR.length), f.text, p.endsWith('.w40ksave') ? 'application/octet-stream' : 'application/json');
      n++;
    }
    return n;
  }

  /** AISuggestionBoardOverlay.summary(): what the overlay draws (actors, targets, moves, goal, the hovered option's preview). */
  suggestionOverlay(): ReturnType<typeof overlaySummary> & { preview: string; preview_unit: string } {
    const d = this.suggestion?.decision ?? {};
    const pv = this.#aiHover ? previewOf(this.state, d, this.#aiHover.ri, this.#aiHover.ci) : null;
    return { ...overlaySummary(this.state, d), preview: pv?.label ?? '', preview_unit: pv?.unitId ?? '' };
  }

  /** The card's breakdown (build_breakdown): `text` = Godot's breakdown_text; everything = true gives full_text (Copy). */
  suggestionBreakdown(everything = false): ReturnType<typeof buildBreakdown> | null {
    return this.suggestion ? buildBreakdown(this.suggestion.decision, this.suggestion.meta, this.#aiExpanded, everything) : null;
  }

  /** AISuggestionBreakdownPanel._cycle_order (the ◀ / ▶ unit order). */
  get suggestionCycle(): readonly string[] {
    return this.#cycle;
  }

  /** toggle_section(key) — the card's links: "dev", "notes_closed", "opt:R:I"; "unit:<id>" asks for that unit's plan. */
  suggestionLink(key: string): void {
    if (key.startsWith('unit:')) {
      void this.suggest(key.slice(5));
      return;
    }
    if (this.#aiExpanded.has(key)) this.#aiExpanded.delete(key);
    else this.#aiExpanded.add(key);
    this.render();
  }

  /** hover_option("opt:R:I") / the pointer leaving it: preview that option on the board (amber), or clear the preview. */
  hoverSuggestionOption(key: string | null): void {
    const m = key ? /^(?:opt:)?(\d+):(\d+)$/.exec(key) : null;
    this.#aiHover = m ? { ri: Number(m[1]), ci: Number(m[2]) } : null;
    this.#toolOverlays();
  }

  /** VisionMapPanel: the unit list (Off + every unit on the board), the legend and the status line. */
  #visionPanelHtml(): string {
    const vm = this.visionMap;
    const sel = vm?.sourceUnitId ?? '';
    const row = (uid: string, label: string, colour: string): string => `<li><button data-ui="vision-unit" data-unit="${esc(uid)}"${uid === sel ? ' aria-pressed="true" class="on"' : ''} style="color:${colour}">${esc(label)}</button></li>`;
    const rows = visionMapUnits(this.state).map((r) => row(r.uid, `P${r.owner} · ${r.name}`, r.owner === 1 ? '#7fb2ff' : '#ff8f80'));
    const status = !vm ? 'Off — pick a unit' : vm.reason !== '' ? vm.reason : `≈${Math.round(vm.seenRatio() * 100)}% of the board in this unit's sight`;
    return `<div id="vision-map-panel"><b>👁 Vision Map</b> <button data-ui="vision-close" id="vision-close" title="Close (clears the shading)">✕</button>
      <div class="hint">Shades every spot the chosen unit can see — any range, terrain only. Pick a unit:</div>
      <ul id="vision-units">${row('', '— Off —', '#333')}${rows.join('')}</ul>
      <div class="legend"><span style="background:rgba(255,107,41,0.6)">&nbsp;&nbsp;&nbsp;</span> Seen by the unit <span style="background:rgba(13,31,140,0.6)">&nbsp;&nbsp;&nbsp;</span> Hidden from the unit</div>
      <div id="vision-status">${esc(status)}</div>
      <small>Ray-cast from each model at ground level; shadow edges follow the terrain exactly. A base edge can still peek out from just inside a shadow.</small></div>`;
  }

  #unitGroup(svg: Element, unitId: string): Element | null {
    return svg.querySelector(`g.unit[data-unit="${cssEsc(unitId)}"]`);
  }

  #mark(targets: string[]): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    const actors = new Set(this.available().actions.map(actionUnit).filter((u) => u !== ''));
    for (const g of Array.from(svg.querySelectorAll('g.unit'))) {
      const id = g.getAttribute('data-unit') ?? '';
      if (actors.has(id)) g.classList.add('can-act');
    }
    if (this.selected) {
      this.#unitGroup(svg, this.selected)?.classList.add('selected');
      for (const c of F.attachedCharacters(this.state, this.selected)) this.#unitGroup(svg, c)?.classList.add('selected');
    }
    for (const t of targets) this.#unitGroup(svg, t)?.classList.add('target');
    for (const h of this.highlights) this.#unitGroup(svg, h)?.classList.add('highlight');
    if (this.opts.windowTaps !== false) for (const h of this.windowTapTargets()) this.#unitGroup(svg, h)?.classList.add('window-target');
    for (const id of this.windowObjectiveTargets()) svg.querySelector(`circle.objective[data-objective="${CSS.escape(id)}"]`)?.classList.add('window-target');
    for (const c of this.chosen) this.#unitGroup(svg, c)?.classList.add('chosen');
    // the calc planner's target (PlannerHooks.target, sel2)
    const plt = this.#planner();
    const tg = plt?.hooks.target?.() ?? null;
    if (plt && tg) this.#unitGroup(svg, plt.unitIdOf(tg))?.classList.add('chosen');
    const fight = this.activeFight();
    if (fight?.target) this.#unitGroup(svg, fight.target)?.classList.add('chosen');
  }

  #cancelBox(): void {
    this.#box = null;
    this.#down = null;
    this.render();
  }

  /** Drop the drag in progress without dispatching (Escape). */
  cancelDrag(): void {
    if (!this.#drag) return;
    this.#lensOff();
    this.#drag = null;
    this.#dragTurn.clear();
    this.#dragLegs = [];
    this.#dragLegState = null;
    this.#down = null;
    if (this.#raf) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
    this.render();
  }

  // ------------------------------------------------------------------ MOVEMENT readouts (move-preview.ts)

  /** A MOVEMENT drag starts: the grabbed model and the move state it is measured on (a unit not moving yet: after its BEGIN_NORMAL_MOVE). */
  #startMovePreview(d: Drag, clicked: string, modelId: string): void {
    const st = this.state;
    const src = clicked || d.unitId;
    const models = ((st.units?.[src]?.models ?? []) as Dict[]).filter((m) => m.alive !== false && m.position);
    const m = models.find((x) => String(x.id) === modelId) ?? models[0];
    if (!m) return;
    d.grab = { src, modelId: String(m.id), from: { x: Number(m.position.x), y: Number(m.position.y) } };
    if (F.activeMove(st, d.unitId)) d.moveState = { state: st, ctx: this.session.ctx };
    else {
      const t = this.session.trialState?.([this.#withSkies({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: d.unitId })]);
      d.moveState = t && t.verdict.valid ? { state: t.state, ctx: t.ctx } : null;
    }
  }

  /**
   * ChargeController._update_model_drag for a charge drag (the whole unit or the picked models by (dx, dy)): every
   * moving model's hop is held to what the roll has left (distance + terrain over its staged hops: _clamp_charge_to_budget),
   * then the grabbed model locks to base contact with a target model within 1.5" (SNAP_ZONE_INCHES) and lets go 2"
   * (SNAP_BREAK_INCHES) past the snap point; a snap the budget would cut short is dropped. Sets d.chargeInfo (readout).
   */
  #chargeDragAdjust(d: Drag): void {
    const st = this.state;
    const unitId = d.unitId;
    const hiMv = this.#hiFor(unitId);
    const pend = (hiMv ? { distance: hiMv.distance, targets: hiMv.targets } : st.phase_state?.charge?.pending_charges?.[unitId]) as Dict | undefined;
    const roll = Number(pend?.distance ?? 0);
    if (!(roll > 0)) return;
    const staged = this.#chargeStage?.unitId === unitId ? this.#chargeStage : null;
    const moving = this.#chargeRows(unitId).filter(({ src, m }) => (d.only ? d.only.has(`${src}/${String(m.id)}`) : src === unitId));
    const legs = moving.map(({ key, src, m }) => {
      const origin = { x: Number(m.position.x), y: Number(m.position.y) };
      const cur = staged?.ends[key] ?? origin;
      const spent = this.#chargeSpent(unitId, key, origin);
      return { key, src, m, cur, budget: roll - spent };
    });
    const fits = (dx: number, dy: number): boolean => legs.every((l) => chargeHopInches(st, unitId, l.cur, { x: l.cur.x + dx, y: l.cur.y + dy }) <= l.budget + 0.005);
    const clamp = (dx: number, dy: number): { dx: number; dy: number } => {
      if (fits(dx, dy)) return { dx, dy };
      let lo = 0;
      let hi = 1;
      for (let i = 0; i < 22; i++) {
        const mid = (lo + hi) / 2;
        if (fits(dx * mid, dy * mid)) lo = mid;
        else hi = mid;
      }
      return { dx: dx * lo, dy: dy * lo };
    };
    const raw = { dx: d.dx, dy: d.dy };
    let at = clamp(raw.dx, raw.dy);
    // the magnetic base-to-base snap of the grabbed model (ChargeController._calculate_snap_to_base_contact)
    const grab = legs.find((l) => l.key === d.chargeKey) ?? legs[0];
    const targets = ((pend?.targets ?? []) as unknown[]).map(String);
    const inch = (m: Dict, x: number, y: number): never => ({ ...m, position: { x: x / 40, y: y / 40 } }) as never;
    if (grab) {
      if (d.chargeSnap && Math.hypot(raw.dx - d.chargeSnap.dx, raw.dy - d.chargeSnap.dy) > 2 * 40) d.chargeSnap = null;
      if (!d.chargeSnap) {
        const p = { x: grab.cur.x + at.dx, y: grab.cur.y + at.dy };
        // ChargeController._calculate_snap_to_base_contact: every target model within the snap zone is a candidate; one
        // whose contact spot is out of reach, or would overlap another model / a wall (_check_position_would_overlap:
        // the charge group's staged models at their staged spots), is skipped; the closest spot to the cursor wins.
        // (Before: only the nearest target model was tried, without the overlap check, so a snap could lock onto a spot
        // the drop then refuses — cf_g01 seq 535, the Mek's Heroic Intervention next to Warbikers B.)
        const stagedAt = new Map<string, { x: number; y: number }>();
        for (const { key, src, m } of this.#chargeRows(unitId)) if (staged?.ends[key]) stagedAt.set(`${src}/${String(m.id)}`, staged.ends[key]);
        let best: { want: { dx: number; dy: number }; dist: number; tid: string } | null = null;
        for (const tid of targets) for (const tm of ((st.units?.[tid]?.models ?? []) as Dict[])) {
          if (tm.alive === false || !tm.position) continue;
          const gap = modelDistance(inch(grab.m, p.x, p.y), inch(tm, Number(tm.position.x), Number(tm.position.y)));
          if (!(gap <= 1.5 && gap > 0.01)) continue;
          // walk the grabbed base along the line to the target model's centre until the bases touch, then back it off to
          // where the validator's overlap test passes (charge-aids snapToBaseContact)
          const q = snapToBaseContact(grab.m, p, tm);
          const want = { dx: q.x - grab.cur.x, dy: q.y - grab.cur.y };
          const c = clamp(want.dx, want.dy);
          if (Math.abs(c.dx - want.dx) >= 0.01 || Math.abs(c.dy - want.dy) >= 0.01) continue;
          if (snapSpotOverlaps(this.session.ctx, st, grab.src, grab.m, q, stagedAt)) continue;
          const dist = Math.hypot(q.x - p.x, q.y - p.y);
          if (!best || dist < best.dist) best = { want, dist, tid };
        }
        if (best) d.chargeSnap = { ...best.want, target: best.tid };
      }
      if (d.chargeSnap) at = { dx: d.chargeSnap.dx, dy: d.chargeSnap.dy };
    }
    d.dx = at.dx;
    d.dy = at.dy;
    if (grab) {
      const origin = { x: Number(grab.m.position.x), y: Number(grab.m.position.y) };
      const end = { x: grab.cur.x + at.dx, y: grab.cur.y + at.dy };
      // the hops already made plus this one (row 47), each with its terrain penalty
      const path = this.#chargePath(unitId, grab.key, origin, end);
      let used = 0;
      let straight = 0;
      for (let i = 1; i < path.length; i++) {
        used += chargeHopInches(st, unitId, path[i - 1], path[i]);
        straight += Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y) / 40;
      }
      d.chargeInfo = { at: end, roll, used, terrain: Math.max(0, used - straight) };
    }
  }

  /** Measure the grabbed model at the pointer; clamps the drag (d.dx / d.dy) to what it can still reach. */
  /** MovementController._snap_to_grid: Ctrl held while dragging puts the carried model on the 0.5" grid. */
  #snapDrag(d: Drag, ctrl: boolean): void {
    if (!ctrl || d.kind !== 'move' || !d.grab) return;
    const at = F.snapHalfInch({ x: d.grab.from.x + d.dx, y: d.grab.from.y + d.dy });
    d.dx = at.x - d.grab.from.x;
    d.dy = at.y - d.grab.from.y;
  }

  #measure(d: Drag): void {
    if (d.kind === 'charge' || d.kind === 'hi') {
      this.#chargeDragAdjust(d);
      return;
    }
    if (d.kind === 'PILE_IN' || d.kind === 'CONSOLIDATE') {
      // FightController._update_model_drag_pile_in: locked models stay, the drag holds inside the cap, a single model snaps
      if (d.only0 === undefined) d.only0 = d.only;
      const fk = d.kind;
      const legal = (ddx: number, ddy: number, o: ReadonlySet<string> | null): boolean => this.#trial(fk, d.unitId, ddx, ddy, o).valid;
      const adj = fightDragAdjust(this.session.ctx, this.state, d.unitId, d.kind === 'PILE_IN' ? 'pile_in' : 'consolidate', null, d.dx, d.dy, d.only0, null, legal);
      d.dx = adj.dx;
      d.dy = adj.dy;
      d.only = adj.only;
      d.fightAdj = adj;
      this.fightDrag = adj;
      return;
    }
    if (!d.grab || !d.moveState) return;
    const g = d.grab;
    // after SHIFT corners the leg measures from the last corner, on the state staged up to it
    const leg = this.#dragLegs.at(-1);
    if (leg && this.#dragLegState && !d.group) {
      try {
        d.preview = movePreview({ clamp: this.dragClamp, ctx: this.#dragLegState.ctx, state: this.#dragLegState.state, unitId: d.unitId, sourceUnitId: g.src, modelId: g.modelId, from: { x: g.from.x + leg.dx, y: g.from.y + leg.dy }, cursor: { x: g.from.x + d.dx, y: g.from.y + d.dy }, single: d.only !== null && d.only.size === 1 });
      } catch (err) {
        d.preview = null;
        console.warn('[board] move preview failed', err);
        return;
      }
      d.dx = d.preview.dest.x - g.from.x;
      d.dy = d.preview.dest.y - g.from.y;
      return;
    }
    if (d.group && d.only) {
      // MovementController._clamp_group_drag_vector: the formation stops at the tightest member's budget
      d.groupPreview = groupDragPreview(d.moveState.state, d.unitId, [...d.only], d.dx, d.dy);
      d.dx = d.groupPreview.dx;
      d.dy = d.groupPreview.dy;
    }
    try {
      d.preview = movePreview({ clamp: this.dragClamp, ctx: d.moveState.ctx, state: d.moveState.state, unitId: d.unitId, sourceUnitId: g.src, modelId: g.modelId, from: g.from, cursor: { x: g.from.x + d.dx, y: g.from.y + d.dy }, single: d.only !== null && d.only.size === 1 });
    } catch (err) {
      d.preview = null;
      console.warn('[board] move preview failed', err);
      return;
    }
    d.dx = d.preview.dest.x - g.from.x;
    d.dy = d.preview.dest.y - g.from.y;
  }

  /** MovementController._show_er_overlay: while the selected unit's move is under way (begun, not confirmed), the enemy engagement-range rings. */
  #erOverlay(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.session.phase !== F.Phase.MOVEMENT || !this.selected) return;
    const unit = F.actingUnit(this.state, this.selected);
    const mv = F.activeMove(this.state, unit);
    if (!mv || mv.completed) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = engagementRingsSvg(engagementRings(this.state, unit));
    const g = holder.firstElementChild;
    if (!g) return;
    // under the unit tokens, so they stay clickable and readable
    const units = svg.querySelector('g.units');
    if (units) units.before(g);
    else this.#drawRoot(svg).appendChild(g);
  }

  /** MovementController._show_confirmed_movement_paths: the unit whose move the last user step confirmed, original -> final positions, fading out. */
  #trails(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.session.phase !== F.Phase.MOVEMENT) return;
    const from = this.#steps.length ? this.#steps[this.#steps.length - 1] : -1;
    if (from < 0) return;
    const confirmed = this.session.history.slice(from).map((h) => h.action).filter((a) => a.type === 'CONFIRM_UNIT_MOVE');
    const unit = String(confirmed[confirmed.length - 1]?.actor_unit_id ?? '');
    if (unit === '') return;
    const owner = Number(this.state.units?.[unit]?.owner ?? 0);
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = confirmedPathsSvg(confirmedPaths(this.state, unit), (DEFAULT_COLORS as Dict)[owner]?.fill ?? '#ffd24a');
    const g = holder.firstElementChild;
    if (g) {
      g.setAttribute('data-unit', unit);
      this.#drawRoot(svg).appendChild(g);
    }
  }

  /** The ruler / range circle / coherency / readout overlay (one at a time). */
  #overlay(p: MovePreview | null, d: Drag | null = null): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.move-preview')?.remove();
    svg.querySelector('g.group-readout')?.remove();
    if (!p) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = movePreviewSvg(p);
    const g = holder.firstElementChild;
    if (g) this.#drawRoot(svg).appendChild(g);
    // group drag (MovementController._update_group_drag): Group Max Used / Min Left, "k of N models can be placed here"
    const gp = d?.group ? d.groupPreview : null;
    if (!gp || !d?.only) return;
    const n = d.only.size;
    const ok = d.verdict === null || d.verdict.valid ? n : (d.placeable?.size ?? 0);
    const lines: Array<[string, string]> = [[`Group: ${n} models`, '#1a1a1a'], [`Group Max Used: ${gp.maxUsedInches.toFixed(1)}"`, '#1a1a1a']];
    if (gp.minLeftInches !== null) lines.push([`Group Min Left: ${Math.max(0, gp.minLeftInches).toFixed(1)}"`, '#1a1a1a']);
    if (ok < n) lines.push([ok === 0 ? 'No model can be placed here' : `${ok} of ${n} models can be placed here`, ok === 0 ? '#e01e1e' : '#ff8c00']);
    const x = p.dest.x + 30;
    let y = p.dest.y - 90 - 28 * lines.length; // above the ghost's engine reason (drawn 40px over the unit's first model)
    const out = [`<g class="group-readout" data-count="${n}" data-placeable="${ok}" data-clamped="${gp.clamped}" data-max-used="${gp.maxUsedInches.toFixed(1)}" data-min-left="${gp.minLeftInches === null ? '' : gp.minLeftInches.toFixed(1)}" pointer-events="none" font-family="sans-serif" font-size="24" font-weight="700" paint-order="stroke" stroke="#fff" stroke-width="5">`];
    for (const [t, c] of lines) {
      out.push(`<text x="${x}" y="${y}" fill="${c}">${esc(t)}</text>`);
      y += 28;
    }
    out.push('</g>');
    holder.innerHTML = out.join('');
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** MovementController._update_drag_box_visual / _update_drag_box_preview: the box and rings on the models inside it. */
  #boxOverlay(): void {
    const svg = this.opts.board.querySelector('svg');
    const b = this.#box;
    if (!svg) return;
    svg.querySelector('g.select-box')?.remove();
    if (!b) return;
    const u = this.#groupable();
    const keys = u ? F.modelsInBox(this.state, u, { x: b.x0, y: b.y0 }, { x: b.x1, y: b.y1 }) : [];
    const x = Math.min(b.x0, b.x1), y = Math.min(b.y0, b.y1);
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = `<g class="select-box" data-count="${keys.length}" pointer-events="none"><rect x="${x}" y="${y}" width="${Math.abs(b.x1 - b.x0)}" height="${Math.abs(b.y1 - b.y0)}" fill="#3399ff" fill-opacity="0.12" stroke="#3399ff" stroke-width="3" stroke-dasharray="10 6"/>${this.#ringsSvg(keys, '#3399ff')}</g>`;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /** Selection rings (MovementController._create_selection_ring_indicator) around the given models. */
  #ringsSvg(keys: readonly string[], colour: string): string {
    const out: string[] = [];
    for (const k of keys) {
      const i = k.lastIndexOf('/');
      const m = ((this.state.units?.[k.slice(0, i)]?.models ?? []) as Dict[]).find((q) => String(q.id) === k.slice(i + 1));
      if (!m?.position) continue;
      const r = (Number(m.base_mm ?? 32) / 2) * (40 / 25.4) + 6;
      out.push(`<circle class="group-ring" data-key="${esc(k)}" cx="${Number(m.position.x)}" cy="${Number(m.position.y)}" r="${r.toFixed(1)}" fill="none" stroke="${colour}" stroke-width="4"/>`);
    }
    return out.join('');
  }

  /** The multi-selection's rings (yellow, MovementController selection_indicators). */
  #groupRings(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.group.size === 0) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = `<g class="group-select" data-unit="${esc(this.groupUnit)}" data-count="${this.group.size}" pointer-events="none">${this.#ringsSvg([...this.group], '#ffd400')}</g>`;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  #ghost(unitId: string, dx: number, dy: number, v: Verdict | null, only: ReadonlySet<string> | null = null, placeable: ReadonlySet<string> | null = null): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg) return;
    svg.querySelector('g.ghost')?.remove();
    const srcs = [unitId, ...F.attachedCharacters(this.state, unitId)].map((id) => this.#unitGroup(svg, id)).filter((x): x is Element => x !== null);
    if (srcs.length === 0) return;
    const g = document.createElementNS(SVGNS, 'g');
    const state = v === null ? 'pending' : v.valid ? 'legal' : 'illegal';
    g.setAttribute('class', `ghost ${state}`);
    g.setAttribute('data-unit', unitId);
    g.setAttribute('data-valid', v === null ? '' : String(v.valid));
    g.setAttribute('transform', `translate(${dx} ${dy})`);
    g.setAttribute('pointer-events', 'none');
    const colour = state === 'illegal' ? '#e01e1e' : state === 'legal' ? '#1ea84a' : '#888';
    for (const src of srcs)
      for (const m of Array.from(src.querySelectorAll('g.model'))) {
        const key = `${src.getAttribute('data-unit') ?? ''}/${m.getAttribute('data-model') ?? ''}`;
        if (only && !only.has(key)) continue;
        const c = m.cloneNode(true) as SVGGElement;
        c.querySelector('g.marks')?.remove(); // the token's markers (wounds, badges) are not the ghost's
        // a Q/E turn during the drag: the ghost's base turns with it
        const turn = this.#dragTurn.get(key);
        if (turn !== undefined && turn !== 0) {
          const shape = c.querySelector('ellipse,rect,circle');
          const was = /rotate\(([-\d.e]+)\)/.exec(shape?.getAttribute('transform') ?? '');
          shape?.setAttribute('transform', `rotate(${((was ? Number(was[1]) : 0) + (turn * 180) / Math.PI).toFixed(2)})`);
          c.setAttribute('data-turn', ((turn * 180) / Math.PI).toFixed(0));
        }
        c.removeAttribute('data-model');
        c.setAttribute('class', 'ghost-model');
        // a partial group drop: each ghost shows its own fate (green placed / red stays behind)
        const mc = placeable && placeable.size > 0 ? (placeable.has(key) ? '#1ea84a' : '#e01e1e') : colour;
        if (placeable && placeable.size > 0) c.setAttribute('data-placeable', String(placeable.has(key)));
        for (const s of Array.from(c.querySelectorAll('circle,ellipse,rect'))) {
          s.setAttribute('fill', mc);
          s.setAttribute('fill-opacity', '0.45');
          s.setAttribute('stroke', mc);
          s.setAttribute('stroke-width', '3');
          s.removeAttribute('stroke-dasharray');
        }
        g.appendChild(c);
      }
    // SHIFT corners: the path from the carried model's start through each corner to the ghost
    const dg = this.#drag;
    if (this.#dragLegs.length > 0 && dg?.grab) {
      const o = dg.grab.from;
      const pts = [{ x: o.x, y: o.y }, ...this.#dragLegs.map((l) => ({ x: o.x + l.dx, y: o.y + l.dy })), { x: o.x + dx, y: o.y + dy }];
      const wp = document.createElementNS(SVGNS, 'g');
      wp.setAttribute('class', 'drag-waypoints');
      wp.setAttribute('data-count', String(this.#dragLegs.length));
      wp.setAttribute('transform', `translate(${-dx} ${-dy})`);
      wp.innerHTML = `<polyline points="${pts.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(' ')}" fill="none" stroke="#ffd400" stroke-width="3" stroke-dasharray="8 5"/>${pts.slice(1, -1).map((q) => `<circle class="waypoint" cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="7" fill="#ffd400" stroke="#222" stroke-width="2"/>`).join('')}`;
      g.appendChild(wp);
    }
    if (v && !v.valid) {
      const first = srcs[0].querySelector('g.model') as SVGGElement | null;
      const t = /translate\(([-\d.]+)[ ,]+([-\d.]+)\)/.exec(first?.getAttribute('transform') ?? '');
      const text = document.createElementNS(SVGNS, 'text');
      text.setAttribute('class', 'ghost-reason');
      text.setAttribute('x', String(t ? Number(t[1]) : 0));
      text.setAttribute('y', String(t ? Number(t[2]) - 40 : 0));
      text.setAttribute('font-family', 'sans-serif');
      text.setAttribute('font-size', '26');
      text.setAttribute('font-weight', '700');
      text.setAttribute('fill', '#e01e1e');
      text.setAttribute('stroke', '#fff');
      text.setAttribute('stroke-width', '5');
      text.setAttribute('paint-order', 'stroke');
      text.textContent = v.reason.length > 90 ? `${v.reason.slice(0, 88)}…` : v.reason;
      text.setAttribute('data-reason', v.reason);
      g.appendChild(text);
    }
    this.#drawRoot(svg).appendChild(g);
  }

  /** The placed unit's formation at the pointer: green / red (+ the engine's reason). */
  #placementGhost(): void {
    const svg = this.opts.board.querySelector('svg');
    const at = this.#placeAt;
    if (!svg || !at || !this.placing) return;
    svg.querySelector('g.ghost')?.remove();
    const unit = this.state.units?.[this.placing];
    if (!unit) return;
    const v = at.verdict;
    const st = v === null ? 'pending' : v.valid ? 'legal' : 'illegal';
    const colour = st === 'illegal' ? '#e01e1e' : st === 'legal' ? '#1ea84a' : '#888';
    const pos = this.placingReinforcement() ? arrivalPositions(this.state, this.placing, at.x, at.y, this.#arrivalFacing(), this.#placementTypeFor()) : formationPositions(this.state, this.placing, at.x, at.y);
    const parts: string[] = [];
    if (this.placingReinforcement()) {
      // the no-go discs: 8" (edge to edge) around every enemy model, 12" around Omni-scramblers (Godot's reserves overlay)
      for (const b of reinforcementExclusionBubbles(this.state as never, this.placing)) {
        parts.push(`<circle class="exclusion" data-kind="${esc(b.kind)}" cx="${b.center.x}" cy="${b.center.y}" r="${b.radius_px}" fill="#e01e1e" fill-opacity="0.035" stroke="#e01e1e" stroke-opacity="0.3" stroke-width="2"/>`);
      }
    }
    const facing = this.placingReinforcement() ? (this.#arrivalFacing() * 180) / Math.PI : 0;
    (unit.models as Dict[]).forEach((m, i) => {
      if (m.alive === false || !pos[i]) return;
      parts.push(`<g class="ghost-model" transform="translate(${pos[i].x} ${pos[i].y})${facing ? ` rotate(${Math.round(facing * 100) / 100})` : ''}">${baseShape(baseView(m), `fill="${colour}" fill-opacity="0.45" stroke="${colour}" stroke-width="3"`)}</g>`);
    });
    if (v && !v.valid) {
      const reason = v.reason.length > 90 ? `${v.reason.slice(0, 88)}…` : v.reason;
      parts.push(`<text class="ghost-reason" data-reason="${esc(v.reason)}" x="${at.x}" y="${at.y - 60}" font-family="sans-serif" font-size="26" font-weight="700" fill="#e01e1e" stroke="#fff" stroke-width="5" paint-order="stroke" text-anchor="middle">${esc(reason)}</text>`);
    }
    const g = document.createElementNS(SVGNS, 'g');
    g.setAttribute('class', `ghost placement ${st}`);
    g.setAttribute('data-unit', this.placing);
    g.setAttribute('data-valid', v === null ? '' : String(v.valid));
    g.setAttribute('pointer-events', 'none');
    g.innerHTML = parts.join('');
    this.#drawRoot(svg).appendChild(g);
  }

  /**
   * Orks, COMMAND phase (CommandController._setup_waaagh_subsection / _setup_plant_waaagh_banner_subsection):
   * WAAAGH! (the 11e text, CALL DA WAAAGH! / DA BOSS IS WATCHIN' — WAAAGH AGAIN! / WAAAGH! IS ACTIVE) and
   * PLANT DA WAAAGH! BANNER (one button per eligible unit; the units are ringed on the board). '' when not an Ork turn.
   */
  #orkCommandHtml(av: AvailableActions): string {
    const st = this.state;
    if (av.phase !== F.Phase.COMMAND) return '';
    const player = Number(st.meta?.active_player ?? 0);
    if (this.session.seat && this.session.seat !== player) return '';
    const call = av.actions.find((a) => a.type === 'CALL_WAAAGH');
    const banners = av.actions.filter((a) => a.type === 'PLANT_WAAAGH_BANNER');
    const active = orks.orkArmyRules.isWaaaghActive(st, player);
    if (!call && banners.length === 0 && !active) return '';
    const first = orks.orkArmyRules.isWaaaghAvailable(st, player);
    const out: string[] = [`<div id="ork-waaagh" data-player="${player}" data-active="${active}" data-available="${!!call}">`];
    out.push(`<b class="ork-head">WAAAGH!</b><div class="hint" id="waaagh-description">${esc(Number(st.meta?.edition ?? 11) >= 11 ? WAAAGH_TEXT_11E : WAAAGH_TEXT_10E)}</div>`);
    if (active) out.push('<div id="waaagh-active" class="good"><b>WAAAGH! IS ACTIVE</b></div>');
    else if (call) {
      const idx = this.#buttons.push(call) - 1;
      out.push(first
        ? `<button data-ui="act" data-idx="${idx}" data-action-type="CALL_WAAAGH" id="call-waaagh" title="${esc(`Declare a Waaagh! — all Ork units gain ${orks.orkArmyRules.waaaghEffectsSummary()}`)}">CALL DA WAAAGH!</button>`
        : `<button data-ui="act" data-idx="${idx}" data-action-type="CALL_WAAAGH" id="boss-watchin-waaagh" title="Bully Boyz: call a Waaagh! a second time this battle — only Warboss, Nobz and Meganobz units gain the effects">DA BOSS IS WATCHIN' — WAAAGH AGAIN!</button>`);
    }
    if (banners.length) {
      out.push(`<div id="plant-banner"><b class="ork-head">PLANT DA WAAAGH! BANNER</b><div class="hint">${esc(BANNER_TEXT)}</div>`);
      for (const a of banners) {
        const uid = String(a.unit_id ?? '');
        const name = String(st.units?.[uid]?.meta?.name ?? uid);
        out.push(`<button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="PLANT_WAAAGH_BANNER" data-unit="${esc(uid)}" title="${esc(`Plant the Waaagh! Banner with ${name}`)}">Plant Banner: ${esc(name)}</button> `);
      }
      out.push('</div>');
    }
    out.push('</div>');
    return out.join('');
  }

  /**
   * ShootingController._refresh_weapon_tree: one row per weapon (name ×count, keyword hints + stat line,
   * "[Disabled - reason]"), its target ("→ name" / "(Click to Select)"), a per-weapon clear, and Clear for all.
   * Clicking a row picks the weapon: the next target click aims only it. One usable weapon is picked by itself (T5-UX2).
   */
  #weaponTreeHtml(shooter: string, targets: string[], pend: Dict[]): string {
    let rows: WeaponRow[] = [];
    try {
      rows = weaponRows(this.session.ctx, this.state, shooter);
    } catch (err) {
      console.warn('[board] weapon rows failed', err);
      return '';
    }
    if (this.#weaponFor !== shooter) {
      this.#weaponFor = shooter;
      this.selectedWeapon = '';
      this.shootNote = null;
    }
    const assigned = (w: string): string[] => [...new Set(pend.filter((p) => String(p.weapon_id) === w).map((p) => String(p.target_unit_id)))];
    const letters = this.#targetChipLetters();
    // LOS-VISIBILITY: the bearers that will sit the shot out (range / line of sight)
    let blocked: ReturnType<typeof F.blockedBearersNotice> = [];
    try {
      blocked = targets.length || pend.length ? F.blockedBearersNotice(this.session.ctx, this.state, shooter, rows) : [];
    } catch (err) {
      console.warn('[board] blocked bearers failed', err);
    }
    const blockedTip = new Map(blocked.map((b) => [b.weaponId, b.tooltip]));
    const usable = rows.filter((r) => !r.disabled);
    if (this.selectedWeapon && !usable.some((r) => r.weapon_id === this.selectedWeapon)) this.selectedWeapon = '';
    if (!this.selectedWeapon && usable.length === 1 && assigned(usable[0].weapon_id).length === 0 && targets.length > 0) this.selectedWeapon = usable[0].weapon_id;
    const out: string[] = [`<div id="weapon-tree" data-shooter="${esc(shooter)}" data-selected="${esc(this.selectedWeapon)}"><b>Weapons</b> <span class="hint">pick one, then click a target (or click a target for every weapon)</span>`];
    for (const r of rows) {
      const range = r.is_melee || Number(r.range) === 0 ? 'Melee' : `${String(r.range)}"`;
      const stat = `${r.bonus_hints.length ? `[${r.bonus_hints.join(', ')}] ` : ''}${range} A:${r.attacks_raw} ${r.is_melee ? 'WS' : 'BS'}:${String(r.skill)}+ S:${String(r.strength)} AP:${String(r.ap)} D:${r.damage_raw}`;
      const tg = assigned(r.weapon_id);
      // _refresh_weapon_row_split_text: "3→[A] Boyz, 2→[B] Nobz", tinted with the chip colour (one target)
      const slice = r.disabled || !tg.length ? null : F.weaponSliceText(this.state, r.weapon_id, letters, (t) => this.#name(t));
      const target = r.disabled ? esc(r.disable_reason) : slice ? esc(slice.text) : targets.length ? '(Click to Select)' : '';
      const sel = this.selectedWeapon === r.weapon_id;
      // ShootingController's weapon Tree: the weapon in column 0, its target ("→ name" / "(Click to Select)") in column 1,
      // so the target never wraps onto a line of its own; the stat line under both (inline styles: every host).
      // WeaponKeywordIcons: the keyword badge strip + its tooltip; the green tint of a usable Pistol / Assault weapon
      const kw = F.weaponKeywordBadges(r);
      const badges = kw.badges.length ? `<span class="kw-badges" data-keywords="${esc(kw.badges.map((b) => b.label).join(' '))}">${kw.badges.map((b) => `<span class="kw-badge" data-kw="${b.key}" style="display:inline-block;min-width:16px;padding:0 2px;margin-right:2px;border-radius:3px;background:${b.color};color:#fff;font-size:10px;font-weight:bold;text-align:center;line-height:16px">${b.label}</span>`).join('')}</span> ` : '';
      const tint = F.weaponRowTinted(this.state, shooter, r);
      out.push(`<div class="weapon-row${sel ? ' on' : ''}" data-weapon="${esc(r.weapon_id)}" data-disabled="${r.disabled}" data-assigned="${esc(tg.join(','))}"${tint ? ' data-tint="usable"' : ''} style="display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto;align-items:center;column-gap:6px${tint ? ';background:rgba(51,102,51,0.3)' : ''}"><button data-ui="weapon" data-weapon="${esc(r.weapon_id)}"${r.disabled ? ' disabled' : ''}${sel ? ' class="on"' : ''}${kw.tooltip ? ` title="${esc(kw.tooltip)}"` : ''} style="justify-self:start;max-width:100%;overflow-wrap:anywhere">${badges}${esc(r.name)}  ×${r.count}</button><span class="weapon-target"${blockedTip.has(r.weapon_id) ? ` title="${esc(blockedTip.get(r.weapon_id) ?? '')}"` : ''} style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis${slice ? `;color:${slice.color}` : ''}">${target}</span>${tg.length ? `<button data-ui="clear-weapon" data-weapon="${esc(r.weapon_id)}" title="Clear ${esc(r.name)}">✕</button>` : '<span></span>'}<div class="weapon-stats hint" style="grid-column:1 / -1">${esc(stat)}</div></div>`);
    }
    if (blocked.length) out.push(`<div id="BlockedBearersPanel" style="margin:4px 0;padding:4px 6px;border:1px solid #8a4b3a;border-radius:6px"><b style="color:#ff8866">⚠ NOT EVERY MODEL CAN SHOOT</b>${blocked.map((b) => `<div class="blocked-row" data-weapon="${esc(b.weaponId)}"><div style="color:#ffb347">${esc(b.line)}</div><div style="color:#cca090;padding-left:1em">${esc(b.detail)}</div></div>`).join('')}</div>`);
    // ⚔ FORECAST (the hovered / picked weapon) and ⚔ COMBINED FORECAST (every assignment), P3-114
    const fw = this.#hoverWeapon && rows.some((r) => r.weapon_id === this.#hoverWeapon) ? this.#hoverWeapon : this.selectedWeapon;
    this.#forecastWeapon = fw;
    this.#forecastShooter = shooter;
    this.#forecastPending = pend.length > 0;
    const { card, combined } = this.#forecastFor(shooter, fw, pend.length > 0);
    // the ⚔ FORECAST sits in its own slot: a weapon-row hover swaps only this slot (#swapForecast), never the panel
    out.push(`<div id="forecast-slot" style="display:contents">${this.#damagePreviewHtml(card)}</div>`);
    if (combined) {
      out.push(`<div id="AggregatePreviewPanel" style="margin:4px 0;padding:4px 6px;border:1px solid #2e4a6b;border-radius:6px"><b style="color:#6699cc">⚔ COMBINED FORECAST</b>${combined.targets.map((t) => `<div class="agg-target" data-target="${esc(t.id)}"><b style="color:#cc8888">${esc(t.name)}</b>  <span style="color:#888">(${esc(t.def)})</span>${t.weapons.map((w) => `<div style="color:#b0b0b0;padding-left:0.5em">${esc(w)}</div>`).join('')}<div style="color:#ff8866;padding-left:0.5em"><b>${esc(t.total)}</b></div></div>`).join('')}${combined.grand ? `<div style="color:#ff8866;border-top:1px solid #666"><b>${esc(combined.grand)}</b></div>` : ''}</div>`);
    }
    if (pend.length) out.push(`<button data-ui="clear-assignments" id="clear-assignments">Clear</button>`);
    // T5-UX4 "Undo Last": the most recent weapon assignment (disabled with nothing to undo)
    if (targets.length > 0 || pend.length) out.push(` <button data-ui="undo-assignment" id="undo-last-assignment" title="Remove the most recent weapon assignment"${this.#undoEntry() ? '' : ' disabled'}>Undo Last</button>`);
    // AutoTargetContainer: "Same target for all: Apply to N Remaining Weapons" after a weapon-tree commit
    const ap = this.#applyState();
    const remaining = ap.visible && ap.target !== '' && targets.includes(ap.target) ? F.applyToAllCount(this.session.ctx, this.state, shooter) : 0;
    if (remaining > 0) out.push(`<div id="AutoTargetContainer" data-target="${esc(ap.target)}"><span class="hint">Same target for all:</span> <button data-ui="apply-all" id="ApplyToAllButton" title="Aim every weapon not aimed yet at ${esc(this.#name(ap.target))}">Apply to ${remaining} Remaining Weapons</button></div>`);
    if (this.shootNote) out.push(`<div id="shoot-note" class="${this.shootNote.tone === 'warn' ? 'bad' : 'hint'}" data-tone="${esc(this.shootNote.tone)}">${esc(this.shootNote.text)}</div>`);
    out.push('</div>');
    return out.join('');
  }

  /** the ⚔ FORECAST / ⚔ COMBINED FORECAST of `shooter` with `fw` the previewed weapon (memoised per state and weapon) */
  #forecastFor(shooter: string, fw: string, pending: boolean): { card: F.ForecastCard | null; combined: ReturnType<typeof F.combinedForecast> } {
    const fkey = `${shooter}:${this.session.history.length}:${fw}:${pending}`;
    if (this.#forecastMemo?.key !== fkey) {
      let card: F.ForecastCard | null = null;
      let combined: ReturnType<typeof F.combinedForecast> = null;
      try {
        card = fw ? F.weaponForecastCard(this.session.ctx, this.state, shooter, fw) : null;
        combined = pending ? F.combinedForecast(this.session.ctx, this.state, shooter) : null;
      } catch (err) {
        console.warn('[board] forecast failed', err);
      }
      this.#forecastMemo = { key: fkey, card, combined };
    }
    return this.#forecastMemo;
  }

  /** DamagePreviewPanel: the hovered / picked weapon's forecast card ('' with none) */
  #damagePreviewHtml(card: F.ForecastCard | null): string {
    if (!card) return '';
    const bars = card.bars.map((b) => {
      const bar = F.forecastBar(b.pct);
      return `<div style="font-family:monospace;white-space:pre"><span style="color:${b.color}">${esc(b.label.padEnd(4))} ${b.value.toFixed(1).padStart(4)}</span>  <span style="color:${b.color}">${bar.filled}</span><span style="color:#333">${bar.empty}</span></div>`;
    }).join('');
    return `<div id="DamagePreviewPanel" data-weapon="${esc(card.weaponId)}" data-target="${esc(card.targetId)}" style="margin:4px 0;padding:4px 6px;border:1px solid #6b5a2e;border-radius:6px"><b style="color:#d49761">⚔ FORECAST</b><div><b style="color:#ebe1c7">${esc(card.weapon)}</b> vs <b style="color:#cc8888">${esc(card.target)}</b></div><div><span style="color:#888">DEF:</span> <span style="color:#b0b0b0">${esc(card.def)}</span></div>${bars}<div><b style="color:#ff8866">${card.damage.toFixed(1)} avg damage</b>${card.kills !== null ? `  <span style="color:#d49761">≈${card.kills.toFixed(1)} kills</span>` : ''}</div>${card.tags.length ? `<div style="color:#8888cc">${esc(card.tags.join(', '))}</div>` : ''}</div>`;
  }

  /**
   * A weapon-row hover changed the previewed weapon: swap only the ⚔ FORECAST slot. A whole-panel redraw here replaced
   * the very button under the pointer (a charge target row, a shooter or target button) between the pointer reaching
   * it and the press, so that press was lost (W13 GX-charge-u-no-declare-charge-button-after-a-target)
   */
  #swapForecast(fw: string): void {
    const slot = this.opts.panel.querySelector('#forecast-slot');
    if (!slot || this.#forecastWeapon === null) {
      console.info(`[board] weapon hover '${fw}' kept without a redraw (no forecast on screen)`);
      return;
    }
    const { card } = this.#forecastFor(this.#forecastShooter, fw, this.#forecastPending);
    slot.innerHTML = this.#damagePreviewHtml(card);
    this.#forecastWeapon = fw;
    console.info(`[board] forecast slot swapped to '${fw}' (${card ? card.weapon : 'none'}) without a panel redraw`);
  }

  /**
   * The melee attack assignment dialog while the active fighter's attacks are being assigned: the fighter
   * offers ASSIGN_ATTACKS_UI (activeFight) and may still back out (CANCEL_FIGHTER_SELECTION validates: nothing
   * assigned or resolving yet). One model per activation (Godot builds the dialog once, on the phase's
   * attack_assignment_required); a new fighter or a changed state opens a fresh one.
   */
  #attackDialog(): { model: AttackAssignmentModel; player: number; breakdown: boolean } | null {
    const fight = this.activeFight();
    if (!fight) {
      this.#aad = null;
      return null;
    }
    const st = this.state;
    const player = Number(st.units?.[fight.fighter]?.owner ?? st.meta?.active_player ?? 0);
    if (!this.session.validate({ type: 'CANCEL_FIGHTER_SELECTION', unit_id: fight.fighter, player }).valid) {
      this.#aad = null;
      return null;
    }
    const key = `${fight.fighter}@${this.session.hash}`;
    if (this.#aad?.key !== key) {
      try {
        const targets = fightEligibleMeleeTargets(this.session.ctx, st as never, fight.fighter);
        this.#aad = { key, model: new AttackAssignmentModel(this.session.ctx, st, fight.fighter, targets), player, breakdown: this.#aad?.breakdown ?? false };
      } catch (err) {
        console.warn('[board] attack assignment dialog failed', err);
        this.#aad = null;
      }
    }
    return this.#aad;
  }

  /** The staged pause now (flows.shootingStagePause), null when none or when the engine query fails. */
  #stagePause(): F.ShootingStagePause | null {
    try {
      return F.shootingStagePause(this.session.ctx, this.state);
    } catch (err) {
      console.warn('[board] staged pause query failed', err);
      return null;
    }
  }

  /**
   * Godot's ShootingResolutionDock at a staged pause (ResolutionDockBase._on_stage_paused): the status line,
   * "Roll to Wound ▶" / "Continue to Saving Throws ▶", "Fast Roll ⏩", and a Command Re-roll chip per die
   * (a die already re-rolled shows its new face, locked). The shooter's seat answers; the other sees it.
   */
  #shootStageHtml(p: F.ShootingStagePause): string {
    const s = this.session;
    const mine = !s.seat || s.seat === p.player;
    const ok = (a: Dict): boolean => mine && s.validate(a).valid;
    const btn = (a: Dict, label: string, id: string, extra = ''): string => `<button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="${esc(String(a.type))}" id="${id}"${extra}${ok(a) ? '' : ' disabled'}>${esc(label)}</button>`;
    const out: string[] = [`<div id="shoot-stage" data-stage="${p.stage}" data-player="${p.player}" data-shooter="${esc(p.shooterId)}" data-mine="${mine}" data-reroll="${p.chips.length > 0}"><b>Resolution — ${esc(this.#name(p.shooterId))}</b> <small>${esc(p.progress)}</small>`];
    out.push(`<div id="shoot-stage-status">${esc(p.status)}</div>`);
    if (p.chips.length) {
      out.push(`<div id="shoot-stage-reroll"><span class="hint" id="shoot-stage-reroll-label">${esc(p.rerollLabel)}</span> `);
      for (const c of p.chips) {
        const cls = `die${c.pass === true ? ' pass' : c.pass === false ? ' fail' : ''}${c.rerolled ? ' rerolled' : ''}`;
        if (c.action === null) out.push(`<button class="${cls}" data-die="${c.index}" data-rerolled="true" title="${esc(c.title)}" disabled>${c.value}↻</button>`);
        else out.push(`<button data-ui="act" data-idx="${this.#buttons.push(c.action) - 1}" data-action-type="USE_SHOOTING_REROLL" data-die="${c.index}" class="${cls}" title="${esc(c.title)}"${ok(c.action) ? '' : ' disabled'}>${c.value}</button>`);
      }
      out.push('</div>');
    }
    out.push(`<div id="shoot-stage-buttons">${btn(p.primary.action, p.primary.label, 'shoot-stage-continue')} ${btn(p.fast.action, p.fast.label, 'shoot-stage-fast', ' title="Resolve the rest of this shot with no more pauses"')}</div>`);
    if (!mine) out.push(`<div class="hint">Waiting for Player ${p.player} to continue.</div>`);
    out.push('</div>');
    return out.join('');
  }

  /**
   * ShootingController's GRENADE stratagem: the "Use GRENADE (1 CP) — N units" button (_update_grenade_button_visibility),
   * GrenadeTargetDialog (Step 1: the GRENADES unit — Pick_<uid>; Step 2: an enemy within 8" — Target_<uid>; Back,
   * Cancel) and, after USE_GRENADE_STRATAGEM, GrenadeResultDialog (the 6D6, 4+ = mortal wound, mortal wounds and
   * models destroyed; OK). The active player's seat only.
   */
  #grenadeHtml(): string {
    const s = this.session;
    const st = this.state;
    const active = Number(st.meta?.active_player ?? 0);
    if (s.seat && s.seat !== active) return '';
    const out: string[] = [];
    // the result of the step just made (GrenadeResultDialog), until OK
    const last = s.history[s.history.length - 1];
    if (last && String(last.action.type) === 'USE_GRENADE_STRATAGEM' && this.#grenadeAck !== s.history.length) {
      const gr = ((s.lastResults ?? []).find((x) => x.action.type === 'USE_GRENADE_STRATAGEM')?.result?.grenade_result ?? null) as Dict | null;
      if (gr) {
        const rolls = ((gr.dice_rolls ?? []) as unknown[]).map(Number);
        const mw = Number(gr.mortal_wounds ?? 0);
        const cas = Number(gr.casualties ?? 0);
        out.push(`<div id="grenade-result" style="margin:4px 0;padding:6px;border:1px solid #c47a2c;border-radius:6px"><b style="color:#e8a050">GRENADE</b><div>${esc(this.#name(String(gr.grenade_unit_id ?? '')))} threw a grenade at ${esc(this.#name(String(gr.target_unit_id ?? '')))}</div><div>Roll 6D6 (4+ = mortal wound):</div><div id="grenade-dice">${rolls.map((v) => `<span class="die ${v >= 4 ? 'pass' : 'fail'}" title="Rolled ${v}" style="display:inline-block;min-width:1.6em;text-align:center;margin:1px;border-radius:4px;background:${v >= 4 ? '#3c8a3c' : '#8a3c3c'};color:#fff">${v}</span>`).join('')}</div><div id="grenade-mw"><b>${mw > 0 ? `${mw} mortal wound${mw !== 1 ? 's' : ''} dealt!` : 'No mortal wounds dealt.'}</b></div>${cas > 0 ? `<div id="grenade-cas">${cas} model${cas !== 1 ? 's' : ''} destroyed</div>` : ''}<button data-ui="grenade-ok" id="grenade-ok">OK</button></div>`);
      }
    }
    const offer = F.grenadeOffer(s.ctx, st);
    if (offer === null) {
      this.#grenade = null;
      return out.join('');
    }
    if (this.#grenade === null) {
      out.push(`<div id="grenade"><button data-ui="grenade-open" id="grenade-button" title="GRENADES unit: Roll 6D6, each 4+ = 1 mortal wound to enemy within 8&quot;">${esc(offer.label)}</button></div>`);
      return out.join('');
    }
    const g = this.#grenade;
    const head = `<b style="color:#e8a050">GRENADE</b> <small>Core – Wargear Stratagem (1 CP)</small><div id="grenade-cp">CP Available: ${offer.cp}</div><div class="hint">Select a GRENADES unit, then an enemy within 8". Roll 6D6: each 4+ = 1 mortal wound.</div>`;
    const rows: string[] = [];
    let step = 'Step 1: Select GRENADES unit';
    let back = false;
    if (g.unit === '' || !offer.units.some((u) => u.id === g.unit)) {
      for (const u of offer.units) rows.push(`<button data-ui="grenade-unit" data-unit="${esc(u.id)}" id="Pick_${esc(u.id)}">${esc(u.name)}</button>`);
    } else {
      const targets = F.grenadeTargets(s.ctx, st, g.unit);
      back = true;
      if (targets.length === 0) step = 'No enemy units within 8" of this unit!';
      else {
        step = 'Step 2: Select enemy target (within 8")';
        for (const t of targets) {
          const ok = s.validate(t.action).valid;
          rows.push(`<button data-ui="grenade-throw" data-idx="${this.#buttons.push(t.action) - 1}" data-action-type="USE_GRENADE_STRATAGEM" data-target="${esc(t.id)}" id="Target_${esc(t.id)}"${ok ? '' : ' disabled'}>${esc(t.name)} (${t.models} model${t.models !== 1 ? 's' : ''})</button>`);
        }
      }
    }
    out.push(`<div id="grenade-dialog" data-step="${back ? 2 : 1}" data-unit="${esc(g.unit)}" style="margin:4px 0;padding:6px;border:1px solid #c47a2c;border-radius:6px">${head}<div id="grenade-step"><b>${esc(step)}</b></div><div id="grenade-list">${rows.join(' ')}</div><div>${back ? '<button data-ui="grenade-back" id="grenade-back">Back</button> ' : ''}<button data-ui="grenade-cancel" id="grenade-cancel">Cancel</button></div></div>`);
    return out.join('');
  }

  /**
   * Godot's FightSelectionPanel (FightController._populate_fight_selection_panel): the whose-turn banner, the current
   * subphase, the units by subphase (FIGHTS_FIRST / REMAINING_COMBATS / FIGHTS_LAST, the current one highlighted) and
   * player, a Fight_<uid> button each (disabled: fought, not eligible, or not this seat's pick), the instructions, and
   * p.74's Pass (Unable to Fight).
   */
  #fightSelectHtml(v: F.FightSelectionView): string {
    const s = this.session;
    const mine = !s.seat || s.seat === v.selectingPlayer;
    // _create_selection_turn_style: the banner in the selecting player's colour (blue P1, red P2); the current subphase's header green, the others grey
    const banner = v.selectingPlayer === 1 ? '#2f5fb3' : '#b33a3a';
    const out: string[] = [`<div id="fight-select" data-player="${v.selectingPlayer}" data-mine="${mine}" style="margin:4px 0;padding:4px 0;border-bottom:1px solid #6b5a2e"><div id="fight-select-turn" class="turn p${v.selectingPlayer}" style="background:${banner};color:#fff;text-align:center;padding:4px 6px;border-radius:4px"><b>${esc(v.turnText)}</b></div><div id="fight-select-subphase">${esc(v.subphaseText)}</div><div id="fight-select-units">`];
    for (const sec of v.sections) {
      out.push(`<div class="fight-sub${sec.current ? ' current' : ''}" data-subphase="${esc(sec.name)}"><div class="fight-sub-head" style="color:${sec.current ? '#5fd35f' : '#8a8a8a'}">${esc(F.subphaseName(sec.name))}</div>`);
      for (const g of sec.players) {
        out.push(`<div class="fight-sub-player" data-player="${esc(g.player)}">Player ${esc(g.player)}:`);
        for (const u of g.units) {
          const a = mine ? u.action : null;
          const title = u.fought ? 'Already fought this phase' : !u.eligible ? 'Not eligible to fight now' : !mine ? `Player ${v.selectingPlayer} is selecting` : `Select ${u.label} to fight`;
          out.push(a
            ? `<button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="SELECT_FIGHTER" data-unit="${esc(u.id)}" id="Fight_${esc(u.id)}" class="fight-pick${sec.current ? ' current' : ''}" title="${esc(title)}"${sec.current ? ' style="border-color:#5fd35f"' : ''}>${esc(u.label)}</button>`
            : `<button id="Fight_${esc(u.id)}" data-unit="${esc(u.id)}" class="fight-pick${u.fought ? ' fought' : ''}" title="${esc(title)}" disabled${u.fought ? ' style="opacity:.55"' : ''}>${esc(u.label)}</button>`);
        }
        out.push('</div>');
      }
      out.push('</div>');
    }
    out.push(`</div><div id="fight-select-instructions" class="hint">${esc(v.instructions)}</div>`);
    if (v.pass && mine) out.push(`<button data-ui="act" data-idx="${this.#buttons.push(v.pass) - 1}" data-action-type="END_FIGHT" id="fight-select-pass" title="All of your eligible units are more than 5&quot; from every enemy unit — pass the selection to your opponent (core rules p.74)">Pass (Unable to Fight)</button>`);
    out.push('</div>');
    return out.join('');
  }

  /**
   * Godot's FightResolutionDock (ResolutionDockBase): the header naming fighter and defenders, the weapon queue
   * (✔ / ▶ / •), the status line, MODIFIERS, the Command Re-roll chips, ONE primary button ("Roll to Wound ▶" ->
   * "Continue to Saving Throws ▶"; spectating an AI swing: "Show Wound Roll ▶" / "Show Saving Throws ▶"), Fast Roll ⏩,
   * the saves step ("Resolving saves…") and the `complete` summary with Done ✔.
   */
  #fightStageHtml(p: F.FightStagePause | null): string {
    const s = this.session;
    if (p === null) {
      const d = this.#fightDone;
      if (d === null) return '';
      const cas = `${d.casualties} enemy ${d.casualties === 1 ? 'model' : 'models'}`;
      return `<div id="fight-stage" data-stage="complete" data-player="${d.player}"><b id="fight-stage-header">${esc(d.header)}</b><ol id="fight-stage-queue">${d.rows.map((r) => `<li data-glyph="✔">✔ ${esc(r.label)}</li>`).join('')}</ol><div id="fight-stage-status">Melee attacks resolved — ${esc(cas)} destroyed.</div><div id="fight-stage-buttons"><button data-ui="fight-done" id="fight-stage-done">Done ✔</button></div></div>`;
    }
    // the fighter's owner continues; spectating an AI swing, the human defender reveals (seatActions: either may)
    const mine = !s.seat || s.seat === p.player || (p.spectating && s.seat !== p.player);
    const ok = (a: Dict): boolean => mine && s.validate(a).valid;
    const out: string[] = [`<div id="fight-stage" data-stage="${p.stage}" data-player="${p.player}" data-fighter="${esc(p.fighterId)}" data-mine="${mine}" data-spectating="${p.spectating}" data-reroll="${p.chips.length > 0}" data-fast="${this.#fightFast === p.fighterId}" style="margin:4px 0;padding:6px;border:1px solid #6b5a2e;border-radius:6px"><b id="fight-stage-header" style="color:#e8c477">${esc(p.header)}</b> <small>${esc(p.progress)}</small>`];
    out.push(`<ol id="fight-stage-queue">${p.rows.map((r) => `<li data-glyph="${r.glyph}"${r.glyph === '▶' ? ' class="current"' : ''}>${r.glyph} ${esc(r.label)}</li>`).join('')}</ol>`);
    const fast = this.#fightFast === p.fighterId && p.stage !== 'saves';
    out.push(`<div id="fight-stage-status">${esc(fast ? 'Fast rolling…' : p.status)}</div>`);
    if (p.modifiers.length && !fast) out.push(`<div id="fight-stage-modifiers"><small>${esc(p.modifierHeader)}</small>${p.modifiers.map((m) => `<div class="mod">${esc(m)}</div>`).join('')}</div>`);
    if (p.chips.length && !fast) {
      out.push(`<div id="fight-stage-reroll"><span class="hint" id="fight-stage-reroll-label">${esc(p.rerollLabel)}</span> `);
      for (const c of p.chips) {
        const cls = `die${c.pass === true ? ' pass' : c.pass === false ? ' fail' : ''}${c.rerolled ? ' rerolled' : ''}`;
        if (c.action === null) out.push(`<button class="${cls}" data-die="${c.index}" data-rerolled="true" title="${esc(c.title)}" disabled>${c.value}↻</button>`);
        else out.push(`<button data-ui="act" data-idx="${this.#buttons.push(c.action) - 1}" data-action-type="USE_FIGHT_REROLL" data-die="${c.index}" class="${cls}" title="${esc(c.title)}"${ok(c.action) ? '' : ' disabled'}>${c.value}</button>`);
      }
      out.push('</div>');
    }
    if (p.primary === null) out.push('<div id="fight-stage-buttons"><button id="fight-stage-continue" disabled>Resolving saves…</button></div>');
    else if (fast) out.push('<div id="fight-stage-buttons"><button id="fight-stage-continue" disabled>Fast rolling…</button></div>');
    else {
      const a = p.primary.action;
      out.push(`<div id="fight-stage-buttons"><button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="${esc(String(a.type))}" id="fight-stage-continue"${ok(a) ? '' : ' disabled'}>${esc(p.primary.label)}</button> <button data-ui="fight-fast" id="fight-stage-fast" title="Resolve the rest of this activation with no more pauses"${ok(a) ? '' : ' disabled'}>Fast Roll ⏩</button></div>`);
    }
    if (!mine && p.primary !== null) out.push(`<div class="hint">Waiting for Player ${p.player} to continue.</div>`);
    out.push('</div>');
    return out.join('');
  }

  /** The active shooter gives up shooting for an action: Perform Action (secondary mission), Start Action (11e, 16.01), Burn Objective. */
  #shootingActionsHtml(shooter: string): string {
    let b: F.ShootingActionButtons;
    try {
      b = F.shootingActionButtons(this.session.ctx, this.state, shooter);
    } catch (err) {
      console.warn('[board] shooting action options failed', err);
      return '';
    }
    const btn = (a: Dict, label: string, title: string, id: string): string => `<button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="${esc(String(a.type))}" data-unit="${esc(shooter)}" id="${id}" title="${esc(title)}">${esc(label)}</button>`;
    const parts: string[] = [];
    if (b.perform) parts.push(btn(b.perform.action, b.perform.label, 'Give up shooting to perform a secondary mission action', 'perform-action'));
    b.start.forEach((s, i) => parts.push(btn(s.action, s.label, s.description || '11e Action (16.01): give up shooting to start an action. The unit cannot charge this turn; the action completes at the end of your turn.', `start-action-${i}`)));
    if (b.burn) parts.push(btn(b.burn.action, b.burn.label, 'Give up shooting and charging to burn a controlled objective', 'burn-objective'));
    if (parts.length === 0 && !b.blocked) return '';
    return `<div id="shoot-actions" data-unit="${esc(shooter)}" data-blocked="${b.blocked ? 'true' : 'false'}"><b>Instead of shooting</b> ${parts.join(' ')}${b.blocked ? ` <span class="na" title="${esc(b.blocked)}">Start Action: not available yet (the engine's ActionsManager is not ported)</span>` : ''}</div>`;
  }

  /** The units the Ork player can plant the Waaagh! Banner with now: ringed (click one for its panel). */
  #bannerRings(): void {
    const svg = this.opts.board.querySelector('svg');
    if (!svg || this.session.phase !== F.Phase.COMMAND) return;
    const units = this.available().actions.filter((a) => a.type === 'PLANT_WAAAGH_BANNER').map((a) => String(a.unit_id ?? ''));
    if (units.length === 0) return;
    const holder = document.createElementNS(SVGNS, 'g');
    holder.innerHTML = `<g class="banner-eligible" data-units="${esc(units.join(','))}" pointer-events="none">${units.map((u) => this.#ringsSvg(F.allGroupKeys(this.state, u), '#33cc33')).join('')}</g>`;
    if (holder.firstElementChild) this.#drawRoot(svg).appendChild(holder.firstElementChild);
  }

  /**
   * Whether a decision answer is offered: the phase's validate, and for Heroic Intervention a trial dispatch too
   * (a mode without a target — Leap to Defend with no charged enemy within 12" — is refused only when processed).
   */
  #answerCheck(a: Dict): { valid: boolean } {
    const v = this.session.validate(a);
    if (!v.valid || a.type !== 'USE_HEROIC_INTERVENTION' || !this.session.trial) return v;
    return this.session.trial([a]);
  }

  /** MovementController Q/E during a drag: radians added to the carried model(s), `${src}/${model}` -> angle (cleared per drag). */
  #dragTurn = new Map<string, number>();
  /** MovementController drag_waypoints (SHIFT corners): the corners' translations from the start, and the state staged to the last. */
  #dragLegs: Array<{ dx: number; dy: number }> = [];
  #dragLegState: { state: Dict; ctx: EngineContext } | null = null;

  /**
   * MovementController.drop_drag_waypoint (SHIFT mid-drag): the spot the ghost aims at becomes a corner of the path — the
   * next leg measures from it, the drop stages the move leg by leg. A corner must be a spot the models could stand on
   * (the engine's verdict on the path so far): else "Can't put a waypoint there: …". Ignored within 0.25" of the last one.
   */
  dropWaypoint(): boolean {
    const d = this.#drag;
    if (!d || d.kind !== 'move' || !d.moved) return false;
    const last = this.#dragLegs.at(-1) ?? { dx: 0, dy: 0 };
    if (Math.hypot(d.dx - last.dx, d.dy - last.dy) < 0.25 * PX_PER_INCH) {
      console.info('[board] MovementController: waypoint ignored — too close to the previous corner');
      return false;
    }
    const legs = [...this.#dragLegs, { dx: d.dx, dy: d.dy }];
    const acts = this.#pathActions(d.unitId, legs, d.only);
    const t = this.session.trialState?.(acts);
    if (!t || !t.verdict.valid) {
      const why = t?.verdict.reason ?? 'refused';
      console.info(`[board] MovementController: waypoint refused — ${why}`);
      this.showMoveNote(`Can't put a waypoint there: ${why}`, 3000);
      this.render();
      return false;
    }
    this.#dragLegs = legs;
    this.#dragLegState = { state: t.state as Dict, ctx: this.session.ctx };
    console.info(`[board] MovementController: waypoint ${legs.length} dropped at (${Math.round(d.dx)}, ${Math.round(d.dy)})`);
    this.#ghost(d.unitId, d.dx, d.dy, d.verdict, d.only, d.placeable ?? null);
    return true;
  }

  /** MovementController.commit_model_drag (ENTER mid-drag): drop where the ghost is. */
  commitDrag(): boolean {
    const d = this.#drag;
    if (!d || d.kind !== 'move' || !d.moved) return false;
    this.#drag = null;
    this.#down = null;
    if (this.#raf) {
      cancelAnimationFrame(this.#raf);
      this.#raf = 0;
    }
    console.info('[board] MovementController: drag committed (ENTER)');
    this.#dropDrag(d);
    this.#dragTurn.clear();
    this.#dragLegs = [];
    this.#dragLegState = null;
    return true;
  }

  /** The drag's path as actions: BEGIN_NORMAL_MOVE when the unit isn't moving yet, then each leg's STAGEs. */
  #pathActions(unitId: string, legs: ReadonlyArray<{ dx: number; dy: number }>, only: ReadonlySet<string> | null): Dict[] {
    const st = this.state;
    return F.unitPathActions(st, unitId, legs, F.activeMove(st, unitId) ? null : 'BEGIN_NORMAL_MOVE', only, this.#dragTurn.size > 0 ? this.#dragTurn : undefined).map((a) => this.#withSkies(a));
  }

  /** The last render showed #unit-move (its Undo / Reset buttons leave the generic unit-action list). */
  #unitMoveShown = false;

  /**
   * MovementController's move buttons for `unitId`'s unfinished move (LV2-C1: disabled while no unit is being moved):
   * "Undo Model" (UNDO_LAST_MODEL_MOVE), "Reset Unit" (RESET_UNIT_MOVE) and "End This Unit's Move" (CONFIRM_UNIT_MOVE —
   * "not 'Confirm Move', so it is not confused with 'Confirm Movement Mode'"), each enabled when the engine accepts it;
   * a refused End shows the engine's reason (coherency, engagement range ...).
   */
  #unitMoveHtml(unitId: string): string {
    this.#unitMoveShown = false;
    const mv = F.activeMove(this.state, unitId);
    if (!mv || mv.completed === true) return '';
    const staged = Array.isArray(mv.staged_moves) ? mv.staged_moves.length : 0;
    const btn = (type: string, id: string, label: string, primary: boolean, extra: Dict = {}): string => {
      const a = { type, actor_unit_id: unitId, payload: {}, ...extra };
      const v = this.session.validate(a);
      const idx = this.#buttons.push(a) - 1;
      const why = v.valid ? '' : String(v.reason ?? '');
      return `<button data-ui="act" data-idx="${idx}" id="${id}" data-action-type="${type}" data-unit="${esc(unitId)}"${primary ? ' class="primary"' : ''}${v.valid ? '' : ` disabled title="${esc(why)}"`}>${label}</button>`;
    };
    const end = this.session.validate({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: unitId, payload: {} });
    this.#unitMoveShown = true;
    const pivot = F.pivotableKeys(this.state, unitId).length > 0;
    const turnBtns = pivot ? ` <button data-ui="rotate" data-dir="-1" id="rotate-left" title="Rotate 15° left (Q)">⟲ 15°</button> <button data-ui="rotate" data-dir="1" id="rotate-right" title="Rotate 15° right (E)">⟳ 15°</button>` : '';
    const total = F.allGroupKeys(this.state, unitId).length;
    const placed = new Set(((mv.staged_moves ?? []) as Dict[]).map((m) => `${String(m.model_source_unit_id ?? unitId)}:${String(m.model_id ?? '')}`)).size;
    const legal = end.valid && staged > 0;
    const status = staged === 0 ? 'Drag the models, then Finish move' : `${legal ? '✓ ' : ''}${placed} of ${total} model${total === 1 ? '' : 's'} moved`;
    const why = end.valid || staged === 0 ? '' : String(end.reason ?? '');
    const lost = /coherency/i.test(why) ? this.#offenders(unitId) : [];
    const fix = lost.length ? ` <button data-ui="pick-offenders" data-unit="${esc(unitId)}" id="pick-offenders">Select ${lost.length === 1 ? 'that model' : `those ${lost.length} models`}</button>` : '';
    return `<div id="unit-move" class="bp-btns" data-unit="${esc(unitId)}" data-staged="${staged}" data-mode="${esc(String(mv.mode ?? ''))}" data-pivot="${pivot}"><span class="hint${legal ? ' good' : ''}">${status}</span>${why ? `<div class="illegal" id="end-unit-move-why">${esc(why)}</div>${fix}` : ''} ${btn('UNDO_LAST_MODEL_MOVE', 'undo-model', 'Undo', false)} ${btn('RESET_UNIT_MOVE', 'reset-unit', 'Reset unit', false)} ${btn('CONFIRM_UNIT_MOVE', 'end-unit-move', 'Finish move', true)}${turnBtns}</div>`;
  }

  /**
   * MovementController._auto_confirm_pending_move: a unit moved but not ended with "End This Unit's Move" is confirmed
   * when the player switches to another unit or ends the phase (_auto_confirm_all_pending_moves). Returns false if a
   * confirm was refused (the error is shown, as Godot's would be).
   */
  #autoConfirm(unitIds: string[]): boolean {
    for (const uid of unitIds) {
      if (!F.pendingUnconfirmedMove(this.state, uid)) continue;
      console.info(`[board] MovementController: auto-confirming the pending move of ${uid} (no explicit End This Unit's Move)`);
      const r = this.session.dispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, payload: {} });
      if (!r.success) {
        this.error = `CONFIRM_UNIT_MOVE: ${r.error ?? 'refused'}`;
        return false;
      }
      this.#record({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid }, (r.result ?? {}) as Dict);
    }
    return true;
  }

  /**
   * FightController's step section (_on_pile_in_step_required / _on_consolidation_step_required) and the Phase Damage
   * tally. The section is hidden for an AI seat; a networked seat whose half it is not sees the waiting note.
   */
  #fightPanelsHtml(): string {
    const s = this.session;
    const out: string[] = [];
    // FightPhaseStateBanner (FightController._setup_fight_state_banner): subphase, who selects, units remaining; the
    // transition overlay for TRANSITION_OVERLAY_MS after a subphase_transition event
    const evs = (s.lastEvents ?? []) as Dict[];
    for (let i = evs === this.#transitionSeen.events ? this.#transitionSeen.n : 0; i < evs.length; i++) {
      const e = evs[i];
      if (e?.type === 'subphase_transition') this.#transition = { text: subphaseTransitionText(String(e.from ?? ''), String(e.to ?? '')), to: String(e.to ?? ''), at: Date.now() };
    }
    this.#transitionSeen = { events: evs, n: evs.length };
    const banner = fightBannerView(this.state);
    if (banner) {
      const t = this.#transition;
      const elapsed = t ? Date.now() - t.at : Infinity;
      out.push(fightBannerHtml(banner, t && elapsed < TRANSITION_OVERLAY_MS ? { text: t.text, to: t.to, elapsedMs: elapsed } : null));
    }
    let data: Dict | null = null;
    try {
      data = fightStepPanelData(s.ctx, this.state as never) as Dict | null;
    } catch (err) {
      console.warn('[board] fight step data failed', err);
    }
    const v = fightStepView(data);
    if (v && !(s.ctx.seats?.isAi?.(v.player) ?? false)) {
      if (this.#stepFilter.player !== v.player) this.#stepFilter = { player: v.player, text: '' };
      const endType = v.step === 'PILE_IN' ? 'END_PILE_IN' : 'END_CONSOLIDATION';
      const end: Dict = { type: endType, player: v.player };
      const waiting = !!s.seat && s.seat !== v.player;
      const offered = !waiting && s.validate(end).valid;
      const label = v.step === 'PILE_IN' ? `End Pile In (Player ${v.player})` : `End Consolidation (Player ${v.player})`;
      const endButton = offered ? `<button data-ui="act" data-idx="${this.#buttons.push(end) - 1}" data-action-type="${endType}" id="fight-step-end"${this.#move ? ' disabled' : ''}>${esc(label)}</button>` : '';
      out.push(fightStepHtml(v, { waiting, busy: this.#move !== null, filter: this.#stepFilter.text, endButton }));
    }
    out.push(this.#tally.html(this.state));
    // FIGHT SEQUENCE (_refresh_fighter_list; a row sends SELECT_FIGHTER, _on_unit_selected) and FIGHT STATUS
    try {
      const rows = fightSequenceRows(this.state, fightSequenceListData(s.ctx, this.state as never));
      const picks = new Map<string, Dict>();
      for (const a of this.available().actions) if (a.type === 'SELECT_FIGHTER') picks.set(String(a.unit_id ?? ''), a);
      out.push(fightSequenceHtml(rows, (uid) => {
        const a = picks.get(uid);
        const r = rows.find((x) => x.unitId === uid)!;
        return a ? `<button data-ui="act" data-idx="${this.#buttons.push(a) - 1}" data-action-type="SELECT_FIGHTER" data-unit="${esc(uid)}" data-tag="${esc(r.tag)}" class="seq-row">${esc(r.text)}</button>` : '';
      }));
    } catch (err) {
      console.warn('[board] fight sequence failed', err);
    }
    return out.join('');
  }

  /** The step section's filter box (_on_step_filter_text_changed -> _apply_step_filter): rows hidden in place, no re-render. */
  #panelInput(e: Event): void {
    const t = e.target as HTMLInputElement | null;
    if (!t || t.dataset?.ui !== 'fight-step-filter') return;
    this.#stepFilter = { ...this.#stepFilter, text: t.value };
    const root = this.opts.panel.querySelector('#fight-step');
    if (!root) return;
    const rows = [...root.querySelectorAll('button[data-ui="fight-step-unit"]')] as HTMLButtonElement[];
    let shown = 0;
    for (const b of rows) {
      const on = stepRowMatches({ name: b.dataset.name ?? '', tag: b.dataset.tag ?? '' }, t.value);
      b.hidden = !on;
      if (on) shown += 1;
    }
    const step = root.getAttribute('data-step') === 'CONSOLIDATE' ? 'CONSOLIDATE' : 'PILE_IN';
    const header = root.querySelector('#fight-step-header');
    if (header && root.getAttribute('data-busy') !== 'true') header.textContent = stepListHeader(step, shown, rows.length);
    const empty = root.querySelector('#fight-step-empty') as HTMLElement | null;
    if (empty) {
      empty.hidden = !(rows.length > 0 && shown === 0);
      empty.textContent = empty.hidden ? '' : stepFilterEmptyHint(t.value, rows.length);
    }
  }

  #button(a: Dict, label?: string): string {
    const idx = this.#buttons.push(a) - 1;
    return `<button data-ui="act" data-idx="${idx}" data-action-type="${esc(String(a.type))}" data-unit="${esc(actionUnit(a))}">${esc(this.#plain(label ?? describeAction(a)))}</button>`;
  }

  /** A label as a player reads it: unit ids become names ("Select U_BOYZ_T to fight"). */
  #plain(text: string): string {
    return text.replace(/\bU_[A-Za-z0-9_]+/g, (id) => (this.state.units?.[id] ? this.#name(id) : id));
  }

  #name(unitId: string): string {
    const u = this.state.units?.[unitId];
    return String(u?.meta?.display_name ?? u?.meta?.name ?? unitId);
  }

  #panel(targets: string[]): void {
    const s = this.session;
    const st = s.state;
    const av = this.available();
    this.#buttons = [];
    // the panel's parts (panel-layout.ts): `out` is the body; `foot` holds the buttons that move the step on
    const out: string[] = [];
    const tools: string[] = [];
    const foot: string[] = [];
    const dev: string[] = [];
    if (this.opts.hud !== false) out.push(scoreHtml(scoreView(st)));
    // Main._show_game_over_dialog (GameOverDialog): the winner, the reason, the final score
    const over = gameOverView(st, s.seat || 0, s.gameOver?.() ?? null);
    // (under a host HUD the host shows its own game-over dialog: Godot has ONE GameOverDialog)
    if (over && this.opts.hud !== false) out.push(gameOverHtml(over));
    dev.push(`<div class="where" id="where"${over ? ' data-game-over="true"' : ''}>${over ? `Game over · R${esc(String(Math.min(Number(st.meta?.battle_round ?? 0), 5)))}` : `R${esc(String(st.meta?.battle_round ?? '?'))} · P${esc(String(st.meta?.active_player ?? '?'))} · ${esc(av.phaseName)}`} <span class="cp">CP P1 ${esc(String(st.players?.['1']?.cp ?? '?'))} · P2 ${esc(String(st.players?.['2']?.cp ?? '?'))}</span></div>`);
    dev.push(`<div class="hash">state hash <code id="state-hash">${s.hash}</code> · ${s.history.length} action(s)</div>`);
    if (s.canUndo !== false) tools.push(`<button data-ui="undo" id="undo"${s.history.length ? '' : ' disabled'} title="Take back your last step">Undo step</button>`);
    if (s.pending) tools.push('<span id="pending" class="hint">sending…</span>');
    const touchTools = this.#touchToolsHtml();
    if (touchTools) out.push(touchTools);
    // a desktop: the Board turn in the panel's view controls (on a touch screen the toolbar above has it)
    else if (this.opts.rotateButton !== false) tools.push(`<div id="view-controls" class="view-controls"><button type="button" data-ui="board-rotate" id="board-rotate" data-rot="${this.#rot}" title="Rotate the board view 90°${esc(this.#keyHint('rotate_board'))}">Rotate board</button></div>`);
    if (this.error) foot.push(`<div id="error" class="bad">${esc(this.error)}</div>`);
    if (this.tape.measureModeActive) out.push(`<div id="measure-mode-hint" class="hint">${esc(MEASURE_MODE_HINT)}</div>`);
    if (this.opts.aiData) tools.push(`<div id="ai-controls"><button data-ui="ai-suggest" id="ai-suggest" title="Ask the AI what it would do on this turn. It does NOT take the action. Hotkey: K">Suggest (K)</button></div>`);
    if (this.visionPanel) out.push(this.#visionPanelHtml());
    if (this.datasheetUnit !== '') {
      const view = unitCardView({ ctx: s.ctx, state: st as never, viewer: Number(st.meta?.active_player ?? 1), selectedUnitId: this.datasheetUnit }, this.datasheetUnit);
      out.push(`<div id="datasheet-modal" class="uk-card uk-open" data-unit="${esc(this.datasheetUnit)}" role="dialog" aria-label="Datasheet" style="position:fixed;top:4vh;left:50%;transform:translateX(-50%);width:min(720px,94vw);max-height:90vh;overflow:auto;z-index:40;background:#1d1a15;color:#eee;padding:10px;border:1px solid #d49761;border-radius:6px"><button data-ui="datasheet-close" id="datasheet-close" style="float:right" title="Close (Esc)">✕</button>${unitCardHtml(view, { datasheet: true })}</div>`);
    }
    if (this.suggestion) out.push(suggestionCardHtml(this.suggestion, this.#aiDriver ? canAcceptSuggestion(this.#aiDriver, this.suggestion, this.#networked) : { ok: false, reason: '' }, this.suggestionStatus, this.#cycle, this.#aiExpanded, this.aiReview));

    // stratagem window prompt: ui-kit's StratagemDialog options (variants and secondary picks in the action), grouped per card
    const prompts = this.opts.prompts !== false;
    const w = F.pendingWindow(st);
    const wo = w ? this.windowOptions() : null;
    // SHOOTING staged hit / wound pause (non-networked sequential_staged): the resolution dock owns the shot
    const stagePause = !w && av.phase === F.Phase.SHOOTING ? this.#stagePause() : null;
    // a copy: the shooting set may be a shared constant (STAGED_PAUSE_HIDES), and the fight dock adds to it
    const shootHidden = new Set(F.shootingHiddenActions(st, stagePause !== null));
    // FIGHT: the fighter-selection panel and the resolution dock (FightController's right panel sections)
    let fightPause: F.FightStagePause | null = null;
    try {
      fightPause = av.phase === F.Phase.FIGHT ? F.fightStagePause(s.ctx, st) : null;
    } catch (err) {
      console.warn('[board] fight stage pause query failed', err);
    }
    this.#trackFightDock(fightPause);
    if (fightPause !== null) for (const t of F.FIGHT_DOCK_HIDES) shootHidden.add(t);
    const fightSel = !w && av.phase === F.Phase.FIGHT ? F.fightSelectionView(st, av.actions as Dict[]) : null;
    if (w && prompts && wo) {
      out.push(`<div id="window" data-window="${esc(w.windowId)}" data-player="${w.player}"${this.windowPick ? ` data-pick="${esc(this.windowPick)}"` : ''}><b>${esc(wo.title)}</b> <small>${esc(w.windowId)}</small>`);
      if (this.windowPick) out.push(`<div class="hint" id="window-pick">For ${esc(this.#name(this.windowPick))} — <button data-ui="window-all" id="window-all">All cards</button></div>`);
      else if (this.opts.windowTaps !== false && wo.all.some((o) => targetOf(o))) out.push(`<div class="hint">Tap a highlighted unit${this.windowObjectiveTargets().length ? ' or objective' : ''} on the board, or choose below.</div>`);
      const bySid = new Map<string, PromptOption[]>();
      for (const o of wo.options) {
        const sid = String((o.action as Dict).stratagem_id ?? '');
        bySid.set(sid, [...(bySid.get(sid) ?? []), o]);
      }
      for (const [sid, opts] of bySid) {
        const offer = w.offers.find((x) => x.stratagemId === sid);
        out.push(`<div class="offer" data-stratagem="${esc(sid)}"><b>${esc(offer?.name ?? opts[0].group ?? sid)}</b> (${offer?.cp ?? 0} CP) <div class="hint">${esc(offer?.text ?? '')}</div>`);
        for (const o of opts) {
          const a = o.action as Dict;
          out.push(`<button data-ui="use-window" data-idx="${this.#buttons.push(a) - 1}" data-stratagem="${esc(sid)}" data-target="${esc(String(a.target_unit_id ?? ''))}"${a.context?.variant_id ? ` data-variant="${esc(String(a.context.variant_id))}"` : ''}${a.context?.secondary_id ? ` data-secondary="${esc(String(a.context.secondary_id))}"` : ''}>${esc(o.label)}</button>`);
        }
        out.push('</div>');
      }
      out.push(`<button data-ui="decline-window" id="decline-window">Decline</button></div>`);
    }

    // a reactive move in progress (Ork11eReactiveMovePanel): Auto-move / Re-roll D6 / Reset / Don't move / Confirm move
    const anyRm = F.reactiveMove(st);
    if (anyRm) {
      const rm = this.reactiveMove();
      if (!rm) out.push(`<div id="reactive-move" data-unit="${esc(anyRm.unitId)}" data-player="${anyRm.player}" data-mine="false"><b>${esc(anyRm.source)} — Player ${anyRm.player}</b> <span class="na">Waiting for Player ${anyRm.player} to finish the ${esc(anyRm.kind)} move.</span></div>`);
      else {
        const info = this.reactiveInfo() ?? {};
        const max = Number(info.max_inches ?? rm.maxInches);
        const moved = Number(info.moved_inches ?? 0);
        const violations = (info.violations ?? []) as string[];
        const valid = !!info.valid;
        const unitName = String(info.unit_name ?? this.#name(rm.unitId));
        const rule = rm.kind === 'surge'
          ? `Surge move of up to ${Math.trunc(max)}" (D6 = ${Math.trunc(Number(info.roll ?? rm.roll))}) toward the closest enemy unit, ${String(info.surge_target_name ?? '?')}: each model must end engaged with it if possible, otherwise as close as possible, and the unit cannot end engaged with any other enemy unit. Auto-move places the models; you can drag the unit to adjust, then Confirm.`
          : `Normal move of up to ${max.toFixed(0)}"${rm.endCondition === 'within_objective_range' ? ' — it must end within range of an objective' : ''}, ending unengaged and in coherency. Drag the unit on the board (or click where its centre should go), or use Auto-move, then Confirm.`;
        const status = valid
          ? `Moved ${moved.toFixed(1)}" of ${max.toFixed(0)}" — legal: Confirm to finish the move.`
          : moved < 0.05 && !violations.includes('the unit would not be in coherency')
            ? `Not moved yet — use Auto-move or drag the unit, then Confirm (up to ${max.toFixed(0)}").`
            : `Moved ${moved.toFixed(1)}" of ${max.toFixed(0)}" — ${violations.length ? violations.join('; ') : 'not legal yet'}`;
        const tone = valid ? 'good' : moved < 0.05 ? '' : 'bad';
        const btn = (type: string, label: string, disabled = false): string => `<button data-ui="rm" data-type="${type}" data-action-type="${type}"${disabled ? ' disabled' : ''}>${label}</button>`;
        out.push(`<div id="reactive-move" data-unit="${esc(rm.unitId)}" data-player="${rm.player}" data-kind="${esc(rm.kind)}" data-source="${esc(rm.source)}" data-valid="${valid}" data-moved="${moved.toFixed(2)}" data-max="${max}" data-mine="true">`);
        out.push(`<b>${esc(rm.source)} — Player ${rm.player}</b><div class="rm-header">${esc(rm.source)} — ${esc(unitName)}</div><div class="rm-rule hint">${esc(rule)}</div><div class="rm-status ${tone}">${esc(status)}</div>`);
        out.push(`<div class="rm-buttons">${btn('ORK11E_REACTIVE_MOVE_AUTO', 'Auto-move')} ${rm.kind === 'surge' ? `${btn('ORK11E_REACTIVE_MOVE_REROLL', 'Re-roll D6', !info.reroll_available)} ` : ''}${btn('ORK11E_REACTIVE_MOVE_RESET', 'Reset')} ${btn('ORK11E_REACTIVE_MOVE_SKIP', "Don't move")} ${btn('ORK11E_REACTIVE_MOVE_CONFIRM', 'Confirm move', !valid)}</div></div>`);
      }
    }

    // a Movement-phase reactive normal move: the unit's regular move (drag, confirmed on the drop; Reset in its actions)
    const mrm = F.movementReactiveMove(st);
    if (mrm) {
      const mine = !s.seat || s.seat === mrm.player;
      const left = unitMovePreview(s.ctx, st as never, mrm.unitId)?.models.map((m) => m.remaining_inches).filter((x): x is number => x !== null) ?? [];
      out.push(`<div id="reactive-move" data-phase="7" data-unit="${esc(mrm.unitId)}" data-player="${mrm.player}" data-source="${esc(mrm.source)}" data-max="${mrm.maxInches}" data-mine="${mine}"><b>${esc(mrm.source)} — Player ${mrm.player}</b><div class="rm-header">${esc(mrm.source)} — ${esc(this.#name(mrm.unitId))}</div>${mine ? `<div class="rm-rule hint">Normal move of up to ${mrm.maxInches.toFixed(0)}"${left.length ? ` (${Math.min(...left).toFixed(1)}" left)` : ''}: drag the unit on the board — the move is confirmed on the drop. The phase returns to Player ${String(st.meta?.active_player ?? '?')} after it.</div> <button data-ui="select" data-unit="${esc(mrm.unitId)}">Select ${esc(this.#name(mrm.unitId))}</button>` : `<span class="na">Waiting for Player ${mrm.player} to finish the move.</span>`}</div>`);
    }

    // Heroic Intervention move pending (ChargeController's HI movement tools): the unit, its roll and targets
    const hiMove = F.heroicInterventionMove(st);
    if (hiMove) {
      const mine = !s.seat || s.seat === hiMove.player;
      out.push(`<div id="hi-move" data-unit="${esc(hiMove.unitId)}" data-player="${hiMove.player}" data-mode="${esc(hiMove.mode)}" data-distance="${hiMove.distance}" data-mine="${mine}"><b>Heroic Intervention${hiMove.mode === 'into_the_fray' ? ' (Into the Fray)' : hiMove.mode === 'leap_to_defend' ? ' (Leap to Defend)' : ''} — Player ${hiMove.player}</b> <span class="hint">${mine ? `${esc(this.#name(hiMove.unitId))}: move up to ${hiMove.distance}" into engagement range of ${hiMove.targets.map((t) => esc(this.#name(t))).join(', ')} — place the models (drag, or Snap to Contact), then Confirm Charge Moves.` : `Waiting for Player ${hiMove.player}'s Heroic Intervention move.`}</span>${mine ? ` <button data-ui="select" data-unit="${esc(hiMove.unitId)}">Select ${esc(this.#name(hiMove.unitId))}</button>` : ''}</div>`);
    }

    // decisions a networked room waits on from this seat (session.openDecisions): answered with session.decide
    const room = prompts && s.openDecisions && !over ? s.openDecisions() : []; // game over: nothing left to answer
    for (const d of room) {
      const dd = { kind: d.kind, player: d.player, data: d.data, actingPlayer: d.actingPlayer };
      const ok = (a: Dict): boolean => d.responses.length === 0 || d.responses.includes(String(a.type));
      let cands = F.decisionAnswers((a) => this.#answerCheck(a), av.actions, dd, st).filter(ok);
      // a Heroic Intervention whose move is pending (the room keeps the decision open until APPLY / ABORT): the #hi-move
      // panel and the unit's actions are the controls, not the Leap / Fray buttons (Y1 seq 205: all refused, "Not
      // awaiting Heroic Intervention decision")
      const hiMoving = d.kind === 'heroic_intervention' && F.heroicInterventionMove(st) !== null;
      // the room routes its decisions and is the judge: when the local copy refuses every answer (a lagging state), offer them anyway
      if (cands.length === 0 && !hiMoving) cands = F.decisionAnswers(() => ({ valid: true }), av.actions, dd, st).filter(ok);
      if (cands.length === 0) continue;
      out.push(`<div class="decision room" data-decision-id="${esc(d.id)}" data-kind="${esc(d.kind)}" data-player="${d.player}"><b>Player ${d.player}: ${esc(F.decisionLabel(d.kind))}</b> ${cands.map((a) => `<button data-ui="room-decide" data-decision="${esc(d.id)}" data-idx="${this.#buttons.push(a) - 1}" data-action-type="${esc(String(a.type))}">${esc(String(a.description ?? a.type))}</button>`).join(' ') || '<span class="na">answer from the prompt panel</span>'}</div>`);
    }

    // decision_required prompts (command / ability re-rolls, overwatch, heroic intervention, saves, ...)
    const decided = new Set<string>();
    if (!w && prompts) {
      // a Heroic Intervention the phase waits on but this board never got the event for: rebuilt from the state
      const hid = this.decisions.some((d) => d.kind === 'heroic_intervention') ? null : F.heroicInterventionDecision(s.ctx, st);
      if (hid) this.decisions = [...this.decisions, hid];
      const open = this.decisions.map((d) => ({ d, answers: F.decisionAnswers((a) => this.#answerCheck(a), av.actions, d, st) })).filter((x) => x.answers.length > 0);
      this.decisions = open.map((x) => x.d);
      for (const { d, answers } of open) {
        const who = d.data.unit_id ?? d.data.vehicle_unit_id;
        for (const a of answers) decided.add(String(a.type));
        out.push(`<div class="decision" id="decision" data-kind="${esc(d.kind)}" data-player="${d.player}"><b>Player ${d.player}: ${esc(F.decisionTitle(d))}</b>${who ? ` <small>${esc(this.#name(String(who)))}</small>` : ''} ${answers.map((a) => this.#button(a, String(a.description))).join(' ')}</div>`);
      }
    }

    // GODOT DEFECT Y4-20 fixed: the attack waits for the defender's reactive stratagem answer. A board that does not show
    // the defender's prompt (the attacker's seat, networked) says so instead of leaving the shooting controls gone.
    const rw = w ? null : F.reactiveWindowWait(s.ctx, st);
    // while it waits: no attacker controls (the shooter list, firing order, Shoot All, GRENADE), the engine refuses them
    const rwOpen = rw !== null && !decided.has('DECLINE_REACTIVE_STRATAGEM');
    if (rw && rwOpen) {
      out.push(`<div id="reactive-wait" class="hint" data-defender="${rw.defender}" data-shooter="${esc(rw.shooterId)}">Waiting for Player ${rw.defender}'s stratagem decision — ${esc(this.#name(rw.shooterId))}'s attack resolves after it.</div>`);
    }

    // the fight's Sweeping Advance / Acrobatic Escape (SweepingAdvanceDialog): drag, then Confirm / Reset / Decline
    const escape = w || !prompts ? '' : this.#escapeHtml(av);
    if (escape) out.push(escape);

    // Marked for Death: the opponent's Alpha targets, then the drawer's Gamma (MarkedForDeathDialog)
    const mfd = w || !prompts ? '' : this.#mfdHtml();
    if (mfd) out.push(mfd);

    // the defender's saves, allocated by hand (AllocationGroupOverlay) — the seat that owes them
    const manual = w || !prompts ? '' : this.#manualSavesHtml(av);
    if (manual) out.push(manual);
    if (stagePause && prompts) out.push(this.#shootStageHtml(stagePause));
    if (fightSel) out.push(this.#fightSelectHtml(fightSel));
    // the game is over (GameOverDialog over everything): no FightResolutionDock buttons are left behind
    if (!over && (av.phase === F.Phase.FIGHT || this.#fightDone !== null)) {
      const fd = this.#fightStageHtml(fightPause);
      if (fd) out.push(fd);
    }
    // FIGHT: the melee attack assignment dialog (Godot AttackAssignmentDialog, FightController._on_attack_assignment_required)
    const aad = w ? null : this.#attackDialog();
    if (aad) out.push(attackDialogHtml(aad.model, { mine: !s.seat || s.seat === aad.player, breakdownOpen: aad.breakdown }));
    // FIGHT: the 12.02 Pile In / 12.07 Consolidate step section and the Phase Damage tally (FightController's right panel)
    this.#tally.observe(st, s.lastEvents as Dict[] | undefined);
    if (av.phase === F.Phase.FIGHT) out.push(this.#fightPanelsHtml());

    // MovementController toasts (post-disembark) and the UnitSwitchConfirmDialog
    if (this.moveNote) out.push(`<div id="move-note" class="hint toast">${esc(this.moveNote)}</div>`);
    const sw = this.switchAsk;
    const swGone = sw && (sw.kind === 'shoot'
      ? this.session.phase !== F.Phase.SHOOTING || F.activeShooter(st) !== sw.from || ((st.phase_state?.shooting?.pending_assignments ?? []) as unknown[]).length === 0
      : this.session.phase !== F.Phase.MOVEMENT || !F.pendingUnconfirmedMove(st, sw.from));
    if (sw && swGone) this.switchAsk = null;
    else if (sw) {
      const cur = this.#name(sw.from);
      const tgt = this.#name(sw.to);
      const consequence = sw.kind === 'shoot' ? `${cur}'s staged target assignments will be discarded.` : `${cur}'s unconfirmed move will be confirmed.`;
      out.push(`<div id="unit-switch" class="decision" data-kind="${sw.kind ?? 'move'}" data-from="${esc(sw.from)}" data-to="${esc(sw.to)}"><b>SWITCH UNIT?</b> <div>Do you want to switch to ${esc(tgt)}?</div><div class="hint">${esc(consequence)}</div> <button data-ui="switch-yes" id="unit-switch-yes">Switch to ${esc(tgt)}</button> <button data-ui="switch-no" id="unit-switch-no">Keep ${esc(cur)}</button></div>`);
    }

    // selected unit
    if (this.selected && st.units?.[this.selected]) {
      const u = st.units[this.selected];
      const chars = F.attachedCharacters(st, this.selected);
      out.push(`<h3 id="sel" data-unit="${esc(this.selected)}">${esc(this.#name(this.selected))}${chars.length ? ` + ${chars.map((c) => esc(this.#name(c))).join(', ')}` : ''} <small class="bp-dev">(${esc(this.selected)}, P${esc(String(u.owner ?? '?'))})</small></h3>`);
      // MOVEMENT: the move-type switch goes here, above the rest of the step (filled in with the unit's actions below)
      const switchAt = out.push('') - 1;
      const kind = this.#dragKind(this.selected);
      if (kind && this.session.free) out.push(`<div class="hint" id="drag-hint" data-kind="free">Drag the unit (Shift-drag: one model): free placement (the planner keeps it on the table and clear of other bases).</div>`);
      else if (kind === 'draft' && this.#fightMove()) out.push(`<div class="hint" id="drag-hint" data-kind="draft">Drag a model to move it (Shift-drag, or on a touch screen long-press then drag: the whole unit); Q / E or right-drag turns a vehicle — ${this.#move?.spec.kind === 'consolidate' ? 'consolidate' : 'pile in'}, then confirm it in the panel.</div>`);
      else if (kind === 'move' && !this.session.free && !F.pendingUnconfirmedMove(st, F.actingUnit(st, this.selected))) out.push(`<div class="hint" id="drag-hint" data-kind="move" data-mode="${esc(String(F.activeMove(st, this.selected)?.mode ?? ''))}">${this.#touchToolbarOn() ? 'Drag a model to move it. Long-press, then drag, for the whole unit.' : 'Drag a model to move it. Shift-drag moves the whole unit, and Ctrl+A picks every model.'}</div>`);
      // (a move with models already placed says so in the footer: no hint)
      else if (kind && kind !== 'move') out.push(`<div class="hint" id="drag-hint" data-kind="${kind}">Drag the unit (Shift-drag, or on a touch screen long-press then drag: one model): ${kind === 'charge' ? 'charge move' : kind === 'hi' ? 'Heroic Intervention move' : kind === 'PILE_IN' ? 'pile in' : kind === 'draft' ? 'draft the move, then confirm it in the panel' : kind === 'scout' ? `Scout move (up to ${esc(String(F.activeScoutMove(st, this.selected)?.scout_distance ?? 6))}", ending more than 8" from the enemy)` : 'consolidate'}.</div>`);
      // MovementController's per-unit move buttons (Undo Model / Reset Unit / End This Unit's Move): the drop only stages
      const um = kind === 'move' && !this.session.free ? this.#unitMoveHtml(F.actingUnit(st, this.selected)) : '';
      if (um) foot.push(um);
      // SHOOTING: a unit that cannot be selected to shoot (no ranged weapon / no target: no SELECT_SHOOTER) but that the
      // engine offers an action instead (PERFORM_SECONDARY_ACTION, START_ACTION, BURN_OBJECTIVE) gets the shooter's
      // "Instead of shooting" buttons too. Godot shows them for the active shooter only, so a unit it cannot select never
      // gets them (only its AI performs those); the board lets the player do what the engine offers.
      const selActs = this.#unitActions(this.selected);
      const insteadOnly = av.phase === F.Phase.SHOOTING && !stagePause && F.activeShooter(st) !== this.selected && !w
        && !selActs.some((a) => a.type === 'SELECT_SHOOTER') && selActs.some((a) => INSTEAD_OF_SHOOTING.has(String(a.type)));
      // SHOOTING: targets of the active shooter
      if (av.phase === F.Phase.SHOOTING && F.activeShooter(st) === this.selected) {
        // Z4 W2: while a stratagem window waits (SALVUS at unit_selected_to_shoot, …) Godot's StratagemDialog is modal:
        // the targets / weapons stand down (greyed, inert) until it is answered
        out.push(`<div id="shoot-controls"${w ? ' inert data-window="true" aria-disabled="true" style="opacity:0.45"' : ''}>`);
        // the quick-assign buttons (P3-113 / B5): "All → <name>  [range T Sv Inv (models)]  ~dmg"; a picked weapon aims only it
        const qa = this.#quickAssign(this.selected, targets);
        const pick = this.selectedWeapon && this.#weaponFor === this.selected ? this.selectedWeapon : '';
        out.push(`<div id="shoot-targets" data-count="${targets.length}"><b>Targets</b> <span class="hint">click one here or on the board</span> ${targets.map((t) => `<button data-ui="shoot-target" data-target="${esc(t)}" id="QuickAssign_${esc(t)}"${qa[t] ? ` title="${esc(qa[t].tooltip)}"` : ''}>${esc(qa[t] ? (pick ? qa[t].label.replace(/^All → /, '→ ') : qa[t].label) : this.#name(t))}</button>`).join(' ') || '<span class="na">none eligible</span>'}</div>`);
        if (targets.length === 0) out.push(this.#noTargetsHtml(this.selected));
        const pend = (st.phase_state?.shooting?.pending_assignments ?? []) as Dict[];
        // the CURRENT TARGETS basket: "3× Shoota (AP0) → [A] Boyz" per slice, coloured by the target's chip
        if (pend.length) {
          const letters = this.#targetChipLetters();
          let wrows: WeaponRow[] = [];
          try {
            wrows = weaponRows(s.ctx, st, this.selected);
          } catch {
            wrows = [];
          }
          const wmap = new Map(wrows.map((r) => [r.weapon_id, { name: r.name, ap: Number(r.ap) || 0 }]));
          const rows = F.targetBasketRows(st, letters, (w) => wmap.get(w) ?? { name: w, ap: 0 }, (t) => this.#name(t));
          out.push(`<div id="target-basket"><b>CURRENT TARGETS</b><ul id="assignments">${rows.map((r) => `<li data-weapon="${esc(r.weaponId)}" data-target="${esc(r.targetId)}" style="color:${r.color}">${esc(r.text)}</li>`).join('')}</ul></div>`);
        }
        out.push(this.#weaponTreeHtml(this.selected, targets, pend));
        out.push('</div>');
        if (!stagePause) out.push(this.#shootingActionsHtml(this.selected));
      } else if (insteadOnly) out.push(this.#shootingActionsHtml(this.selected));
      // CHARGE: the step line (ChargeController charge_info_label, gap sweep row 36)
      if (av.phase === F.Phase.CHARGE && this.selected) out.push(this.#chargeStepHtml(this.selected, kind === 'charge'));
      // CHARGE: after the roll the target rows stay, locked, and the ones the 11e roll dropped read "— beyond roll"
      // (ChargeController._mark_beyond_roll_targets, gap sweep row 38)
      if (av.phase === F.Phase.CHARGE && kind === 'charge') out.push(this.#chargeRolledTargetsHtml(this.selected));
      // CHARGE: Snap to Contact (ChargeController T-092) while the unit's charge move is awaited
      if (kind === 'charge' || kind === 'hi' || (this.chargeNote && av.phase === F.Phase.CHARGE)) foot.push(`<div id="snap-contact" class="bp-btns" data-unit="${esc(this.selected)}">${kind === 'charge' || kind === 'hi' ? `${((): string => { const cs = this.chargeStage(); const mine = cs && cs.unitId === this.selected; const live = !!mine && cs.placed > 0; return `${live ? CONFIRM_PULSE_STYLE : ''}<button data-ui="charge-confirm" id="confirm-charge"${live ? ` data-pulse="1" style="animation:w40k-confirm-pulse ${Math.round((1.1 / (this.opts.animationSpeed ?? 1)) * 1000) / 1000}s ease-in-out infinite"` : ' disabled'} data-valid="${mine ? cs.verdict.valid : ''}" title="Make the charge move with the models where they are placed (ChargeController Confirm Charge Moves)">Confirm Charge Moves</button> <button data-ui="charge-undo-model" id="undo-charge-model"${mine ? '' : ' disabled'}>Undo Last Model</button> `; })()}<button data-ui="snap-contact" id="snap-to-contact"${((): boolean => { const cs = this.chargeStage(); return !!cs && cs.unitId === this.selected && cs.placed >= this.#chargeRows(this.selected).length; })() ? ' disabled' : ''} title="Place all remaining models in base-to-base contact with the nearest charge target (then Confirm)">Snap to Contact</button>` : ''}${kind === 'charge' && this.session.validate({ type: 'SKIP_CHARGE', actor_unit_id: this.selected }).valid ? ' <button data-ui="skip-charge" id="skip-charge" title="Give up this charge: the unit does not move (ChargeController Skip Charge)">Skip Charge</button>' : ''}${this.chargeNote ? ` <span class="hint" id="charge-note">${esc(this.chargeNote)}</span>` : ''}</div>`);
      // CHARGE: declare with the toggled targets
      if (av.phase === F.Phase.CHARGE && this.#canDeclare(this.selected)) {
        out.push(`<div id="charge-targets" data-count="${targets.length}"><b>Charge targets</b> <span class="hint">pick one or more</span> ${((): string => { const near = chargeTargetsWithin12(this.selected, st); return targets.map((t) => `<button data-ui="charge-target" data-target="${esc(t)}" class="${this.chosen.has(t) ? 'on' : ''}">${esc(this.#name(t))}${near[t] ? ` (${Number(near[t].distance).toFixed(1)}")` : ''}</button>`).join(' '); })() || '<span class="na">none in range</span>'}`);
        out.push('</div>');
        foot.push(`<div id="charge-declare" class="bp-btns"><button data-ui="declare-charge" id="declare-charge"${this.chosen.size ? '' : ' disabled title="Pick a charge target first"'}>Declare charge (${this.chosen.size})</button></div>`);
        out.push(this.#chargeRequirementHtml(this.selected));
      }
      // FIGHT: attack target + weapon
      const fight = this.activeFight();
      // (not once the activation's attacks are confirmed: the engine still lists ASSIGN_ATTACKS_UI while they resolve,
      // but Godot's FightController offers no assignment then — Z4-10)
      if (av.phase === F.Phase.FIGHT && fight && fight.fighter === this.selected && !aad && !fightResolving(st)) {
        out.push(`<div id="fight-targets"><b>Attack</b>: ${fight.targets.map((t) => `<button data-ui="fight-target" data-target="${esc(t)}" class="${fight.target === t ? 'on' : ''}">${esc(this.#name(t))}</button>`).join(' ')}`);
        if (fight.target) {
          const ws = F.meleeWeaponIds(s.ctx, st, this.selected).filter((x) => s.validate({ type: 'ASSIGN_ATTACKS', unit_id: this.selected, target_id: fight.target, weapon_id: x.id }).valid);
          out.push(`<div id="weapons">${ws.map((x) => `<button data-ui="attack" data-weapon="${esc(x.id)}">${esc(x.name)}</button>`).join(' ') || '<span class="na">no melee weapon can attack it</span>'}</div>`);
        }
        out.push('</div>');
      }
      // DEPLOYMENT: place the unit (pointer placement) or put it in reserves
      const splitOffer = av.phase === DEPLOYMENT ? this.splitOffer(this.selected) : null;
      if (splitOffer) {
        // DeploymentController._maybe_offer_combat_squad_split (DeploymentController.gd:511-552): the "Split Unit?" dialog
        foot.push(`<div id="split-unit" class="bp-btns" data-unit="${esc(splitOffer)}"><b>Split Unit?</b><div>${esc(this.#name(splitOffer))} can be split into two 5-model squads (Combat Squads / Taktikal Know-wotz).<br>Split before deployment?</div><button data-ui="split-unit" id="split-yes">Split</button> <button data-ui="split-decline" id="split-no">Deploy as 10</button></div>`);
      } else if (av.phase === DEPLOYMENT && this.#unitActions(this.selected).some((a) => a.type === 'DEPLOY_UNIT')) {
        const extras = deploymentExtras(s, st, this.selected);
        foot.push(`<div id="deploy" class="bp-btns" data-unit="${esc(this.selected)}">${this.placing === this.selected ? this.#deployingHtml() : `<button data-ui="place" data-unit="${esc(this.selected)}" id="place">Place on the board</button>`} ${extras.map((a) => this.#button(a)).join(' ')}</div>`);
      }
      // MOVEMENT: the unit's move (MovementController._update_movement_display): mode, cap, advance roll, pivot, inches left per model
      if (av.phase === F.Phase.MOVEMENT && !this.session.free && Number(st.units?.[this.selected]?.status) !== IN_RESERVES) {
        const mu = F.actingUnit(st, this.selected);
        const mp = unitMovePreview(s.ctx, st as never, mu);
        if (mp) {
          const f1 = inches;
          const pv = pivotCostPreview(st as never, mu);
          // (a turn after a full move is charged past the cap: nothing left, never less than nothing)
          const lefts = mp.models.map((m) => m.remaining_inches).filter((x): x is number => x !== null).map((x) => Math.max(0, x));
          const least = lefts.length ? Math.min(...lefts) : 0;
          const left = lefts.length ? (f1(least) === f1(Math.max(...lefts)) ? `${f1(lefts[0])}"` : `${f1(least)}–${f1(Math.max(...lefts))}"`) : '';
          const cap = Number(mp.cap_inches ?? 0);
          const extras = mp.mode === null ? [] : [...(mp.advance_roll > 0 ? [`advance roll ${mp.advance_roll}`] : []), ...(pv.pivot_value > 0 ? [`pivot ${f1(pv.pivot_value)}"${pv.applied ? ' paid' : ''}`] : [])];
          const readout = mp.mode === null
            ? `<div class="bp-row"><b>Distance</b> <span>${f1(Number(mp.budget?.move ?? 0))}", not moved yet</span></div>`
            : distanceHtml(left, cap, least);
          const amd = F.activeMove(st, mu);
          const shwOn = !!amd && !amd.completed && !!amd.shw_mobile;
          const turboOn = !!amd && !amd.completed && !!amd.turbo_boost;
          out.push(`<div id="move-info" data-unit="${esc(mu)}" data-mode="${esc(mp.mode ?? '')}" data-cap="${mp.cap_inches ?? ''}" data-left="${lefts.length ? f1(Math.min(...lefts)) : ''}" data-skies="${mp.took_to_skies}" data-shw-mobile="${shwOn}" data-turbo="${turboOn}">${readout}${((): string => { const more = [...extras, ...(mp.took_to_skies ? ['taking to the skies'] : []), ...(shwOn ? ['MOBILE (D6 at move end: 1 = battle-shock)'] : []), ...(turboOn ? ['turbo: flat 24", cannot charge'] : [])]; return more.length ? `<div class="hint">${esc(more.join(' · '))}</div>` : ''; })()}</div>`);
          // FLY (21.03): the take-to-the-skies toggle while the mode is not locked (MovementController._update_take_to_skies_visibility)
          if (this.canFly(mu) && !mp.mode_locked && !(F.activeMove(st, mu)?.completed)) {
            out.push(`<label id="take-to-skies" data-unit="${esc(mu)}"><input type="checkbox" data-ui="skies" data-unit="${esc(mu)}"${this.takesToSkies(mu) ? ' checked' : ''}> Take to the skies (-2" move) [J]</label>`);
          }
          // ISS-073 (24.35) SUPER-HEAVY WALKER MOBILE gamble / Turbo Boostas (Speedwaaagh!): shown while a BEGIN_* can
          // still carry the tick, cleared when hidden (MovementController._update_shw_gamble_visibility / _update_turbo_boost_visibility)
          if (this.shwGambleOffered(mu)) out.push(`<label id="shw-mobile" data-unit="${esc(mu)}" title="Super-Heavy Walker (24.35): grant all models MOBILE for this move to cross dense terrain. At move end roll a D6 — on a 1 the unit is battle-shocked."><input type="checkbox" data-ui="shw" data-unit="${esc(mu)}"${this.#shwGamble.has(mu) ? ' checked' : ''}> Risk MOBILE (D6: 1 = battle-shock)</label>`);
          else this.#shwGamble.delete(mu);
          if (this.turboOffered(mu)) out.push(`<label id="turbo-boost" data-unit="${esc(mu)}" title="Turbo Boostas (Speedwaaagh!): instead of rolling for this Advance, move a flat 24&quot;. Ranged weapons gain ASSAULT until end of turn and the unit cannot declare a charge."><input type="checkbox" data-ui="turbo" data-unit="${esc(mu)}"${this.#turbo.has(mu) ? ' checked' : ''}> Use turbo (Advance: flat 24", no charge)</label>`);
          else this.#turbo.delete(mu);
          // multi-select (MovementController selected_models): box / Ctrl-click / all; drag a ringed model to move them
          if (this.#dragKind(mu) === 'move') {
            const n = this.groupUnit === mu ? this.group.size : 0;
            out.push(`<div id="group-select" class="bp-btns" data-unit="${esc(mu)}" data-count="${n}" data-armed="${this.boxArmed}"><div class="bp-row"><b>Models</b> <span>${n ? `${n} picked, drag one to move them` : 'none picked'}</span></div><button data-ui="group-all"${this.#touchToolbarOn() ? '' : ' title="Pick every model (Ctrl+A)"'}>Select all</button> <button data-ui="box-select" class="${this.boxArmed ? 'on' : ''}" title="Then drag a box over the models (or Shift-drag on empty board)">Box select</button> <button data-ui="group-clear"${n ? '' : ' disabled'}>Clear</button>${this.groupNote ? `<div class="group-note">${esc(this.groupNote)}</div>` : ''}</div>`);
          }
        }
      }
      // FIGHT pile in / consolidate: pick the models that move (Box select / Select all; Shift-drag on a keyboard)
      if (av.phase === F.Phase.FIGHT && this.selected) {
        const fu = F.actingUnit(st, this.selected);
        const fk = this.#dragKind(fu);
        const fm = this.#move;
        if (this.#fightDraft && fm && fm.spec.unitId === fu) {
          const v = fm.spec.validate(this.#out(fm));
          const turnedN = Object.keys(this.#fightRot).length;
          const moved = Object.keys(fm.draft).length;
          const verb = fm.spec.kind === 'pile_in' ? 'Pile In' : 'Consolidate';
          const n = this.groupUnit === fu ? this.group.size : 0;
          out.push(`<div id="fight-draft" data-unit="${esc(fu)}" data-kind="${fm.spec.kind}" data-moved="${moved}" data-turned="${turnedN}" data-valid="${v.valid}" data-count="${n}" data-armed="${this.boxArmed}"><b>${verb}: ${esc(this.#name(fu))}</b> <span class="hint">${this.boxArmed ? 'tap models (or drag a box) to pick them, then press Pick models again' : 'drag models one by one (Shift-drag: the whole unit; or Pick models, then drag a picked one); each drag adds to the move'}</span>`
            + `<div class="draft-status">${moved ? `${moved} model(s) placed` : 'no model moved yet'}${turnedN ? ` · ${turnedN} turned (Q / E or right-drag; ${Object.keys(fightPivotCosts(this.session.ctx, this.state, fm.spec.unitId, this.#fightRot)).length ? 'pivot cost 2" off the cap' : 'turning is free (03.01)'})` : ''}${(moved || turnedN) && !v.valid ? ` — <span class="bad">${esc(v.errors.join('; '))}</span>` : ''}</div>`
            + `<button data-ui="fight-draft-confirm" id="fight-draft-confirm"${v.valid && (moved || turnedN) ? '' : ' disabled'}>Confirm ${verb}</button> <button data-ui="fight-draft-reset" id="fight-draft-reset"${moved || turnedN ? '' : ' disabled'}>Reset</button> <button data-ui="box-select" id="pick-models" class="${this.boxArmed ? 'on' : ''}">Pick models</button> <button data-ui="fight-draft-cancel" id="fight-draft-cancel">Cancel</button></div>`);
        } else if (fk === 'PILE_IN' || fk === 'CONSOLIDATE') {
          const n = this.groupUnit === fu ? this.group.size : 0;
          const verb = fk === 'PILE_IN' ? 'pile in' : 'consolidate';
          out.push(`<div id="group-select" data-unit="${esc(fu)}" data-kind="${fk}" data-count="${n}" data-armed="${this.boxArmed}"><b>Models</b> ${this.boxArmed ? 'tap models (or drag a box) to pick them, then press Pick models again and drag a picked one' : n ? `${n} selected — drag one to ${verb} just them` : `drag the unit to ${verb} every model, or Pick models (Shift-drag moves one)`} <button data-ui="box-select" id="pick-models" class="${this.boxArmed ? 'on' : ''}">Pick models</button> <button data-ui="group-all">Select all</button>${n ? ' <button data-ui="group-clear">Clear</button>' : ''} <button data-ui="fight-draft" data-unit="${esc(fu)}" id="fight-draft-start" title="Place each model where it goes (models may move by different amounts), then Confirm">Move models one by one</button></div>`);
        }
      }
      // MOVEMENT / Rapid Ingress: set the unit up from reserves (pointer placement)
      if (this.#unitActions(this.selected).some((a) => REINFORCE.has(String(a.type)))) {
        const ri = this.#unitActions(this.selected).some((a) => a.type === 'PLACE_RAPID_INGRESS_REINFORCEMENT');
        const ds = !ri && this.deepStrikeChoice(this.selected);
        const pt = this.placing === this.selected ? this.#placementTypeFor() ?? '' : '';
        const how = pt === 'deep_strike' ? ' (Deep Strike)' : pt === 'strategic_reserves' ? ' (Strategic Reserves: wholly within 6" of a battlefield edge)' : '';
        // DeepStrikePlacementDialog: "This unit has Deep Strike and was placed in Strategic Reserves. Choose which placement rules to use"
        const start = ds
          ? `<span class="hint">Deep Strike unit in Strategic Reserves — choose which placement rules to use:</span> <button data-ui="place" data-unit="${esc(this.selected)}" data-placement="deep_strike" id="place-deep-strike">Deep Strike (anywhere more than 8" from enemies)</button> <button data-ui="place" data-unit="${esc(this.selected)}" data-placement="strategic_reserves" id="place-strategic-reserves">Strategic Reserves (within 6" of board edge)</button>`
          : `<button data-ui="place" data-unit="${esc(this.selected)}" id="place-reserve">${ri ? 'Rapid Ingress: set up' : 'Arrive from reserves'}</button>`;
        foot.push(`<div id="reinforce" class="bp-btns" data-unit="${esc(this.selected)}" data-rapid-ingress="${ri}" data-placement="${esc(pt)}">${this.placing === this.selected ? (this.deployDraft ? `<b>Arriving${ri ? ' (Rapid Ingress)' : how}</b> — more than 8" from every enemy model (outside the red discs). ${this.#deployingHtml()}` : `<b>Arriving${ri ? ' (Rapid Ingress)' : how}</b> — more than 8" from every enemy model (outside the red discs); click to set up. <button data-ui="cancel-place">Cancel</button>`) : start}</div>`);
      }
      // the unit's own actions
      const moveBtns = this.#unitMoveShown ? UNIT_MOVE_BUTTONS : new Set<string>();
      const mine = w ? [] : this.#unitActions(this.selected).map(F.asDispatchable).filter((a): a is Dict => a !== null && !DRAG_ONLY.has(String(a.type)) && !moveBtns.has(String(a.type)) && !shootHidden.has(String(a.type)) && !(insteadOnly && INSTEAD_OF_SHOOTING.has(String(a.type)))
        // (the unit already picked to shoot is not offered to be picked again)
        && !(a.type === 'SELECT_SHOOTER' && F.activeShooter(st) === actionUnit(a)));
      if (!av.available) out.push(`<div id="actions" data-available="false" class="na">Available actions: not available — the engine has no availableActions for ${esc(av.phaseName)} yet.</div>`);
      else {
        // MOVEMENT: the ways to move are one switch in the body; every other step's actions sit in the footer
        const begins = av.phase === F.Phase.MOVEMENT && !this.session.free ? mine.filter((a) => isMoveType(a.type)) : [];
        const mu = F.actingUnit(st, this.selected);
        const md = begins.length || um ? F.activeMove(st, mu) : null;
        const mp = begins.length || md ? unitMovePreview(s.ctx, st as never, mu) : null;
        // (a Reset with nothing placed does nothing; while a disembark is being set up its button has done its work)
        const placingDisembark = this.#hostDisembark() && this.deployDraft !== null;
        const rest = mine.filter((a) => !begins.includes(a) && !(a.type === 'RESET_UNIT_MOVE' && !F.pendingUnconfirmedMove(st, mu)) && !(a.type === 'DISEMBARK_UNIT' && placingDisembark) && !(a.type === 'CANCEL_FIGHTER_SELECTION' && aad));
        const sw = begins.length || (md && md.completed !== true)
          ? moveSwitchHtml({
              offered: begins.map((a) => ({ a, idx: this.#buttons.push(a) - 1 })),
              unitId: mu,
              unitName: this.#name(mu),
              mode: md && md.completed !== true ? String(md.mode ?? '') : '',
              modeLocked: md?.mode_locked === true,
              staged: Array.isArray(md?.staged_moves) ? (md!.staged_moves as unknown[]).length : 0,
              move: Number(mp?.budget?.move ?? st.units?.[mu]?.meta?.stats?.move ?? 0),
              advanceRoll: Number(mp?.advance_roll ?? 0),
            })
          : '';
        const html = `<div id="actions" class="bp-btns" data-available="true" data-via="${av.via}" data-count="${mine.length}">${sw}${rest.map((a) => this.#button(a, unitActionLabel(a, (id) => this.#name(id)))).join(' ')}</div>`;
        if (sw) out[switchAt] = html;
        else if (rest.length > 0) foot.push(html);
        else out.push(html);
      }
    } else if (!rwOpen) out.push(`<div class="hint">${this.#touchToolbarOn() ? 'Tap' : 'Click'} a unit (marked units can act now).</div>`);

    // MOVEMENT: the UNITS (MOVE / DISEMBARK) list — a pick there switches without asking (auto-confirm)
    const moveUnits = w ? '' : this.#moveUnitsHtml(av);
    if (moveUnits) out.push(moveUnits);
    const next = w ? '' : this.#nextUnitHtml(av);
    if (next) foot.push(next);

    // Main's deployment progress indicator (Deployment only): both players' "x/y units deployed" and a bar
    if (av.phase === 1) out.push(DD.deploymentProgressHtml(st)); // Phase.DEPLOYMENT
    // units off the board that can act (FORMATIONS, DEPLOYMENT, reserves): the board cannot be clicked for them
    const offActors = new Set(av.actions.map(actionUnit).filter((u) => u !== ''));
    const off = boardView(st).offBoard.filter((o) => offActors.has(o.id));
    // reserves tray (Godot ReservesPanel): the seat's units in reserves, which may arrive now
    const seatP = s.seat || Number(st.meta?.active_player ?? 0);
    const reserves = Object.entries((st.units ?? {}) as Dict).filter(([, u]) => Number(u.status) === IN_RESERVES && Number(u.owner) === seatP);
    const tray = reserves.length > 0 && av.phase === F.Phase.MOVEMENT;
    if (tray) {
      out.push(`<div id="reserves"><b>Reserves</b> ${reserves
        .map(([id, u]) => {
          // destroyed while in reserves (every model dead; Godot's ReservesPanel row reads "— 0 models"): never arrives
          const ms = (u.models ?? []) as Dict[];
          const wiped = ms.length > 0 && ms.every((m) => m.alive === false);
          const now = !wiped && av.actions.some((a) => REINFORCE.has(String(a.type)) && actionUnit(a) === id);
          const kind = String(u.reserve_type ?? '').replace(/_/g, ' ') || 'reserves';
          return `<button data-ui="select" data-unit="${esc(id)}" data-reserve="${esc(String(u.reserve_type ?? ''))}" data-can-arrive="${now}" data-destroyed="${wiped}" class="p${u.owner}${wiped ? ' destroyed' : ''}${id === this.selected ? ' on' : ''}"${now ? '' : ' disabled'}${wiped ? ' style="text-decoration:line-through;opacity:0.6"' : ''}>${esc(this.#name(id))} <small>(${esc(kind)}${wiped ? ', destroyed — 0 models' : now ? '' : ', not now'})</small></button>`;
        })
        .join(' ')}</div>`);
    }
    // (MOVEMENT: a unit inside a transport is in the Units list with its Disembark, not here again)
    const offShown = (tray ? off.filter((o) => !reserves.some(([id]) => id === o.id)) : off).filter((o) => !moveUnits.includes(`data-unit="${esc(o.id)}"`));
    // Main._append_transport_content_rows (deployment list): under a transport, "⤷ Carrying:" and one row per embarked unit
    const carrying = (id: string): string => {
      if (av.phase !== 1) return '';
      const lines = F.transportContentsLines(st, id);
      if (lines === null) return '';
      return `<div class="carrying" data-transport="${esc(id)}"><span class="hint">⤷ Carrying:${lines.length ? '' : ' (empty)'}</span>${lines.map((l) => `<div class="carrying-line hint">• ${esc(l)}</div>`).join('')}</div>`;
    };
    if (offShown.length) out.push(`<div id="offboard-units"><b>Off the board</b> ${offShown.map((o) => `<button data-ui="select" data-unit="${esc(o.id)}" data-why="${esc(o.why)}" title="${esc(o.why)}" class="p${o.owner}${o.id === this.selected ? ' on' : ''}">${esc(o.name)}${o.why === 'destroyed in reserves' ? ' <small>(destroyed in reserves)</small>' : ''}</button>${carrying(o.id)}`).join(' ')}</div>`);

    // Rapid Ingress: the unit chosen with USE_RAPID_INGRESS is set up now (Godot's placement dialog)
    const ri = F.rapidIngressPending(st);
    if (ri && (!s.seat || s.seat === ri.player)) {
      foot.push(`<div id="rapid-ingress" class="bp-btns" data-unit="${esc(ri.unitId)}" data-player="${ri.player}"><b>Rapid Ingress — Player ${ri.player}</b>: ${esc(this.#name(ri.unitId))} ${this.placing === ri.unitId ? (this.deployDraft ? `arriving — more than 8" from every enemy model (outside the red discs). ${this.#deployingHtml()}` : `arriving — more than 8" from every enemy model (outside the red discs); click to set up. <button data-ui="cancel-place">Cancel</button>`) : this.#move?.spec.unitId === ri.unitId ? '<span class="hint" id="rapid-ingress-host">set it up with the prompt\'s move (one set-up at a time)</span>' : `<button data-ui="place" data-unit="${esc(ri.unitId)}" id="place-rapid-ingress">Set up (Rapid Ingress)</button>`}${this.#riBackOut(ri.player) ? ` <button data-ui="cancel-rapid-ingress" data-player="${ri.player}" id="cancel-rapid-ingress">Cancel Rapid Ingress (keep in reserves, CP refunded)</button>` : ''}</div>`);
    }

    // a disembark (the host's 'disembark' board move): DisembarkController's placement, one model per click
    if (this.#hostDisembark() && this.deployDraft) {
      const dm = this.deployDraft.disembark;
      foot.push(`<div id="disembark-place" data-unit="${esc(this.placing)}"><b>Disembark</b>: ${esc(this.#name(this.placing))} — set the models up one at a time, wholly within ${dm ? dm.range.toFixed(0) : 3}" of ${esc(this.#name(dm?.transportId ?? ''))}${dm?.combat ? ' (Combat Disembark)' : ''}. ${this.#deployingHtml()}</div>`);
    }

    // phase-level actions + what the last result asks for
    // while a window waits for its decision every other action is refused (BasePhase): only the prompt
    const follow = w || !prompts ? [] : F.resultFollowUps(this.lastResult ?? undefined, this.lastActor, st).filter((a) => !decided.has(String(a.type)) && s.validate(a).valid);
    const ork = w ? '' : this.#orkCommandHtml(av);
    if (ork) out.push(ork);
    const shootAll = !s.seat || s.seat === Number(st.meta?.active_player) ? this.#shootAllHtml(av) : '';
    if (this.#splitPicker && av.phase === F.Phase.SHOOTING && F.activeShooter(st) === this.#splitPicker.p.shooterId) {
      const sp = this.#splitPicker;
      const info = sp.p.info.split('\n').map((l) => `<div>${esc(l)}</div>`).join('');
      out.push(`<div id="SplitFirePicker" data-kind="${sp.p.kind}" data-max="${sp.p.max}" style="margin:4px 0;padding:6px;border:1px solid #2e5a6b;border-radius:6px"><b id="SplitFireTitle">${esc(sp.p.title)}</b><div id="SplitFireInfo">${info}</div><div>${esc(sp.p.spinLabel)} <button data-ui="split-step" data-d="-1" id="SplitFireDown">−</button> <input type="number" id="SplitFireSpin" min="1" max="${sp.p.max}" step="1" value="${sp.n}" style="width:4em"> <button data-ui="split-step" data-d="1" id="SplitFireUp">+</button> of ${sp.p.max}</div><button data-ui="split-ok" id="SplitFireOk">${esc(sp.p.okLabel)}</button> <button data-ui="split-cancel" id="SplitFireCancel">Cancel</button></div>`);
    } else if (this.#splitPicker) this.#splitPicker = null;
    if (this.#abilityChoice && av.phase === F.Phase.SHOOTING) {
      const c = this.#abilityChoice;
      out.push(`<div id="AbilityChoiceDialog" style="margin:4px 0;padding:6px;border:1px solid #6b5a2e;border-radius:6px"><b>Attacker Choices — ${esc(c.weapon)}</b><div><label><input type="checkbox" id="DevastatingCheck" data-ui="ability-toggle" data-k="dw"${c.dw ? ' checked' : ''}> [DEVASTATING WOUNDS] (24.10): convert critical wounds to mortal wounds</label></div>${c.lethal ? `<div><label><input type="checkbox" id="LethalCheck" data-ui="ability-toggle" data-k="lh"${c.lh ? ' checked' : ''}> [LETHAL HITS] (24.23): auto-wound critical hits (forfeits their Devastating trigger)</label></div>` : ''}<button data-ui="ability-confirm" id="ability-confirm">Confirm</button> <button data-ui="ability-cancel" id="ability-cancel" title="Assign with the default choices">Cancel</button></div>`);
    } else if (this.#abilityChoice) this.#abilityChoice = null;
    // WeaponOrderDialog (a board showing its own prompts; the kit host shows ui-kit's): CONFIRM_TARGETS asked for the
    // weapon order -> Start Sequence / Fast Roll All (RESOLVE_WEAPON_SEQUENCE), or back to the targets
    if (prompts && av.phase === F.Phase.SHOOTING && !w && !rwOpen && (!s.seat || s.seat === Number(st.meta?.active_player))) {
      const wo = F.weaponOrderDialog(st, (id) => this.#name(id), (wid) => weaponRows(s.ctx, st, F.activeShooter(st)).find((r) => r.weapon_id === wid)?.name ?? wid);
      if (wo) out.push(`<div id="weapon-order" data-shooter="${esc(wo.shooter)}"><b>FIRING ORDER</b> <span class="hint">${esc(wo.hint)}</span><ol>${wo.rows.map((r) => `<li data-weapon="${esc(r.weaponId)}">${esc(r.text)}</li>`).join('')}</ol>${wo.buttons.map((b, i) => `<button data-ui="weapon-order" data-i="${i}" id="${b.id}" title="${esc(b.tooltip)}">${esc(b.label)}</button>`).join(' ')}</div>`);
    }
    // SELECT SHOOTER (_refresh_unit_list): the acting player's shooters, tagged; the "Show all units" filter
    if (av.phase === F.Phase.SHOOTING && !stagePause && !w && !rwOpen && (!s.seat || s.seat === Number(st.meta?.active_player))) {
      const sl = this.#shooterListHtml();
      if (sl) out.push(sl);
    }
    if (shootAll && !rwOpen) out.push(shootAll);
    // With the host's HUD (opts.hud === false: @w40k/ui-kit's phase bar) the phase ends only from its End button
    // (Main's phase-action button, with its confirm), as in Godot: no END_* repeat here.
    const hostEnds = (this.opts.phaseEnds ?? (this.opts.hud === false ? 'host' : 'panel')) === 'host';
    // the GRENADE stratagem (ShootingController's declaration box button / dialogs); not while a shot is paused
    if (av.phase === F.Phase.SHOOTING && !stagePause && !w && !rwOpen) {
      const gr = this.#grenadeHtml();
      if (gr) out.push(gr);
    }
    const phaseActs = w ? [] : av.actions.map(F.asDispatchable).filter((a): a is Dict => a !== null && actionUnit(a) === '' && !decided.has(String(a.type)) && !(ork && a.type === 'CALL_WAAAGH') && !shootHidden.has(String(a.type)) && !(hostEnds && /^END_/.test(String(a.type))));
    if (follow.length || phaseActs.length) foot.push(`<div id="phase-actions" class="bp-btns">${[...follow, ...phaseActs].map((a) => this.#button(a, a.type === 'CONFIRM_TARGETS' ? F.confirmTargetsLabel(this.session.ctx, st, F.activeShooter(st)) : undefined)).join(' ')}</div>`);

    // dice / results
    if (this.last) {
      const v = this.last.verdict;
      (v.valid ? dev : foot).push(`<div id="move-result" data-valid="${v.valid}" data-dispatched="${this.last.dispatched}" class="${v.valid ? 'ok' : 'bad'}">${v.valid ? `${s.pending ? 'Sent' : F.pendingUnconfirmedMove(st, F.actingUnit(st, this.last.unitId)) ? 'Staged' : 'Moved'} ${esc(this.last.unitId)} by (${this.last.dx.toFixed(0)}, ${this.last.dy.toFixed(0)}) px — hash ${s.hash}` : `Illegal: ${esc(v.reason)}`}</div>`);
    }
    const gameLog = this.session.gameLog !== undefined ? this.session.gameLog.slice(-GAME_LOG_LINES).reverse() : this.gameLog;
    if (gameLog.length) {
      // newest first; a combat line (add_combat_*) is shown as Godot adds it: no player prefix, its indent kept
      const line = (l: F.GameLogLine): string => l.entry !== undefined
        ? `<div class="log-line" data-entry="${esc(l.entry)}" style="white-space:pre-wrap">${esc(l.text)}</div>`
        : `<div class="log-line" data-player="${l.player}">P${l.player}: ${esc(l.text)}</div>`;
      out.push(`<div id="game-log" style="max-height:18em;overflow-y:auto"><b>Game log</b>${gameLog.map(line).join('')}</div>`);
    }
    if (this.dice.length) {
      out.push('<div id="dice"><b>Dice &amp; results</b>');
      for (const d of this.dice.slice(0, 4)) {
        out.push(`<div class="roll" data-type="${esc(d.type)}"><div class="rt">${esc(describeAction({ type: d.type }))}${d.log ? ` — ${esc(d.log)}` : ''}</div>`);
        if (d.rows.length) out.push(`<table>${d.rows.map((r) => `<tr data-context="${esc(r.context)}"><td>${esc(r.context)}</td><td>${r.rolls.map((x) => `<span class="die">${x}</span>`).join('')}</td><td>${esc(r.detail)}</td></tr>`).join('')}</table>`);
        out.push('</div>');
      }
      out.push('</div>');
    }
    if (s.history.length) {
      dev.push('<details><summary>History</summary><ol id="history">');
      for (const h of s.history.slice(-12)) dev.push(`<li data-hash="${h.hash}">${esc(String(h.action.type))} ${esc(String(h.action.actor_unit_id ?? h.action.unit_id ?? ''))} ${esc(String(h.action.payload?.model_id ?? ''))} → <code>${h.hash}</code></li>`);
      dev.push('</ol></details>');
    }
    // the panel is redrawn as a whole: a player typing a note keeps the field's focus and caret
    const active = (this.opts.panel.ownerDocument?.activeElement ?? null) as HTMLInputElement | null;
    const keep = active?.id === 'ai-note' && this.opts.panel.contains(active) ? { start: active.selectionStart, end: active.selectionEnd } : null;
    const html = panelHtml({ tools, body: out, foot, dev });
    if (this.#keepSamePanel && html === this.#panelHtml && this.opts.panel.childNodes.length > 0) {
      console.info(`[board] highlight redraw kept the panel's nodes (markup unchanged)`);
      return;
    }
    this.#panelHtml = html;
    this.opts.panel.innerHTML = html;
    markMainButton(this.opts.panel);
    if (keep) {
      const n = this.opts.panel.querySelector('#ai-note') as HTMLInputElement | null;
      n?.focus();
      if (n && keep.start !== null) n.setSelectionRange(keep.start, keep.end ?? keep.start);
    }
  }
}

/** StateSerializer's gzip for a 50 KB+ save, in the browser (CompressionStream); null-safe outside one. */
async function gzipBytes(bytes: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('gzip');
  const buf = await new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(buf);
}

/** Panel-only fields (description, label) are not part of the engine action. */
function stripUi(a: Dict): Dict {
  const { description: _d, label: _l, ...rest } = a;
  return rest;
}

function cssEsc(s: string): string {
  return s.replace(/["\\]/g, '\\$&');
}

/** A window option's card target (its action's target_unit_id). */
function targetOf(o: PromptOption): string {
  return String((o.action as Dict | undefined)?.target_unit_id ?? '');
}

/**
 * The objective id a card's secondary names, '' when it is not one: the codex hooks spell it `objective_<id>` (SM
 * TELEPORT HOMER A), `obj:<id>` (TELEPORT HOMER B) or the bare `obj_<id>` (SEEKER OF THE UNFOUND); the board draws
 * objectives with data-objective="<id>".
 */
function secondaryObjective(sec: string): string {
  if (sec.startsWith('objective_')) return sec.slice('objective_'.length);
  if (sec.startsWith('obj:')) return sec.slice('obj:'.length);
  return sec.startsWith('obj_') ? sec : '';
}

/** A window option's secondary choice (context.secondary_id: a unit, an objective, …). */
function secondaryOf(o: PromptOption): string {
  return String((o.action as Dict | undefined)?.context?.secondary_id ?? '');
}

/** The drag kinds a model selection applies to: MOVEMENT moves; FIGHT pile-in / consolidation moves. */
function groupKind(phase: number, kind: DragKind | null | undefined): boolean {
  if (phase === F.Phase.MOVEMENT) return kind === 'move';
  // ChargeController multi-select (gap sweep row 45): Shift-box, Ctrl+click, Ctrl+A, Esc, then a group drag (staged per model)
  if (phase === F.Phase.CHARGE) return kind === 'charge';
  if (phase === F.Phase.FIGHT) return kind === 'PILE_IN' || kind === 'CONSOLIDATE';
  return false;
}

/** The active fighter's attacks are confirmed and resolving (dice, staged reveal, melee saves): no assignment UI. */
export function fightResolving(state: Dict): boolean {
  const f = (state.phase_state?.fight ?? {}) as Dict;
  const staged = f.staged_fight_state;
  return (Array.isArray(f.confirmed_attacks) && f.confirmed_attacks.length > 0) || (staged !== null && typeof staged === 'object' && Object.keys(staged).length > 0) || f.awaiting_melee_saves === true;
}

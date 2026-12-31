// Runs a Godot windowed scenario (40k/tests/scenarios/sp/*.json) against the
// TS engine, mirroring 40k/autoloads/ScenarioRunner.gd for the portable part:
//   fixture load (SaveLoadManager.load_game -> loadSave) + Main._ready's
//   effects on the state (from_save marker, token loadout stamping, the saved
//   phase entered with no outgoing phase), the edition (11e only), the RNG
//   seed, disable_ai, the transition_to_phase, the ka'tah / ability-card
//   policies, then the steps: dispatch_action, expect_state / expect_cp /
//   expect_action_result / expect_phase / expect_phase_property, and the
//   execute_script / wait_for_script snippets the GDScript subset interpreter
//   (gdscript.ts) can run against GameState / PhaseManager / the phase.
// UI steps never reach this file: the converter (convert.ts) cuts a scenario
// at its first state-changing UI step.

import { ork11eAbMods, ork11eGlowinDakkaApBonus } from '../../../src/attack/faction.ts';
import { isAssaultDisembarkPending, ork11eGreedyDisembarkPayload } from '../../../src/phases/movement/assault-disembark.ts';
import { attackIgnoresCover } from '../../../src/rules/modifier-stack.ts';
import { fromWeapon } from '../../../src/weapons/ability-registry.ts';
import { bumpStateEpoch, enterPipeline, exitPipeline, noteStateWrite } from '../../../src/core/epoch.ts';
import { deploymentUndeployedUnitNames } from '../../../src/phases/setup/deployment.ts';
import { declaredReservesCount, declaredReservesPoints, setupQueries } from '../../../src/phases/setup/index.ts';
import { attachedUnitComponentIds, attachedUnitTargetId, isAttachedCharacter } from '../../../src/rules/attached.ts';
import { FightRt, SPEC as FIGHT_SPEC } from '../../../src/phases/fight/index.ts';
import { beginConsolidationStep, pileInEligibleUnits } from '../../../src/phases/fight/flow.ts';
import { SCORING_DEFAULT } from '../../../src/phases/state.generated.ts';
import { incoherentHumanUnits } from '../../../src/phases/scoring/scoring.ts';
import { SAVE_LOCKED_ACTIONS, ShootingPhase } from '../../../src/phases/shooting/phase.ts';
import { planBulkAssign, shootingAssignValidator, weaponRows, pendingAssignmentsOf, weaponAssignmentsOf } from '../../../src/preview/shooting.ts';
import { identifyUnitsNeedingTests } from '../../../src/phases/command/battle-shock.ts';
import { computeShootingEngagementFlags } from '../../../src/phases/shooting/index.ts';
import { cus11eRerollLabel } from '../../../src/phases/shooting/interactive.ts';
import { lines as ledgerLines, KIND_HIT as LEDGER_KIND_HIT, KIND_WOUND as LEDGER_KIND_WOUND } from '../../../src/rules/modifier-ledger.ts';
import { unitHasDeepStrike } from '../../../src/phases/setup/queries.ts';
import { findFactionStratagemByName, getImplementedFactionStratagemsForPlayer } from '../../../src/stratagems/registry.ts';
import { getAllWindowOffers, getWindowOffers } from '../../../src/stratagems/offers.ts';
import { reactiveHeaderText, unitDisplayName as windowUnitName, windowHeaderText } from '../../../src/stratagems/window-header.ts';
import { grenadeEligibleUnits, stratagemEnemyTargets } from '../../../src/stratagems/core/shooting-command.ts';
import { heroicInterventionEligibleUnits11e } from '../../../src/stratagems/core/charge-fight.ts';
import { fireOverwatchOfferTargets11e, getFireOverwatchEligibleUnits } from '../../../src/stratagems/core/overwatch.ts';
import { chargeTargetsWithin12, chargeTerrainKeywords, eligibleToCharge } from '../../../src/rules/charge.ts';
import { chargeTargetsFromMoves } from '../../../src/preview/charge.ts';
import { fireOverwatchShooterReason11e, previewCpCost } from '../../../src/stratagems/validate.ts';
import { getStratagemOwner, isFactionStratagem } from '../../../src/stratagems/registry.ts';
import { eligibleToFight, eligibleUnits, groupIsFightsFirst, markFought, nextSelection, peekSelection, selectableUnits } from '../../../src/rules/fight-sequencer.ts';
import type { FightSequencerState } from '../../../src/rules/fight-sequencer.ts';
import { fightMoveEnv, fightAvailableActionsFor, fightEndStatus, fightStep, fightUnfoughtEligibleUnits, currentFightState, fightEligibleMeleeTargets, fightActivationWillStage, fightConsolidationDistance, fightEffectiveMoveCap } from '../../../src/phases/fight/index.ts';
import { consolidationContext, fightReactiveMoveInfo } from '../../../src/phases/fight/preview.ts';
import { fightBaseMoveCap } from '../../../src/rules/movement.ts';
import { existsSync, readFileSync } from 'node:fs';
import { gdFormat } from '../../../src/compat/format.ts';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { UnportedRuleError } from '../../../src/phases/unported.ts';
import { createContext, dispatch, endOfFrame, seatsFromState, startPhase, Tx, transitionToPhase } from '../../../src/core/index.ts';
import type { Action, EngineContext, State } from '../../../src/core/index.ts';
import type { DispatchResult } from '../../../src/core/pipeline.ts';
import { logText } from '../../../src/engine/index.ts';
import type { Logger, LogMessage } from '../../../src/engine/index.ts';
import { runDeferredCompletions } from '../../../src/core/phase-machine.ts';
import { SeedSource } from '../../../src/rng/seeds.ts';
import { GodotRng } from '../../../src/rng/pcg32.ts';
import { loadSave } from '../../../src/state/serializer.ts';
import { nodeGzipCodec } from '../../../src/state/node-codec.ts';
import { registerCodexModules } from '../../../src/codex/register.ts';
import { nodeEngineData } from '../../../src/replay/node-data.ts';
import { engineRegistry } from '../../../src/replay/registry.ts';
import { applyTokenLoadoutStamping } from '../../../src/replay/godot-ui-effects.ts';
import type { LoadoutContext } from '../../../src/data/loadout/stamping.ts';
import { liveStratagemRules } from '../../../src/stratagems/live-rules.ts';
import { canUseStratagem } from '../../../src/stratagems/validate.ts';
import { useStratagem } from '../../../src/stratagems/use.ts';
import { getStratagem, registry as stratagemRegistry } from '../../../src/stratagems/registry.ts';
import { activeEffects } from '../../../src/stratagems/registry.ts';
import { isLastTurnOfRound } from '../../../src/phases/scoring/scoring.ts';
import { UNIT_STATUS_NAMES } from '../../../src/state/schema.ts';
import { loadAllFactionStratagemsDiffs } from '../../../src/stratagems/registry.ts';
import { applyStateChanges } from '../../../src/core/index.ts';
import { scoutReserveUnitsForPlayer, scoutUnitsForPlayer, unitHasInfiltrators, unitHasScout, unitMustStartInReserves } from '../../../src/phases/setup/queries.ts';
import { isAtHalfStrengthCombined, isBelowHalfStrengthCombined } from '../../../src/phases/command/queries.ts';
import { commandAvailableActions } from '../../../src/phases/command/actions.ts';
import { getBattleShockQueue, getUntestedBattleShockUnits } from '../../../src/phases/command/battle-shock.ts';
import { doctrineAvailable as swDoctrineAvailable, doctrineExtraSource as swDoctrineExtraSource, doctrineLimit as swDoctrineLimit, hasCodexDiscipline as swHasCodexDiscipline, selectionOpen as swSelectionOpen, showCommandUi as swShowCommandUi, timesUsed as swTimesUsed } from '../../../src/codex/astartes/doctrines.ts';
import { DOCTRINE_LABELS as SW_DOCTRINE_LABELS } from '../../../src/codex/astartes/common.ts';
import { GREAT_WOLF as SW_GREAT_WOLF, hasDet as swHasDet, howlingOnslaughtActive as swHowlingActive, howlingOnslaughtAvailable as swHowlingAvailable } from '../../../src/codex/space_wolves/detachments.ts';
import { battleShockStepWindowOpened } from '../../../src/phases/command/phase.ts';
import { canVoluntarilyDiscard, createActiveMission, drawMissionsToHandTx, getActiveMissions, getPendingSecondaryScores, isInitialized as isSecondaryInitialized, missionById, playerSecondaryState, SmmWork, voluntaryDiscardTx } from '../../../src/missions/secondary/index.ts';
import { isGameComplete } from '../../../src/core/queries.ts';
import { applyBootStratagemManager } from '../../../src/stratagems/boot.ts';
import { applyBootMissionManager, initializeMission, mmCheckAllObjectives, smmInitializeForGame, smmSetupTacticalDeck } from '../../../src/missions/init.ts';
import { missionState } from '../../../src/missions/state.ts';
import { pendingGuardChoice } from '../../../src/missions/secondary/interactions.ts';
import { checkObjectiveControl, newControlWork } from '../../../src/missions/control.ts';
import { modelOc, unitOcInRange } from '../../../src/missions/oc.ts';
import { getEffectMinusDamage, getEffectWorsenAp, hasEffectPrecisionMelee } from '../../../src/effects/query.ts';
import { getUnitFnp, getUnitFnpVs } from '../../../src/damage/fnp.ts';
import { applyMortalWounds } from '../../../src/damage/mortal-wounds.ts';
import type { DiceRng } from '../../../src/rules/dice.ts';
import { getModelEffectiveInvuln } from '../../../src/rules/model-stats.ts';
import { stateTerrainPieces } from '../../../src/missions/util.ts';
import { embarkUnit, getDisembarkGroup, isPositionWithinDisembarkRange } from '../../../src/rules/transports.ts';
import { getAttachableCharacters } from '../../../src/rules/attachments.ts';
import { disembarkSelectMode, disembarkSetupDistanceInches } from '../../../src/rules/disembark-move.ts';
import { godotAiSubmissionLines, godotLogLines } from './game-event-log.ts';
import { withGameLogSink } from '../../../src/core/game-log.ts';
import { getCleaveValue } from '../../../src/rules/attack-keywords.ts';
import { initializeDispositions11e, onTurnStart11e, scorePrimaryEot11e } from '../../../src/missions/primary/lifecycle.ts';
import { setupObjectivesChanges } from '../../../src/missions/objectives.ts';
import { stampShootingPanel } from '../../../src/replay/token-stamping.ts';
import { baseExtentPx, baseRadiusPx, inchesToPx, pxToInches } from '../../../src/geometry/bases.ts';
import { add, dist, divS, length, mulS, normalized, sub, vec } from '../../../src/compat/f32.ts';
import type { V } from '../../../src/compat/f32.ts';
import { modelDistancePxState, pxModelFromState } from '../../../src/rules/state-geometry.ts';
import { checkUnitCoherency, modelOutsideBoard, modelOverlapsAnyWall, modelsOverlapPx, shapeWhollyInPolygon, terrainFeatures, zonePolyPx } from '../../../src/phases/setup/placement.ts';
import { canMoveThrough11e } from '../../../src/geometry/terrain.ts';
import { deploymentZoneForPlayer, unitsForPlayer } from '../../../src/phases/base.ts';
import { firstRoundIngressUnits as orkFirstRoundIngressUnits } from '../../../src/codex/orks/enhancements.ts';
import { canIngressFirstRound as cusCanIngressFirstRound } from '../../../src/codex/custodes/detachments.ts';
import { strFloat } from '../../../src/compat/format.ts';
import { canIngressFirstRound as smDetBCanIngressFirstRound } from '../../../src/codex/space_marines/detachments-b.ts';
import { formationCandidates as smFormationCandidates, formationChoices as smFormationChoices } from '../../../src/codex/space_marines/abilities-c.ts';
import { UnitStatus } from '../../../src/state/schema.ts';
import { pmOverlapsPolygonPx } from '../../../src/geometry/polygon.ts';
import { enemyModelPositions, omniScramblerPositions } from '../../../src/phases/movement/reserves.ts';
import { clampDragToBudget, REINFORCEMENT_ENEMY_STANDOFF_INCHES, reinforcementExclusionBubbles } from '../../../src/preview/movement.ts';
import { baseShape, engagementRangeInches, modelDistance, modelDistancePx, modelsOverlap } from '../../../src/geometry/measure.ts';
import { geomModel } from '../../../src/rules/targeting-geometry.ts';
import { withCommandPhaseService } from '../../../src/phases/command/services.ts';
import { lightningDescentReserves, movementAvailableActions, reservesForPlayer } from '../../../src/phases/movement/index.ts';
import { mctx } from '../../../src/phases/movement/context.ts';
import { unitMovement } from '../../../src/phases/movement/moves.ts';
import { eligibleChargeUnits } from '../../../src/phases/charge/index.ts';
import { checkUnitsInEngagementRange, isUnitEngaged } from '../../../src/rules/engagement.ts';
import { checkTargetVisibility, explainTargetIneligibility, getEligibleShooterModels, getEligibleTargets, getLoneOperativeRange, hasLoneOperative, minDistanceToTargetRules } from '../../../src/rules/targeting.ts';
import { unitsRequiringSelection } from '../../../src/phases/movement/end.ts';
import { verticalClimbCost } from '../../../src/phases/movement/geometry.ts';
import { meleeTargetsForComponent } from '../../../src/phases/fight/helpers.ts';
import { phaseShootingSummary } from '../../../src/phases/shooting/queries.ts';
import { secondaryActionOptions } from '../../../src/phases/shooting/actions-11e.ts';
import { phaseNoWallOverlaps } from '../../../src/rules/charge.ts';
import { validateInfiltratorsPosition } from '../../../src/phases/setup/deployment.ts';
import { indirectHitFailBand11e } from '../../../src/rules/thresholds.ts';
import { eligibleMeleeModelIndices } from '../../../src/rules/fight.ts';
import { createTargetingMemo, hasLosToTargetUnit } from '../../../src/rules/visibility.ts';
import type { TargetingDeps } from '../../../src/rules/targeting.ts';
import { createAttackEnv, profileOf } from '../../../src/attack/env.ts';
import { resolveMeleeAssignmentHits, resolveMeleeAttacks } from '../../../src/attack/melee.ts';
import { resolveShoot, terrainDeps } from '../../../src/attack/ranged.ts';
import { prepareSaveResolution } from '../../../src/attack/save-data.ts';
import { precisionEligibleGroups11e } from '../../../src/damage/allocation-11e.ts';
import { allocationAutoMode, finalizeAllocation, pickCasualties, rerollSave, startAllocation } from '../../../src/damage/allocate-saves.ts';
import { applyChanges } from '../../../src/core/diff.ts';
import { autoAssignSoleTarget, soleAutoAssignTarget, unassignedWeapons } from '../../../src/preview/shooting.ts';
import type { AllocationSession } from '../../../src/damage/allocate-saves.ts';
import { isCommandRerollAvailable } from '../../../src/stratagems/core/shooting-command.ts';
import { getUnitWeapons } from '../../../src/data/loadout/stamping.ts';
import { datasheetStatsText, datasheetWeaponsText } from './datasheet.ts';
import { loadoutOf } from '../../../src/phases/fight/runtime.ts';
import { countAliveModels } from '../../../src/rules/attack-keywords.ts';
import { surgeMoveInches, validateConfirmDisembark } from '../../../src/phases/movement/transports.ts';
import { positionIntersectsTerrain, positionOverlapsOtherModels, terrainRuleKeywords, toV } from '../../../src/phases/movement/geometry.ts';
import { missionCoreHooks } from '../../../src/missions/index.ts';
import { base as windowBase, getPendingStratagemWindow, getPendingStratagemWindowDecider, hasPendingStratagemWindow } from '../../../src/engine/windows/state.ts';
import { movementDefaults } from '../../../src/phases/movement/local.ts';
import { isUnitEngagedMp } from '../../../src/phases/movement/geometry.ts';
import { Phase, PHASE_NAMES } from '../../../src/state/schema.ts';
import { HitModifier, WoundModifier } from '../../../src/rules/modifiers.ts';
import { gdEquals, gdStr, Interpreter, parseScript, ScriptRuntimeError, UnsupportedScript } from './gdscript.ts';
import type { HostObject } from './gdscript.ts';
import { aiDecisionMakerHost, helperLoader, sceneRefsHost, treeHost } from './helpers.ts';
import type { ChargeMoveHook } from './helpers.ts';
import { detectPlayerDetachment, getPlayerDetachment, getPlayerDetachments } from '../../../src/abilities/faction.ts';
import { attachCharacter, attachmentRole, canAttach, detachCharacter } from '../../../src/rules/attachments.ts';
import { isBossWatchinWaaaghAvailable, isWaaaghActive, isWaaaghAvailable, waaaghMeleeBonusApplies } from '../../../src/codex/orks/army-rules.ts';
import { cloneValue } from '../../../src/core/diff.ts';

type Dict = { [k: string]: any };

export interface ScenarioStep { act: string; [k: string]: any }
export interface Scenario {
  id: string;
  fixture?: string;
  rng_seed?: number;
  transition_to_phase?: number;
  edition?: number;
  disable_ai?: boolean;
  martial_katah?: boolean;
  steps: ScenarioStep[];
  [k: string]: any;
}

export interface StepOutcome {
  /** pass / fail like the Godot runner; 'unsupported' = the snippet reached something the engine has no equivalent of (reported, not a pass). */
  status: 'pass' | 'fail' | 'unsupported';
  error?: string;
}

const REPO = fileURLToPath(new URL('../../../../../../', import.meta.url));
const FIXTURE_DIRS = [REPO + '40k/tests/saves/', REPO + '40k/saves/'];

export function fixturePath(name: string): string | null {
  // An absolute path to a save (run-all's MainMenu start writes the game Start built to a temporary file).
  if (name.startsWith('/') && name.endsWith('.w40ksave')) return existsSync(name) ? name : null;
  const file = name.endsWith('.w40ksave') ? name : name + '.w40ksave';
  for (const d of FIXTURE_DIRS) if (existsSync(d + file)) return d + file;
  return null;
}

/** The fixture's saved phase and the seats its game_config makes AI (null: not found / not loadable). */
export function readFixtureInfo(name: string): { phase: number; aiSeats: number[] } | null {
  const p = fixturePath(name);
  if (p === null) return null;
  const r = loadSave(readFileSync(p), { codec: nodeGzipCodec });
  if (!r.ok) return null;
  const meta = (r.state as Dict).meta ?? {};
  const gc = (meta.game_config ?? {}) as Dict;
  return { phase: Number(meta.phase), aiSeats: [1, 2].filter((s) => String(gc[`player${s}_type`] ?? '').toUpperCase() === 'AI') };
}

/** Section of phase_state a phase keeps its Godot members in. */
const PHASE_SECTION: { [p: number]: string } = { [Phase.FORMATIONS]: 'formations', [Phase.REDEPLOYMENT]: 'redeploy', [Phase.ROLL_OFF]: 'roll_off', [Phase.FIRST_TURN_ROLLOFF]: 'first_turn_roll_off', [Phase.SCOUT]: 'scout', [Phase.COMMAND]: 'command', [Phase.MOVEMENT]: 'movement', [Phase.SHOOTING]: 'shooting', [Phase.CHARGE]: 'charge', [Phase.FIGHT]: 'fight', [Phase.SCORING]: 'scoring' };

/** A deterministic fresh-seed source for scenarios without rng_seed (Godot randomize()s; any value is legal). */
function freshSeedSource(): () => number {
  let s = 0x2545f491;
  return () => {
    s = (Math.imul(s, 1103515245) + 12345) >>> 0;
    return s;
  };
}

/**
 * The AIPlayer seats of a scenario (test/support/scenarios/ai.ts wires AI4's
 * driver). Godot's AIPlayer evaluates once per action delay (AIPlayer.gd
 * _process / _get_effective_action_delay): `tick(n)` = n such evaluations.
 */
export interface ScenarioAi {
  tick(evaluations: number): void;
}
/** What the harness hears from the AI seats (Z1): every dispatch result, for the Game Log (game-event-log.ts). */
export interface ScenarioAiHooks {
  dispatched(result: DispatchResult): void;
}
export type ScenarioAiFactory = (ctx: EngineContext, state: State, hooks?: ScenarioAiHooks) => ScenarioAi;

/** AIPlayer.AI_SPEED_DELAYS[NORMAL] (0.2 s) / SPECTATOR_ACTION_DELAY at 1.0x (0.5 s) when both seats are AI. */
export function aiActionDelay(ctx: EngineContext, speedPreset = 1): number {
  // AIPlayer._get_effective_action_delay (AIPlayer.gd:3183): the speed preset's delay (AI_SPEED_DELAYS, FAST 0.05 /
  // NORMAL 0.2 / SLOW 0.5; Z1), or SPECTATOR_ACTION_DELAY at 1.0x in AI-vs-AI; never under MIN_ACTION_DELAY 0.05.
  if (ctx.seats.isAi(1) && ctx.seats.isAi(2)) return 0.5;
  return Math.max([0.05, 0.2, 0.5][speedPreset] ?? 0.2, 0.05);
}

/** DebugLogger._get_timestamp: "YYYY-MM-DD HH:MM:SS" (system time when the line was logged). */
function debugLogTimestamp(t: number): string {
  const d = new Date(t);
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** The AttackAssignmentDialog's model as the harness drives it (Y4's @w40k/board/attack-dialog AttackAssignmentModel). */
export interface AttackDialogModel {
  targetIds(): string[];
  selectTarget(targetId: string): void;
  allToTarget(): void;
  bestWeapons(): void;
  confirmAction(player: number): Dict | null;
  backAction(player: number): Dict;
}

/** The AI suggestion card as the K scenarios read it (AISuggestionBreakdownPanel). */
export interface SuggestionCard {
  decision: Dict;
  /** AIPlayer.last_suggestion_meta */
  meta: Dict;
  /** breakdown_text / full_text / the subtitle line */
  breakdownText: string;
  fullText: string;
  subtitle: string;
}

/**
 * UI models the scenario harness cannot build itself: the engine package must not import the board or the AI.
 * A run without them treats the steps that need them as not emulated (a run-time cut).
 */
export interface ScenarioUiHooks {
  /** FightController's AttackAssignmentDialog for `fighterId` over FightPhase._get_eligible_melee_targets. */
  attackDialog?: (ctx: EngineContext, state: State, fighterId: string, targets: Dict) => AttackDialogModel;
  /** AIDecisionMaker._compute_charge_move (AI2's @w40k/ai/move/charge-move computeChargeMove). */
  chargeMove?: ChargeMoveHook;
  /** AIPlayer.request_suggestion over the live state + the card's breakdown (the board's suggest.ts requestSuggestion / buildBreakdown). */
  suggest?: (ctx: EngineContext, state: State, focus: string) => SuggestionCard;
  /**
   * MovementController._clamp_group_drag_vector (drag_clamp_to_max_range, on by default): the group drag vector held to
   * the tightest member's remaining move — the board's move-preview groupDragPreview. `members` are `${source unit}/${model}`.
   */
  groupDragClamp?: (state: State, unitId: string, members: readonly string[], dx: number, dy: number) => { dx: number; dy: number };
  /**
   * Main's BoardRoot/TokenLayer as the board draws it: one entry per token (live model on the board) with what its
   * TokenVisual shows — katah_readied_marker (Codex: Adeptus Custodes Martial Ka'tah, the gold K badge). The board's
   * view (boardView) as run-all injects it.
   */
  boardTokens?: (state: State) => Array<{ unitId: string; modelId: string; katahReadied: boolean }>;
  /**
   * MovementController._commit_model_drag_at for a single model (drag_clamp_to_max_range on by default): the release
   * point clamped to the model's budget (_clamp_move_to_budget) and the controller's rejection (_compute_move_rejection,
   * '' = legal) — the board's move-preview movePreview. `from` = _drag_leg_start, `cursor` = the release point.
   */
  modelDragDrop?: (ctx: EngineContext, state: State, unitId: string, sourceUnitId: string, modelId: string, from: { x: number; y: number }, cursor: { x: number; y: number }) => { dest: { x: number; y: number }; rejection: string };
  /**
   * ChargeController._on_auto_path_charge (Snap to Contact): the moved models' per_model_paths (`${model}` /
   * `${attached unit}:${model}`) — the board's flows snapToContact; null when no model could move.
   */
  snapToContact?: (ctx: EngineContext, state: State, unitId: string) => Dict | null;
  /**
   * FightController.auto_pile_in_movements (PileInDialog's Auto Pile In): AIDecisionMaker._compute_pile_in_movements +
   * _merge_attached_char_fight_movements over a snapshot — index keys ("0", "<char unit>:0") to positions.
   */
  autoPileIn?: (ctx: EngineContext, snapshot: State, unitId: string, player: number) => Dict;
  /** FightController.auto_consolidate_movements (Auto Consolidate): AIDecisionMaker._compute_consolidate_action's movements. */
  autoConsolidate?: (ctx: EngineContext, snapshot: State, unitId: string, player: number, forcedObjective: string) => Dict;
  /**
   * ShootingController._build_auto_shoot_plan (Shoot All Remaining, T5-UX3): one entry per unit with its SHOOT
   * assignments — Y4's board port (@w40k/board/flows autoShootPlan) over the offered actions (Z5).
   */
  autoShootPlan?: (ctx: EngineContext, state: State) => ReadonlyArray<{ unitId: string; assignments: Dict[] }>;
  /**
   * Main._on_stratagem_panel_use_requested (the S panel's Use, Main.gd:15968-16300): Y5's @w40k/ui-kit stratagem-panel.ts
   * stratagemPanelRoute (the prompt chain: StratagemTargetDialog / StratagemChoiceDialog / ReviveSetupDialog, a refusal,
   * or the use) and stratagemPanelNext (a step option's next route).
   */
  stratagemPanel?: { route: (ctx: EngineContext, state: State, player: number, stratagemId: string) => PanelRoute; next: (action: Dict) => PanelRoute | null };
}

/** @w40k/ui-kit StratagemPanelRoute, structurally (the engine package does not import ui-kit). */
export type PanelRoute =
  | { kind: 'refused' | 'none'; text: string }
  | { kind: 'prompt'; request: { dialog: string; options: Array<{ id: string; action: Dict }> } }
  | { kind: 'use'; action: Dict };

/**
 * Engine.set_meta / get_meta / has_meta (Z1): the scenario scripts' scratch storage across steps (a Godot Object's
 * metadata on the Engine singleton); no game state.
 */
/** DiceRollVisual._context_label (DiceRollVisual.gd:370-395) for one dice block. */
function diceTrayLabel(db: Dict): string {
  const context = String(db.context ?? '');
  const t = String(db.threshold ?? '');
  // String.capitalize(): words split on '_' / case changes, each capitalized, joined by spaces.
  const cap = (x: string): string => x.split(/_+/).filter((w) => w !== '').map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  switch (context) {
    case 'to_hit': return `Hit Rolls (need ${t})`;
    case 'to_wound': {
      const wm = Math.trunc(Number(db.wound_modifier_net ?? 0));
      return wm !== 0 ? `Wound Rolls (need ${t}, ${wm > 0 ? '+' : ''}${wm} to wound)` : `Wound Rolls (need ${t})`;
    }
    case 'save_roll': return `Save Rolls (need ${t})`;
    case 'feel_no_pain': return `Feel No Pain (${Math.trunc(Number(db.fnp_value ?? 0))}+)`;
    case 'charge_roll': return 'Charge Roll (2D6)';
    case 'heroic_intervention_charge_roll': return 'Heroic Intervention Charge (2D6)';
  }
  return t === '' ? cap(context) : `${cap(context)} (need ${t})`;
}

/**
 * InputDeviceManager (Z5): input_mode / InputMode / is_pad_active. The harness plays keyboard-and-mouse (the gamepad
 * scenarios are a decision cut), so a script setting KBM changes nothing; switching to PAD is not emulated.
 */
function inputDeviceManagerHost(): HostObject {
  const InputMode = { KBM: 0, PAD: 1 };
  return {
    __host: 'InputDeviceManager',
    getMember: (n: string) => {
      if (n === 'InputMode') return { ...InputMode };
      if (n === 'input_mode') return InputMode.KBM;
      throw new UnsupportedScript(`InputDeviceManager.${n}`);
    },
    setMember: (n: string, v: unknown) => {
      if (n === 'input_mode' && Number(v) === InputMode.KBM) return;
      throw new UnsupportedScript(`InputDeviceManager.${n} = ${String(v)} (gamepad input is not emulated)`);
    },
    callMethod: (n: string) => {
      if (n === 'is_pad_active') return false;
      throw new UnsupportedScript(`InputDeviceManager.${n}()`);
    },
  };
}

/** EffectPrimitivesData (EffectPrimitives.gd's class_name; Z5): get_effect_minus_damage / get_effect_worsen_ap(unit) with the codex grants (src/effects/query.ts). */
function effectPrimitivesDataHost(run: ScenarioRun): HostObject {
  return {
    __host: 'EffectPrimitivesData',
    getMember: (n: string) => { throw new UnsupportedScript(`EffectPrimitivesData.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      const env = { ctx: run.ctx, state: run.state as Dict };
      if (n === 'get_effect_minus_damage') return getEffectMinusDamage((a[0] ?? {}) as Dict, env);
      if (n === 'get_effect_worsen_ap') return getEffectWorsenAp((a[0] ?? {}) as Dict, env);
      throw new UnsupportedScript(`EffectPrimitivesData.${n}()`);
    },
  };
}

function engineMetaHost(): HostObject {
  const meta = new Map<string, unknown>();
  return {
    __host: 'Engine',
    getMember: (n: string) => { throw new UnsupportedScript(`Engine.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      const k = String(a[0]);
      if (n === 'set_meta') { meta.set(k, structuredClone(a[1])); return null; }
      if (n === 'get_meta') return meta.has(k) ? structuredClone(meta.get(k)) : a.length > 1 ? a[1] : null;
      if (n === 'has_meta') return meta.has(k);
      throw new UnsupportedScript(`Engine.${n}()`);
    },
  };
}

/** TransportManager.embark_unit(unit_id, transport_id) (TransportManager.gd:203; Z1, src/rules/transports.ts embarkUnit). */
function transportManagerHost(run: ScenarioRun): HostObject {
  return {
    __host: 'TransportManager',
    getMember: (n: string) => { throw new UnsupportedScript(`TransportManager.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'embark_unit') {
        applyStateChanges(run.state, embarkUnit({ ctx: run.ctx, state: run.state }, String(a[0]), String(a[1])).diffs as never);
        return null;
      }
      // (Z5) is_position_within_disembark_range(pos, model, transport, range = 3.0) (src/rules/transports.ts).
      if (n === 'is_position_within_disembark_range') {
        const p = (a[0] ?? {}) as Dict;
        return { ...isPositionWithinDisembarkRange({ x: Number(p.x), y: Number(p.y) }, (a[1] ?? {}) as Dict, (a[2] ?? {}) as Dict, a[3] === undefined ? 3.0 : Number(a[3])) };
      }
      throw new UnsupportedScript(`TransportManager.${n}()`);
    },
  };
}

/**
 * TerrainManager (Z1, ork11e_stomping_juggernaut*): terrain_features is board.terrain_features (px polygons, as the
 * layout load mirrors TerrainManager's features there); `.append(piece)` puts a scenario's own piece on the board as a
 * NEW array (the geometry and visibility caches key on the array), terrain_loaded.emit(...) is the redraw signal (no
 * engine effect), and can_move_through_11e(keywords, from, to, extra, model) is TerrainManager.gd's 13.06 check
 * (src/geometry/terrain.ts canMoveThrough11e) over those features.
 */
/** (Z5) ModifierStack.attack_ignores_cover(attacker_unit, weapon_profile, opts = {}) (src/rules/modifier-stack.ts). */
function modifierStackHost(): HostObject {
  return {
    __host: 'ModifierStack',
    getMember: (n: string) => { throw new UnsupportedScript(`ModifierStack.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'attack_ignores_cover') return attackIgnoresCover((a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict, { fromWeapon }, (a[2] ?? {}) as Dict);
      throw new UnsupportedScript(`ModifierStack.${n}()`);
    },
  };
}

function terrainManagerHost(run: ScenarioRun): HostObject {
  const board = (): Dict => (run.state.board ?? (run.state.board = {})) as Dict;
  const features = (): Dict[] => (board().terrain_features ?? board().terrain ?? []) as Dict[];
  const list: HostObject = {
    __host: 'TerrainManager.terrain_features',
    getMember: (n: string) => { throw new UnsupportedScript(`TerrainManager.terrain_features.${n}`); },
    // (AI3) `for p in TerrainManager.terrain_features`: the board's pieces.
    items: () => features(),
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'append') {
        board().terrain_features = [...features(), structuredClone(a[0] as Dict)];
        board().terrain = structuredClone(board().terrain_features);
        // a board write, as the diff appliers note it: the terrain version moves (core/epoch.ts; the LoS / prepared-terrain caches)
        noteStateWrite(run.state, 'board');
        return null;
      }
      if (n === 'size') return features().length;
      // (AI3) pop_back() / clear(): a scenario removing the layout's pieces (a new array, as append).
      if (n === 'pop_back' || n === 'clear') {
        const f = features();
        const last = f.length > 0 ? f[f.length - 1] : null;
        board().terrain_features = n === 'clear' ? [] : f.slice(0, -1);
        board().terrain = structuredClone(board().terrain_features);
        noteStateWrite(run.state, 'board');
        return n === 'pop_back' ? last : null;
      }
      throw new UnsupportedScript(`TerrainManager.terrain_features.${n}()`);
    },
  };
  const signal: HostObject = {
    __host: 'TerrainManager.terrain_loaded',
    getMember: (n: string) => { throw new UnsupportedScript(`TerrainManager.terrain_loaded.${n}`); },
    callMethod: (n: string) => {
      if (n === 'emit') return null;
      throw new UnsupportedScript(`TerrainManager.terrain_loaded.${n}()`);
    },
  };
  return {
    __host: 'TerrainManager',
    getMember: (n: string) => {
      if (n === 'terrain_features') return list;
      if (n === 'terrain_loaded') return signal;
      throw new UnsupportedScript(`TerrainManager.${n}`);
    },
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'can_move_through_11e') {
        const pt = (v: unknown): { x: number; y: number } => ({ x: Number((v as Dict).x) / 40.0, y: Number((v as Dict).y) / 40.0 });
        const model = a[4] === undefined || a[4] === null ? null : geomModel(a[4] as Dict);
        const r = canMoveThrough11e(((a[0] ?? []) as unknown[]).map(String), pt(a[1]), pt(a[2]), terrainFeatures(run.state), ((a[3] ?? []) as unknown[]).map(String), model);
        return { allowed: r.allowed, blockers: [...r.blockers] };
      }
      // (AI3) load_terrain_layout(name) (TerrainManager.gd:158): the layout's pieces become the features, mirrored into
      // board.terrain; the board names the layout (what a snapshot records: current_layout). An unknown layout (Godot's
      // legacy fallback) is not modelled.
      if (n === 'load_terrain_layout') {
        const layouts = (nodeEngineData() as Dict).terrainLayouts as { load(name: string): { terrain_features: Dict[]; current_layout?: string } };
        const name = String(a[0] ?? '');
        let loaded: { terrain_features: Dict[]; current_layout?: string };
        try {
          loaded = layouts.load(name);
        } catch (e) {
          throw new UnsupportedScript(`TerrainManager.load_terrain_layout(${name}): ${(e as Error).message}`);
        }
        if (String(loaded.current_layout ?? name) !== name) throw new UnsupportedScript(`TerrainManager.load_terrain_layout(${name}): the legacy fallback layout`);
        board().terrain_features = loaded.terrain_features;
        board().terrain = structuredClone(loaded.terrain_features);
        board().terrain_layout = name;
        noteStateWrite(run.state, 'board');
        return null;
      }
      // (Z5) unit_has_cover_11e(unit, attacker_model = {}): the attack paths' cover read (src/attack/ranged.ts terrainDeps).
      if (n === 'unit_has_cover_11e') return terrainDeps(createAttackEnv(run.ctx, run.state, loadoutOf(run.ctx)), run.state).unitHasCover11e((a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict);
      throw new UnsupportedScript(`TerrainManager.${n}()`);
    },
  };
}

/**
 * HandoffManager (AI3): the hot-seat "PASS THE DEVICE" screen. A scenario run is ScenarioRunner's (_scenario_mode), so
 * handoff_enabled() is false and the screen never shows (_visible false; _on_ready_pressed returns at once:
 * HandoffManager.gd:126) — unless a script forces it for a test (force_enabled_for_test: the screen is not modelled).
 */
function handoffManagerHost(): HostObject {
  return {
    __host: 'HandoffManager',
    getMember: (n: string) => {
      if (n === '_visible') return false;
      if (n === 'force_enabled_for_test') return false;
      throw new UnsupportedScript(`HandoffManager.${n}`);
    },
    setMember: (n: string) => { throw new UnsupportedScript(`HandoffManager.${n} = ... (the handoff screen is not modelled)`); },
    callMethod: (n: string) => {
      if (n === '_on_ready_pressed') return null;
      if (n === 'handoff_enabled') return false;
      throw new UnsupportedScript(`HandoffManager.${n}()`);
    },
  };
}

/** ResourceLoader.load(path) (Z1): the `load` global under its ResourceLoader name. */
function resourceLoaderHost(load: (p: unknown) => HostObject): HostObject {
  return {
    __host: 'ResourceLoader',
    getMember: (n: string) => { throw new UnsupportedScript(`ResourceLoader.${n}`); },
    callMethod: (n: string, a: unknown[]) => {
      if (n === 'load') return load(a[0]);
      throw new UnsupportedScript(`ResourceLoader.${n}()`);
    },
  };
}

/** Godot phase script vars that scenarios test with `in`, by the phases whose script declares them (`var <name>` in 40k/phases/*.gd). */
const PHASE_MEMBER_DECLARED_IN: Readonly<Record<string, readonly number[]>> = {
  awaiting_reactive_stratagem: [Phase.SHOOTING], // ShootingPhase.gd
  heroic_intervention_unit_id: [Phase.CHARGE], // ChargePhase.gd
  sm11e_fight_move: [Phase.FIGHT], // FightPhase.gd:59 (Z5)
};

/** ConsolidateDialog's ModeOption item text (_MODE_LABELS, else String.capitalize) + " Consolidation". */
function consolidateModeLabel(m: string): string {
  const labels: Dict = { ongoing: 'Ongoing', engaging: 'Engaging', objective: 'Objective' };
  return `${String(labels[m] ?? m.split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' '))} Consolidation`;
}

/** ShootingController's auto-shoot timer (get_tree().create_timer(0.3), ShootingController.gd:4694, 4721). */
const AUTO_SHOOT_TIMER_S = 0.3;

export class ScenarioRun {
  readonly ctx: EngineContext;
  ai: ScenarioAi | null = null;
  /** AIPlayer._ai_speed_preset (FAST 0, NORMAL 1, SLOW 2; configure keeps it). */
  private aiSpeedPreset = 1;
  /** The AI driver factory run-all passes for needs_ai scenarios: AIPlayer.configure with an AI seat starts it (Z1). */
  private readonly aiFactory: ScenarioAiFactory | null;
  /** GameEventLog's entries for this run, as far as the engine run says them (game-event-log.ts, Z1). */
  readonly gameEventLog: string[] = [];
  /** The AI seats' dispatches reach the Game Log too. */
  readonly aiHooks: ScenarioAiHooks = {
    dispatched: (r) => {
      this.gameEventLog.push(...godotAiSubmissionLines(r as never));
      this.logDispatch(r);
    },
  };
  /** Record one dispatch's Game Log lines (GameEventLog._on_action_taken + add_player_entry). */
  logDispatch(r: DispatchResult): void {
    this.noteFightSelection(r.events as readonly unknown[]);
    this.gameEventLog.push(...godotLogLines(this.state as Dict, r as never, { unitHasDeepStrike: (u) => unitHasDeepStrike(this.ctx, this.state, u) }));
  }
  /** The Game Log lines of a run with no action (phase entry, end of frame, a transition). */
  logEvents(events: readonly unknown[]): void {
    this.noteFightSelection(events);
    this.gameEventLog.push(...godotLogLines(this.state as Dict, { success: true, events }));
  }
  readonly state: State;
  lastResult: Dict | null = null;
  startCp: Dict = {};
  private readonly interp: Interpreter;
  /**
   * DebugLogger's file for this run (Z1): every engine logger line, kept unformatted (a LogMessage thunk is formatted
   * only when a script reads the file, so a run that never does pays one push per line) and written as
   * DebugLogger._format_log_entry writes it: "[YYYY-MM-DD HH:MM:SS] [LEVEL] message" (Logger.warn is WARNING).
   */
  private readonly logEntries: Array<{ t: number; level: string; m: LogMessage }> = [];
  debugLogLines(): string[] {
    return this.logEntries.map((e) => `[${debugLogTimestamp(e.t)}] [${e.level}] ${logText(e.m)}`);
  }

  readonly scenario: Scenario;

  /** UI models from packages the engine cannot import (run-all injects them; the engine's own runs leave them out). */
  readonly ui: ScenarioUiHooks;

  constructor(scenario: Scenario, aiFactory: ScenarioAiFactory | null = null, ui: ScenarioUiHooks = {}) {
    this.scenario = scenario;
    this.aiFactory = aiFactory;
    this.ui = ui;
    const fx = scenario.fixture ? fixturePath(scenario.fixture) : null;
    if (scenario.fixture && fx === null) throw new Error(`fixture not found: ${scenario.fixture}`);
    if (fx === null) throw new Error('scenario without a fixture (Main initialize_default_state) is not supported');
    const loaded = loadSave(readFileSync(fx), { codec: nodeGzipCodec });
    if (!loaded.ok) throw new Error(`fixture load failed: ${scenario.fixture}`);
    const state = loaded.state as State;
    // GameState.load_from_snapshot calls StratagemManager.load_state only for a save with a stratagem_manager section.
    const savedStratagemManager = Object.prototype.hasOwnProperty.call(state, 'stratagem_manager');
    // ScenarioRunner: tell Main._ready() to honour the loaded state.
    state.meta.from_save = true;
    // 3b) disable_ai: player types -> HUMAN in the loaded game_config.
    if (scenario.disable_ai) {
      const gc = (state.meta.game_config ?? {}) as Dict;
      gc.player1_type = 'HUMAN';
      gc.player2_type = 'HUMAN';
      state.meta.game_config = gc;
    }
    // GameState.load_from_snapshot (GameState.gd:1729-1760): a save naming board.terrain_layout reloads
    // the terrain from that layout file (TerrainManager.load_terrain_layout, which mirrors it into
    // board.terrain) and mirrors TerrainManager's features back into board.terrain_features; the
    // saved terrain_features are used only when no layout is named.
    const layout = String(((state.board ?? {}) as Dict).terrain_layout ?? '');
    if (layout !== '') {
      const layouts = (nodeEngineData() as Dict).terrainLayouts as { load(name: string): { terrain_features: Dict[] } };
      const loaded = layouts.load(layout);
      (state.board as Dict).terrain = structuredClone(loaded.terrain_features);
      if (loaded.terrain_features.length > 0) (state.board as Dict).terrain_features = loaded.terrain_features;
    }
    // Main._recreate_unit_visuals: TokenVisual stamps the resolved loadout (port-inventory N17).
    applyTokenLoadoutStamping(state);
    this.state = state;

    const optIn = ['custodes_abilities', 'sw_abilities', 'sm_abilities_a', 'sm_abilities_b', 'sm_abilities_c'].some((k) => scenario[k] === true);
    const seed = typeof scenario.rng_seed === 'number' && scenario.rng_seed >= 0 ? scenario.rng_seed : null;
    this.ctx = createContext({
      registry: engineRegistry(),
      seats: seatsFromState(state),
      seeds: seed !== null ? new SeedSource({ testModeSeed: seed }) : new SeedSource({ freshSeed: freshSeedSource() }),
      codex: registerCodexModules(),
      data: nodeEngineData(),
      hooks: missionCoreHooks(),
      // ScenarioRunner HERMETIC_SETTINGS = fresh-install defaults; the ability-card offers are off unless opted in.
      settings: { offersSuppressed: !optIn },
    });
    this.ctx.stratagemRules = liveStratagemRules(this.ctx);
    // StratagemManager.load_state (StratagemManager.gd:4975-4995, F5 / LIVE-4), which GameState.load_from_snapshot
    // runs when the save has a stratagem_manager section (GameState.gd:1782-1784): the saved per-player id lists are
    // replaced by load_all_faction_stratagems() for the loaded factions, so a save whose lists predate its armies
    // (boot-time defaults, an older detachment) carries no owner-less faction stratagem (Z1).
    if (savedStratagemManager) applyStateChanges(this.state, loadAllFactionStratagemsDiffs(this.ctx, this.state) as never);
    // (AI3) No section: no load_state, so StratagemManager keeps the boot armies' faction stratagems (definitions and
    // lists: Kult of Speed / Lions of the Emperor) — GODOT DEFECT AI3-SM-BOOT, stratagems/boot.ts (fixed: rebuilt for the
    // loaded factions).
    else applyBootStratagemManager(this.ctx, this.state);
    // The debug log (DebugLogger + FileAccess bindings): set after createContext, which would format every thunk.
    const entries = this.logEntries;
    const keep = (level: string) => (m: LogMessage): void => {
      entries.push({ t: Date.now(), level, m });
    };
    (this.ctx as { logger: Logger }).logger = { debug: keep('DEBUG'), info: keep('INFO'), warn: keep('WARNING'), error: keep('ERROR') };
    // CommandPhase statics other modules call (forced battle-shock tests): ctx.services.CommandPhase, as createEngineContext binds it.
    withCommandPhaseService(this.ctx);
    // AIPlayer is configured before Main enters the saved phase (its window answers are synchronous).
    if (aiFactory !== null) this.ai = aiFactory(this.ctx, state, this.aiHooks);

    // Main._ready (from_save): transition_to_phase(saved phase), no outgoing instance.
    // MissionManager is an autoload: its _ready runs initialize_default_mission() before ScenarioRunner loads the
    // fixture (11e: initialize_dispositions_11e(take_and_hold, take_and_hold), Battlefield Dominance for both). A save
    // with no "mission_manager" section (GameState.gd:1790) leaves those cards in place; the load replaces
    // GameState.state, so the init's meta.dispositions_11e write does not survive (AI4's note, mirrored in their
    // suggestion goldens).
    // (AI3) The whole boot dump, as Godot's MissionManager keeps it (godotBootMissionDump, checked against Godot by
    // test/boot-mission.test.ts): the primary cards (the AI's primary awareness / VP stakes read them), the 11e state,
    // the control map in the boot layout's order. The init's meta writes (dispositions_11e, mission_type) land on the
    // boot state, which the load replaces, so the loaded meta is left as saved.
    if (applyBootMissionManager(this.ctx, state)) this.ctx.logger.info(`[scenario harness] no mission_manager section: MissionManager's boot mission kept (control map ${JSON.stringify(missionState(state).objective_control_state ?? {})})`);
    const entered = startPhase(this.ctx, state).events;
    this.logEvents(entered);
    this.applyKatah(entered);
    this.endOfFrame();
    this.shootingControllerFrame(entered);
    // 5) transition_to_phase(N)
    if (typeof scenario.transition_to_phase === 'number') this.transition(scenario.transition_to_phase);
    // 6) starting CP
    for (const p of Object.keys(state.players ?? {})) this.startCp[p] = (state.players as Dict)[p].cp ?? 0;
    this.interp = new Interpreter(this.globals());
  }

  /** PhaseManager.transition_to_phase(n) with the current phase instance exiting. */
  transition(n: number): void {
    const tx = new Tx(this.state);
    // The Game Log lines the transition writes (round-start rules, ...) go to this run (core/game-log.ts sink).
    withGameLogSink(tx, () => {
      transitionToPhase(this.ctx, this.state, tx, n, { hasCurrent: true });
      runDeferredCompletions(this.ctx, this.state, tx);
    });
    this.logEvents(tx.events);
    this.applyKatah(tx.events);
    this.endOfFrame();
    this.shootingControllerFrame(tx.events);
  }

  /** ScenarioRunner._katah_policy_on_phase_changed: clear flags.cus11e_readied on every COMMAND entry unless "martial_katah": true. */
  /** The last ShootingPhase.reactive_stratagem_opportunity's available_stratagems (the reactive StratagemDialog's cards). */
  private reactiveCards: Dict[] = [];

  private applyKatah(events: ReadonlyArray<{ type: string; phase?: number }>): void {
    this.actionCount++;
    this.rollCallObserve(events as ReadonlyArray<{ type: string; [k: string]: unknown }>);
    // Every dispatch path passes here: note the reactive dialog's cards (ShootingController._on_reactive_stratagem_opportunity).
    for (const e of events as ReadonlyArray<{ type: string; name?: string; data?: unknown }>) {
      if (e.type === 'phase_signal' && e.name === 'cus11e_ingress_unit_ready') this.ingressReady = String(((e.data ?? {}) as Dict).unit_id ?? '');
      if (e.type === 'phase_signal' && e.name === 'reactive_stratagem_opportunity') this.reactiveCards = (((e.data ?? {}) as Dict).available_stratagems ?? []) as Dict[];
      // MovementController._on_ork11e_assault_disembark_requested (AI3): a human seat's follow-up opens the DisembarkDialog
      // (_handle_embarked_unit_selected); an AI seat answers it itself, a networked game only on the owner's seat.
      if (e.type === 'phase_signal' && e.name === 'ork11e_assault_disembark_requested') {
        const d = (e.data ?? {}) as Dict;
        if (!this.ctx.seats.isAi(Number(d.player ?? 0)) && !this.ctx.seats.networked) this.disembark = { unitId: String(d.unit_id ?? ''), placing: null };
      }
      // (Z5) MovementPhase._process_disembark_unit_after_windows -> call_deferred _show_disembark_dialog (MovementPhase.gd:8713-
      // 8729): the phase's own DisembarkDialog (unnamed: a script finds it by its script), confirm -> the phase's
      // DisembarkController, cancel -> a log line only. Human seat, not networked, as the controller's dialog.
      if (e.type === 'phase_signal' && e.name === 'disembark_dialog_requested') {
        const d = (e.data ?? {}) as Dict;
        if (!this.ctx.seats.isAi(Number(d.player ?? 0)) && !this.ctx.seats.networked) this.disembark = { unitId: String(d.unit_id ?? ''), phaseDialog: true, placing: null };
      }
    }
    if (this.scenario.martial_katah) return;
    if (!events.some((e) => e.type === 'phase_changed' && Number(e.phase) === Phase.COMMAND)) return;
    for (const u of Object.values(this.state.units ?? {}) as Dict[]) if (u.flags && Object.prototype.hasOwnProperty.call(u.flags, 'cus11e_readied')) delete u.flags.cus11e_readied;
  }

  /**
   * The end of the frame after an action: ScenarioRunner awaits a process_frame after every
   * dispatch, so the call_deferred work the action queued has run before the next step reads the
   * state (the engine otherwise runs it at the start of the next action, the replay hash point).
   * (PhaseHandler.endOfFrame: Movement's objective recompute / tactical-disembark set-up, Charge's objective recheck).
   */
  endOfFrame(): void {
    this.logEvents(endOfFrame(this.ctx, this.state).events);
    this.mainWindowPolicy();
    this.rollCallFrame();
    if (this.ingressReady !== null) this.runIngressReady();
  }

  /**
   * Main._on_stratagem_window_opened (Main.gd:16342-16367), the UI's answer to a
   * window opened for a human seat: the "Skip Overwatch" HUD toggle (ON by
   * default, never touched by the portable steps) drops FIRE OVERWATCH from the
   * offers and, when nothing else is offered, declines the window for the player
   * (call_deferred: before the next step). Windows of AI seats are AIPlayer's.
   */
  /** (Z5) Main.auto_decline_overwatch.button_pressed: ON by default (Main.tscn), flipped by skip_overwatch_toggle. */
  private skipOverwatch = true;

  /**
   * (Z5) A click on Main's "Skip Overwatch" CheckButton: visible only in the Movement phase at 11e (Main.gd:13225-13232,
   * the one FIRE OVERWATCH timing, 15.08), where the click flips button_pressed; a hidden toggle is not clicked
   * (click_if_visible passes, click_node fails as ScenarioRunner does on a hidden node).
   */
  private skipOverwatchToggle(optional: boolean): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT) return optional ? { status: 'pass' } : { status: 'fail', error: 'AutoDeclineOverwatch not visible (shown in the Movement phase only)' };
    this.skipOverwatch = !this.skipOverwatch;
    this.ctx.logger.info(`[scenario harness] Skip Overwatch toggled ${this.skipOverwatch ? 'ON' : 'OFF'}`);
    // a window already open stays as it is; the toggle acts on the next window_opened
    return { status: 'pass' };
  }

  private mainWindowPolicy(): void {
    for (let guard = 0; guard < 8 && hasPendingStratagemWindow(this.state); guard++) {
      const w = getPendingStratagemWindow(this.state);
      const player = Number(w.player);
      if (this.ctx.seats.isAi(player)) return;
      // (Z5) the toggle turned OFF (a real click on it): the window's dialog shows every offer.
      if (!this.skipOverwatch) return;
      const offers = (w.offers ?? []) as Dict[];
      if (offers.length === 0 || offers.some((o) => String(o.stratagem_id ?? '') !== 'fire_overwatch_11e')) return;
      this.ctx.logger.info(`[scenario harness] Skip Overwatch (default ON): FIRE OVERWATCH-only window ${w.window_id} declined for Player ${player}`);
      const r = dispatch(this.ctx, this.state, { type: 'DECLINE_WINDOW_STRATAGEM', player, window_id: String(w.window_id) });
      this.logDispatch(r);
      this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
      this.logEvents(endOfFrame(this.ctx, this.state).events);
      if (!r.success) return;
      // The decline can end the phase (movement_phase_end -> SHOOTING): ShootingController.set_phase sees that entry too.
      this.shootingControllerFrame(r.events);
    }
  }

  /**
   * phase.get_pending_stratagem_window_decider(): BasePhase's (the pending window's owner) with the
   * MovementPhase override (MovementPhase.gd:5910: a reactive move / assault disembark / snap-saves
   * follow-up owns the phase) and the ShootingPhase one (ShootingPhase.gd:5492: the Ork follow-up's player).
   */
  phaseDecider(): number {
    const d = getPendingStratagemWindowDecider(this.state);
    if (d > 0) return d;
    const ps = (this.state.phase_state ?? {}) as Dict;
    const own = (o: unknown, k: string): number => (o && typeof o === 'object' && Object.keys(o).length > 0 ? Math.trunc(Number((o as Dict)[k] ?? 0)) : 0);
    if (Number(this.state.meta.phase) === Phase.MOVEMENT) {
      const m = (ps.movement ?? {}) as Dict;
      return own(m._ork11e_reactive_move, 'player') || own(m._ork11e_assault_disembark, 'player') || own(m._snap_saves, 'defender');
    }
    if (Number(this.state.meta.phase) === Phase.SHOOTING) return own(((ps.shooting ?? {}) as Dict)._ork11e_followup, 'player');
    return 0;
  }

  /** A mapped step's outcome, checked against the step's own expectation (a known UI script's return value). */
  private mappedOutcome(s: ScenarioStep, o: StepOutcome, value: unknown): StepOutcome {
    if (o.status !== 'pass' || !hasExpectation(s)) return o;
    return compare(s, value, `script[${String(s.act)}]`);
  }

  /**
   * StratagemDialog's Header label (/root/StratagemDialog/Content/Header): while a stratagem window waits, Main shows it with
   * the window's ctx (StratagemDialog._window_header_text = windowHeaderText); in the Shooting phase's legacy reactive mode,
   * the reactive header named after the shooter. No dialog open: get_node errors in Godot (the step fails).
   */
  private windowHeaderRead(s: ScenarioStep): StepOutcome {
    let text: string;
    if (hasPendingStratagemWindow(this.state)) {
      const w = getPendingStratagemWindow(this.state);
      text = windowHeaderText(this.state, String(w.window_id ?? ''), (w.ctx ?? {}) as Dict);
    } else if (Number(this.state.meta.phase) === Phase.SHOOTING && (this.state.phase_state as Dict)?.shooting?.awaiting_reactive_stratagem === true) {
      text = reactiveHeaderText(this.state, String((new ShootingPhase(this.ctx, this.state, null).L as Dict).active_shooter_id ?? ''));
    } else {
      return { status: 'fail', error: 'StratagemDialog/Content/Header: no stratagem window is open (get_node: node not found)' };
    }
    let value: unknown = s.lower ? text.toLowerCase() : text;
    if (s.contains !== undefined) value = String(value).includes(String(s.contains));
    return this.mappedOutcome(s, { status: 'pass' }, value);
  }

  /** StratagemDialog Decline (Main._on_window_stratagem_declined, or ShootingController's in the reactive mode). */
  private declineDialog(s: ScenarioStep): StepOutcome {
    const reactive = !hasPendingStratagemWindow(this.state) && Number(this.state.meta.phase) === Phase.SHOOTING && (this.state.phase_state as Dict)?.shooting?.awaiting_reactive_stratagem === true;
    const visible = hasPendingStratagemWindow(this.state) || reactive;
    // The known scripts' conditions: d.visible and the phase's decider == N / the card is not offered.
    if (!visible) return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
    if (s.decider !== undefined && this.phaseDecider() !== Number(s.decider)) return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
    if (s.unless_card !== undefined && !reactive) {
      const offers = (getPendingStratagemWindow(this.state).offers ?? []) as Dict[];
      if (offers.some((o) => `Card_${validateNodeName(String(o.stratagem_id ?? ''))}` === s.unless_card)) return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
    }
    // DontOfferAgainButton (Z1): the same Decline with dont_offer_again.
    const again = s.dont_offer_again === true;
    if (reactive) return this.mappedOutcome(s, this.windowDispatch({ type: 'DECLINE_REACTIVE_STRATAGEM', player: 3 - Number(this.state.meta.active_player), ...(again ? { dont_offer_again: true } : {}) }, 'reactive StratagemDialog Decline'), s.returns ?? null);
    const w = getPendingStratagemWindow(this.state);
    return this.mappedOutcome(s, this.windowDispatch({ type: 'DECLINE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id), dont_offer_again: again }, 'StratagemDialog Decline'), s.returns ?? null);
  }

  /** FightPanel End Pile-In / End Consolidation (FightController: END_PILE_IN / END_CONSOLIDATION for the step's player). */
  private endFightStep(which: 'pile_in' | 'consolidation', optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const active = Number(this.state.meta.phase) === Phase.FIGHT && L !== undefined && Number(L[`${which}_step_11e`]) === 1;
    if (!active) return optional ? { status: 'pass' } : { status: 'fail', error: `${which} step panel not shown (the step is not active)` };
    const player = Number(which === 'pile_in' ? L!.piling_in_player_11e : L!.consolidating_player_11e);
    return this.windowDispatch({ type: which === 'pile_in' ? 'END_PILE_IN' : 'END_CONSOLIDATION', player }, `End ${which}`);
  }

  /** CommandRerollDialog Keep Roll (command_reroll_declined): the decline the waiting phase expects (as the scenario helpers' settle()). */
  /**
   * AllocationGroupOverlay ResultPanel/DoneButton (_on_done_pressed -> allocation_complete): the controller sends the
   * batch's APPLY_SAVES (ShootingController) / APPLY_MELEE_SAVES (FightController), which the engine has as ONE action,
   * ALLOCATE_SAVES (src/damage/allocate-saves.ts: the overlay's rolls, re-roll and picks as a pure function). The overlay
   * is up while the phase holds pending saves (shooting.pending_save_data / fight.pending_melee_save_data). Its Done
   * shows straight away only in auto mode (_compute_auto_mode: an AI defender offline / "Computer allocates wounds"),
   * which resolves on setup with the engine's defaults: so ALLOCATE_SAVES with an empty payload (fight: one per batch),
   * no rng_seed (the phase's make_rng, as the overlay's _fresh_seed). A manual overlay (ORDER step: Roll Saves first)
   * hides Done: its Confirm / re-roll / pick clicks are not emulated, so that case is unsupported, not a silent no-op.
   */
  private savesDone(optional: boolean): StepOutcome {
    const phase = Number(this.state.meta.phase);
    const pending = this.pendingSaves();
    if (pending === null) return optional ? { status: 'pass' } : { status: 'fail', error: 'AllocationGroupOverlay not shown (no saves pending)' };
    const defender = Number((this.state.units as Dict)?.[String(pending[0].target_unit_id ?? '')]?.owner ?? 0);
    if (!allocationAutoMode({ ctx: this.ctx, state: this.state } as never, defender)) return this.savesManualDone(optional);
    const payload: Dict = phase === Phase.FIGHT ? { allocations: pending.map(() => ({})) } : {};
    this.ctx.logger.info(`[scenario harness] AllocationGroupOverlay Done (auto mode): ALLOCATE_SAVES player ${defender}, ${pending.length} pending batch(es)`);
    // Test mode: the overlay's _fresh_seed() is absi(RulesEngine.make_rng().rng.randi()) -- a NEW make_rng (one counter
    // tick) per seed: save dice seed, damage seed [, re-roll seed, damage seed]. allocate-saves.ts draws them all from
    // the one action RNG (one tick), which is the same first seed but a different damage seed and a counter one behind
    // Godot for every later roll. The overlay's draws are the UI's, so the harness supplies them as Godot's UI made them:
    // the action's RNG (the first forAction of this dispatch) answers each randi() from a fresh test-mode generator.
    const seeds = this.ctx.seeds;
    if (!seeds.testMode) return this.windowDispatch({ type: 'ALLOCATE_SAVES', player: defender, payload }, 'AllocationGroupOverlay Done');
    const forAction = seeds.forAction;
    const overlayRng = {
      randi: (): number => seeds.newRng().randi(),
    };
    seeds.forAction = (action) => {
      seeds.forAction = forAction;
      return new Proxy(overlayRng, {
        get: (t, k) => {
          if (k in t) return (t as Dict)[k as string];
          throw new UnsupportedScript(`AllocationGroupOverlay Done: the action RNG's ${String(k)} (only the overlay's _fresh_seed randi() is emulated)`);
        },
      }) as unknown as ReturnType<typeof forAction>;
    };
    try {
      return this.windowDispatch({ type: 'ALLOCATE_SAVES', player: defender, payload }, 'AllocationGroupOverlay Done');
    } finally {
      seeds.forAction = forAction;
    }
  }

  /**
   * A manual (defender-driven) AllocationGroupOverlay (AllocationGroupOverlay.gd), as its buttons move it:
   *   ORDER ConfirmButton (_on_confirm_pressed): rolls the save dice and the damage seed (two _fresh_seed()), then the
   *     Command Re-roll step (a failed die and the re-roll available: shooting only, as the engine's ShootingPhase
   *     passes it) or the PICK step (a real casualty choice) or the result (Done);
   *   RerollPanel KeepRollsButton / DiceChips/Die<i> (_on_keep_rolls_pressed / _on_reroll_die_pressed: two more seeds);
   *   PickPanel AutoPickButton (_on_auto_pick_pressed: the engine's allocation);
   *   the result (_finalize_batch): the batch's casualties written into the state (the scenarios read them there);
   *   ResultPanel DoneButton (_on_done_pressed): the batch to the phase -- the board put back and the engine's ONE
   *     ALLOCATE_SAVES sent (windows and the next weapon follow from it, as from APPLY_SAVES).
   * The overlay's steps are the engine's own (src/damage/allocate-saves.ts startAllocation / rerollSave / pickCasualties)
   * on a copy of the board; the seeds are drawn WHEN Godot's overlay draws them (each a new make_rng: one test-mode
   * counter tick) and replayed into the ALLOCATE_SAVES dispatch at Done, in the same order allocate-saves.ts draws them.
   * Not emulated: ConfirmRemovalButton (board picks), the ORDER step's reordering, the PRECISION picker, a FIGHT phase
   * holding more than one pending batch (the engine answers them in one ALLOCATE_SAVES).
   */
  private savesOverlay: { phase: number; targetId: string; batches: number; defender: number; step: 'order' | 'reroll' | 'pick' | 'result'; seeds: number[]; board: Dict | null; session: AllocationSession | null; batch: ReturnType<typeof startAllocation>['batch']; decision: Dict; written: { before: Dict; after: string } | null } | null = null;

  /** The overlay the phase's pending saves show now (a new batch: a fresh overlay at its ORDER step); null = none / auto mode. */
  private savesOverlayNow(): NonNullable<ScenarioRun['savesOverlay']> | null {
    const phase = Number(this.state.meta.phase);
    const pending = this.pendingSaves();
    if (pending === null) return (this.savesOverlay = null);
    const targetId = String(pending[0].target_unit_id ?? '');
    const defender = Number((this.state.units as Dict)?.[targetId]?.owner ?? 0);
    if (allocationAutoMode({ ctx: this.ctx, state: this.state } as never, defender)) return (this.savesOverlay = null);
    const o = this.savesOverlay;
    if (o === null || o.phase !== phase || o.targetId !== targetId || o.batches !== pending.length) this.savesOverlay = { phase, targetId, batches: pending.length, defender, step: 'order', seeds: [], board: null, session: null, batch: null, decision: {}, written: null };
    return this.savesOverlay;
  }

  /** The overlay's _fresh_seed() (absi(make_rng().rng.randi())): a new test-mode generator each, recorded for Done. */
  private overlaySeedRng(o: { seeds: number[] }): { randi(): number } {
    return {
      randi: (): number => {
        const v = this.ctx.seeds.newRng().randi();
        o.seeds.push(v);
        return v;
      },
    };
  }

  /**
   * The saves the AllocationGroupOverlay is up for: ShootingPhase pending_save_data, FightPhase pending_melee_save_data,
   * and (Y4) MovementPhase pending_save_data -- the 11e FIRE OVERWATCH snap shot's batch at the end of the Movement
   * phase (05.03: the defender allocates; MovementPhase._process_snap_apply_saves takes the overlay's APPLY_SAVES, the
   * engine's ALLOCATE_SAVES = phases/movement/end.ts processSnapAllocateSaves, the same allocate-saves.ts session with
   * the save Command Re-roll offered as the Shooting phase offers it).
   */
  private pendingSaves(): Dict[] | null {
    const phase = Number(this.state.meta.phase);
    const ps = (this.state.phase_state ?? {}) as Dict;
    const pending = (phase === Phase.SHOOTING ? ps.shooting?.pending_save_data : phase === Phase.FIGHT ? ps.fight?.pending_melee_save_data : phase === Phase.MOVEMENT ? ps.movement?.pending_save_data : null) as Dict[] | null | undefined;
    return Array.isArray(pending) && pending.length > 0 ? pending : null;
  }

  private savesOverlayStep(act: string, node: string, optional: boolean): StepOutcome {
    const o = this.savesOverlayNow();
    const hidden = (what: string): StepOutcome => (optional ? { status: 'pass' } : { status: 'fail', error: `AllocationGroupOverlay ${what} not shown (${node})` });
    if (o === null) return hidden('overlay');
    if (o.phase === Phase.FIGHT && o.batches > 1) throw new UnsupportedScript(`AllocationGroupOverlay (manual) with ${o.batches} pending melee batches: one overlay per batch, one ALLOCATE_SAVES for all, not emulated`);
    const env = (): never => ({ ctx: this.ctx, state: o.board }) as never;
    // _finalize_batch writes the batch's casualties into GameState as soon as the overlay reaches its result (the
    // scenarios read them before Done), but the phase hears of them (APPLY_SAVES: windows, the next weapon) only at
    // Done. The engine does both in its one ALLOCATE_SAVES, so: the batch's diffs are written now (as the overlay
    // writes them), and Done puts the board back and sends ALLOCATE_SAVES with the overlay's seeds (savesManualDone).
    const finalize = (): StepOutcome => {
      o.step = 'result';
      const fin = finalizeAllocation(env(), o.session!, o.batch!, o.board!, {});
      const before = structuredClone(this.state) as Dict;
      applyChanges(this.state as never, fin.diffs as never);
      o.written = { before, after: JSON.stringify(this.state) };
      return { status: 'pass' };
    };
    const after = (step: AllocationSession['step']): StepOutcome => {
      if (step === 'reroll' || step === 'pick') {
        o.step = step;
        return { status: 'pass' };
      }
      return finalize();
    };
    switch (act) {
      case 'saves_confirm': {
        if (o.step !== 'order') return hidden('ConfirmButton');
        // _pending_window_decider: a stratagem window waits first (the click only shows the error line)
        if (hasPendingStratagemWindow(this.state)) return { status: 'pass' };
        const sd = this.pendingSaves()![0];
        o.board = structuredClone(this.state) as Dict;
        // the save Command Re-roll: offered by the Shooting phase and the Movement snap shot (processSnapAllocateSaves), not the Fight
        const commandRerollAvailable = (o.phase === Phase.SHOOTING || o.phase === Phase.MOVEMENT) && isCommandRerollAvailable(this.ctx, this.state as never, o.defender, o.targetId).available;
        const st = startAllocation(env(), structuredClone(sd) as never, o.defender, {}, o.board, this.overlaySeedRng(o) as never, { commandRerollAvailable });
        if (st.session === null) return { status: 'fail', error: `AllocationGroupOverlay Confirm: ${st.errors.join('; ')}` };
        o.session = st.session;
        o.batch = st.batch;
        this.ctx.logger.info(`[scenario harness] AllocationGroupOverlay Confirm (manual): rolls ${JSON.stringify(st.session.current_rolls)} -> ${st.session.step}`);
        return after(st.session.step);
      }
      case 'saves_keep_rolls':
      case 'saves_reroll_die': {
        if (o.step !== 'reroll' || o.session === null) return hidden(act === 'saves_keep_rolls' ? 'KeepRollsButton' : 'die chip');
        const die = act === 'saves_reroll_die' ? Number(/Die(\d+)$/.exec(node)?.[1] ?? -1) : null;
        const r = rerollSave(env(), o.session, die, o.board!, this.overlaySeedRng(o) as never, {});
        if (r.batch === null) {
          // a passed die's chip is disabled: the click does nothing
          if (die !== null) return { status: 'pass' };
          return { status: 'fail', error: `AllocationGroupOverlay Keep Rolls: ${r.errors.join('; ')}` };
        }
        if (die !== null) o.decision.command_reroll = { die_index: die };
        o.batch = r.batch;
        return after(o.session.step);
      }
      case 'saves_confirm_removal':
        // shown only at the PICK step, enabled once the bases are picked on the board (not emulated)
        if (o.step !== 'pick') return hidden('ConfirmRemovalButton');
        throw new UnsupportedScript('AllocationGroupOverlay ConfirmRemovalButton: the casualty picks are board clicks on the bases (not emulated)');
      case 'saves_auto_pick': {
        if (o.step !== 'pick' || o.session === null) return hidden('AutoPickButton');
        const p = pickCasualties(env(), o.session, null, o.board!, {});
        if (p.batch === null) return { status: 'fail', error: `AllocationGroupOverlay Auto-pick: ${p.errors.join('; ')}` };
        o.batch = p.batch;
        return finalize();
      }
    }
    throw new Error(`savesOverlayStep: ${act}`);
  }

  /** ResultPanel Done of a manual overlay at its result: ALLOCATE_SAVES with the overlay's decisions, its seeds replayed. */
  private savesManualDone(optional: boolean): StepOutcome {
    const o = this.savesOverlayNow();
    if (o === null || o.step !== 'result') return optional ? { status: 'pass' } : { status: 'fail', error: 'AllocationGroupOverlay DoneButton not shown (the overlay is not at its result)' };
    if (o.phase === Phase.FIGHT && o.batches > 1) throw new UnsupportedScript(`AllocationGroupOverlay (manual) with ${o.batches} pending melee batches not emulated`);
    const payload: Dict = o.phase === Phase.FIGHT ? { allocations: [{ ...o.decision }] } : { ...o.decision };
    this.ctx.logger.info(`[scenario harness] AllocationGroupOverlay Done (manual): ALLOCATE_SAVES player ${o.defender} ${JSON.stringify(payload)}, ${o.seeds.length} overlay seed(s) replayed`);
    if (o.written !== null) {
      // the overlay's own writes since _finalize_batch, and nothing else: the board goes back for ALLOCATE_SAVES
      if (JSON.stringify(this.state) !== o.written.after) throw new UnsupportedScript('AllocationGroupOverlay Done: the board changed between the overlay\'s casualties and Done (not emulated)');
      const st = this.state as unknown as Dict;
      for (const k of Object.keys(st)) delete st[k];
      Object.assign(st, o.written.before);
    }
    const seeds = [...o.seeds];
    this.savesOverlay = null;
    const src = this.ctx.seeds;
    const forAction = src.forAction;
    src.forAction = (action) => {
      src.forAction = forAction;
      return new Proxy({ randi: (): number => {
        const v = seeds.shift();
        if (v === undefined) throw new UnsupportedScript('AllocationGroupOverlay Done (manual): the engine drew more seeds than the overlay did');
        return v;
      } }, {
        get: (t, k) => {
          if (k in t) return (t as Dict)[k as string];
          throw new UnsupportedScript(`AllocationGroupOverlay Done: the action RNG's ${String(k)} (only the overlay's _fresh_seed randi() is emulated)`);
        },
      }) as unknown as ReturnType<typeof forAction>;
    };
    try {
      return this.windowDispatch({ type: 'ALLOCATE_SAVES', player: o.defender, payload }, 'AllocationGroupOverlay Done');
    } finally {
      src.forAction = forAction;
    }
  }

  private keepRoll(optional: boolean): StepOutcome {
    // (Z5) A battle-shock re-roll offered inside the roll call folds into its card (CommandController._on_command_reroll_opportunity
    // -> _bs_handle_reroll_opportunity): no CommandRerollDialog.
    if (this.rollCall !== null && this.rollCall.mode === 'reroll_offer') return optional ? { status: 'pass' } : { status: 'fail', error: 'CommandRerollDialog not shown (the roll call card holds the re-roll offer)' };
    const on = (n: string): boolean => {
      try {
        return this.phaseProperty(n) === true;
      } catch (e) {
        if (e instanceof UnsupportedScript) return false;
        throw e;
      }
    };
    const active = Number(this.state.meta.active_player);
    if (on('_awaiting_reroll_decision')) return this.windowDispatch({ type: 'DECLINE_COMMAND_REROLL' }, 'Keep Roll');
    if (on('awaiting_reroll_decision')) return this.windowDispatch({ type: 'DECLINE_COMMAND_REROLL', player: active }, 'Keep Roll');
    if (on('awaiting_ability_reroll')) return this.windowDispatch({ type: 'DECLINE_ABILITY_REROLL', player: active }, 'Keep Roll');
    return optional ? { status: 'pass' } : { status: 'fail', error: 'CommandRerollDialog not shown (no re-roll decision waits)' };
  }

  /**
   * CommandRerollDialog Re-roll (command_reroll_used), as the controllers wire it:
   *   CommandController._on_command_reroll_used -> USE_COMMAND_REROLL {unit_id}
   *   MovementController._on_command_reroll_used -> USE_COMMAND_REROLL {actor_unit_id}
   *   ChargeController._on_command_reroll_used / _on_ability_reroll_used -> USE_COMMAND_REROLL / USE_ABILITY_REROLL {actor_unit_id}
   */
  private useReroll(optional: boolean): StepOutcome {
    // (Z5) A battle-shock re-roll offered inside the roll call folds into its card (CommandController._on_command_reroll_opportunity
    // -> _bs_handle_reroll_opportunity): no CommandRerollDialog.
    if (this.rollCall !== null && this.rollCall.mode === 'reroll_offer') return optional ? { status: 'pass' } : { status: 'fail', error: 'CommandRerollDialog not shown (the roll call card holds the re-roll offer)' };
    const prop = (n: string): unknown => {
      try {
        return this.phaseProperty(n);
      } catch (e) {
        if (e instanceof UnsupportedScript) return undefined;
        throw e;
      }
    };
    const phase = Number(this.state.meta.phase);
    if (prop('_awaiting_reroll_decision') === true) {
      const uid = String(prop('_reroll_pending_unit_id') ?? '');
      const key = phase === Phase.COMMAND ? 'unit_id' : 'actor_unit_id';
      return this.windowDispatch({ type: 'USE_COMMAND_REROLL', [key]: uid }, 'Re-roll');
    }
    if (prop('awaiting_reroll_decision') === true) return this.windowDispatch({ type: 'USE_COMMAND_REROLL', actor_unit_id: String(prop('reroll_pending_unit_id') ?? '') }, 'Re-roll');
    if (prop('awaiting_ability_reroll') === true) return this.windowDispatch({ type: 'USE_ABILITY_REROLL', actor_unit_id: String(prop('ability_reroll_unit_id') ?? '') }, 'Re-roll');
    return optional ? { status: 'pass' } : { status: 'fail', error: 'CommandRerollDialog not shown (no re-roll decision waits)' };
  }

  /**
   * Main's phase-end prompts (Y2): which are open. `confirmMade`: Main._phase_end_confirm was created (it is kept,
   * hidden, after an answer); the EndFight / ShootingSummary dialogs are freed when answered.
   */
  private phaseEnd: { confirm: boolean; confirmMade: boolean; endFight: { player: number } | null; shootingSummary: { action: Dict } | null; missionDiscard: { player: number } | null } = {
    confirm: false,
    confirmMade: false,
    endFight: null,
    shootingSummary: null,
    missionDiscard: null,
  };

  /** Main._phase_action_needs_confirm. */
  /**
   * Main._get_phase_action_label (Main.gd:12789): the PhaseActionButton's bare label; in the Fight phase the step's
   * own label (_get_fight_phase_action_label: Finish Pile Ins / Finish Consolidations / Pass (Unable to Fight) /
   * End Fight Phase). A single-player game: the selecting player's own button.
   */
  private phaseActionLabel(): string {
    switch (Number(this.state.meta.phase)) {
      case Phase.FORMATIONS: return 'Confirm Formations';
      case Phase.DEPLOYMENT: return 'End Deployment';
      case Phase.REDEPLOYMENT: return 'End Redeployment';
      case Phase.SCOUT_MOVES: return 'End Scout Moves';
      case Phase.ROLL_OFF:
      case Phase.FIRST_TURN_ROLLOFF: return 'Roll the dice';
      case Phase.COMMAND: return 'End Command Phase';
      case Phase.MOVEMENT: return 'End Movement Phase';
      case Phase.SHOOTING: return 'End Shooting Phase';
      case Phase.CHARGE: return 'End Charge Phase';
      case Phase.FIGHT: {
        const step = fightStep(this.state);
        if (step === 'PILE_IN') return 'Finish Pile Ins';
        if (step === 'CONSOLIDATE') return 'Finish Consolidations';
        const st = fightEndStatus(this.ctx, this.state) as Dict;
        if (st.step_over !== true && st.can_pass === true) return 'Pass (Unable to Fight)';
        return 'End Fight Phase';
      }
      case Phase.SCORING: return 'End Turn';
    }
    return 'End Phase';
  }

  private phaseActionNeedsConfirm(): boolean {
    const ph = Number(this.state.meta.phase);
    switch (ph) {
      case Phase.FORMATIONS:
      case Phase.ROLL_OFF:
      case Phase.FIRST_TURN_ROLLOFF:
      case Phase.DEPLOYMENT:
      case Phase.SHOOTING:
        return false;
      case Phase.COMMAND:
        return getUntestedBattleShockUnits(this.state).length === 0;
      case Phase.FIGHT:
        if (fightStep(this.state) !== 'FIGHT') return false;
        return (fightEndStatus(this.ctx, this.state) as Dict).step_over === true;
      case Phase.SCORING: {
        if (isGameComplete(this.state)) return false;
        const ap = Number(this.state.meta.active_player);
        if (isSecondaryInitialized(this.state, ap)) return getActiveMissions(this.state, ap).length === 0;
        return true;
      }
    }
    return true;
  }

  /** NetworkIntegration.route_action of an END_* and Main's refusal handling (_end_phase_refusal_stands / the local-advance fallback). */
  private routePhaseEnd(action: Dict, what: string): StepOutcome {
    const r = dispatch(this.ctx, this.state, action as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (r.success) {
      this.shootingControllerFrame(r.events);
      return { status: 'pass' };
    }
    if (r.failure === 'unported_action' || r.failure === 'no_handler') throw new UnsupportedScript(`engine: ${r.error}`);
    // _end_phase_refusal_stands: END_FIGHT, or any END_* while a stratagem window holds the phase -> a toast, no advance.
    if (String(action.type) === 'END_FIGHT' || String(action.type) === 'END_SCOUT_PHASE' || this.phaseDecider() > 0) return { status: 'pass' };
    throw new UnsupportedScript(`${what} refused (${r.error}): Main falls back to PhaseManager.advance_to_next_phase (no engine binding)`);
  }

  /** Main._on_phase_action_pressed (single-player, no tutorial; `answered`: the replay from the confirm's OK). */
  private phaseActionPress(answered: boolean): StepOutcome {
    const ph = Number(this.state.meta.phase);
    const ap = Number(this.state.meta.active_player);
    const aiActive = this.ctx.seats.isAi(ap);
    // A staged-but-unconfirmed charge move (ChargeController.is_charge_move_in_progress) outranks the prompt:
    // the harness stages no charge move from the UI, so it never is.
    if (!answered && this.phaseActionNeedsConfirm() && !aiActive) {
      if (this.phaseEnd.confirm) return { status: 'pass' };
      this.phaseEnd.confirm = true;
      this.phaseEnd.confirmMade = true;
      return { status: 'pass' };
    }
    switch (ph) {
      case Phase.REDEPLOYMENT:
        return this.routePhaseEnd({ type: 'END_REDEPLOYMENT_PHASE', player: ap }, 'END_REDEPLOYMENT_PHASE');
      case Phase.SCOUT_MOVES:
        return this.routePhaseEnd({ type: 'END_SCOUT_MOVES', player: ap }, 'END_SCOUT_MOVES');
      // (AI3) Main._on_phase_action_pressed, SCOUT: _scout_cleanup_after_move, then END_SCOUT_PHASE (it commits the staged
      // scout moves; a refusal is a toast, the phase does not advance).
      case Phase.SCOUT:
        this.scoutCtlState();
        this.scoutCtl.active = '';
        this.scoutCtl.dragging = false;
        this.scoutCtl.dragModel = '';
        return this.routePhaseEnd({ type: 'END_SCOUT_PHASE', player: ap }, 'END_SCOUT_PHASE');
      case Phase.COMMAND:
        if (getUntestedBattleShockUnits(this.state).length > 0) throw new UnsupportedScript('PhaseActionButton: BattleShockConfirmationDialog (untested battle-shock units) is not emulated');
        return this.routePhaseEnd({ type: 'END_COMMAND', player: ap }, 'END_COMMAND');
      case Phase.MOVEMENT: {
        // MovementController._auto_confirm_all_pending_moves: only nothing staged is emulated.
        const moves = (((this.state.phase_state ?? {}) as Dict).movement?.active_moves ?? {}) as Dict;
        if (Object.values(moves).some((m) => (m as Dict)?.completed !== true)) throw new UnsupportedScript('PhaseActionButton: MovementController._auto_confirm_all_pending_moves with a staged move is not emulated');
        return this.routePhaseEnd({ type: 'END_MOVEMENT', player: ap }, 'END_MOVEMENT');
      }
      case Phase.SHOOTING:
        // T5-UX9: the summary dialog stands in as the confirmation (skipped for an AI seat).
        if (!aiActive) {
          this.phaseEnd.shootingSummary = { action: { type: 'END_SHOOTING', player: ap } };
          return { status: 'pass' };
        }
        return this.routePhaseEnd({ type: 'END_SHOOTING', player: ap }, 'END_SHOOTING');
      case Phase.CHARGE:
        return this.routePhaseEnd({ type: 'END_CHARGE', player: ap }, 'END_CHARGE');
      case Phase.FIGHT: {
        if (fightStep(this.state) === 'FIGHT') {
          const st = fightEndStatus(this.ctx, this.state) as Dict;
          if (st.pre_pile_in === true) return { status: 'pass' }; // a toast
          if (st.step_over !== true) {
            if (st.can_pass === true) {
              const sel = Number(st.selecting_player);
              // _show_end_fight_confirmation_dialog: an AI seat passes at once.
              if (this.ctx.seats.isAi(sel)) return this.routePhaseEnd({ type: 'END_FIGHT', player: sel }, 'END_FIGHT');
              this.phaseEnd.endFight = { player: sel };
              return { status: 'pass' };
            }
            return { status: 'pass' }; // 12.04: "Every eligible unit must fight" toast
          }
        }
        return this.routePhaseEnd({ type: 'END_FIGHT', player: ap }, 'END_FIGHT');
      }
      case Phase.SCORING: {
        if (isGameComplete(this.state)) return { status: 'pass' };
        // Main._on_phase_action_pressed SCORING (Main.gd:13075-13099; Y1): the MissionDiscardDialog when the player has an
        // active secondary that may be discarded (SMM.can_voluntarily_discard per card) or a met card to score or hold
        // (get_pending_secondary_scores); _show_mission_discard_dialog ends the turn at once for an AI seat. With no such
        // card (or no active one) the turn just ends.
        if (isSecondaryInitialized(this.state, ap)) {
          const active = getActiveMissions(this.state, ap);
          let prompt = active.some((_m, i) => canVoluntarilyDiscard(this.state, ap, i).allowed);
          if (getPendingSecondaryScores(this.state, ap).length > 0) prompt = true;
          if (active.length > 0 && prompt && !this.ctx.seats.isAi(ap)) {
            this.phaseEnd.missionDiscard = { player: ap };
            return { status: 'pass' };
          }
        }
        return this.routePhaseEnd({ type: 'END_SCORING', player: ap }, 'END_SCORING');
      }
      case Phase.MORALE:
        return this.routePhaseEnd({ type: 'END_MORALE', player: ap }, 'END_MORALE');
    }
    throw new UnsupportedScript(`PhaseActionButton in phase ${ph} (its own dialog / controller) is not emulated`);
  }

  /** The phase-end prompt steps (classify.ts PHASE_END_SCRIPTS, the PhaseActionButton / ConfirmEnd* clicks). */
  private phaseEndStep(s: ScenarioStep): StepOutcome {
    const optional = !!s.optional;
    switch (s.act) {
      case 'phase_action':
        return this.mappedOutcome(s, this.phaseActionPress(false), s.returns ?? null);
      case 'phase_end_ok': {
        // Main._on_phase_end_confirmed: the OK hides the dialog and replays the press past the gate.
        if (!this.phaseEnd.confirm) {
          if (s.guarded) return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
          if (!this.phaseEnd.confirmMade) return { status: 'fail', error: 'Main._phase_end_confirm is null (never shown)' };
        }
        this.phaseEnd.confirm = false;
        return this.mappedOutcome(s, this.phaseActionPress(true), s.returns ?? null);
      }
      case 'phase_end_text': {
        // The first visible, enabled Button whose text is exactly this: the confirm's OK carries the phase's
        // "End X Phase" label; the shooting summary's ConfirmEndShooting reads "End Shooting Phase".
        const ph = Number(this.state.meta.phase);
        const name = String(PHASE_NAMES[ph] ?? '');
        // The confirm's ok_button_text is the phase action's bare label (Main._show_phase_end_confirm).
        const label = this.phaseActionLabel();
        if (this.phaseEnd.shootingSummary !== null && s.text === 'End Shooting Phase') return this.phaseEndStep({ ...s, act: 'confirm_end_shooting' });
        if (this.phaseEnd.confirm && s.text === label) {
          this.phaseEnd.confirm = false;
          return this.phaseActionPress(true);
        }
        throw new UnsupportedScript(`click_node "${String(s.text)}": no emulated dialog shows that button (phase ${name})`);
      }
      case 'phase_action_text': {
        // click_node {button_text: "[Enter] <label>"}: Main's PhaseActionButton by its text (KBM prefix + the phase
        // action's label, Main._get_phase_button_text), pressed as /root/Main/PhaseActionButton is.
        if (s.text === `[Enter] ${this.phaseActionLabel()}`) return this.phaseActionPress(false);
        throw new UnsupportedScript(`click_node "${String(s.text)}": the PhaseActionButton reads "[Enter] ${this.phaseActionLabel()}"`);
      }
      case 'phase_end_read': {
        const open = s.dialog === 'confirm' ? this.phaseEnd.confirm : s.dialog === 'end_fight' ? this.phaseEnd.endFight !== null : this.phaseEnd.shootingSummary !== null;
        if (s.form === 'open_strict' && !this.phaseEnd.confirmMade) return { status: 'fail', error: 'Main._phase_end_confirm is null (never shown)' };
        return this.mappedOutcome(s, { status: 'pass' }, s.form === 'closed' ? !open : open);
      }
      case 'mission_discard_skip': {
        // MissionDiscardDialog "End Turn Without Discarding" -> Main._on_end_scoring_without_discard: END_SCORING.
        const d = this.phaseEnd.missionDiscard;
        if (d === null) return optional ? this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null) : { status: 'fail', error: 'MissionDiscardDialog not shown' };
        this.phaseEnd.missionDiscard = null;
        return this.mappedOutcome(s, this.routePhaseEnd({ type: 'END_SCORING', player: d.player }, 'END_SCORING'), s.returns ?? null);
      }
      case 'confirm_end_fight': {
        const d = this.phaseEnd.endFight;
        if (d === null) return optional ? this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null) : { status: 'fail', error: 'EndFightConfirmationDialog not shown' };
        this.phaseEnd.endFight = null;
        return this.mappedOutcome(s, this.routePhaseEnd({ type: 'END_FIGHT', player: d.player }, 'END_FIGHT'), s.returns ?? null);
      }
      case 'confirm_end_shooting': {
        const d = this.phaseEnd.shootingSummary;
        const pressed = (v: boolean): unknown => (s.returns === 'pressed' ? v : (s.returns ?? null));
        if (d === null) return optional ? this.mappedOutcome(s, { status: 'pass' }, pressed(false)) : { status: 'fail', error: 'ShootingPhaseSummaryDialog not shown' };
        this.phaseEnd.shootingSummary = null;
        // Main._on_shooting_summary_confirmed: the END_SHOOTING with _summary_confirmed (no local-advance fallback refusal check).
        return this.mappedOutcome(s, this.routePhaseEnd({ ...d.action, _summary_confirmed: true }, 'END_SHOOTING'), pressed(true));
      }
    }
    throw new Error(`phaseEndStep: ${String(s.act)}`);
  }

  /**
   * HeroicInterventionDialog Decline: ChargeController shows the dialog to a human defender while the Charge phase
   * awaits the decision (an AI seat answers through AIPlayer instead); Decline sends DECLINE_HEROIC_INTERVENTION {player}.
   */
  /**
   * ScenarioRunner.event_log_count_containing(needle) (ScenarioRunner.gd:2008; Z1): GameEventLog entries containing the
   * needle, over the run's log (game-event-log.ts: a subset of Godot's, so only "at least N" checks are mapped here).
   * A wait_for_script polls: the AI seats act between polls (one evaluation per action delay) until timeout_s.
   */
  private eventLogCount(s: ScenarioStep): StepOutcome {
    const clauses = (s.clauses ?? []) as Array<{ needle: string; min: number }>;
    const count = (needle: string): number => this.gameEventLog.filter((t) => t.includes(needle)).length;
    const ok = (): boolean => clauses.every((c) => count(c.needle) >= c.min);
    // The harness's Game Log holds a subset of Godot's lines (it counts low, never high): a count that reaches the
    // expectation is evidence; one that does not cannot refute Godot (the line may be one the port does not write
    // yet, e.g. a combat header on a path without it), so it is a run-time cut, not a failure.
    const short = (): string => clauses.filter((c) => count(c.needle) < c.min).map((c) => `"${c.needle}" ${count(c.needle)} < ${c.min}`).join(', ');
    if (s.mode === 'count') {
      if (count(clauses[0].needle) < clauses[0].min) throw new UnsupportedScript(`Game Log: ${short()} (the harness log holds a subset of Godot's lines)`);
      return this.mappedOutcome(s, { status: 'pass' }, count(clauses[0].needle));
    }
    if (s.wait === true && this.ai !== null) {
      const timeout = Number(s.timeout_s ?? 10);
      const poll = Number(s.poll_s ?? 0.25);
      for (let t = 0; !ok() && t < timeout; t += poll) {
        this.ai.tick(Math.max(1, Math.floor(poll / aiActionDelay(this.ctx, this.aiSpeedPreset))));
        this.endOfFrame();
      }
    }
    if (s.wait === true && this.ai === null) {
      // (Z5) Shoot All Remaining's 0.3 s timers fire while the step polls.
      const timeout = Number(s.timeout_s ?? 10);
      const poll = Number(s.poll_s ?? 0.25);
      for (let t = 0; !ok() && this.autoShoot.inProgress && t < timeout; t += poll) this.autoShootTick(Math.max(1, Math.floor(poll / AUTO_SHOOT_TIMER_S + 1e-9)));
    }
    if (!ok()) throw new UnsupportedScript(`Game Log wait: ${short()} (the harness log holds a subset of Godot's lines)`);
    return this.mappedOutcome(s, { status: 'pass' }, true);
  }

  /**
   * TemptingTargetDialog Pick_<objective> (Z1): CommandController._show_tempting_target_dialog shows the dialog to the
   * drawing player's opponent (not an AI) while A Tempting Target waits on its pick (pending_interaction), with one
   * Pick_ row per No Man's Land objective; a pick sends RESOLVE_TEMPTING_TARGET {player: the drawer, objective_id}
   * (_on_tempting_target_resolved).
   */
  private temptingTargetPick(s: ScenarioStep): StepOutcome {
    const missing = (): StepOutcome => (s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` });
    if (Number(this.state.meta.phase) !== Phase.COMMAND) return missing();
    const drawer = [1, 2].find((p) => getActiveMissions(this.state, p).some((m) => String((m as Dict).id) === 'a_tempting_target' && (m as Dict).pending_interaction === true));
    if (drawer === undefined || this.ctx.seats.isAi(3 - drawer)) return missing();
    const objId = String(s.node ?? '').split('/').pop()!.replace(/^Pick_/, '');
    const nml = (((this.state.board as Dict)?.objectives ?? []) as Dict[]).filter((o) => String(o.zone ?? '') === 'no_mans_land').map((o) => String(o.id));
    if (!nml.includes(objId)) return missing();
    return this.windowDispatch({ type: 'RESOLVE_TEMPTING_TARGET', player: drawer, objective_id: objId }, `TemptingTargetDialog Pick_${objId}`);
  }

  /**
   * Ork11eReactiveMovePanel (Ork11eReactiveMovePanel.gd, Z1): ShootingController / FightController open it for a HUMAN
   * mover while the phase's reactive move waits (ork11e_reactive_move_info() not empty). A button sends its
   * ORK11E_REACTIVE_MOVE_* action for info.player (the controller's ork11e_dispatch_reactive_move_action: a refusal is a
   * toast). Confirm is disabled until the move is legal and Re-roll shows only for a surge with its re-roll left: a click
   * on those lands on nothing.
   */
  private reactiveMovePanel(s: ScenarioStep): StepOutcome {
    const ph = Number(this.state.meta.phase);
    const info: Dict = ph === Phase.SHOOTING ? new ShootingPhase(this.ctx, this.state, null).ork11eReactiveMoveInfo() : ph === Phase.FIGHT ? fightReactiveMoveInfo(this.ctx, this.state) : {};
    const player = Number(info.player ?? 0);
    if (Object.keys(info).length === 0 || player <= 0 || this.ctx.seats.isAi(player)) {
      return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
    }
    const button = String(s.node ?? '').split('/').pop() ?? '';
    const type = ({ AutoButton: 'ORK11E_REACTIVE_MOVE_AUTO', RerollButton: 'ORK11E_REACTIVE_MOVE_REROLL', ResetButton: 'ORK11E_REACTIVE_MOVE_RESET', SkipButton: 'ORK11E_REACTIVE_MOVE_SKIP', ConfirmButton: 'ORK11E_REACTIVE_MOVE_CONFIRM' } as Record<string, string>)[button];
    if (button === 'ConfirmButton' && info.valid !== true) return { status: 'pass' };
    if (button === 'RerollButton' && (String(info.kind) !== 'surge' || info.reroll_available !== true)) return { status: 'pass' };
    return this.clickDispatch({ type, player }, `Ork11eReactiveMovePanel ${button}`);
  }

  /**
   * TankShockDialog Decline (Z1): ChargeController shows the dialog to the vehicle's (human) owner while the phase waits
   * on the Tank Shock decision (ChargePhase awaiting_tank_shock, set only with eligible targets) and sends
   * DECLINE_TANK_SHOCK (ChargeController._on_tank_shock_declined).
   */
  private declineTankShock(optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).charge as Dict | undefined;
    const vehicle = String(L?.tank_shock_vehicle_unit_id ?? '');
    const player = Number(((this.state.units ?? {}) as Dict)[vehicle]?.owner ?? 0);
    const shown = Number(this.state.meta.phase) === Phase.CHARGE && L?.awaiting_tank_shock === true && !this.ctx.seats.isAi(player);
    if (!shown) return optional ? { status: 'pass' } : { status: 'fail', error: 'TankShockDialog not shown (no Tank Shock decision waits)' };
    return this.windowDispatch({ type: 'DECLINE_TANK_SHOCK', actor_unit_id: '' }, 'Tank Shock Decline');
  }

  /**
   * (AI3) CoherencyRemovalDialog (ScoringController._on_coherency_removal_required, 11e 03.03): while the Scoring phase
   * awaits the removals (_awaiting_coherency_removal), one Row_<uid> per _coherency_removal_pending entry (the phase's
   * human units) with a Remove_<uid>_<model> button per offender. A press sends REMOVE_MODEL_FOR_COHERENCY {unit_id,
   * model_id} (scoring_action_requested -> NetworkIntegration.route_action's player), then _recheck_coherency_removal
   * (call_deferred): the dialog again while removals remain, else END_TURN re-dispatched. Not modelled: networked play.
   */
  private coherencyRemoval(node: string, optional: boolean): StepOutcome {
    if (this.ctx.seats.networked) throw new UnsupportedScript('CoherencyRemovalDialog in networked play');
    const pendingNow = (): Dict[] => {
      const L = ((this.state.phase_state ?? {}) as Dict).scoring as Dict | undefined;
      return Number(this.state.meta.phase) === Phase.SCORING && L?._awaiting_coherency_removal === true ? ((L._coherency_removal_pending ?? []) as Dict[]) : [];
    };
    const m = /\/Content\/Row_([^/]+)\/Remove_([^/]+)$/.exec(node);
    const entry = m === null ? undefined : pendingNow().find((e) => String(e.unit_id) === m[1] && m[2].startsWith(`${m[1]}_`));
    const mid = entry === undefined ? '' : m![2].slice(m![1].length + 1);
    if (entry === undefined || !((entry.offenders ?? []) as unknown[]).map(String).includes(mid)) return optional ? { status: 'pass' } : { status: 'fail', error: `no node ${node} (CoherencyRemovalDialog not shown / no such offender)` };
    const o = this.windowDispatch({ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: m![1], model_id: mid, player: this.routedPlayer() }, 'Coherency removal');
    if (o.status !== 'pass') return o;
    // _recheck_coherency_removal: coherency restored -> END_TURN for the active player (the scoring_action_requested route)
    if (pendingNow().length === 0 && Number(this.state.meta.phase) === Phase.SCORING) {
      this.ctx.logger.info('[scenario harness] 03.03 coherency restored — re-dispatching END_TURN');
      return this.windowDispatch({ type: 'END_TURN', player: this.routedPlayer() }, 'END_TURN (coherency restored)');
    }
    return o;
  }

  /**
   * (AI3) GuardSelectionDialog (CommandController._check_pending_guard_prompt, 11e Burden of Trust): in the Command
   * phase, for a human active player with SMM.get_pending_guard_choice non-empty (objectives to guard). Actions/
   * KeepAutoGuards -> DISMISS_GUARDS {player} (the auto-picked guards stay). Not modelled: ConfirmGuards (the per-row
   * pickers), PickBoard_<obj> (the board pick), the review dialog's ordering (its Done is a no-op here), networked play.
   */
  private guardSelectionDialog(node: string, optional: boolean): StepOutcome {
    if (this.ctx.seats.networked) throw new UnsupportedScript('GuardSelectionDialog in networked play');
    const player = Number(this.state.meta.active_player);
    const pend = Number(this.state.meta.phase) === Phase.COMMAND && !this.ctx.seats.isAi(player) ? pendingGuardChoice(this.state as Dict, player) : {};
    const open = ((pend.objectives ?? []) as unknown[]).length > 0;
    if (!open) return optional ? { status: 'pass' } : { status: 'fail', error: `no node ${node} (GuardSelectionDialog not shown)` };
    if (!node.endsWith('/Content/Actions/KeepAutoGuards')) throw new UnsupportedScript(`GuardSelectionDialog ${node.split('/').pop()} (the pickers / board pick are not emulated)`);
    return this.windowDispatch({ type: 'DISMISS_GUARDS', player }, 'GuardSelectionDialog Keep');
  }

  /**
   * (AI3) CardActionDialog (ScoringController._on_card_action_choice_required, 11e primary card actions): while the
   * Scoring phase awaits the choice (_awaiting_card_action) for a human player (_card_action_pending.player). Single
   * mode: Pick_<target> -> RESOLVE_CARD_ACTION {targets: [target], player}; Actions/SkipCardAction -> SKIP_CARD_ACTION
   * {player}; then _recheck_card_action (call_deferred): the dialog again while the phase still awaits, else END_TURN
   * re-dispatched. Not modelled: the multi-pick mode (Check_<target> / ConfirmCardAction), networked play.
   */
  private cardActionDialog(node: string, optional: boolean): StepOutcome {
    if (this.ctx.seats.networked) throw new UnsupportedScript('CardActionDialog in networked play');
    const L = ((this.state.phase_state ?? {}) as Dict).scoring as Dict | undefined;
    const pend = (L?._card_action_pending ?? {}) as Dict;
    const player = Number(pend.player ?? this.state.meta.active_player);
    const open = Number(this.state.meta.phase) === Phase.SCORING && L?._awaiting_card_action === true && Object.keys(pend).length > 0 && !this.ctx.seats.isAi(player);
    const hidden = (): StepOutcome => (optional ? { status: 'pass' } : { status: 'fail', error: `no node ${node} (CardActionDialog not shown / no such target)` });
    if (!open) return hidden();
    if (String(pend.mode ?? 'single') === 'multi') throw new UnsupportedScript('CardActionDialog multi-pick mode (Check_<target> / ConfirmCardAction)');
    const pick = /\/Content\/Pick_([^/]+)$/.exec(node);
    let action: Dict;
    if (pick !== null) {
      const tid = ((pend.targets ?? []) as Dict[]).map((t) => String(t.id ?? '')).find((t) => t === pick[1]);
      if (tid === undefined) return hidden();
      action = { type: 'RESOLVE_CARD_ACTION', targets: [tid], player };
    } else action = { type: 'SKIP_CARD_ACTION', player };
    const o = this.windowDispatch(action, `CardActionDialog ${String(action.type)}`);
    if (o.status !== 'pass') return o;
    const after = ((this.state.phase_state ?? {}) as Dict).scoring as Dict | undefined;
    if (Number(this.state.meta.phase) === Phase.SCORING && after?._awaiting_card_action !== true) {
      this.ctx.logger.info('[scenario harness] card action resolved — re-dispatching END_TURN');
      return this.windowDispatch({ type: 'END_TURN', player: this.routedPlayer() }, 'END_TURN (card action resolved)');
    }
    return o;
  }

  /**
   * (AI3) RapidIngressDialog (MovementController._on_rapid_ingress_opportunity, a human defender while the Movement phase
   * awaits the decision: _awaiting_rapid_ingress, one row per _rapid_ingress_eligible_units entry): Use_<uid>
   * (_on_rapid_ingress_used) -> USE_RAPID_INGRESS {unit_id, player, actor_unit_id}; DeclineButton
   * (_on_rapid_ingress_declined) -> DECLINE_RAPID_INGRESS {player, actor_unit_id: ""}. Not modelled: networked play, the
   * dialog's countdown.
   */
  private rapidIngressDialog(node: string, optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).movement as Dict | undefined;
    const player = Number(L?._rapid_ingress_player ?? 0);
    const eligible = ((L?._rapid_ingress_eligible_units ?? []) as Dict[]).map((u) => String(u.unit_id ?? ''));
    const open = Number(this.state.meta.phase) === Phase.MOVEMENT && L?._awaiting_rapid_ingress === true && eligible.length > 0 && !this.ctx.seats.isAi(player);
    if (this.ctx.seats.networked) throw new UnsupportedScript('RapidIngressDialog in networked play');
    const use = /\/Row_([^/]+)\/Use_([^/]+)$/.exec(node);
    const uid = use !== null && use[1] === use[2] ? eligible.find((u) => u.replace(/[.:@/"%]/g, '_') === use[1]) : undefined;
    if (!open || (use !== null && uid === undefined)) return optional ? { status: 'pass' } : { status: 'fail', error: `no node ${node} (RapidIngressDialog not shown / unit not offered)` };
    if (use !== null) return this.windowDispatch({ type: 'USE_RAPID_INGRESS', unit_id: uid, player, actor_unit_id: uid }, 'Rapid Ingress Use');
    return this.windowDispatch({ type: 'DECLINE_RAPID_INGRESS', player, actor_unit_id: '' }, 'Rapid Ingress Decline');
  }

  /**
   * (AI3) HeroicInterventionDialog's per-unit buttons (11e 15.11: Leap_<uid> "Leap to Defend" / Fray_<uid> "Into the
   * Fray", one row per eligible unit the offer listed): _on_use_pressed -> ChargeController._on_heroic_intervention_used
   * -> USE_HEROIC_INTERVENTION {unit_id, player, mode}.
   */
  private useHeroicIntervention(node: string, optional: boolean): StepOutcome {
    const m = /\/Row_([^/]+)\/(Leap|Fray)_([^/]+)$/.exec(node);
    const L = ((this.state.phase_state ?? {}) as Dict).charge as Dict | undefined;
    const player = Number(L?.heroic_intervention_player ?? 0);
    const shown = m !== null && m[1] === m[3] && Number(this.state.meta.phase) === Phase.CHARGE && L?.awaiting_heroic_intervention === true && !this.ctx.seats.isAi(player)
      && heroicInterventionEligibleUnits11e(this.ctx, this.state, player).some((u) => String(u.unit_id) === m[1]);
    if (!shown) return optional ? { status: 'pass' } : { status: 'fail', error: `no node ${node} (HeroicInterventionDialog not shown / unit not offered)` };
    return this.windowDispatch({ type: 'USE_HEROIC_INTERVENTION', unit_id: m![1], player, mode: m![2] === 'Leap' ? 'leap_to_defend' : 'into_the_fray' }, `Heroic Intervention ${m![2]}`);
  }

  private declineHeroicIntervention(optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).charge as Dict | undefined;
    const player = Number(L?.heroic_intervention_player ?? 0);
    const shown = Number(this.state.meta.phase) === Phase.CHARGE && L?.awaiting_heroic_intervention === true && !this.ctx.seats.isAi(player);
    if (!shown) return optional ? { status: 'pass' } : { status: 'fail', error: 'HeroicInterventionDialog not shown (no Heroic Intervention decision waits)' };
    return this.windowDispatch({ type: 'DECLINE_HEROIC_INTERVENTION', player }, 'Heroic Intervention Decline');
  }

  /**
   * CommandPanel BattleShockRollCallButton -> CommandController.start_battle_shock_sequence("", false) (CommandController.gd:888):
   * nothing while the roll call runs, with no queue or an AI active seat; BEGIN_BATTLE_SHOCK_STEP while the step's window
   * has not opened; while a window waits the roll call reopens once it has closed (stratagem_window_closed ->
   * call_deferred start_battle_shock_sequence: rollCallFrame); otherwise BattleShockSequenceDialog opens (rollCall).
   */
  private battleShockRollCall(): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.COMMAND) return { status: 'fail', error: 'BattleShockRollCallButton outside the Command phase' };
    this.rollCallStart(false);
    return { status: 'pass' };
  }

  /**
   * The CommandPanel's Combat Doctrines block (Z5; SWArmyRules11e.build_command_ui, CommandController.gd:743): built for
   * the active player when show_command_ui; a doctrine button is enabled while selection_open and doctrine_available, the
   * "No doctrine this turn" button exists only while selection_open. A pressed button sends SELECT_COMBAT_DOCTRINE
   * {doctrine_key, player} / SKIP_COMBAT_DOCTRINE {player} (command_action_requested). A real click on a disabled button
   * does nothing (ScenarioRunner's click still passes); emit_pressed fires the handler regardless.
   */
  /**
   * (Z5) SW11eDoctrine_<d> read (SWArmyRules11e._build_doctrine_box :400-418): "no button" when the block is not built,
   * else the button's text ("<LABEL>", "  (used)" at its limit, "  (<extra source>)" after one use) and disabled
   * (not selection_open or not doctrine_available).
   */
  private swDoctrineRead(s: ScenarioStep): StepOutcome {
    const d = String(s.doctrine);
    const player = Number(this.state.meta.active_player);
    const env = { ctx: this.ctx, state: this.state as Dict };
    const shown = Number(this.state.meta.phase) === Phase.COMMAND && swShowCommandUi(this.state as Dict, player);
    if (!shown) {
      if (!s.guarded) throw new UnsupportedScript(`SW11eDoctrine_${d}: no node (Combat Doctrines block not built; a null node in Godot)`);
      return this.mappedOutcome(s, { status: 'pass' }, 'no button');
    }
    const usedN = swTimesUsed(this.state as Dict, player, d);
    const can = swSelectionOpen(env, player) && swDoctrineAvailable(env, player, d);
    let extra = swDoctrineExtraSource(env, player, d);
    if (extra === '' || usedN >= 2) extra = swHasCodexDiscipline(this.state as Dict, player) ? 'Codex Discipline' : extra;
    const text = `${String(SW_DOCTRINE_LABELS[d]).toUpperCase()}${usedN >= swDoctrineLimit(env, player, d) ? '  (used)' : usedN >= 1 ? `  (${extra})` : ''}`;
    const want = ((s.contains ?? []) as string[]);
    return this.mappedOutcome(s, { status: 'pass' }, want.every((w) => text.includes(w)) && (s.want_disabled === undefined ? true : s.want_disabled === !can));
  }

  private swDoctrineButton(s: ScenarioStep): StepOutcome {
    const optional = !!s.optional;
    const d = String(s.node ?? '').split('_').pop()!;
    const player = Number(this.state.meta.active_player);
    const env = { ctx: this.ctx, state: this.state as Dict };
    const shown = Number(this.state.meta.phase) === Phase.COMMAND && swShowCommandUi(this.state as Dict, player) && (d !== 'skip' || swSelectionOpen(env, player));
    if (!shown) return optional ? { status: 'pass' } : { status: 'fail', error: `${String(s.node)}: no node (Combat Doctrines block not built)` };
    const enabled = d === 'skip' || (swSelectionOpen(env, player) && swDoctrineAvailable(env, player, d));
    if (!enabled && s.emit_pressed !== true) return { status: 'pass' };
    const action = d === 'skip' ? { type: 'SKIP_COMBAT_DOCTRINE', player } : { type: 'SELECT_COMBAT_DOCTRINE', doctrine_key: d, player };
    return this.windowDispatch(action, `SW11eDoctrine_${d}`);
  }

  /**
   * CommandController's Battle-shock roll call (Z5): _bs_* and the BattleShockSequenceDialog it shows (dialogs/
   * BattleShockSequenceDialog.gd), as a model: the card's mode, the unit under test (a fresh get_battle_shock_queue row),
   * the settled result, the dice faces and the tally. The tumble's timers are not modelled: a roll settles in the frame
   * its result arrives (the scenarios wait past ROLL_ANIM_DURATION).
   */
  private rollCall: {
    order: string[];
    index: number;
    mode: 'awaiting_roll' | 'rolling' | 'reroll_offer' | 'result' | 'summary';
    entry: Dict;
    result: Dict;
    payload: Dict;
    dice: [number, number];
    rerollNote: string;
    passed: string[];
    failed: string[];
    auto: string[];
    endPhaseAfter: boolean;
  } | null = null;
  /** start_battle_shock_sequence connected to the phase's stratagem_window_closed (CONNECT_ONE_SHOT, deferred). */
  private rollCallReopen: { endPhaseAfter: boolean } | null = null;
  /** _on_phase_stratagem_window_closed("unit_battle_shocked", used) -> call_deferred _bs_refresh_after_unit_battle_shocked_stratagem. */
  private rollCallRefresh = false;

  /** start_battle_shock_sequence(start_unit_id = "", end_phase_after). */
  private rollCallStart(endPhaseAfter: boolean): boolean {
    if (this.rollCall !== null) return false;
    if (Number(this.state.meta.phase) !== Phase.COMMAND) return false;
    const queue = getBattleShockQueue(this.ctx, this.state);
    if (queue.length === 0) return false;
    if (this.ctx.seats.isAi(Number(this.state.meta.active_player))) return false;
    if (!battleShockStepWindowOpened(this.state)) {
      this.execute({ type: 'BEGIN_BATTLE_SHOCK_STEP', player: this.routedPlayer() });
      if (hasPendingStratagemWindow(this.state)) {
        this.ctx.logger.info('[scenario harness] CommandController: Battle-shock step started — roll call opens after the stratagem decision');
        this.rollCallReopen = { endPhaseAfter };
        return true;
      }
    }
    if (hasPendingStratagemWindow(this.state)) {
      this.ctx.logger.info('[scenario harness] CommandController: Battle-shock roll call waits — a stratagem window is still open');
      this.rollCallReopen = { endPhaseAfter };
      return true;
    }
    this.rollCall = { order: queue.map((e) => String(e.unit_id ?? '')), index: 0, mode: 'awaiting_roll', entry: {}, result: {}, payload: {}, dice: [1, 1], rerollNote: '', passed: [], failed: [], auto: [], endPhaseAfter };
    this.ctx.logger.info(`[scenario harness] CommandController: Battle-shock roll call started — ${queue.length} test(s), order=${JSON.stringify(this.rollCall.order)}`);
    this.rollCallShowCurrent();
    return true;
  }

  /** NetworkIntegration.route_action's single-player `player`: the pending window's decider, else the active player. */
  private routedPlayer(): number {
    const decider = getPendingStratagemWindowDecider(this.state);
    return decider > 0 ? decider : Number(this.state.meta.active_player);
  }

  /** CommandController command_action_requested -> Main._on_command_action_requested -> NetworkIntegration.route_action. */
  private rollCallRoute(action: Dict): Dict {
    return this.execute({ ...action, player: this.routedPlayer(), timestamp: 0 });
  }

  /** _bs_entry_for(unit_id): the unit's fresh queue row, or {} once it no longer owes a test. */
  private rollCallEntryFor(uid: string): Dict {
    return getBattleShockQueue(this.ctx, this.state).find((e) => String(e.unit_id ?? '') === uid) ?? {};
  }

  /** _bs_show_current -> show_entry(entry, index, total, remaining_after), or _bs_finish past the last unit. */
  private rollCallShowCurrent(): void {
    const rc = this.rollCall;
    if (rc === null) return;
    for (;;) {
      if (rc.index >= rc.order.length) {
        rc.mode = 'summary';
        rc.result = {};
        this.ctx.logger.info(`[scenario harness] CommandController: Battle-shock roll call complete — ${rc.passed.length} passed, ${rc.failed.length} failed, ${rc.auto.length} auto-passed`);
        return;
      }
      const entry = this.rollCallEntryFor(rc.order[rc.index]);
      if (Object.keys(entry).length > 0) {
        Object.assign(rc, { entry, result: {}, payload: {}, rerollNote: '', mode: 'awaiting_roll', dice: [1, 1] });
        return;
      }
      rc.index++;
    }
  }

  /** The dialog's buttons (CommandController's handlers for its signals). */
  private rollCallButton(s: ScenarioStep): StepOutcome {
    const optional = !!s.optional;
    const rc = this.rollCall;
    const name = String(s.node ?? '').split('/').pop()!;
    if (rc === null || !this.rollCallButtons().includes(name)) {
      return optional ? { status: 'pass' } : { status: 'fail', error: `${String(s.node)}: not shown (roll call ${rc === null ? 'closed' : rc.mode})` };
    }
    const uid = String(rc.entry.unit_id ?? '');
    switch (name) {
      case 'RollButton':
      case 'CommandRerollButton': {
        // _on_bs_roll_requested / _on_bs_command_reroll_requested: begin_tumble, then the action; a roll the phase did
        // not resolve hands the card back (cancel_roll).
        rc.mode = 'rolling';
        this.rollCallRoute(name === 'RollButton' ? { type: 'BATTLE_SHOCK_TEST', unit_id: uid } : { type: 'USE_COMMAND_REROLL', unit_id: uid });
        if (this.rollCall === rc && rc.mode === 'rolling') {
          this.ctx.logger.info(`[scenario harness] CommandController: Battle-shock roll for ${uid} was not resolved — reverting card`);
          rc.mode = 'awaiting_roll';
        }
        return { status: 'pass' };
      }
      case 'InsaneBraveryButton':
        this.rollCallRoute({ type: 'USE_STRATAGEM', stratagem_id: 'insane_bravery', target_unit_id: uid });
        return { status: 'pass' };
      case 'KeepRollButton':
        this.rollCallRoute({ type: 'DECLINE_COMMAND_REROLL', unit_id: uid });
        return { status: 'pass' };
      case 'NextButton':
        rc.index++;
        this.rollCallShowCurrent();
        return { status: 'pass' };
      case 'AutoResolveButton': {
        // _on_bs_auto_resolve_requested: the remaining tests back to back (a re-roll pause declined, a stratagem window stops it).
        const remaining = rc.order.slice(rc.index);
        for (const u of remaining) {
          if (Object.keys(this.rollCallEntryFor(u)).length === 0) continue;
          this.rollCallRoute({ type: 'BATTLE_SHOCK_TEST', unit_id: u });
          if (this.phaseProperty('_awaiting_reroll_decision') === true) this.rollCallRoute({ type: 'DECLINE_COMMAND_REROLL', unit_id: u });
          if (hasPendingStratagemWindow(this.state)) break;
        }
        rc.index = rc.order.length;
        this.rollCallShowCurrent();
        return { status: 'pass' };
      }
      case 'CloseButton':
        // _on_bs_closed -> _bs_teardown -> battle_shock_sequence_finished(end_phase_after) (Main: END_COMMAND only from the
        // end-of-phase prompt, which the panel's roll call is not).
        if (rc.endPhaseAfter) throw new UnsupportedScript('BattleShockSequenceDialog Close with end_phase_after (Main._on_end_command_confirmed)');
        this.rollCall = null;
        return { status: 'pass' };
    }
    throw new UnsupportedScript(`BattleShockSequenceDialog ${name}`);
  }

  /** The ButtonBar's buttons for the card's mode (_add_*_buttons). */
  private rollCallButtons(): string[] {
    const rc = this.rollCall;
    if (rc === null) return [];
    const remainingAfter = rc.order.length - rc.index - 1;
    switch (rc.mode) {
      case 'awaiting_roll': return [...(rc.entry.insane_bravery_available === true ? ['InsaneBraveryButton'] : []), 'RollButton', 'AutoResolveButton'];
      case 'reroll_offer': return ['CommandRerollButton', 'KeepRollButton'];
      case 'result': return ['NextButton', ...(remainingAfter > 0 ? ['AutoResolveButton'] : [])];
      case 'summary': return ['CloseButton'];
    }
    return [];
  }

  /** The phase signals CommandController follows while the roll call runs (every dispatch path passes applyKatah). */
  private rollCallObserve(events: ReadonlyArray<{ type: string; [k: string]: unknown }>): void {
    for (const e of events) {
      const rc = this.rollCall;
      if (e.type === 'stratagem_window_closed' && String(e.windowId) === 'unit_battle_shocked' && e.used === true && rc !== null) this.rollCallRefresh = true;
      if (rc === null) continue;
      if (e.type === 'battle_shock_test_resolved') {
        // _on_battle_shock_test_resolved: tally, then settle the card showing that unit.
        const r = (e.result ?? {}) as Dict;
        const uid = String(e.unitId ?? '');
        const nm = String(r.unit_name ?? uid);
        const list = r.auto_passed === true ? rc.auto : r.test_passed === true ? rc.passed : rc.failed;
        if (!list.includes(nm)) list.push(nm);
        if (String(rc.entry.unit_id ?? '') !== uid || rc.mode === 'summary') continue;
        rc.result = { ...r };
        if (r.auto_passed !== true) rc.dice = [Math.trunc(Number(r.die1 ?? 1)), Math.trunc(Number(r.die2 ?? 1))];
        rc.mode = 'result';
      } else if (e.type === 'decision_required' && e.kind === 'command_reroll') {
        // _on_command_reroll_opportunity -> _bs_handle_reroll_opportunity: the offer folds into the card.
        const d = (e.data ?? {}) as Dict;
        if (String(rc.entry.unit_id ?? '') !== String(d.unit_id ?? '')) continue;
        rc.payload = { ...((d.roll_context ?? {}) as Dict) };
        const rolls = (rc.payload.original_rolls ?? [1, 1]) as unknown[];
        rc.dice = [rolls.length > 0 ? Math.trunc(Number(rolls[0])) : 1, rolls.length > 1 ? Math.trunc(Number(rolls[1])) : 1];
        rc.mode = 'reroll_offer';
      } else if (e.type === 'dice_rolled') {
        // command_reroll_completed -> _on_bs_reroll_completed -> begin_reroll(original_rolls): the discarded dice noted.
        const dice = (e.dice ?? {}) as Dict;
        if (dice.command_reroll !== true || dice.context !== 'battle_shock_test') continue;
        const orig = ((dice.original_rolls ?? []) as unknown[]).map((v) => Math.trunc(Number(v)));
        rc.rerollNote = `Command Re-roll — discarded ${orig.join(' + ')} = ${orig.reduce((a, b) => a + b, 0)}`;
        rc.mode = 'rolling';
      }
    }
  }

  /** The deferred calls (end of the action's frame): the roll call's reopen, the BREAKIN' HEADS card refresh. */
  private rollCallFrame(): void {
    if (this.rollCallReopen !== null && !hasPendingStratagemWindow(this.state)) {
      const { endPhaseAfter } = this.rollCallReopen;
      this.rollCallReopen = null;
      this.rollCallStart(endPhaseAfter);
    }
    if (this.rollCallRefresh) {
      this.rollCallRefresh = false;
      this.rollCallRefreshAfterBreakinHeads();
    }
  }

  /** _bs_refresh_after_unit_battle_shocked_stratagem (CommandController.gd:1132). */
  private rollCallRefreshAfterBreakinHeads(): void {
    const rc = this.rollCall;
    if (rc === null) return;
    const uid = String(rc.entry.unit_id ?? '');
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict | undefined;
    if (unit === undefined || ((unit.flags ?? {}) as Dict).battle_shocked === true) return;
    const bh = ((unit.flags ?? {}) as Dict).ork11e_breakin_heads;
    if (bh === null || typeof bh !== 'object' || Array.isArray(bh) || Object.keys(bh as Dict).length === 0) return;
    const row = getBattleShockQueue(this.ctx, this.state, true).find((r) => String(r.unit_id ?? '') === uid);
    if (row !== undefined) Object.assign(rc.entry, { strength_text: row.strength_text ?? '', alive: row.alive ?? 0, total: row.total ?? 0 });
    const d3 = Math.trunc(Number((bh as Dict).d3 ?? 0));
    rc.result.post_test_verdict = "[center][color=#FFD966][b]BREAKIN' HEADS — NO LONGER BATTLE-SHOCKED[/b][/color][/center]";
    rc.result.post_test_effects = `Failed the test, then BREAKIN' HEADS: D3 = ${d3} mortal wound${d3 === 1 ? '' : 's'}; the unit is no longer Battle-shocked.`;
    if (rc.mode !== 'summary') rc.mode = 'result';
    const uname = String(((unit.meta ?? {}) as Dict).name ?? uid);
    const at = rc.failed.indexOf(uname);
    if (at >= 0) {
      rc.failed.splice(at, 1);
      rc.passed.push(`${uname} (BREAKIN' HEADS)`);
    }
    this.ctx.logger.info(`[scenario harness] CommandController: roll-call card refreshed — ${uid} no longer battle-shocked after BREAKIN' HEADS (D3 = ${d3})`);
  }

  /** A node of the open dialog as a script reads it: its text (VerdictLabel: the BBCode), null when the dialog is closed. */
  private rollCallText(path: string): string | null {
    const rc = this.rollCall;
    if (rc === null) return null;
    const FAIL_RED = '#E8574E';
    const PASS_GREEN = '#7ACB7A';
    const e = rc.entry;
    const r = rc.result;
    const ld = Math.trunc(Number(e.leadership ?? 7));
    const total = (): string => {
      const [d1, d2] = rc.dice;
      const bonus = Math.trunc(Number(e.battle_shock_bonus ?? 0));
      return bonus !== 0 ? `= ${d1 + d2} (${bonus > 0 ? '+' : ''}${bonus}) = ${d1 + d2 + bonus}` : `= ${d1 + d2}`;
    };
    const remainingAfter = rc.order.length - rc.index - 1;
    if (path === 'ButtonBar/NextButton') return rc.mode === 'result' ? (remainingAfter > 0 ? `Next ▶  (${remainingAfter} to go)` : 'Finish ▶') : null;
    if (path.startsWith('ButtonBar/')) {
      const texts: Dict = { InsaneBraveryButton: 'INSANE BRAVERY (1 CP)', RollButton: '⚄  Roll 2D6', AutoResolveButton: 'Roll the rest for me', CommandRerollButton: '⟳  Command Re-roll (1 CP)', KeepRollButton: 'Keep the roll', CloseButton: 'Close' };
      const n = path.slice('ButtonBar/'.length);
      return this.rollCallButtons().includes(n) ? String(texts[n]) : null;
    }
    if (rc.mode === 'summary') {
      const n = rc.passed.length + rc.failed.length + rc.auto.length;
      const lines: string[] = [];
      if (rc.failed.length > 0) lines.push(`[color=${FAIL_RED}][b]Battle-shocked:[/b] ${rc.failed.join(', ')}[/color]`);
      if (rc.passed.length > 0) lines.push(`[color=${PASS_GREEN}][b]Passed:[/b] ${rc.passed.join(', ')}[/color]`);
      if (rc.auto.length > 0) lines.push(`[color=#FFD966][b]Insane Bravery:[/b] ${rc.auto.join(', ')}[/color]`);
      if (lines.length === 0) lines.push('[color=#EBE1C7]No tests were required.[/color]');
      if (path === 'HeadingLabel') return 'BATTLE-SHOCK COMPLETE';
      if (path === 'UnitLabel') return `${n} test${n === 1 ? '' : 's'} resolved`;
      if (path === 'VerdictLabel') return `[center]${lines.join('\n')}[/center]`;
      throw new UnsupportedScript(`BattleShockSequenceDialog ${path} on the summary card (hidden; its stale text is not modelled)`);
    }
    switch (path) {
      case 'HeadingLabel': return `BATTLE-SHOCK  ·  TEST ${rc.index + 1} OF ${rc.order.length}`;
      case 'UnitLabel': return String(e.unit_name ?? 'Unit');
      case 'StrengthLabel': return String(e.strength_text ?? '');
      case 'ReasonLabel': return String(e.reason_text ?? '');
      case 'TargetLabel': {
        let t = `Needs ${ld}+ on 2D6  (Leadership ${ld})`;
        const malus = Math.trunc(Number(e.battle_shock_malus ?? 0));
        const plus = Math.trunc(Number(e.battle_shock_bonus ?? 0)) - malus;
        if (plus > 0) t += `   ·   +${plus} Waaagh! Effigy`;
        if (malus < 0) t += `   ·   ${malus} ${String(e.battle_shock_malus_source ?? 'to the roll')}`;
        return t;
      }
      case 'RerollNoteLabel': return rc.rerollNote;
    }
    // The mode's dice total, verdict and effects (_refresh's match / _render_result).
    let tot = '';
    let verdict = '';
    let effects = '';
    if (rc.mode === 'rolling') verdict = '[center][color=#D49761]Rolling…[/color][/center]';
    else if (rc.mode === 'reroll_offer') {
      tot = total();
      verdict = `[center][color=${FAIL_RED}][b]FAILED — ${Math.trunc(Number(rc.payload.total ?? 0))} vs Ld ${ld}[/b][/color][/center]`;
      effects = 'Spend 1 CP to re-roll, or keep the roll and take the Battle-shock.';
    } else if (rc.mode === 'result') {
      const passed = r.test_passed === true;
      const autoPassed = r.auto_passed === true;
      const ldR = Math.trunc(Number(e.leadership ?? r.leadership ?? 7));
      const effective = Math.trunc(Number(r.effective_roll ?? r.roll_total ?? 0));
      if (Object.prototype.hasOwnProperty.call(r, 'post_test_verdict')) {
        if (!autoPassed) tot = total();
        verdict = String(r.post_test_verdict ?? '');
        effects = String(r.post_test_effects ?? '');
      } else if (autoPassed) {
        const src = String(r.auto_pass_source ?? 'INSANE BRAVERY');
        verdict = `[center][color=#FFD966][b]AUTO-PASSED — ${src}[/b][/color][/center]`;
        effects = Object.prototype.hasOwnProperty.call(r, 'auto_pass_source') ? `${src}: this unit's battle-shock rolls are automatically successful — no dice rolled.` : '1 CP spent. The test is passed automatically — no dice rolled.';
      } else {
        tot = total();
        if (passed && e.was_battle_shocked === true) {
          verdict = `[center][color=${PASS_GREEN}][b]PASSED — RECOVERED[/b][/color][/center]`;
          effects = `${effective} vs Ld ${ldR} — no longer Battle-shocked.`;
        } else if (passed) {
          verdict = `[center][color=${PASS_GREEN}][b]PASSED — holds its nerve[/b][/color][/center]`;
          effects = `${effective} vs Ld ${ldR} — the unit is unaffected.`;
        } else {
          verdict = `[center][color=${FAIL_RED}][b]FAILED — BATTLE-SHOCKED[/b][/color][/center]`;
          effects = `${effective} vs Ld ${ldR} — OC 0 · no Stratagems · no Actions · Desperate Escape when Falling Back. Re-test next Command phase to recover.`;
        }
      }
    }
    switch (path) {
      case 'DiceRow/TotalLabel': return tot;
      case 'VerdictLabel': return verdict;
      case 'EffectsLabel':
        if (effects === '' && rc.mode !== 'awaiting_roll') throw new UnsupportedScript(`BattleShockSequenceDialog EffectsLabel at ${rc.mode} (hidden; its stale text is not modelled)`);
        return effects;
    }
    throw new UnsupportedScript(`BattleShockSequenceDialog Content/${path}`);
  }

  /** A script's read of the dialog (classify.ts rollCallRead): a label's text (+ contains / begins_with / ends_with), or its absence. */
  private rollCallRead(s: ScenarioStep): StepOutcome {
    if (s.read === 'gone') return this.mappedOutcome(s, { status: 'pass' }, this.rollCall === null);
    const t = this.rollCallText(String(s.path));
    if (t === null) return { status: 'fail', error: `get_node("BattleShockSequenceDialog/Content/${String(s.path)}"): node not found (roll call ${this.rollCall === null ? 'closed' : this.rollCall.mode})` };
    const arg = String(s.arg ?? '');
    const v = s.fn === 'contains' ? t.includes(arg) : s.fn === 'begins_with' ? t.startsWith(arg) : s.fn === 'ends_with' ? t.endsWith(arg) : t;
    return this.mappedOutcome(s, { status: 'pass' }, v);
  }

  /** A controller's action from a board click, routed through Main: a refusal is a toast there, the click itself still lands. */
  private clickDispatch(action: Dict, uid: string): StepOutcome {
    const r = dispatch(this.ctx, this.state, action as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
    if (r.success) this.shootingControllerFrame(r.events);
    else this.ctx.logger.info(`[scenario harness] click_unit ${uid}: ${String(action.type)} refused (${r.error ?? ''}) — a toast in Godot`);
    return { status: 'pass' };
  }

  /** MovementController.active_unit_id, for the turn it belongs to (Main recreates the controller per phase). */
  // cap / capLabel: MovementController.move_cap_inches / move_cap_label.text as _on_unit_move_begun leaves them (null:
  // not set by a modelled path; a read then is unsupported, never guessed).
  private moveCtl: { key: string; activeUnit: string; mode: string; locked: boolean; deferredLock: { unit: string; mode: string } | null; selected: Array<{ unit: string; model: string }>; cap: number | null; capLabel: string | null } = { key: '', activeUnit: '', mode: '', locked: false, deferredLock: null, selected: [], cap: null, capLabel: null };
  private moveCtlActive(): string {
    const key = `${String(this.state.meta.battle_round)}:${String(this.state.meta.active_player)}:${String(this.state.meta.phase)}`;
    if (this.moveCtl.key !== key) this.moveCtl = { key, activeUnit: '', mode: '', locked: false, deferredLock: null, selected: [], cap: null, capLabel: null };
    return this.moveCtl.activeUnit;
  }

  /**
   * MovementController._on_unit_move_begun's move cap (MovementController.gd:2047-2104): the phase's
   * active_moves[unit].move_cap_inches when > 0 (PRIORITY 1; the phase stores it before it emits unit_move_begun).
   * PRIORITY 2 (flags.move_cap_inches, which the BEGIN_* writes AFTER the signal, so Godot reads the previous
   * value) and PRIORITY 3 (the controller's own get_unit_movement, which differs from the phase's) are not
   * modelled: cap null. Read here after the action (moveTrack); the scenario's own Godot expectations check it. _update_movement_display: "Move: %.1f\"" (a pivot already paid: label null, not modelled).
   * An ADVANCE with advance_roll > 0 then runs _update_movement_display_with_advance: cap = stats.move (else 6)
   * + roll, "Move: %.1f\" (Base %d\" + Advance %d\")".
   */
  private moveCapOnBegun(uid: string, mode: string): void {
    const md = ((((this.state.phase_state ?? {}) as Dict).movement?.active_moves ?? {}) as Dict)[uid] as Dict | undefined;
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict | undefined;
    let cap: number | null = null;
    const fromMoves = md === undefined ? -1.0 : Number(md.move_cap_inches ?? -1.0);
    if (fromMoves > 0) cap = fromMoves;
    let label: string | null = cap === null || (md !== undefined && md.pivot_cost_applied === true) ? null : gdFormat('Move: %.1f"', [cap]);
    if (mode === 'ADVANCE' && md !== undefined) {
      const roll = Math.trunc(Number(md.advance_roll ?? 0));
      if (roll > 0 && unit !== undefined) {
        const stats = (((unit.meta ?? {}) as Dict).stats ?? {}) as Dict;
        const base = Object.prototype.hasOwnProperty.call(stats, 'move') ? Number(stats.move) : 6.0;
        cap = base + roll;
        label = gdFormat('Move: %.1f" (Base %d" + Advance %d")', [cap, base, roll]);
      }
    }
    this.moveCtl.cap = cap;
    this.moveCtl.capLabel = label;
  }

  /**
   * MovementController._on_unit_move_begun (the phase's unit_move_begun): active_unit_id / active_mode follow the move,
   * and a mode lock deferred behind a stratagem window (_on_confirm_mode_pressed) is sent now.
   */
  private moveTrack(events: ReadonlyArray<{ type: string; name?: string; data?: unknown }>): void {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT || this.ctx.seats.networked) return;
    for (const e of events) {
      // MovementController._on_unit_move_confirmed: the multi-selection dies with the move, active_unit_id / active_mode
      // are cleared (the deferred _auto_select_next_unmoved_when_idle is not modelled)
      if (e.type === 'phase_signal' && e.name === 'unit_move_confirmed') {
        this.moveCtlActive();
        this.moveCtl.selected = [];
        this.moveCtl.activeUnit = '';
        this.moveCtl.mode = '';
        continue;
      }
      if (e.type !== 'phase_signal' || e.name !== 'unit_move_begun') continue;
      const d = (e.data ?? {}) as Dict;
      const uid = String(d.unit_id ?? '');
      this.moveCtlActive();
      this.moveCtl.activeUnit = uid;
      this.moveCtl.mode = String(d.mode ?? '');
      this.moveCapOnBegun(uid, String(d.mode ?? ''));
      const lock = this.moveCtl.deferredLock;
      if (lock !== null && lock.unit === uid) {
        this.moveCtl.deferredLock = null;
        this.clickDispatch({ type: 'LOCK_MOVEMENT_MODE', actor_unit_id: uid, payload: { mode: lock.mode } }, uid);
        this.moveCtl.locked = true;
      }
    }
  }

  /**
   * The MovementController panel buttons (single player, the SHW gamble / Take to the Skies / Turbo Boostas toggles
   * off): the mode radios (_on_advance_pressed / _on_remain_stationary_pressed only select; _on_fall_back_pressed sends
   * BEGIN_FALL_BACK), Confirm Movement Mode (_on_confirm_mode_pressed: BEGIN_NORMAL_MOVE / BEGIN_ADVANCE /
   * REMAIN_STATIONARY, then LOCK_MOVEMENT_MODE — deferred to unit_move_begun while a window is pending) and
   * End This Unit's Move (_on_confirm_move_pressed: CONFIRM_UNIT_MOVE).
   */
  private movePanel(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT) return { status: 'fail', error: `MovementController panel (${String(s.button)}) outside the Movement phase` };
    const uid = this.moveCtlActive();
    if (uid === '') throw new UnsupportedScript(`MovementController ${String(s.button)}: no unit selected by an emulated path (the controller's selection is not modelled)`);
    const b = String(s.button);
    if ((b !== 'end_move') && this.moveCtl.locked) throw new UnsupportedScript(`MovementController ${b}: the mode buttons are disabled after the mode lock`);
    switch (b) {
      case 'normal': this.moveCtl.mode = 'NORMAL'; return { status: 'pass' };
      case 'advance': this.moveCtl.mode = 'ADVANCE'; return { status: 'pass' };
      case 'remain': this.moveCtl.mode = 'REMAIN_STATIONARY'; return { status: 'pass' };
      case 'fall_back':
        this.moveCtl.mode = 'FALL_BACK';
        return this.clickDispatch({ type: 'BEGIN_FALL_BACK', actor_unit_id: uid, payload: {} }, uid);
      case 'confirm_mode': {
        const mode = this.moveCtl.mode;
        if (mode === '') return { status: 'pass' }; // "No movement mode selected!"
        if (mode === 'NORMAL') this.clickDispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: uid, payload: {} }, uid);
        else if (mode === 'ADVANCE') this.clickDispatch({ type: 'BEGIN_ADVANCE', actor_unit_id: uid, payload: {} }, uid);
        else if (mode === 'REMAIN_STATIONARY') {
          this.clickDispatch({ type: 'REMAIN_STATIONARY', actor_unit_id: uid, payload: {} }, uid);
          this.moveCtl.activeUnit = '';
        }
        if ((mode === 'NORMAL' || mode === 'ADVANCE') && hasPendingStratagemWindow(this.state)) {
          this.moveCtl.deferredLock = { unit: uid, mode };
          return { status: 'pass' };
        }
        // GDScript reads active_unit_id after REMAIN_STATIONARY cleared it: the lock goes out for "" (refused, a toast).
        const lockUnit = mode === 'REMAIN_STATIONARY' ? '' : uid;
        this.clickDispatch({ type: 'LOCK_MOVEMENT_MODE', actor_unit_id: lockUnit, payload: { mode } }, uid);
        this.moveCtl.locked = true;
        return { status: 'pass' };
      }
      case 'end_move':
        return this.clickDispatch({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: uid, payload: {} }, uid);
    }
    throw new Error(`movePanel: ${b}`);
  }

  /**
   * MovementController select_all (Ctrl+A -> _select_all_unit_models): every alive model of the active unit and of its
   * attached characters is selected (selected_models). No active unit: nothing happens. Other phases' Ctrl+A are not
   * emulated.
   */
  private selectAllModels(): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT) throw new UnsupportedScript(`Ctrl+A (select_all) in phase ${String(this.state.meta.phase)} (only MovementController's is emulated)`);
    const uid = this.moveCtlActive();
    if (uid === '') return { status: 'pass' };
    const units = (this.state.units ?? {}) as Dict;
    const ids = [uid, ...(((units[uid]?.attachment_data ?? {}) as Dict).attached_characters ?? []).map(String)];
    const sel: Array<{ unit: string; model: string }> = [];
    for (const id of ids) ((units[id]?.models ?? []) as Dict[]).forEach((m, i) => {
      if (m && m.alive !== false) sel.push({ unit: id, model: String(m.id ?? `m${i + 1}`) });
    });
    this.moveCtl.selected = sel;
    return { status: 'pass' };
  }

  /** MovementController._get_model_at_position: the closest token whose centre is within its base radius of the point (any unit), else _get_model_near_position (10 px). */
  private modelAt(x: number, y: number): { unit: string; model: string; m: Dict } | null {
    let best: { unit: string; model: string; m: Dict } | null = null;
    let bd = Infinity;
    let near: { unit: string; model: string; m: Dict } | null = null;
    let nd = Infinity;
    for (const [uid, u] of Object.entries((this.state.units ?? {}) as Dict)) {
      ((u as Dict).models ?? []).forEach((m: Dict, i: number) => {
        if (!m || m.alive === false || !m.position) return;
        const d = Math.hypot(Number(m.position.x) - x, Number(m.position.y) - y);
        const r = (Number(m.base_mm ?? 32) / 2) * (40 / 25.4);
        const hit = { unit: uid, model: String(m.id ?? `m${i + 1}`), m };
        if (d <= r && d < bd) { bd = d; best = hit; }
        if (d <= 10 && d < nd) { nd = d; near = hit; }
      });
    }
    return best ?? near;
  }

  /**
   * ScenarioRunner drag_board in the Movement phase, as MovementController._unhandled_input reads it: a press on a
   * selected model starts the group drag (_start_group_movement), the release ends it (_end_group_drag): the drag vector
   * clamped to the budget (drag_clamp_to_max_range), each member's STAGE_MODEL_MOVE sent front-most first
   * (_build_group_stage_action), the stragglers retried once, and only the models still unplaced stay selected. The
   * client-side pre-check (_group_move_rejection_for) is the phase's own STAGE_MODEL_MOVE validation here. Not emulated:
   * Shift (drag box), mid-drag keys, a press on another friendly unit (switch), a single-model drag.
   */
  private dragBoard(s: ScenarioStep): StepOutcome {
    const ph = Number(this.state.meta.phase);
    if (ph === Phase.FIGHT && this.sweepingDialog() !== null) return this.dragSweeping(s);
    if (ph === Phase.SHOOTING && Object.keys((((this.state.phase_state ?? {}) as Dict).shooting as Dict | undefined)?._ork11e_followup ?? {}).length > 0) return this.dragOrkReactiveMove(s);
    if (ph !== Phase.MOVEMENT) throw new UnsupportedScript(`drag_board in phase ${ph} (only MovementController's group drag is emulated)`);
    if (s.shift) throw new UnsupportedScript('drag_board with Shift (MovementController drag-box selection)');
    if (Array.isArray(s.keys) && s.keys.length > 0) throw new UnsupportedScript('drag_board with mid-drag keys');
    if (this.ctx.seats.networked) throw new UnsupportedScript('drag_board in networked play');
    const uid = this.moveCtlActive();
    const fx = Number(s.from_x), fy = Number(s.from_y), tx = Number(s.to_x), ty = Number(s.to_y);
    const hit = this.modelAt(fx, fy);
    const units = (this.state.units ?? {}) as Dict;
    const group = uid === '' ? [] : [uid, ...(((units[uid]?.attachment_data ?? {}) as Dict).attached_characters ?? []).map(String)];
    if (hit && !group.includes(hit.unit) && Number(units[hit.unit]?.owner) === Number(this.state.meta.active_player)) throw new UnsupportedScript(`drag_board: a press on another friendly unit (${hit.unit}: the click-to-select switch)`);
    const sel = this.moveCtl.selected;
    const onSelected = hit !== null && sel.some((k) => k.unit === hit.unit && k.model === hit.model);
    if (!onSelected) return this.dragSingleModel(uid, group, hit, tx, ty);
    if (!this.ui.groupDragClamp) throw new UnsupportedScript('drag_board: no group-drag clamp injected (run-all injects @w40k/board/move-preview groupDragPreview)');
    const keys = sel.map((k) => `${k.unit}/${k.model}`);
    const v = this.ui.groupDragClamp(this.state, uid, keys, tx - fx, ty - fy);
    const pos = (k: { unit: string; model: string }): { x: number; y: number; rot: number } => {
      const m = ((units[k.unit]?.models ?? []) as Dict[]).find((q) => String(q.id) === k.model) ?? {};
      return { x: Number(m.position?.x ?? 0), y: Number(m.position?.y ?? 0), rot: Number(m.rotation ?? 0) };
    };
    const len = Math.hypot(v.dx, v.dy);
    const order = [...sel];
    if (len > 0.001) order.sort((a, b) => (pos(b).x * v.dx + pos(b).y * v.dy) - (pos(a).x * v.dx + pos(a).y * v.dy));
    const stageOf = (k: { unit: string; model: string }): Dict => {
      const p = pos(k);
      const payload: Dict = { model_id: k.model, dest: [p.x + v.dx, p.y + v.dy], rotation: p.rot };
      if (k.unit !== uid) payload.model_source_unit_id = k.unit;
      return { type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, payload };
    };
    const actions = new Map(order.map((k) => [k, stageOf(k)]));
    const staged = (): Set<string> => {
      const mv = ((((this.state.phase_state ?? {}) as Dict).movement ?? {}) as Dict).active_moves?.[uid] as Dict | undefined;
      return new Set(((mv?.staged_moves ?? []) as Dict[]).map((m) => `${String(m.model_source_unit_id ?? uid) || uid}/${String(m.model_id)}`));
    };
    for (const k of order) this.clickDispatch(actions.get(k)!, uid);
    let missing = order.filter((k) => !staged().has(`${k.unit}/${k.model}`));
    for (const k of missing) this.clickDispatch(actions.get(k)!, uid);
    missing = order.filter((k) => !staged().has(`${k.unit}/${k.model}`));
    if (missing.length > 0 && missing.length < order.length) this.moveCtl.selected = missing;
    return { status: 'pass' };
  }

  /**
   * drag_board on one model of the active unit's group that is not in the group selection: MovementController.
   * _start_model_drag (needs the unit's move begun: active_mode) -> _end_model_drag at the release point (no Ctrl: no grid
   * snap; no waypoints) -> _commit_model_drag_at: the point clamped to the budget, the controller's rejection (a toast,
   * nothing staged) or _stage_drag_path's single STAGE_MODEL_MOVE {model_id, dest, rotation, model_source_unit_id for an
   * attached character}. Not modelled: a press on no model, a model of the move already staged (its token stands at the
   * staged spot), a move not begun.
   */
  private dragSingleModel(uid: string, group: readonly string[], hit: { unit: string; model: string; m: Dict } | null, tx: number, ty: number): StepOutcome {
    if (hit === null) throw new UnsupportedScript('drag_board: a press on no model');
    if (uid === '' || !group.includes(hit.unit)) throw new UnsupportedScript(`drag_board: a press on a model outside the active unit (${hit.unit})`);
    if (this.moveCtl.mode === '') throw new UnsupportedScript('drag_board: a single-model drag before the move began (active_mode "")');
    const mv = ((((this.state.phase_state ?? {}) as Dict).movement ?? {}) as Dict).active_moves?.[uid] as Dict | undefined;
    if (mv === undefined || mv.completed === true) throw new UnsupportedScript('drag_board: a single-model drag with no open move');
    if (((mv.staged_moves ?? []) as unknown[]).length > 0) throw new UnsupportedScript('drag_board: a single-model drag after staging (the tokens stand at the staged spots)');
    if (!this.ui.modelDragDrop) throw new UnsupportedScript('drag_board: no single-model drop injected (run-all injects @w40k/board/move-preview movePreview)');
    const from = { x: Number(hit.m.position.x), y: Number(hit.m.position.y) };
    const r = this.ui.modelDragDrop(this.ctx, this.state, uid, hit.unit, hit.model, from, { x: tx, y: ty });
    if (r.rejection !== '') {
      this.ctx.logger.info(`[scenario harness] drag_board ${hit.unit}/${hit.model}: rejected by the controller (${r.rejection}) — a toast in Godot`);
      return { status: 'pass' };
    }
    const payload: Dict = { model_id: hit.model, dest: [r.dest.x, r.dest.y], rotation: hit.m.rotation ?? 0.0 };
    if (hit.unit !== uid) payload.model_source_unit_id = hit.unit;
    return this.clickDispatch({ type: 'STAGE_MODEL_MOVE', actor_unit_id: uid, payload }, uid);
  }

  /**
   * ScenarioRunner click_unit: a left click on the unit's token, as the phase's controller reads it (its _input runs
   * before Main's). Emulated: the Shooting phase's click-to-select (ShootingController._try_click_select_shooter ->
   * _select_shooter_by_unit_id: SELECT_SHOOTER {actor_unit_id}) and the Movement phase's
   * (MovementController._try_click_select_unit -> _on_unit_selected: BEGIN_NORMAL_MOVE {actor_unit_id}, or nothing for
   * a unit with an open move / an engaged unit). Any other branch (target assignment, model selection / drag, the
   * switch / reserves / disembark flows, other phases, modifier clicks) is not emulated.
   */
  private clickUnit(s: ScenarioStep): StepOutcome {
    const uid = String(s.unit_id ?? '');
    const unit = (this.state.units ?? {})[uid] as Dict | undefined;
    const not = (why: string): never => { throw new UnsupportedScript(`click_unit ${uid}: ${why} (not emulated)`); };
    if (!unit) return { status: 'fail', error: `no token found for unit ${uid}` };
    if (s.ctrl || s.shift) not('a modifier click (multi-select)');
    if (this.ctx.seats.networked) not('networked play');
    const ph = Number(this.state.meta.phase);
    const ap = Number(this.state.meta.active_player);
    const own = Number(unit.owner ?? 0) === ap;
    const attached = unit.attached_to !== null && unit.attached_to !== undefined && unit.attached_to !== '';
    if (ph === Phase.SHOOTING) {
      const sp = new ShootingPhase(this.ctx, this.state, null);
      const L = sp.L as Dict;
      // A resolving sequence (the dock's weapon order / stage pauses), a save allocation (save_dialog_showing: no input)
      // or a reactive decision: the click's handling depends on dialogs the harness does not model.
      const resolving = String(((L.resolution_state ?? {}) as Dict).phase ?? '');
      if (resolving !== '' && resolving !== 'idle') not(`a shooting sequence is resolving (${resolving})`);
      if (L.pending_save_data && Object.keys(L.pending_save_data as Dict).length > 0) not('the save allocation dialog is up');
      if (L.awaiting_reactive_stratagem === true) not('a reactive stratagem decision is open');
      if (this.ctx.seats.isAi(ap)) not('a click in an AI seat\'s Shooting phase');
      if (!own) not('an enemy token (ShootingController target assignment)');
      if (attached) not('an attached character token (hit-tested to its bodyguard)');
      const active = String(L.active_shooter_id ?? '');
      const shot = ((L.units_that_shot ?? []) as unknown[]).map(String);
      const selectable = uid !== active && !shot.includes(uid) && sp.canUnitShoot(unit);
      if (!selectable) {
        if (active === '') return { status: 'pass' }; // _try_click_select_shooter declines and no shooter: nothing happens
        return this.shootingBoardClick(uid, active);
      }
      return this.clickDispatch({ type: 'SELECT_SHOOTER', actor_unit_id: uid }, uid);
    }
    if (ph === Phase.MOVEMENT) {
      const M = (((this.state.phase_state ?? {}) as Dict).movement ?? {}) as Dict;
      if (M._awaiting_reroll_decision === true) not('a Command Re-roll decision is open');
      const active = this.moveCtlActive();
      if (!own) not('an enemy token (model selection)');
      if (uid === active) not('the active unit (model selection / drag)');
      if (attached) not('an attached character token');
      // _is_unit_selectable_in_list: a row from get_available_actions (actor_unit_id; PLACE_REINFORCEMENT unit_id), not DISEMBARK_BLOCKED.
      const actions = movementAvailableActions(this.ctx, this.state) as Dict[];
      const rows = actions.filter((a) => String(a.actor_unit_id ?? (a.type === 'PLACE_REINFORCEMENT' ? a.unit_id : '') ?? '') === uid);
      if (rows.length === 0) not('a unit the unit list does not offer (model selection)');
      const firstRow = actions.find((a) => String(a.actor_unit_id ?? '') === uid);
      if (firstRow !== undefined && firstRow.type === 'DISEMBARK_BLOCKED') not('a disabled (blocked disembark) row');
      const moves = (M.active_moves ?? {}) as Dict;
      const pending = (id: string): boolean => {
        const m = moves[id] as Dict | undefined;
        return !!m && m.completed !== true && (((m.staged_moves ?? []) as unknown[]).length > 0 || ((m.model_moves ?? []) as unknown[]).length > 0);
      };
      if (active !== '' && pending(active)) not('UnitSwitchConfirmDialog (the active unit has an unconfirmed move)');
      if (Number(unit.status) === 7) not('a reserve unit (reinforcement placement)');
      this.moveCtl.activeUnit = uid;
      this.moveCtl.locked = false;
      this.moveCtl.selected = [];
      // _on_unit_selected sets the cap from an existing move or get_unit_movement (not modelled): unknown until begun.
      this.moveCtl.cap = null;
      this.moveCtl.capLabel = null;
      if (unit.embarked_in !== null && unit.embarked_in !== undefined && unit.embarked_in !== '') not('an embarked unit (disembark flow)');
      const existing = moves[uid] as Dict | undefined;
      if (existing && existing.completed !== true) {
        this.moveCtl.mode = String(existing.mode ?? 'NORMAL');
        return { status: 'pass' }; // an open move keeps its data: no BEGIN_NORMAL_MOVE
      }
      // _reset_mode_selection_for_new_unit: Normal Move pre-selected, none for an engaged unit (r3:F12).
      this.moveCtl.mode = isUnitEngagedMp(this.state, uid) ? '' : 'NORMAL';
      if (this.moveCtl.mode === '') return { status: 'pass' }; // waits for Fall Back / Remain Stationary
      return this.clickDispatch({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: uid }, uid);
    }
    if (ph === Phase.CHARGE) {
      // ChargeController._input -> _try_click_select_target: an enemy token picks that unit as a charge target
      // (its bodyguard for an attached character), an ineligible one only toasts; anything else is not ours.
      const c = this.chargeCtlState();
      if (c.active === '' || c.awaitingRoll || c.awaitingMovement || c.targets.length === 0) not('a click with no charger awaiting its targets (ChargeController / Main selection)');
      const charger = (this.state.units ?? {})[c.active] as Dict | undefined;
      if (Number(unit.owner ?? 0) === Number(charger?.owner ?? -1)) not('a friendly token in the Charge phase');
      let tid = uid;
      const to = String(unit.attached_to ?? '');
      if (to !== '' && c.targets.includes(to)) tid = to;
      if (!c.targets.includes(tid)) {
        this.ctx.logger.info(`[scenario harness] click_unit ${uid}: not an eligible charge target — a toast in Godot`);
        return { status: 'pass' };
      }
      this.chargeSelectTarget(tid, !!s.ctrl || !!s.shift);
      return { status: 'pass' };
    }
    if (ph === Phase.COMMAND) {
      // (Z5) CommandController._unhandled_input (CommandController.gd:2719-2745): a board click is consumed only while a
      // "Pick on board" is armed (_board_pick, armed by a dialog's Pick-on-board button, which no emulated step presses);
      // otherwise nothing in the Command phase acts on it (Main has no Command-phase click handler): no game effect.
      this.ctx.logger.info(`[scenario harness] click_unit ${uid} in the Command phase: no board pick armed — no game effect`);
      return { status: 'pass' };
    }
    return not(`a click in phase ${ph}`);
  }

  /**
   * ChargeController (single player, Z2): its panel state for the turn it belongs to (Main recreates it per phase) —
   * active_unit_id, the ELIGIBLE TARGETS rows (RulesEngine.charge_targets_within_12 at _on_unit_selected), the
   * selected rows (selected_targets, in row order), awaiting_roll / awaiting_movement.
   */
  private chargeCtl: { key: string; active: string; targets: string[]; selected: string[]; listSel: string[]; awaitingRoll: boolean; awaitingMovement: boolean; staged: Dict; origins: Record<string, { x: number; y: number }>; confirmVisible: boolean; pendingComplete: string; distance: number; toMove: string[] } = ScenarioRun.freshChargeCtl('');
  /** ChargeController as Main creates it (charge_distance 0, nothing to move); listSel is target_list's own selection. */
  private static freshChargeCtl(key: string): ScenarioRun['chargeCtl'] {
    return { key, active: '', targets: [], selected: [], listSel: [], awaitingRoll: false, awaitingMovement: false, staged: {}, origins: {}, confirmVisible: false, pendingComplete: '', distance: 0, toMove: [] };
  }
  private chargeCtlState(): ScenarioRun['chargeCtl'] {
    const key = `${String(this.state.meta.battle_round)}:${String(this.state.meta.active_player)}:${String(this.state.meta.phase)}`;
    if (this.chargeCtl.key !== key) this.chargeCtl = ScenarioRun.freshChargeCtl(key);
    return this.chargeCtl;
  }

  /** ChargeController._refresh_ui's UNITS THAT CAN CHARGE: ChargePhase.get_eligible_charge_units filtered to the units with a target within 12" (_filter_units_with_charge_targets), the current player's. */
  private chargeUnitRows(): string[] {
    if (Number(this.state.meta.phase) !== Phase.CHARGE) return [];
    const ap = Number(this.state.meta.active_player);
    const units = (this.state.units ?? {}) as Dict;
    return eligibleChargeUnits(this.ctx, this.state).filter((u) => Number(units[u]?.owner) === ap && Object.keys(chargeTargetsWithin12(u, this.state as Dict)).length > 0);
  }

  /** ChargeController.select_target_by_id: a plain pick selects only that row, an additive one toggles it; selected_targets follow the rows' order. */
  private chargeSelectTarget(tid: string, additive: boolean): void {
    const c = this.chargeCtlState();
    const on = new Set(additive ? c.listSel : []);
    if (additive && on.has(tid)) on.delete(tid);
    else on.add(tid);
    c.listSel = c.targets.filter((t) => on.has(t));
    c.selected = [...c.listSel]; // _sync_selected_targets_from_list
  }

  /**
   * ChargeController's phase signals: charge_path_tools_enabled (a roll that reaches: _on_charge_roll_made sets
   * awaiting_movement), charge_resolved (_on_charge_resolved: COMPLETE_UNIT_CHARGE for the unit its Confirm left
   * pending — never after a Heroic Intervention — then _reset_unit_selection).
   */
  private chargeTrack(events: ReadonlyArray<{ type: string; name?: string; data?: unknown; unitId?: string; result?: unknown }>): void {
    if (Number(this.state.meta.phase) !== Phase.CHARGE || this.ctx.seats.networked) return;
    const c = this.chargeCtlState();
    for (const e of events) {
      // _on_charge_roll_made / _on_dice_rolled: charge_distance is the 2D6 total (a failed roll too)
      const dice = (e as Dict).dice as Dict | undefined;
      if (e.type === 'dice_rolled' && dice?.context === 'charge_roll') c.distance = Math.trunc(Number(dice.total ?? 0));
      if (e.type !== 'phase_signal' || e.name !== 'charge_path_tools_enabled') continue;
      const d = (e.data ?? {}) as Dict;
      const uid = String(d.unit_id ?? '');
      const charge = ((this.state.phase_state as Dict | undefined)?.charge ?? {}) as Dict;
      if (String(charge.heroic_intervention_unit_id ?? '') === uid) {
        // _on_charge_path_tools_enabled (a Heroic Intervention): the defender's unit becomes the charger, its targets the HI's
        if (uid === '') continue;
        c.active = uid;
        c.selected = (((charge.heroic_intervention_pending_charge ?? {}) as Dict).targets as unknown[] ?? []).map(String);
      } else if (c.active !== uid) {
        // _on_charge_roll_made (a normal charge the phase still holds) never checks active_unit_id: awaiting_movement and
        // _enable_charge_movement(unit_id) follow the roll whichever unit the panel shows (a dispatched DECLARE/ROLL)
        this.ctx.logger.info(`[scenario harness] ChargeController: ${uid}'s roll arms movement while the panel shows '${c.active}'`);
      }
      c.distance = Math.trunc(Number(d.rolled_distance ?? c.distance));
      c.awaitingRoll = false;
      c.awaitingMovement = true;
      c.staged = {};
      c.origins = {}; // _enable_charge_movement re-caches the origins
      c.confirmVisible = true;
      // _enable_charge_movement: every alive model of the unit, then each attached character's ("<char>:<model>")
      const units = (this.state.units ?? {}) as Dict;
      const alive = (u: string) => ((units[u]?.models ?? []) as Dict[]).filter((m) => m.alive !== false).map((m) => String(m.id ?? ''));
      c.toMove = [...alive(uid), ...attachedUnitComponentIds(uid, this.state as Dict).filter((x) => x !== uid).flatMap((ch) => alive(ch).map((m) => `${ch}:${m}`))];
    }
    const resolved = events.find((e) => e.type === 'charge_resolved');
    if (!resolved) return;
    const uid = String(resolved.unitId ?? '');
    if ((resolved.result as Dict | undefined)?.heroic_intervention === true) c.pendingComplete = '';
    const complete = c.pendingComplete !== '' && c.pendingComplete === uid ? c.pendingComplete : '';
    c.pendingComplete = '';
    c.active = '';
    c.targets = [];
    c.selected = [];
    c.listSel = [];
    c.awaitingRoll = false;
    c.awaitingMovement = false;
    c.staged = {};
    c.origins = {};
    if (complete !== '') this.clickDispatch({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: complete }, complete);
  }

  /**
   * ChargeController's panel: _on_unit_selected (a UNITS THAT CAN CHARGE row), the ELIGIBLE TARGETS rows (a plain click
   * selects that row only, Ctrl toggles it; _on_target_multi_selected -> _sync_selected_targets_from_list),
   * _on_declare_charge_pressed (DECLARE_CHARGE {target_unit_ids}; awaiting_roll), _on_roll_charge_pressed (CHARGE_ROLL),
   * and the reads of its lists / selection / active_unit_id.
   */
  private chargePanel(s: ScenarioStep): StepOutcome {
    const op = String(s.op);
    if (op === 'scroll') return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
    if (Number(this.state.meta.phase) !== Phase.CHARGE) {
      if (op.startsWith('read_')) throw new UnsupportedScript('main.charge_controller outside the Charge phase');
      return { status: 'fail', error: `ChargeController panel (${op}) outside the Charge phase` };
    }
    if (this.ctx.seats.networked) throw new UnsupportedScript('ChargeController in networked play');
    const c = this.chargeCtlState();
    switch (op) {
      case 'read_units':
      case 'read_targets': {
        const rows = op === 'read_units' ? this.chargeUnitRows() : c.targets;
        if (s.find === undefined) return this.mappedOutcome(s, { status: 'pass' }, rows.join(','));
        const at = rows.indexOf(String(s.find));
        return this.mappedOutcome(s, { status: 'pass' }, s.bool ? at >= 0 : at);
      }
      case 'read_unit_meta': {
        // ItemList.get_item_metadata(i): the row's unit id (out of range is a Godot error, not modelled).
        const rows = this.chargeUnitRows();
        const i = Number(s.index);
        if (!(i >= 0 && i < rows.length)) throw new UnsupportedScript(`ChargeUnitSelector.get_item_metadata(${i}) out of range (count ${rows.length})`);
        return this.mappedOutcome(s, { status: 'pass' }, rows[i]);
      }
      case 'read_selected': return this.mappedOutcome(s, { status: 'pass' }, c.listSel.join(',')); // target_list.get_selected_items()
      case 'read_active': return this.mappedOutcome(s, { status: 'pass' }, c.active);
      case 'read_can_roll': return this.mappedOutcome(s, { status: 'pass' }, c.awaitingRoll);
      case 'pending_check': {
        const pc = (((this.phaseProperty('pending_charges') ?? {}) as Dict)[String(s.unit_id)] ?? {}) as Dict;
        if (!Object.prototype.hasOwnProperty.call(pc, 'distance')) return this.mappedOutcome(s, { status: 'pass' }, `FAILED_CHARGE:${gdStr(pc)}`);
        const targets = ((pc.targets ?? []) as unknown[]).map(String);
        const want = (s.targets ?? []) as string[];
        const same = targets.length === want.length && targets.every((t, i) => t === want[i]);
        return this.mappedOutcome(s, { status: 'pass' }, Math.trunc(Number(pc.distance)) === Number(s.distance) && same && c.awaitingMovement);
      }
      case 'unit_pick_id': {
        // (Z5) the row whose metadata is the unit (the last match, as the script's loop keeps it); -1: _on_unit_selected ignores it
        const at = this.chargeUnitRows().lastIndexOf(String(s.unit_id));
        if (at < 0) return this.mappedOutcome(s, { status: 'pass' }, -1);
        const o = this.chargePanel({ ...s, op: 'unit_row', index: at, equals: undefined, expect_min: undefined } as ScenarioStep);
        return o.status === 'pass' ? this.mappedOutcome(s, o, at) : o;
      }
      case 'unit_row':
      case 'unit_call': {
        // _on_unit_selected(index): a direct call with an index out of range (or find() -> -1) does nothing; a click
        // on a row that is not there is the step's failure
        const rows = this.chargeUnitRows();
        const i = s.find !== undefined ? rows.indexOf(String(s.find)) : Number(s.index);
        if (!(i >= 0 && i < rows.length)) return op === 'unit_call' ? { status: 'pass' } : { status: 'fail', error: `item index ${i} out of range (count ${rows.length})` };
        c.active = rows[i];
        c.awaitingRoll = false;
        c.awaitingMovement = false;
        c.selected = [];
        c.listSel = []; // _refresh_target_list rebuilds the rows
        c.targets = Object.keys(chargeTargetsWithin12(c.active, this.state as Dict));
        return { status: 'pass' };
      }
      case 'set_active': c.active = String(s.unit_id); return { status: 'pass' };
      case 'set_selected': c.selected = ((s.targets ?? []) as unknown[]).map(String); return { status: 'pass' };
      case 'set_distance': c.distance = Number(s.value); return { status: 'pass' };
      case 'target_list_select': {
        // ItemList.select(i) (single): the list's selection only; selected_targets waits for the resync
        const i = Number(s.index);
        if (!(i >= 0 && i < c.targets.length)) throw new UnsupportedScript(`ChargeTargetList.select(${i}) out of range (count ${c.targets.length})`);
        c.listSel = [c.targets[i]];
        return { status: 'pass' };
      }
      case 'target_sync': {
        // _on_target_selected(i): an index outside the rows returns; otherwise _sync_selected_targets_from_list
        const i = Number(s.index);
        if (i >= 0 && i < c.targets.length) c.selected = [...c.listSel];
        return { status: 'pass' };
      }
      case 'read': return this.mappedOutcome(s, { status: 'pass' }, this.chargeRead(s));
      case 'target_row': {
        const i = Number(s.index);
        if (!(i >= 0 && i < c.targets.length)) return { status: 'fail', error: `item index ${i} out of range (count ${c.targets.length})` };
        if (c.awaitingRoll || c.awaitingMovement) return { status: 'pass' }; // _set_target_list_locked: the rows are disabled
        this.chargeSelectTarget(c.targets[i], !!s.ctrl);
        return { status: 'pass' };
      }
      case 'declare': {
        if (c.active === '' || c.selected.length === 0) return { status: 'pass' };
        const o = this.clickDispatch({ type: 'DECLARE_CHARGE', actor_unit_id: c.active, payload: { target_unit_ids: [...c.selected] } }, c.active);
        c.awaitingRoll = true;
        return o;
      }
      case 'roll': {
        if (c.active === '') return { status: 'pass' };
        return this.clickDispatch({ type: 'CHARGE_ROLL', actor_unit_id: c.active }, c.active);
      }
      case 'snap': {
        // _on_auto_path_charge: every model still to move is staged at the snap position (models_to_move empties)
        if (c.active === '' || !c.awaitingMovement) return { status: 'pass' };
        if (!this.ui.snapToContact) throw new UnsupportedScript('SnapToContactButton: no snap model injected (run-all injects @w40k/board/flows snapToContact)');
        // (the staged models are only ever snapped ones, so a second press re-tries the unplaced: the same answer)
        const paths = this.ui.snapToContact(this.ctx, this.state, c.active) ?? {};
        for (const [k, v] of Object.entries(paths)) {
          if (k in c.staged) continue;
          c.staged[k] = v;
          // _stage_auto_path_placement -> _update_model_position_in_gamestate: the placement is written to GameState
          // (the origin kept for Confirm to restore, _model_origin_positions)
          const m = this.chargeModel(c.active, k);
          const end = (v as unknown[][] | undefined)?.at(-1);
          if (m && Array.isArray(end)) {
            const pos = (m.position ?? {}) as Dict;
            c.origins[k] = { x: Number(pos.x), y: Number(pos.y) };
            m.position = { x: Number(end[0]), y: Number(end[1]) };
          }
        }
        return { status: 'pass' };
      }
      case 'confirm': return this.chargeConfirm();
    }
    throw new Error(`chargePanel: ${op}`);
  }

  /** A read of ChargeController's own state (chargeCtl) or its lists. */
  private chargeRead(s: ScenarioStep): unknown {
    const c = this.chargeCtlState();
    const toMove = c.toMove.filter((k) => !(k in c.staged)); // a snapped / staged model left models_to_move
    switch (String(s.field)) {
      case 'valid': return true; // Main builds it for the Charge phase (_setup_phase_controllers)
      case 'awaiting_movement': return c.awaitingMovement;
      case 'awaiting_roll': return c.awaitingRoll;
      case 'charge_distance': return c.distance;
      case 'eligible_targets_size': return c.targets.length;
      case 'selected_targets_size': return c.selected.length;
      case 'models_to_move_size': return toMove.length;
      case 'models_to_move_empty': return toMove.length === 0;
      case 'models_to_move_has': return toMove.includes(String(s.key));
      case 'selected_has': return c.selected.includes(String(s.key));
      // moved_models: the staged placements (Snap; per-model drags are not modelled), until the APPLY lands / is refused
      case 'moved_size': return Object.keys(c.staged).length;
      case 'moved_has': return String(s.key) in c.staged;
      case 'has_unconfirmed_charge_move': return c.awaitingMovement && Object.keys(c.staged).length > 0;
      case 'is_charge_move_in_progress': return c.awaitingMovement;
      // _enable_charge_movement shows Confirm; a landed APPLY hides it (a refused one keeps it); Snap / Undo follow
      // awaiting_movement (_update_button_states)
      case 'confirm_button_visible': return c.confirmVisible;
      case 'auto_path_charge_button_visible':
      case 'undo_charge_model_button_visible': return c.awaitingMovement;
      case 'selected_models_size': return 0; // only a box-select / Shift-click drag fills it (not modelled)
      case 'selected_eq': {
        const want = ((s.targets ?? []) as unknown[]).map(String);
        return want.length === c.selected.length && want.every((t, i) => t === c.selected[i]);
      }
      case 'selected_at': {
        const i = Number(s.index);
        if (!(i >= 0 && i < c.selected.length)) throw new UnsupportedScript(`selected_targets[${i}] out of range (size ${c.selected.length})`);
        return c.selected[i];
      }
      case 'target_count': return c.targets.length;
      case 'unit_count': return this.chargeUnitRows().length;
      case 'target_meta': {
        const i = Number(s.index);
        if (!(i >= 0 && i < c.targets.length)) throw new UnsupportedScript(`ChargeTargetList.get_item_metadata(${i}) out of range (count ${c.targets.length})`);
        return c.targets[i];
      }
      case 'target_is_selected': {
        const i = Number(s.index);
        if (!(i >= 0 && i < c.targets.length)) throw new UnsupportedScript(`ChargeTargetList.is_selected(${i}) out of range (count ${c.targets.length})`);
        return c.listSel.includes(c.targets[i]);
      }
    }
    throw new Error(`chargeRead: ${String(s.field)}`);
  }

  /**
   * ChargeController._on_confirm_charge_moves: APPLY_CHARGE_MOVE {per_model_paths, per_model_rotations, and (11e) the
   * target_unit_ids _infer_11e_targets_from_moves derives}; COMPLETE_UNIT_CHARGE waits for charge_resolved
   * (_pending_complete_unit_id, chargeTrack). A rejected move puts every model back to move (awaiting_movement).
   * Not modelled: the staged positions in GameState between Snap and Confirm (Godot writes them and restores the
   * origins before the APPLY), per-model drags, Heroic Intervention moves (APPLY_HEROIC_INTERVENTION_MOVE).
   */
  private chargeConfirm(): StepOutcome {
    const c = this.chargeCtlState();
    if (c.active === '' || !c.awaitingMovement) return { status: 'pass' };
    const l = ((this.state.phase_state as Dict | undefined)?.charge ?? {}) as Dict;
    if (String(l.heroic_intervention_unit_id ?? '') === c.active) throw new UnsupportedScript('ConfirmChargeButton: a Heroic Intervention move');
    const paths = { ...c.staged };
    // The APPLY is the authoritative mutation: the staged placements go back to their origins first
    for (const [k, o] of Object.entries(c.origins)) {
      const m = this.chargeModel(c.active, k);
      if (m) m.position = { ...o };
    }
    c.origins = {};
    const rotations: Dict = {};
    for (const k of Object.keys(paths)) rotations[k] = this.chargeModelRotation(c.active, k);
    const payload: Dict = { per_model_paths: paths, per_model_rotations: rotations };
    const inferred = chargeTargetsFromMoves(this.state, c.active, paths); // the engine is 11e only
    if (inferred.length > 0) payload.target_unit_ids = inferred;
    const uid = c.active;
    c.pendingComplete = uid;
    const r = dispatch(this.ctx, this.state, { type: 'APPLY_CHARGE_MOVE', actor_unit_id: uid, payload } as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
    if (!r.success) {
      this.ctx.logger.info(`[scenario harness] Confirm Charge Moves: APPLY_CHARGE_MOVE refused (${r.error ?? ''}) — the models go back to move`);
      c.staged = {};
      c.pendingComplete = '';
      return { status: 'pass' };
    }
    if (c.active === uid) c.staged = {};
    c.toMove = []; // _on_confirm_charge_moves: the move landed — models_to_move.clear(), Confirm hidden
    c.confirmVisible = false;
    this.shootingControllerFrame(r.events);
    return { status: 'pass' };
  }

  /** The rotation a charge path key's model has now (`${model}` of the charger, `${attached unit}:${model}`). */
  private chargeModelRotation(unitId: string, key: string): number {
    return Number(this.chargeModel(unitId, key)?.rotation ?? 0);
  }

  /** A charge path key's model in GameState (`${model}` of the charger, `${attached unit}:${model}`). */
  private chargeModel(unitId: string, key: string): Dict | undefined {
    const [src, mid] = key.includes(':') ? key.split(':', 2) : [unitId, key];
    const models = (((this.state.units ?? {}) as Dict)[src]?.models ?? []) as Dict[];
    return models.find((m) => String(m.id) === mid);
  }

  /**
   * FightController's AttackAssignmentDialog (Godot builds it once per attack_assignment_required for a human fighter):
   * open while the Fight phase has an active fighter whose CANCEL_FIGHTER_SELECTION still validates (nothing assigned
   * or resolving yet) — the board's own rule (interact.ts #attackDialog). AllToTarget / Best Weapons edit the model;
   * Fight! sends its BATCH_FIGHT_ACTIONS (FightController._on_attacks_confirmed) and closes it; Back sends
   * CANCEL_FIGHTER_SELECTION.
   */
  private aad: { fighter: string; model: AttackDialogModel } | null = null;

  private attackDialog(): { model: AttackDialogModel; fighter: string; player: number } | null {
    if (Number(this.state.meta.phase) !== Phase.FIGHT) { this.aad = null; return null; }
    const fid = String((((this.state.phase_state ?? {}) as Dict).fight ?? {}).active_fighter_id ?? '');
    if (fid === '') { this.aad = null; return null; }
    const player = Number((this.state.units ?? {})[fid]?.owner ?? this.state.meta.active_player);
    if (this.ctx.seats.isAi(player)) return null; // the AI assigns its own attacks
    const h = this.ctx.registry.get(Phase.FIGHT);
    if (!h || !h.validate(this.ctx, this.state, { type: 'CANCEL_FIGHTER_SELECTION', unit_id: fid, player } as Action).valid) { this.aad = null; return null; }
    if (!this.ui.attackDialog) throw new UnsupportedScript('AttackAssignmentDialog: no dialog model injected (run-all injects @w40k/board/attack-dialog)');
    if (this.aad?.fighter !== fid) this.aad = { fighter: fid, model: this.ui.attackDialog(this.ctx, this.state, fid, fightEligibleMeleeTargets(this.ctx, this.state, fid) as Dict) };
    return { model: this.aad.model, fighter: fid, player };
  }

  private attackDialogStep(op: string, node: string): StepOutcome {
    const d = this.attackDialog();
    if (d === null) return { status: 'fail', error: `no node at path ${node} (AttackAssignmentDialog not open)` };
    switch (op) {
      case 'aad_all': d.model.allToTarget(); return { status: 'pass' };
      case 'aad_best': d.model.bestWeapons(); return { status: 'pass' };
      case 'aad_back': this.aad = null; return this.clickDispatch(d.model.backAction(d.player), d.fighter);
      case 'aad_confirm': {
        const action = d.model.confirmAction(d.player);
        if (action === null) return { status: 'pass' }; // push_warning("No attacks assigned"): the dialog stays
        this.aad = null;
        return this.clickDispatch(action, d.fighter);
      }
    }
    throw new Error(`attackDialogStep: ${op}`);
  }

  /**
   * Reads of TokenVisual.katah_readied_marker over Main's TokenLayer (Z2): the board's tokens (ui.boardTokens), evaluated
   * as the scenario's GDScript does — 'katah_units': the units with a badged token not owned by `owner`, and the badges on
   * `owner`'s tokens; 'katah_unit': `unit`'s tokens and badges, and `other`'s badges.
   */
  private tokenBadges(s: ScenarioStep): StepOutcome {
    if (!this.ui.boardTokens) throw new UnsupportedScript('TokenLayer read: no board token model injected (run-all injects @w40k/board/view boardView)');
    const tokens = this.ui.boardTokens(this.state);
    const units = (this.state.units ?? {}) as Dict;
    if (s.op === 'katah_units') {
      const marked = new Set<string>();
      let ownerBadges = 0;
      for (const t of tokens) {
        if (!t.katahReadied) continue;
        if (Number(units[t.unitId]?.owner ?? 0) === Number(s.owner)) ownerBadges++;
        else marked.add(t.unitId);
      }
      this.ctx.logger.info(`[scenario harness] TokenLayer katah badges: units ${[...marked].join(',')}; owner ${String(s.owner)} badges ${ownerBadges}`);
      return this.mappedOutcome(s, { status: 'pass' }, marked.size === Number(s.units) && ownerBadges === Number(s.ownerBadges));
    }
    let tok = 0;
    let marks = 0;
    let other = 0;
    for (const t of tokens) {
      if (t.unitId === s.unit) {
        tok++;
        if (t.katahReadied) marks++;
      } else if (t.unitId === s.other && t.katahReadied) other++;
    }
    this.ctx.logger.info(`[scenario harness] TokenLayer ${String(s.unit)}: tokens ${tok}, badges ${marks}; ${String(s.other)} badges ${other}`);
    return this.mappedOutcome(s, { status: 'pass' }, tok === Number(s.tokens) && marks === Number(s.badges) && other === Number(s.otherBadges));
  }

  /**
   * ShootingController._handle_board_click (Z2): a click _try_click_select_shooter declines — on the active shooter's own
   * token (the controller's active_shooter_id is the phase's: a loaded save's shooter is re-selected by set_phase's
   * auto-select, SELECT_SHOOTER {auto_selected}), or on a unit that shot / cannot shoot — aims at the enemy model
   * nearest the click (ScenarioRunner clicks the unit's first token; attached characters are skipped; 500 px at most):
   * with no weapon row selected (a shooter with more than one usable row; _try_auto_select_single_weapon selects the
   * only one) every usable row goes at an eligible target (_on_quick_assign_all_to_target), an ineligible one only
   * toasts. Not emulated: the selected-row path (_select_target_for_current_weapon, split fire), so a single-row shooter
   * is a run-time cut.
   */
  private shootingBoardClick(uid: string, shooter: string): StepOutcome {
    const units = (this.state.units ?? {}) as Dict;
    const at = ((units[uid]?.models ?? []) as Dict[]).find((m) => m.alive !== false && m.position);
    if (!at) throw new UnsupportedScript(`click_unit ${uid}: no token on the board`);
    const px = Number(at.position.x);
    const py = Number(at.position.y);
    const owner = Number(units[shooter]?.owner ?? 0);
    let best = '';
    let bestD = Infinity;
    for (const [tid, u] of Object.entries(units)) {
      if (Number(u.owner ?? 0) === owner) continue;
      if (u.attached_to !== null && u.attached_to !== undefined && u.attached_to !== '') continue;
      for (const m of (u.models ?? []) as Dict[]) {
        if (m.alive === false || !m.position) continue;
        const d = Math.hypot(Number(m.position.x) - px, Number(m.position.y) - py);
        if (d < bestD) [best, bestD] = [tid, d];
      }
    }
    if (best === '' || bestD >= 500) {
      this.ctx.logger.info(`[scenario harness] click_unit ${uid}: no enemy model near the click — "Click missed" in Godot`);
      return { status: 'pass' };
    }
    const assigned = weaponAssignmentsOf(pendingAssignmentsOf(this.state as Dict));
    const usable = weaponRows(this.ctx, this.state as Dict, shooter).filter((r) => !r.disabled);
    if (usable.length === 1 && !Object.hasOwn(assigned, usable[0].weapon_id)) throw new UnsupportedScript(`click_unit ${uid}: the single usable weapon row is selected — _select_target_for_current_weapon (split fire) is not emulated`);
    const plan = planBulkAssign(this.ctx, this.state as Dict, shooter, best, { mode: 'quick_assign', validate: shootingAssignValidator(this.ctx, this.state as Dict) });
    if (plan === null) {
      this.ctx.logger.info(`[scenario harness] click_unit ${uid}: nearest enemy ${best} is not an eligible target — a toast in Godot`);
      return { status: 'pass' };
    }
    for (const p of plan.payloads ?? []) this.controllerDispatch({ type: 'ASSIGN_TARGET', payload: p }, 0, false);
    return { status: 'pass' };
  }

  /**
   * ShootingPanel QuickAssign_<target> (ShootingController._on_quick_assign_all_to_target, "All → target"): every usable
   * weapon row aimed at the target, as ASSIGN_TARGET actions routed through Main (the engine's planBulkAssign
   * quick_assign over the phase validator, as the board's shootingAssignActions). The button exists while the active
   * shooter's targets are listed and the target is eligible.
   */
  private quickAssign(node: string, optional: boolean): StepOutcome {
    const tid = node.split('/').pop()!.replace(/^QuickAssign_/, '');
    const missing = (): StepOutcome => (optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${node}` });
    if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) return missing();
    const shooter = String((((this.state.phase_state ?? {}) as Dict).shooting ?? {}).active_shooter_id ?? '');
    if (shooter === '' || this.ctx.seats.isAi(Number(this.state.meta.active_player))) return missing();
    const plan = planBulkAssign(this.ctx, this.state as Dict, shooter, tid, { mode: 'quick_assign', validate: shootingAssignValidator(this.ctx, this.state as Dict) });
    if (plan === null) return missing(); // the target is not eligible: no such button
    for (const p of plan.payloads ?? []) this.controllerDispatch({ type: 'ASSIGN_TARGET', payload: p }, 0, false);
    return { status: 'pass' };
  }

  /**
   * Main's AI suggestion card (K -> _on_ai_suggestion_pressed -> AIPlayer.request_suggestion -> _show_ai_suggestion_breakdown).
   * K works while the suggestion button shows: an AIPlayer seat game that is not AI-vs-AI spectating, or a local
   * human hot-seat (refresh_ai_suggestion_button). The card refreshes itself after later actions
   * (_on_action_for_ai_suggestion_card): reads after one are not modelled. Escape closes an open card.
   */
  private card: { card: SuggestionCard; cycle: string[]; stamp: number } | null = null;
  /** (Z5) ReactiveDecisionUI examining: the StratagemDialog hidden by its Examine Board toggle. */
  private examining = false;
  private actionCount = 0;

  private suggestStep(s: ScenarioStep): StepOutcome {
    switch (s.act) {
      case 'key_suggest': {
        if (this.ctx.seats.networked) throw new UnsupportedScript('K: networked play');
        // spectator: the button is hidden (refresh_ai_suggestion_button) — the key does nothing, a click on it fails (AI3)
        if (this.ctx.seats.isAi(1) && this.ctx.seats.isAi(2)) return String(s.node ?? '').endsWith('/AISuggestionButton') ? (s.optional ? { status: 'pass' } : { status: 'fail', error: 'AISuggestionButton not visible (AI-vs-AI)' }) : { status: 'pass' };
        if (!this.ui.suggest) throw new UnsupportedScript('K: no AI suggestion model injected (run-all injects @w40k/board/suggest)');
        const card = this.ui.suggest(this.ctx, this.state, '');
        // AISuggestionBreakdownPanel._update_cycle_order: the AI's unit order
        const mo = (card.decision._ai_unit_order ?? {}) as Dict;
        const ids = ((mo.order ?? []) as Dict[]).map((e) => String(e.unit_id ?? ''));
        const prev = this.card?.cycle ?? [];
        const acting = String(mo.acting_unit_id ?? '');
        this.card = { card, cycle: mo.focused !== true || !prev.includes(acting) || ids.length !== prev.length ? ids : prev, stamp: this.actionCount };
        return { status: 'pass' };
      }
      case 'key_escape':
        // (Z5) Escape while examining the board returns to the held decision (ReactiveDecisionUI: "press Escape to return").
        if (this.examining) {
          this.examining = false;
          return { status: 'pass' };
        }
        // (Z4) Main._run_pause_menu_cascade: an open DatasheetModal closes (after the suggestion card's own _input and the
        // board-examine return, before the overlays below it).
        if (this.card === null && this.datasheetUnit !== '') {
          this.datasheetUnit = '';
          return { status: 'pass' };
        }
        if (this.card === null) throw new UnsupportedScript('Escape with no AI suggestion card open (its other handlers are not modelled)');
        this.card = null;
        return { status: 'pass' };
      case 'suggest_read': {
        const c = this.card;
        if (s.read === 'open') return this.mappedOutcome(s, { status: 'pass' }, c !== null);
        if (c === null) {
          if (s.read === 'meta') throw new UnsupportedScript('AIPlayer.last_suggestion_meta before any suggestion');
          return { status: 'fail', error: 'main._ai_suggestion_panel is null (no suggestion card opened)' };
        }
        if (c.stamp !== this.actionCount) throw new UnsupportedScript('AI suggestion card read after a later action (its auto-refresh is not modelled)');
        switch (s.read) {
          case 'open_strict': return this.mappedOutcome(s, { status: 'pass' }, true);
          case 'contains': {
            const t = s.field === 'full_text' ? c.card.fullText : s.field === 'subtitle' ? c.card.subtitle : c.card.breakdownText;
            return this.mappedOutcome(s, { status: 'pass' }, t.includes(String(s.needle)));
          }
          case 'text': return this.mappedOutcome(s, { status: 'pass' }, s.field === 'full_text' ? c.card.fullText : c.card.breakdownText);
          case 'decision': return this.mappedOutcome(s, { status: 'pass' }, Object.prototype.hasOwnProperty.call(c.card.decision, String(s.key)) ? c.card.decision[String(s.key)] : '');
          case 'cycle_size': return this.mappedOutcome(s, { status: 'pass' }, c.cycle.length);
          case 'meta': return this.mappedOutcome(s, { status: 'pass' }, Object.prototype.hasOwnProperty.call(c.card.meta, String(s.key)) ? c.card.meta[String(s.key)] : 0);
        }
      }
    }
    throw new Error(`suggestStep: ${String(s.act)} ${String(s.read)}`);
  }

  /** EpicChallengeDialog Decline (FightController._on_epic_challenge_declined): DECLINE_EPIC_CHALLENGE for the open offer. */
  private declineEpicChallenge(s: ScenarioStep): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const pending = (L?._epic_challenge_pending ?? {}) as Dict;
    const open = Number(this.state.meta.phase) === Phase.FIGHT && Object.keys(pending).length > 0;
    const value = (n: boolean): unknown => (s.returns === 'count' ? (n ? 1 : 0) : s.returns === 'word' ? (n ? 'declined' : 'absent') : true);
    if (!open) return this.mappedOutcome(s, { status: 'pass' }, value(false));
    return this.mappedOutcome(s, this.windowDispatch({ type: 'DECLINE_EPIC_CHALLENGE', unit_id: String(pending.unit_id), player: Number(pending.player) }, 'Epic Challenge Decline'), value(true));
  }

  /**
   * click_node {button_text: "Decline"} (Z5; ScenarioRunner._find_visible_button_by_text): the Decline of the one emulated
   * dialog showing — EpicChallengeDialog (fight._epic_challenge_pending), CounterOffensiveDialog (awaiting_counter_offensive)
   * or StratagemDialog (a pending window / the reactive prompt). None: no such button (the click fails); more than one: the
   * tree-walk order between them is not modelled (unsupported).
   */
  private declineText(s: ScenarioStep): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const fight = Number(this.state.meta.phase) === Phase.FIGHT;
    const epic = fight && Object.keys((L?._epic_challenge_pending ?? {}) as Dict).length > 0;
    const counter = fight && L?.awaiting_counter_offensive === true;
    const reactive = !hasPendingStratagemWindow(this.state) && Number(this.state.meta.phase) === Phase.SHOOTING && (this.state.phase_state as Dict)?.shooting?.awaiting_reactive_stratagem === true;
    const window = hasPendingStratagemWindow(this.state) || reactive;
    const shown = [epic && 'epic', counter && 'counter', window && 'window'].filter(Boolean);
    if (shown.length === 0) return { status: 'fail', error: 'click_node "Decline": no visible Button reads "Decline"' };
    if (shown.length > 1) throw new UnsupportedScript(`click_node "Decline": several dialogs show a Decline (${shown.join(', ')})`);
    if (epic) return this.declineEpicChallenge({ ...s, returns: undefined });
    if (counter) return this.declineCounterOffensive(false);
    return this.declineDialog({ ...s, returns: undefined });
  }

  /**
   * CounterOffensiveDialog Decline (FightController._on_counter_offensive_declined): DECLINE_COUNTER_OFFENSIVE {player}.
   * FightPhase shows the dialog (counter_offensive_opportunity) while it awaits the offer's answer
   * (fight.awaiting_counter_offensive), for the offer's player (fight.counter_offensive_player).
   */
  private declineCounterOffensive(optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const open = Number(this.state.meta.phase) === Phase.FIGHT && L?.awaiting_counter_offensive === true;
    if (!open) return optional ? { status: 'pass' } : { status: 'fail', error: 'CounterOffensiveDialog not shown (no COUNTER-OFFENSIVE offer open)' };
    return this.windowDispatch({ type: 'DECLINE_COUNTER_OFFENSIVE', player: Number(L!.counter_offensive_player) }, 'Counter-Offensive Decline');
  }

  /**
   * (Z5) ConsolidateDialog's mode picker (ConsolidateDialog._build_mode_picker, shown only when the context offers 2+
   * modes: Codex: Adeptus Custodes Unstoppable Destroyer) and FightController's consolidation reads.
   * - mode_label_begins: ModePickerLabel "<free_choice_source> — mode:"; mode_items: "<Mode> Consolidation" per mode.
   * - context_mode: FightController.consolidate_context_11e.mode; base_cap: _fight_move_base_cap() (3" outside a move).
   */
  private consolidateDialogRead(s: ScenarioStep): StepOutcome {
    const d = this.moveDialog;
    const open = d !== null && d.kind !== 'pile_in' && d.ctx11 !== undefined && Number(this.state.meta.phase) === Phase.FIGHT;
    if (s.read === 'context_mode') return this.mappedOutcome(s, { status: 'pass' }, open ? String(d!.ctx11!.mode ?? '') : '');
    if (s.read === 'base_cap') return this.mappedOutcome(s, { status: 'pass' }, open ? fightBaseMoveCap(fightMoveEnv(this.ctx, this.state), d!.unitId) : 3.0);
    const modes = open ? ((d!.ctx11!.available_modes ?? []) as unknown[]).map(String) : [];
    if (modes.length < 2) return { status: 'fail', error: 'script error: no ConsolidateDialog/Content/ModePicker node' };
    if (s.read === 'mode_label_begins') return this.mappedOutcome(s, { status: 'pass' }, `${String(d!.ctx11!.free_choice_source ?? 'Free choice')} — mode:`.startsWith(String(s.text)));
    return this.mappedOutcome(s, { status: 'pass' }, modes.map(consolidateModeLabel).join(' | '));
  }

  /**
   * (Z5) ModeOption.select(i) + item_selected.emit(i) (ConsolidateDialog._on_mode_option_selected ->
   * FightController.set_consolidate_mode_11e): the context is re-derived for that mode; a mode whose condition does not
   * hold keeps the old one (the picker snaps back). Returns the selected item's text.
   */
  private consolidateModePick(s: ScenarioStep): StepOutcome {
    const d = this.moveDialog;
    const modes = d !== null && d.kind !== 'pile_in' && d.ctx11 !== undefined ? ((d.ctx11.available_modes ?? []) as unknown[]).map(String) : [];
    if (modes.length < 2 || Number(this.state.meta.phase) !== Phase.FIGHT) return { status: 'fail', error: 'script error: no ConsolidateDialog/Content/ModePicker node' };
    const i = Number(s.index);
    if (i >= 0 && i < modes.length) {
      const c = consolidationContext(this.ctx, this.state, d!.unitId, '', modes[i]);
      if (String(c.mode ?? '') === modes[i]) {
        d!.ctx11 = c;
        this.ctx.logger.info(`[scenario harness] Consolidation mode for ${d!.unitId} set to ${modes[i]}`);
      }
    }
    const sel = modes.indexOf(String(d!.ctx11!.mode ?? ''));
    return this.mappedOutcome(s, { status: 'pass' }, sel >= 0 ? consolidateModeLabel(modes[sel]) : '');
  }

  /**
   * The 11e Pile In / Consolidate step's unit row (FightController._on_pile_in_step_unit_chosen / _on_consolidation_step_unit_chosen):
   * when the owner has a stratagem for the step window (Custodes / Space Marines: _cus11e_route_step_unit) the click sends
   * CUS11E_SELECT_PILE_IN_UNIT / CUS11E_SELECT_CONSOLIDATION_UNIT and the window opens first; otherwise it opens the
   * PileInDialog / ConsolidateDialog for interactive movement, which is not emulated (unsupported, not a silent no-op).
   */
  private stepUnitRow(which: 'pile_in' | 'consolidation', node: string, optional: boolean): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const active = Number(this.state.meta.phase) === Phase.FIGHT && L !== undefined && Number(L[`${which}_step_11e`]) === 1;
    const prefix = which === 'pile_in' ? 'PileIn_' : 'Consolidate_';
    const uid = node.split('/').pop()!.replace(new RegExp(`^${prefix}`), '');
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict | undefined;
    if (!active || unit === undefined) return optional ? { status: 'pass' } : { status: 'fail', error: `${prefix}${uid} not shown (the ${which} step is not active)` };
    const owner = Number(unit.owner ?? this.state.meta.active_player);
    const windowId = which === 'pile_in' ? 'unit_selected_to_pile_in' : 'unit_selected_to_consolidate';
    const env = { ctx: this.ctx, state: this.state };
    const routed = this.ctx.codex.anyOf('player_has_window_stratagem', ['CustodesCodex11e', 'SMCodex11e'], env, owner, windowId);
    if (!routed && which === 'consolidation' && !this.ctx.seats.isAi(owner)) {
      // (Z5) _on_consolidation_unit_chosen -> _on_consolidate_required: the ConsolidateDialog opens for the unit (no action
      // yet), with the 12.08 context (and the Unstoppable Destroyer mode picker); its Confirm with no model dragged
      // sends CONSOLIDATE (moveDialogConfirm). Dragging models is not emulated.
      this.moveDialog = { kind: 'consolidate', unitId: uid, ctx11: consolidationContext(this.ctx, this.state, uid) };
      this.ctx.logger.info(`[scenario harness] ConsolidateDialog for ${uid}: mode ${String(this.moveDialog.ctx11!.mode ?? '')}`);
      return { status: 'pass' };
    }
    if (!routed && which === 'pile_in' && !this.ctx.seats.isAi(owner)) {
      // _on_pile_in_step_unit_chosen -> _on_pile_in_required(unit, 3.0): the PileInDialog opens (no action yet); its
      // Auto Pile In / Confirm are moveDialogAuto / moveDialogConfirm. Dragging models is not emulated.
      this.moveDialog = { kind: 'pile_in', unitId: uid };
      this.ctx.logger.info(`[scenario harness] PileInDialog for ${uid}`);
      return { status: 'pass' };
    }
    if (!routed) throw new UnsupportedScript(`${prefix}${uid}: the ${which === 'pile_in' ? 'PileInDialog' : 'ConsolidateDialog'} + interactive movement (no step window for P${owner}) is not emulated`);
    return this.windowDispatch({ type: which === 'pile_in' ? 'CUS11E_SELECT_PILE_IN_UNIT' : 'CUS11E_SELECT_CONSOLIDATION_UNIT', unit_id: uid, player: owner }, `${prefix}${uid}`);
  }

  /**
   * The PileInDialog / ConsolidateDialog FightController opens for a step unit once its step window closed
   * (FightPhase._cus11e_step_unit_ready -> cus11e_step_unit_ready -> _on_pile_in_required / _on_consolidate_required):
   * the engine raises it as the codex_reactive_move decision {kind, unit_id, max_inches}.
   */
  private moveDialog: { kind: string; unitId: string; ctx11?: Dict; movements?: Dict } | null = null;

  /**
   * Main's RollOffDialog (_setup_roll_off_phase -> _show_roll_off_dialog), for both roll-offs (ROLL_OFF: who deploys
   * first; FIRST_TURN_ROLLOFF: who takes the first turn) while a human seat drives it (_roll_off_local_human: not
   * AI-vs-AI). Roll / Re-roll (_on_roll_off_roll_pressed): ROLL_OFF_DEPLOYMENT / ROLL_OFF_FIRST_TURN for the active
   * player; the phase's roll_off_result shows the tie (Re-roll) or the result once the dice settle (_on_roll_off_result:
   * "choose" = Deploy first / second for a human winner of the deploy roll-off, else "acknowledge" = Continue). Deploy
   * first / second (_on_roll_off_choice_made): CHOOSE_DEPLOYMENT {choice} for meta.roll_off_winner; Continue
   * (_on_roll_off_acknowledged): CONFIRM_FIRST_TURN for the active player, or CHOOSE_DEPLOYMENT "second" for the (AI)
   * winner. A completion that lands frees the dialog. Not modelled: networked play, the plan editor's auto roll-off.
   */
  private rollOff: { key: string; mode: 'awaiting' | 'tie' | 'choose' | 'acknowledge' | 'done' } | null = null;

  private rollOffDialog(button: string, optional: boolean): StepOutcome {
    const ph = Number(this.state.meta.phase);
    const firstTurn = ph === Phase.FIRST_TURN_ROLLOFF;
    const open = (ph === Phase.ROLL_OFF || firstTurn) && (!this.ctx.seats.isAi(1) || !this.ctx.seats.isAi(2));
    if (this.ctx.seats.networked) throw new UnsupportedScript('RollOffDialog in networked play');
    const key = `${ph}`;
    if (open && this.rollOff?.key !== key) this.rollOff = { key, mode: 'awaiting' };
    const mode = open ? this.rollOff!.mode : 'done';
    const shown: Record<string, boolean> = {
      RollButton: mode === 'awaiting', RerollButton: mode === 'tie',
      DeployFirstButton: mode === 'choose', DeploySecondButton: mode === 'choose', ContinueButton: mode === 'acknowledge',
    };
    if (!shown[button]) return optional ? { status: 'pass' } : { status: 'fail', error: `no node RollOffDialog/Content/ButtonBar/${button} (dialog ${mode})` };
    const d = this.rollOff!;
    const winner = Number(this.state.meta.roll_off_winner ?? this.state.meta.active_player);
    let action: Dict;
    if (button === 'RollButton' || button === 'RerollButton') action = { type: firstTurn ? 'ROLL_OFF_FIRST_TURN' : 'ROLL_OFF_DEPLOYMENT', player: Number(this.state.meta.active_player) };
    else if (button === 'ContinueButton') action = firstTurn ? { type: 'CONFIRM_FIRST_TURN', player: Number(this.state.meta.active_player) } : { type: 'CHOOSE_DEPLOYMENT', choice: 'second', player: winner };
    else action = { type: 'CHOOSE_DEPLOYMENT', choice: button === 'DeployFirstButton' ? 'first' : 'second', player: winner };
    const r = dispatch(this.ctx, this.state, action as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
    if (!r.success) {
      this.ctx.logger.info(`[scenario harness] RollOffDialog ${button}: ${String(action.type)} refused (${r.error ?? ''})`);
      return { status: 'pass' };
    }
    if (button === 'RollButton' || button === 'RerollButton') {
      for (const e of r.events as Array<{ type: string; name?: string; data?: Dict }>) {
        if (e.type !== 'phase_signal' || e.name !== 'roll_off_result') continue;
        const w = Number(e.data?.winner ?? 0);
        d.mode = e.data?.tied === true ? 'tie' : !firstTurn && !this.ctx.seats.isAi(w) ? 'choose' : 'acknowledge';
      }
    } else d.mode = 'done'; // _dispatch_roll_off_completion: the dialog is freed
    return { status: 'pass' };
  }

  /**
   * FightController's pile-in drag mode for the open PileInDialog / ConsolidateDialog of a human seat (_enable_pile_in_mode;
   * _disable_pile_in_mode when it closes): pile_in_active, current_model_positions' keys (the seeded group: the unit's
   * model ids, "<char unit>:<model id>" for its attached characters, models with a position) and get_pile_in_movements
   * (the moved models, by the same keys). Not modelled: the Sweeping Advance / Acrobatic Escape uses of the mode.
   */
  private pileInDialogRead(s: ScenarioStep): StepOutcome {
    const d = this.moveDialog;
    const units = (this.state.units ?? {}) as Dict;
    const open = d !== null && Number(this.state.meta.phase) === Phase.FIGHT && !this.ctx.seats.isAi(Number(units[d.unitId]?.owner ?? 0));
    if (!open && this.sweepingDialog() !== null) throw new UnsupportedScript('FightController pile-in mode during a Sweeping Advance');
    const track = (key: string): string => {
      // an index key ("0", "<char unit>:0") as _pile_in_model_key's tracking key ("m1", "<char unit>:m1")
      const sep = key.indexOf(':');
      const src = sep < 0 ? d!.unitId : key.slice(0, sep);
      const idx = Number(sep < 0 ? key : key.slice(sep + 1));
      const mid = String((((units[src]?.models ?? []) as Dict[])[idx] ?? {}).id ?? `m${idx + 1}`);
      return src === d!.unitId ? mid : `${src}:${mid}`;
    };
    const moved = open ? Object.keys(d!.movements ?? {}).map(track) : [];
    switch (String(s.read)) {
      case 'active': return this.mappedOutcome(s, { status: 'pass' }, open);
      case 'consolidate_active': return this.mappedOutcome(s, { status: 'pass' }, open && d!.kind !== 'pile_in');
      case 'unit_id': return this.mappedOutcome(s, { status: 'pass' }, open ? d!.unitId : '');
      case 'moved_any': return this.mappedOutcome(s, { status: 'pass' }, moved.length > 0);
      case 'moved_size': return this.mappedOutcome(s, { status: 'pass' }, moved.length);
      case 'moved_has': return this.mappedOutcome(s, { status: 'pass' }, moved.includes(String(s.key)));
      case 'seeded_has': {
        if (!open) return this.mappedOutcome(s, { status: 'pass' }, false);
        const unit = (units[d!.unitId] ?? {}) as Dict;
        const group = [d!.unitId, ...(((unit.attachment_data ?? {}) as Dict).attached_characters as unknown[] ?? []).map(String)];
        const keys = group.flatMap((g) => (((units[g]?.models ?? []) as Dict[]).map((m, i) => (m.position === null || m.position === undefined ? null : (g === d!.unitId ? String(m.id ?? `m${i + 1}`) : `${g}:${String(m.id ?? `m${i + 1}`)}`))).filter((k): k is string => k !== null)));
        return this.mappedOutcome(s, { status: 'pass' }, keys.includes(String(s.key)));
      }
    }
    throw new Error(`pileInDialogRead: ${String(s.read)}`);
  }

  /**
   * PileInDialog's Auto Pile In (_on_auto_pile_in_pressed -> FightController.auto_pile_in_movements): the AI solver's
   * destinations loaded into the preview (_load_ai_fight_movements_into_preview) — only keys of the seeded group
   * (_enable_pile_in_mode: the unit + attachment_data.attached_characters, models with a position), never a model
   * locked in base contact (_detect_locked_base_contact_models: alive, <= 0.1" to an alive enemy model). What Confirm
   * sends is get_pile_in_movements: the models whose position now differs from the original.
   */
  private moveDialogAuto(which: 'pile_in' | 'consolidation', optional: boolean): StepOutcome {
    const d = this.moveDialog;
    const name = which === 'pile_in' ? 'PileInDialog' : 'ConsolidateDialog';
    if (d === null || (d.kind === 'pile_in') !== (which === 'pile_in') || Number(this.state.meta.phase) !== Phase.FIGHT) return optional ? { status: 'pass' } : { status: 'fail', error: `${name} not shown` };
    if (which === 'pile_in' ? !this.ui.autoPileIn : !this.ui.autoConsolidate) throw new UnsupportedScript(`${name} Auto: no solver injected (run-all injects @w40k/ai/move/${which === 'pile_in' ? 'pile-in' : 'consolidate'})`);
    const units = (this.state.units ?? {}) as Dict;
    const unit = (units[d.unitId] ?? {}) as Dict;
    const owner = Number(unit.owner ?? this.state.meta.active_player);
    const group = new Set([d.unitId, ...(((unit.attachment_data ?? {}) as Dict).attached_characters as unknown[] ?? []).map(String)]);
    const locked = (u: Dict, m: Dict): boolean => m.alive !== false && Object.values(units).some((ou) => Number((ou as Dict).owner ?? 0) !== Number(u.owner ?? 0) && (((ou as Dict).models ?? []) as Dict[]).some((e) => e.alive !== false && modelDistancePxState(m, e) / 40 <= 0.1));
    // auto_consolidate_movements: 12.08 Objective mode solves toward the objective THIS move selected
    const forced = String(d.ctx11?.mode ?? '') === 'objective' ? String(d.ctx11?.objective ?? '') : '';
    const ai = (which === 'pile_in' ? this.ui.autoPileIn!(this.ctx, structuredClone(this.state), d.unitId, owner) : this.ui.autoConsolidate!(this.ctx, structuredClone(this.state), d.unitId, owner, forced)) ?? {};
    const moves: Dict = { ...(d.movements ?? {}) };
    for (const [key, pos] of Object.entries(ai)) {
      const sep = key.indexOf(':');
      const src = sep < 0 ? d.unitId : key.slice(0, sep);
      const idx = sep < 0 ? key : key.slice(sep + 1);
      if (!/^-?\d+$/.test(idx) || !group.has(src)) continue;
      const u = (units[src] ?? {}) as Dict;
      const m = ((u.models ?? []) as Dict[])[Number(idx)];
      if (m === undefined || m.position === null || m.position === undefined || locked(u, m)) continue;
      const p = pos as { x: number; y: number };
      const o = m.position as Dict;
      if (Number(p.x) === Number(o.x) && Number(p.y) === Number(o.y)) delete moves[key];
      else moves[key] = { x: Number(p.x), y: Number(p.y) };
    }
    d.movements = moves;
    this.ctx.logger.info(`[scenario harness] ${name} Auto for ${d.unitId}: ${Object.keys(moves).length} model(s) moved`);
    return { status: 'pass' };
  }

  private noteMoveDialog(events: Array<{ type: string; kind?: string; data?: Dict }> | undefined): void {
    for (const e of events ?? []) {
      if (e.type === 'decision_required' && e.kind === 'codex_reactive_move' && e.data !== undefined) {
        const kind = String(e.data.kind ?? '');
        const unitId = String(e.data.unit_id ?? '');
        // _on_consolidate_required resolves the 12.08 context up front (get_consolidation_context_11e) (Z5).
        this.moveDialog = kind === 'pile_in' ? { kind, unitId } : { kind, unitId, ctx11: consolidationContext(this.ctx, this.state, unitId) };
      }
    }
  }

  /**
   * PileInDialog / ConsolidateDialog Confirm with no model dragged (FightController._on_pile_in_confirmed /
   * _on_consolidate_confirmed): PILE_IN / CONSOLIDATE {unit_id, movements: {}, rotations: {}, player: the unit's owner}.
   * Only the dialog a step window opened (moveDialog) is modelled; a moved model or a picked consolidation mode is not.
   */
  private moveDialogConfirm(which: 'pile_in' | 'consolidation', optional: boolean): StepOutcome {
    const d = this.moveDialog;
    const kindOk = d !== null && (which === 'pile_in' ? d.kind === 'pile_in' : d.kind !== 'pile_in');
    if (!kindOk || Number(this.state.meta.phase) !== Phase.FIGHT) return optional ? { status: 'pass' } : { status: 'fail', error: `${which === 'pile_in' ? 'PileInDialog' : 'ConsolidateDialog'} not shown` };
    const owner = Number(((this.state.units ?? {}) as Dict)[d!.unitId]?.owner ?? this.state.meta.active_player);
    const action: Dict = { type: which === 'pile_in' ? 'PILE_IN' : 'CONSOLIDATE', unit_id: d!.unitId, movements: { ...(d!.movements ?? {}) }, rotations: {}, player: owner };
    if (Object.keys(action.movements as Dict).length > 0) {
      // PileInDialog / ConsolidateDialog._on_confirmed -> _validate_movements (FightPhase._validate_pile_in /
      // _validate_consolidate, the ConsolidateDialog's with its Objective-mode chosen_objective): a refused move keeps
      // the dialog open
      const check: Dict = { ...action };
      if (which === 'consolidation' && String(d!.ctx11?.mode ?? '') === 'objective' && String(d!.ctx11?.objective ?? '') !== '') check.chosen_objective = String(d!.ctx11!.objective);
      const v = this.ctx.registry.get(Phase.FIGHT)!.validate(this.ctx, this.state, check as Action);
      if (!v.valid) {
        this.ctx.logger.info(`[scenario harness] ${which === 'pile_in' ? 'PileInDialog' : 'ConsolidateDialog'} Confirm blocked: ${String(v.errors?.[0] ?? 'Invalid movement')}`);
        return { status: 'pass' };
      }
    }
    this.moveDialog = null;
    // _on_consolidate_confirmed (FightController.gd:2697-2708): Unstoppable Destroyer's chosen mode, Objective mode's objective (Z5).
    const c11 = d!.ctx11;
    if (which === 'consolidation' && c11 !== undefined) {
      if (Object.prototype.hasOwnProperty.call(c11, 'available_modes')) action.chosen_mode = String(c11.mode ?? '');
      if (String(c11.mode ?? '') === 'objective' && String(c11.objective ?? '') !== '') action.chosen_objective = String(c11.objective);
    }
    return this.windowDispatch(action, `${which} dialog Confirm`);
  }

  /**
   * SweepingAdvanceDialog (FightController._on_sweeping_advance_available, a human seat only: an AI seat's offer is
   * AIDecisionMaker's) with FightController's pile-in drag mode in sweeping_advance_active (_enable_pile_in_mode): the
   * offered unit's own models (not its attached characters) seeded by model id at their positions, models in base
   * contact with an enemy (<= 0.1") locked, the cap the unit's M (sweeping_advance_move_inches). Keyed by the offer
   * (round, unit) so a later offer seeds afresh.
   */
  private sweep: { key: string; unitId: string; player: number; inEng: boolean; cap: number; original: Map<string, V>; current: Map<string, V>; locked: Set<string> } | null = null;

  private sweepingDialog(): NonNullable<ScenarioRun['sweep']> | null {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    const pend = (L?.sweeping_advance_pending_units ?? []) as Dict[];
    if (Number(this.state.meta.phase) !== Phase.FIGHT || L?.awaiting_sweeping_advance !== true || pend.length === 0) return (this.sweep = null);
    const offer = pend[0];
    const player = Number(offer.player);
    if (this.ctx.seats.isAi(player)) return null;
    const unitId = String(offer.unit_id);
    const key = `${String(this.state.meta.battle_round)}|${unitId}`;
    if (this.sweep !== null && this.sweep.key === key) return this.sweep;
    const units = (this.state.units ?? {}) as Dict;
    const unit = (units[unitId] ?? {}) as Dict;
    const original = new Map<string, V>();
    const locked = new Set<string>();
    const owner = Number(unit.owner ?? 0);
    ((unit.models ?? []) as Dict[]).forEach((m, i) => {
      const p = m.position;
      if (p === null || p === undefined) return;
      const k = String(m.id ?? `m${i + 1}`);
      original.set(k, vec(Number(p.x ?? 0), Number(p.y ?? 0)));
      // _detect_locked_base_contact_models (T4-5): Measurement.model_to_model_distance_inches <= 0.1 to any alive enemy model
      if (m.alive === false) return;
      for (const ou of Object.values(units) as Dict[]) {
        if (Number(ou.owner ?? 0) === owner) continue;
        if (((ou.models ?? []) as Dict[]).some((e) => e.alive !== false && modelDistancePxState(m, e) / 40 <= 0.1)) { locked.add(k); break; }
      }
    });
    const cap = Number(offer.move_distance ?? 0);
    if (!(cap > 0)) throw new UnsupportedScript('SweepingAdvanceDialog: an offer with no move distance (FightController falls back to _fight_base_move_cap)');
    this.sweep = { key, unitId, player, inEng: offer.in_engagement === true, cap, original, current: new Map(original), locked };
    return this.sweep;
  }

  /**
   * drag_board while the SweepingAdvanceDialog is up: FightController._handle_pile_in_input. The press
   * (_start_model_drag_pile_in) takes the first seeded model whose centre is < 50 px from the cursor (a locked model:
   * no drag); every motion step (_update_model_drag_pile_in) puts it at cursor + grab offset, held to the cap
   * (clamp_drag_to_budget, drag_clamp_to_max_range on by default) and snapped into base contact with an enemy model in
   * the 0.6" zone (_maybe_snap_to_b2b, then clamped again), so only the last step's cursor counts; the release
   * (_end_model_drag_pile_in) reverts an overlapping or off-board drop (no move-closer rule for a sweeping advance)
   * and clamps a drop past cap + 0.02". Not modelled: Shift, keys (pivots), a press on no seeded model, the vehicle
   * collision setting.
   */
  private dragSweeping(s: ScenarioStep): StepOutcome {
    const sw = this.sweepingDialog()!;
    if (s.shift) throw new UnsupportedScript('drag_board with Shift during the Sweeping Advance drag');
    if (Array.isArray(s.keys) && s.keys.length > 0) throw new UnsupportedScript('drag_board with mid-drag keys during the Sweeping Advance drag');
    if (this.ctx.seats.networked) throw new UnsupportedScript('drag_board in networked play');
    if (this.ctx.settings.disableVehicleCollision) throw new UnsupportedScript('Sweeping Advance drag with the vehicle collision override (SettingsService.unit_skips_collision)');
    const mouse = vec(Number(s.from_x), Number(s.from_y));
    const to = vec(Number(s.to_x), Number(s.to_y));
    let key: string | null = null;
    for (const [k, p] of sw.current) if (dist(mouse, p) < 50.0) { key = k; break; }
    if (key === null) throw new UnsupportedScript('drag_board: a press on no model of the Sweeping Advance unit');
    if (sw.locked.has(key)) {
      this.ctx.logger.info(`[scenario harness] Sweeping Advance drag ${sw.unitId}/${key}: locked (already in base contact) — no drag`);
      return { status: 'pass' };
    }
    const units = (this.state.units ?? {}) as Dict;
    const model = (((units[sw.unitId]?.models ?? []) as Dict[]).find((m) => String(m.id ?? '') === key) ?? {}) as Dict;
    const original = sw.original.get(key)!;
    const offset = sub(sw.current.get(key)!, mouse);
    const clampTo = (p: V): V => clampDragToBudget(original, p, sw.cap, (q) => pxToInches(dist(original, q)));
    let pos = clampTo(add(to, offset));
    // _maybe_snap_to_b2b
    const ownR = Object.keys(model).length === 0 ? 25.0 : baseRadiusPx(Number(model.base_mm ?? 32));
    const zone = inchesToPx(0.6);
    let best: V | null = null;
    let bestExcess = Infinity;
    for (const u of Object.values(units) as Dict[]) {
      if (Number(u.owner ?? 0) === Number(units[sw.unitId]?.owner ?? 0)) continue;
      for (const em of (u.models ?? []) as Dict[]) {
        if (em.alive === false || em.position === null || em.position === undefined) continue;
        const ep = vec(Number(em.position.x ?? 0), Number(em.position.y ?? 0));
        const contact = ownR + baseRadiusPx(Number(em.base_mm ?? 32));
        const excess = dist(pos, ep) - contact;
        if (excess >= 0.0 && excess <= zone && excess < bestExcess) {
          bestExcess = excess;
          let dir = sub(pos, ep);
          if (length(dir) < 0.01) dir = vec(1, 0);
          best = add(ep, mulS(normalized(dir), contact + 1.0));
        }
      }
    }
    if (best !== null && !(best.x === 0 && best.y === 0)) pos = clampTo(best);
    // _end_model_drag_pile_in
    const checkModel = { ...model, position: { x: pos.x, y: pos.y } };
    const overlaps = (Object.entries(units) as Array<[string, Dict]>).some(([cuid, cu]) => ((cu.models ?? []) as Dict[]).some((om) => {
      if (cuid === sw.unitId && String(om.id ?? '') === key) return false;
      if (om.alive === false || om.position === null || om.position === undefined) return false;
      let other = om;
      if (cuid === sw.unitId && sw.current.has(String(om.id ?? ''))) { const cp = sw.current.get(String(om.id ?? ''))!; other = { ...om, position: { x: cp.x, y: cp.y } }; }
      return modelsOverlapPx(checkModel, other);
    }));
    const what = `${sw.unitId}/${key}`;
    if (overlaps || modelOutsideBoard(pos, model, null)) {
      this.ctx.logger.info(`[scenario harness] Sweeping Advance drag ${what}: ${overlaps ? 'overlaps a model' : 'off the board'} — reverted`);
      sw.current.set(key, original);
      return { status: 'pass' };
    }
    const d = pxToInches(dist(original, pos));
    if (d > sw.cap + 0.02) pos = add(original, mulS(normalized(sub(pos, original)), inchesToPx(sw.cap)));
    sw.current.set(key, pos);
    this.ctx.logger.info(`[scenario harness] Sweeping Advance drag ${what} -> (${pos.x}, ${pos.y})`);
    return { status: 'pass' };
  }

  /**
   * drag_board during a human's Codex: Orks (11e) reactive move in the Shooting phase (GRAB IT / GOADED INTO ACTION /
   * the Custodes reactive moves on the same panel): ShootingController._input -> _ork11e_handle_move_input. Only the
   * left press and release count (motion is ignored): the press is "on the unit" when one of the move's origin models
   * stands within its base radius + 4 px of it; the release sends ORK11E_REACTIVE_MOVE_STAGE {player, payload:
   * {translation}}: the current translation + the drag vector (on the unit), else the release point minus the origin
   * centroid. A refusal is a toast. Not modelled: Shift / keys, a press or release over a GUI control
   * (gui_get_hovered_control), networked play.
   */
  private dragOrkReactiveMove(s: ScenarioStep): StepOutcome {
    if (s.shift) throw new UnsupportedScript('drag_board with Shift during an Orks reactive move');
    if (Array.isArray(s.keys) && s.keys.length > 0) throw new UnsupportedScript('drag_board with mid-drag keys during an Orks reactive move');
    if (this.ctx.seats.networked) throw new UnsupportedScript('drag_board in networked play');
    const fu = (((this.state.phase_state ?? {}) as Dict).shooting as Dict)._ork11e_followup as Dict;
    const start = vec(Number(s.from_x), Number(s.from_y));
    const end = vec(Number(s.to_x), Number(s.to_y));
    const origin = (fu.origin ?? {}) as { [k: string]: { x: number; y: number } };
    const units = (this.state.units ?? {}) as Dict;
    let onUnit = false;
    for (const key of Object.keys(origin)) {
      const cut = key.lastIndexOf(':');
      const m = (((units[key.slice(0, cut)]?.models ?? []) as Dict[])[Number(key.slice(cut + 1))] ?? {}) as Dict;
      const mp = m.position;
      if (mp === null || mp === undefined || typeof mp !== 'object') continue;
      if (dist(vec(Number(mp.x), Number(mp.y)), start) <= baseRadiusPx(Number(m.base_mm ?? 32)) + 4.0) { onUnit = true; break; }
    }
    const cur = (fu.translation ?? { x: 0, y: 0 }) as { x: number; y: number };
    let t: V;
    if (onUnit) t = add(vec(cur.x, cur.y), sub(end, start));
    else {
      const keys = Object.keys(origin);
      let c = vec(0, 0);
      for (const k of keys) c = add(c, vec(origin[k].x, origin[k].y));
      if (keys.length > 0) c = divS(c, keys.length);
      t = sub(end, c);
    }
    return this.clickDispatch({ type: 'ORK11E_REACTIVE_MOVE_STAGE', player: Number(fu.player ?? 0), payload: { translation: { x: t.x, y: t.y } } }, String(fu.unit_id ?? ''));
  }

  // ── Reserves arrival from the Movement unit list (AI3) ─────────────────────────────────────────────
  // MovementController._on_unit_selected on a REINFORCEMENTS row -> Main._begin_reinforcement_placement (or, for a
  // Custodes unit_selected_to_ingress owner, CUS11E_SELECT_INGRESS_UNIT first and the placement on the phase's
  // cus11e_ingress_unit_ready) -> DeploymentController in reinforcement mode (SINGLE formation): each board click is
  // try_place_at, Confirm (UnitCard ConfirmButton / deployment_controller.confirm()) is _on_reinforcement_confirmed's
  // PLACE_REINFORCEMENT. Main writes the unit's status DEPLOYING for the session and IN_RESERVES back before the
  // action (PhaseManager.apply_state_changes). Not modelled (unsupported): the Deep Strike placement-type dialog
  // (strategic reserves + Deep Strike), a combined arrival (attached characters in reserves), the model-type picker,
  // the exclusion clamp (a click inside an enemy / Omni-scramblers bubble), the vehicle-collision setting, switching
  // to another unit mid-session, Shift-click repositioning.
  private reinf: { key: string; unitId: string; positions: Array<V | null>; rotations: number[]; modelIdx: number } | null = null;
  // DeploymentController._last_deploy_rotation: carried across the controller's sessions; the controller is freed
  // at phase transitions (Main recreates it on demand), so it is keyed by the turn's phase.
  private lastDeployRot: { key: string; rot: number | null } = { key: '', rot: null };
  private ingressReady: string | null = null;

  private reinfKey(): string {
    return `${String(this.state.meta.battle_round)}:${String(this.state.meta.active_player)}:${String(this.state.meta.phase)}`;
  }

  private reinfSession(): NonNullable<ScenarioRun['reinf']> | null {
    if (this.reinf !== null && this.reinf.key !== this.reinfKey()) this.reinf = null;
    return this.reinf;
  }

  /** MovementController._refresh_unit_list's REINFORCEMENTS block: [header, reserve rows..., "--- DEPLOYED UNITS ---"]. */
  private movementListReserveRows(): Array<string | null> {
    const rows: Array<string | null> = [];
    const seen = new Set<string>();
    for (const a of movementAvailableActions(this.ctx, this.state) as Dict[]) {
      if (a.type !== 'PLACE_REINFORCEMENT') continue;
      const uid = String(a.unit_id ?? '');
      if (uid === '' || seen.has(uid)) continue;
      if (rows.length === 0) rows.push(null);
      rows.push(uid);
      seen.add(uid);
    }
    if (rows.length > 0) rows.push(null);
    return rows;
  }

  /** click_item_list on MovementUnitList (index) or a script's select + item_selected.emit by row metadata (unit_id). */
  private movementListSelect(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT) throw new UnsupportedScript('MovementUnitList outside the Movement phase');
    if (this.reinfSession() !== null) throw new UnsupportedScript('MovementUnitList while a reinforcement placement hides it');
    const rows = this.movementListReserveRows();
    let uid: string;
    if (s.unit_id !== undefined) {
      const i = rows.indexOf(String(s.unit_id));
      if (i < 0) throw new UnsupportedScript(`MovementUnitList: ${String(s.unit_id)} is not a REINFORCEMENTS row (the other rows are not modelled)`);
      uid = String(s.unit_id);
    } else {
      const i = Number(s.index);
      if (!(i >= 0 && i < rows.length)) throw new UnsupportedScript(`MovementUnitList row ${i}: past the REINFORCEMENTS block (the other rows are not modelled)`);
      if (rows[i] === null) return this.mappedOutcome(s, { status: 'pass' }, false);
      uid = rows[i]!;
    }
    const out = this.selectReserveUnit(uid);
    return this.mappedOutcome(s, out, true);
  }

  /** MovementController._on_unit_selected for a unit IN_RESERVES (Main's routing). */
  private selectReserveUnit(uid: string): StepOutcome {
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict;
    const active = this.moveCtlActive();
    const mv = ((((this.state.phase_state ?? {}) as Dict).movement ?? {}) as Dict).active_moves?.[active] as Dict | undefined;
    if (active !== '' && active !== uid && mv !== undefined && mv.completed !== true) throw new UnsupportedScript(`MovementUnitList: auto-confirming ${active}'s open move is not modelled`);
    if (Number(unit.status) !== UnitStatus.IN_RESERVES) throw new UnsupportedScript(`MovementUnitList: ${uid} is not in reserves`);
    const reserveType = unit.reserve_type === undefined || unit.reserve_type === null ? 'strategic_reserves' : String(unit.reserve_type);
    if (reserveType === 'strategic_reserves' && unitHasDeepStrike(this.ctx, this.state, uid)) throw new UnsupportedScript(`${uid}: the Deep Strike placement-type dialog is not modelled`);
    return this.beginReinforcement(uid, true);
  }

  /** Main._begin_reinforcement_placement (routeIngress: _cus11e_route_ingress_selection first). */
  private beginReinforcement(uid: string, routeIngress: boolean): StepOutcome {
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict;
    if (routeIngress) {
      const M = ((((this.state.phase_state ?? {}) as Dict).movement ?? {}) as Dict);
      const asked = ((M._cus11e_ingress_asked ?? {}) as Dict);
      const owner = Number(unit.owner ?? 0);
      if (!Object.prototype.hasOwnProperty.call(asked, uid) && this.ctx.codex.anyOf('player_has_window_stratagem', ['CustodesCodex11e'], { ctx: this.ctx, state: this.state }, owner, 'unit_selected_to_ingress')) {
        const r = dispatch(this.ctx, this.state, { type: 'CUS11E_SELECT_INGRESS_UNIT', unit_id: uid, player: owner } as Action);
        this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
        this.endOfFrame();
        if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
        if (r.success) return { status: 'pass' };
        this.ctx.logger.info(`[scenario harness] CUS11E_SELECT_INGRESS_UNIT failed for ${uid} (${r.error ?? ''}) — placing without the window`);
      }
    }
    for (const cid of (((unit.attachment_data ?? {}) as Dict).attached_characters ?? []) as string[]) {
      if (Number(((this.state.units ?? {}) as Dict)[cid]?.status) === UnitStatus.IN_RESERVES) throw new UnsupportedScript(`${uid}: a combined arrival (attached ${cid} in reserves) is not modelled`);
    }
    const models = (unit.models ?? []) as Dict[];
    const profiles = ((unit.meta ?? {}) as Dict).model_profiles as Dict | undefined;
    if (profiles !== undefined && profiles !== null && Object.keys(profiles).length > 1 && new Set(models.map((m) => String(m.model_type ?? ''))).size > 1) throw new UnsupportedScript(`${uid}: the model-type picker is not modelled`);
    applyStateChanges(this.state, [{ op: 'set', path: `units.${uid}.status`, value: UnitStatus.DEPLOYING }] as never);
    const key = this.reinfKey();
    if (this.lastDeployRot.key !== key) this.lastDeployRot = { key, rot: null };
    this.reinf = { key, unitId: uid, positions: models.map(() => null), rotations: models.map(() => 0.0), modelIdx: 0 };
    this.ctx.logger.info(`[scenario harness] reinforcement placement started for ${uid}`);
    return { status: 'pass' };
  }

  /** Main._on_cus11e_ingress_unit_ready: call_deferred("_begin_reinforcement_placement") — at the end of the frame. */
  private runIngressReady(): void {
    const uid = this.ingressReady;
    this.ingressReady = null;
    if (uid === null || Number(this.state.meta.phase) !== Phase.MOVEMENT) return;
    const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict | undefined;
    if (unit === undefined) return;
    this.beginReinforcement(uid, false);
  }

  /** BoardState.get_default_facing_for_player: own deployment-zone centroid -> the opponent's, as a token rotation. */
  private defaultFacing(player: number): number {
    const own = zonePolyPx(deploymentZoneForPlayer(this.state, player));
    const enemy = zonePolyPx(deploymentZoneForPlayer(this.state, 3 - player));
    if (own.length === 0 || enemy.length === 0) return 0.0;
    const centroid = (poly: V[]): V => divS(poly.reduce((a, p) => add(a, p), vec(0, 0)), poly.length);
    let d = sub(centroid(enemy), centroid(own));
    if (d.x * d.x + d.y * d.y < 0.0001) return 0.0;
    d = normalized(d);
    return Math.atan2(d.x, -d.y);
  }

  /** click_board_at during a reinforcement placement: DeploymentController._unhandled_input -> try_place_at (SINGLE). */
  private boardClick(s: ScenarioStep): StepOutcome {
    if (this.disembark?.placing && Number(this.state.meta.phase) === Phase.MOVEMENT) return this.disembarkBoardClick(s);
    const sw = Number(this.state.meta.phase) === Phase.MOVEMENT ? this.reinfSession() : null;
    if (sw === null) throw new UnsupportedScript('click_board_at outside a reinforcement placement (DeploymentController / board clicks are not modelled)');
    if (s.shift) throw new UnsupportedScript('click_board_at with Shift (repositioning a placed model)');
    if (this.ctx.settings.disableVehicleCollision) throw new UnsupportedScript('reinforcement placement with the vehicle collision override');
    if (sw.modelIdx >= sw.positions.length) return { status: 'pass' };
    const units = (this.state.units ?? {}) as Dict;
    const unit = units[sw.unitId] as Dict;
    const model = ((unit.models ?? []) as Dict[])[sw.modelIdx];
    const owner = Number(unit.owner ?? this.state.meta.active_player);
    const rotation = this.lastDeployRot.rot ?? this.defaultFacing(owner);
    const pos = vec(Number(s.x), Number(s.y));
    const toast = (m: string): StepOutcome => { this.ctx.logger.info(`[scenario harness] reinforcement click (${pos.x}, ${pos.y}): ${m} — a toast in Godot`); return { status: 'pass' }; };
    // _clamped_placement_position (placement_clamp_to_exclusion, on by default): unchanged outside every bubble.
    const bubbles = reinforcementExclusionBubbles(this.state, sw.unitId, Number(model.base_mm ?? 32));
    if (bubbles.some((b) => b.radius_px - dist(pos, b.center) > 0.0)) throw new UnsupportedScript('reinforcement click inside an exclusion bubble (the placement clamp is not modelled)');
    if (modelOutsideBoard(pos, { ...model, rotation }, null)) return toast('Models cannot be placed off the board');
    // _validate_reinforcement_position
    const size = (this.state.board?.size ?? {}) as Dict;
    const bw = Number(size.width), bh = Number(size.height);
    if (pos.x < 0 || pos.x > bw * 40 || pos.y < 0 || pos.y > bh * 40) return toast('Must be on the battlefield');
    const myR = Number(model.base_mm ?? 32) / 2.0 / 25.4;
    for (const e of enemyModelPositions(this.state, owner)) {
      if (dist(pos, vec(e.x, e.y)) / 40.0 - myR - e.base_mm / 2.0 / 25.4 < REINFORCEMENT_ENEMY_STANDOFF_INCHES) return toast('Must be >8" from enemy models');
    }
    const reserveType = unit.reserve_type === undefined || unit.reserve_type === null ? 'strategic_reserves' : String(unit.reserve_type);
    if (reserveType === 'strategic_reserves') {
      const probe = { ...model, position: { x: pos.x, y: pos.y }, rotation };
      const w = bw * 40.0, h = bh * 40.0, b = 6.0 * 40.0;
      const bands: V[][] = [[vec(0, 0), vec(w, 0), vec(w, b), vec(0, b)], [vec(0, h - b), vec(w, h - b), vec(w, h), vec(0, h)], [vec(0, 0), vec(b, 0), vec(b, h), vec(0, h)], [vec(w - b, 0), vec(w, 0), vec(w, h), vec(w - b, h)]];
      if (!bands.some((band) => shapeWhollyInPolygon(pos, probe, rotation, band))) return toast('Strategic Reserves must be set up wholly within 6" of a board edge');
      if (Number(this.state.meta.battle_round) < 3) {
        const zone = zonePolyPx(deploymentZoneForPlayer(this.state, 3 - owner));
        if (zone.length >= 3 && pmOverlapsPolygonPx(pxModelFromState(probe), zone)) return toast("Strategic Reserves cannot arrive in the opponent's deployment zone before battle round 3");
      }
    }
    for (const o of omniScramblerPositions(this.state, owner)) {
      if (dist(pos, vec(o.x, o.y)) / 40.0 - myR - o.base_mm / 2.0 / 25.4 < 12.0) return toast('Cannot deploy within 12" of Omni-scramblers');
    }
    // _overlaps_with_existing_models_shape: this session's placed models, then every DEPLOYED unit's positioned models.
    const me = { ...model, position: { x: pos.x, y: pos.y }, rotation };
    const placedHit = sw.positions.some((p, i) => p !== null && modelsOverlapPx(me, { ...((unit.models ?? []) as Dict[])[i], position: { x: p.x, y: p.y }, rotation: sw.rotations[i] }));
    const deployedHit = (Object.values(units) as Dict[]).some((u) => Number(u.status) === UnitStatus.DEPLOYED && ((u.models ?? []) as Dict[]).some((m) => {
      const mp = m.position;
      if (mp === null || mp === undefined || typeof mp !== 'object' || (Number(mp.x ?? 0) === 0 && Number(mp.y ?? 0) === 0)) return false;
      return modelsOverlapPx(me, { ...m, rotation: m.rotation ?? 0.0 });
    }));
    if (placedHit || deployedHit) return toast('Cannot overlap with existing models');
    if (modelOverlapsAnyWall(this.ctx, this.state, model, pos, rotation, ((unit.meta ?? {}) as Dict).keywords ?? [])) return toast("Cannot overlap with walls this unit can't cross");
    sw.positions[sw.modelIdx] = pos;
    sw.rotations[sw.modelIdx] = rotation;
    this.lastDeployRot.rot = rotation;
    sw.modelIdx += 1;
    this.ctx.logger.info(`[scenario harness] reinforcement ${sw.unitId} model ${sw.modelIdx - 1} placed at (${pos.x}, ${pos.y})`);
    return { status: 'pass' };
  }

  /**
   * The DisembarkDialog (MovementController._handle_embarked_unit_selected) and its DisembarkController placement (AI3).
   * Opened here only by the READIED BRAWLERS follow-up's ork11e_assault_disembark_requested for a human seat (applyKatah);
   * selecting an embarked unit stays unsupported (clickUnit). `placing`: DisembarkController.start_disembark's slots.
   */
  private disembark: { unitId: string; phaseDialog?: boolean; placing: null | { transportId: string; groupIds: string[]; slots: Array<{ unitId: string; modelIdx: number }>; positions: Array<V | null>; range: number; mode: string; combat: boolean } } | null = null;

  /** The dialog is up: opened, not yet answered, and the follow-up still waits on that unit (its phase is current). */
  private disembarkDialogShown(): boolean {
    const d = this.disembark;
    if (d === null || d.placing !== null) return false;
    const still = d.phaseDialog === true ? ((this.state.units ?? {}) as Dict)[d.unitId]?.embarked_in != null : isAssaultDisembarkPending(this.state, d.unitId);
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT || !still) {
      this.disembark = null;
      return false;
    }
    return true;
  }

  /** The DisembarkDialog's steps: visibility, a click on the window, OK ("Disembark"), Cancel ("Stay Embarked"). */
  private disembarkDialogStep(s: ScenarioStep): StepOutcome {
    const shown = this.disembarkDialogShown();
    const act = String(s.act);
    if (act === 'disembark_dialog_visible') return shown ? { status: 'pass' } : { status: 'fail', error: 'expected node /root/DisembarkDialog to be visible (no DisembarkDialog is up)' };
    if (!shown) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node ?? s.button_text ?? '/root/DisembarkDialog')} (no DisembarkDialog is up)` };
    const d = this.disembark!;
    if (act === 'disembark_dialog_window') throw new UnsupportedScript('a click on the DisembarkDialog window itself (only its buttons are modelled)');
    if (act === 'disembark_dialog_cancel' && d.phaseDialog === true) {
      // (Z5) MovementPhase._on_disembark_canceled: a log line, nothing dispatched.
      this.disembark = null;
      return { status: 'pass' };
    }
    if (act === 'disembark_dialog_cancel') {
      // DisembarkDialog._on_cancel_pressed -> disembark_canceled -> MovementController._on_disembark_canceled: the
      // selection clears and a pending READIED BRAWLERS unit declines its assault disembark (SKIP_ASSAULT_DISEMBARK).
      this.disembark = null;
      this.moveCtlActive();
      if (this.moveCtl.activeUnit === d.unitId) this.moveCtl.activeUnit = '';
      return this.clickDispatch({ type: 'SKIP_ASSAULT_DISEMBARK', actor_unit_id: d.unitId, payload: { unit_id: d.unitId } }, d.unitId);
    }
    // OK: DisembarkDialog._on_ok_pressed(combat_mode = the Combat Disembark checkbox, unchecked here) ->
    // MovementController._on_disembark_confirmed -> DisembarkController.start_disembark.
    const unit = ((this.state.units ?? {}) as Dict)[d.unitId] as Dict | undefined;
    const transportId = String(unit?.embarked_in ?? '');
    if (unit === undefined || transportId === '') throw new UnsupportedScript(`DisembarkController: ${d.unitId} is not embarked (start_disembark cancels)`);
    const env = { ctx: this.ctx, state: this.state };
    const groupIds = getDisembarkGroup(env, d.unitId);
    const slots: Array<{ unitId: string; modelIdx: number }> = [];
    for (const gid of groupIds) {
      ((((this.state.units ?? {}) as Dict)[gid]?.models ?? []) as Dict[]).forEach((m, i) => { if (m.alive !== false) slots.push({ unitId: gid, modelIdx: i }); });
    }
    const combat = false;
    const mode = String(disembarkSelectMode(env, d.unitId, { can_setup_tactical: !combat }).mode);
    d.placing = { transportId, groupIds, slots, positions: slots.map(() => null), range: disembarkSetupDistanceInches({ mode }), mode, combat };
    this.ctx.logger.info(`[scenario harness] disembark placement started for ${d.unitId} (${slots.length} model(s), mode ${mode}, set-up ${d.placing.range}")`);
    return { status: 'pass' };
  }

  /** DisembarkController._on_click -> _validate_disembark_position; the last model completes (_complete_disembark). */
  private disembarkBoardClick(s: ScenarioStep): StepOutcome {
    const d = this.disembark!;
    const p = d.placing!;
    if (s.shift) throw new UnsupportedScript('click_board_at with Shift during a disembark placement');
    if (this.ctx.settings.disableVehicleCollision) throw new UnsupportedScript('disembark placement with the vehicle collision override');
    const idx = p.positions.findIndex((x) => x === null);
    if (idx < 0) return { status: 'pass' };
    const units = (this.state.units ?? {}) as Dict;
    const slotModel = (i: number): Dict => ((units[p.slots[i].unitId]?.models ?? []) as Dict[])[p.slots[i].modelIdx] ?? {};
    const pos = vec(Number(s.x), Number(s.y));
    const at = (i: number, q: V): Dict => ({ ...slotModel(i), position: { x: q.x, y: q.y }, rotation: 0.0 });
    const toast = (m: string): StepOutcome => { this.ctx.logger.info(`[scenario harness] disembark click (${pos.x}, ${pos.y}): ${m} — a toast in Godot`); return { status: 'pass' }; };
    const transport = units[p.transportId] as Dict;
    const model = slotModel(idx);
    // TransportManager.is_position_within_disembark_range (+ the SM AGGRESSIVE DISEMBARKATION widening).
    const rr = isPositionWithinDisembarkRange(pos, model, transport, p.range) as Dict;
    if (!rr.within_range && this.ctx.codex.any('disembark_range_ok', { ctx: this.ctx, state: this.state }, d.unitId, rr, p.range)) rr.within_range = true;
    if (!rr.within_range) return toast(`Must be wholly within ${p.range.toFixed(0)}" of transport`);
    // Not in Engagement Range of an enemy model (18.04 Combat Disembark: unless the transport is engaged with that unit).
    const owner = Number(units[d.unitId]?.owner ?? 0);
    const er = engagementRangeInches() * 40.0;
    for (const enemy of Object.values(units) as Dict[]) {
      if (Number(enemy.owner ?? 0) !== 3 - owner || (enemy.embarked_in !== null && enemy.embarked_in !== undefined)) continue;
      for (const em of (enemy.models ?? []) as Dict[]) {
        if (em.alive === false || em.position === null || em.position === undefined) continue;
        if (modelDistancePxState(at(idx, pos), em) <= er) {
          if (p.mode === 'combat' && checkUnitsInEngagementRange(transport, enemy, this.state)) break;
          return toast('Cannot disembark within Engagement Range');
        }
      }
    }
    // _check_model_overlap: this placement's models, then every other unit's positioned models (not the group, not embarked).
    const me = at(idx, pos);
    if (p.positions.some((q, i) => i !== idx && q !== null && modelsOverlapPx(me, at(i, q)))) return toast('Model would overlap');
    for (const [uid, u] of Object.entries(units) as Array<[string, Dict]>) {
      if (p.groupIds.includes(uid) || (u.embarked_in !== null && u.embarked_in !== undefined)) continue;
      if (((u.models ?? []) as Dict[]).some((m) => m.alive !== false && m.position !== null && m.position !== undefined && modelsOverlapPx(me, m))) return toast('Model would overlap');
    }
    if (modelOverlapsAnyWall(this.ctx, this.state, model, pos, 0.0, ((units[p.slots[idx].unitId]?.meta ?? {}) as Dict).keywords ?? [])) return toast("Model cannot overlap with walls this unit can't cross");
    p.positions[idx] = pos;
    this.ctx.logger.info(`[scenario harness] disembark ${p.slots[idx].unitId} model ${p.slots[idx].modelIdx} placed at (${pos.x}, ${pos.y})`);
    if (p.positions.some((q) => q === null)) return { status: 'pass' };
    // _complete_disembark: the coherency pre-check (2" mate, 9" spread) undoes the last model on a failure.
    const placed = p.positions.map((q, i) => at(i, q!));
    const coherent = placed.length <= 1 || placed.every((a, i) => {
      let mate = false;
      for (let j = 0; j < placed.length; j++) {
        if (i === j) continue;
        const dd = modelDistancePxState(a, placed[j]);
        if (dd > 9.0 * 40.0) return false;
        if (dd <= 2.0 * 40.0) mate = true;
      }
      return mate;
    });
    if (!coherent) {
      p.positions[idx] = null;
      return toast('Unit coherency broken — re-place the last model');
    }
    const groups: Dict = {};
    for (const gid of p.groupIds) groups[gid] = [];
    p.positions.forEach((q, i) => (groups[p.slots[i].unitId] as Dict[]).push({ x: q!.x, y: q!.y }));
    // MovementController._on_disembark_completed: CONFIRM_DISEMBARK through the action system.
    this.disembark = null;
    return this.clickDispatch({ type: 'CONFIRM_DISEMBARK', actor_unit_id: d.unitId, payload: { positions: groups[d.unitId] ?? [], group_positions: groups, can_setup_tactical: !p.combat } }, d.unitId);
  }

  // ── Main's Scout-phase controller (AI3) ────────────────────────────────────────────────────────────
  // Main._scout_active_unit_id / _scout_dragging_model / _scout_drag_model_id / _scout_drag_start_pos /
  // _scout_move_distance; _on_unit_stats_panel_unit_selected (BEGIN_SCOUT_MOVE), _scout_handle_mouse_motion (visuals
  // only) / _scout_handle_mouse_release (SET_SCOUT_MODEL_DEST at the release point: the scripts pass the board point
  // through BoardRoot.transform, which screen_to_world_position inverts), _on_scout_confirm_pressed (CONFIRM_SCOUT_MOVE).
  // Not modelled: a reserve Scout unit (_begin_scout_reserves_placement), the right-panel list (_on_unit_selected).
  private scoutCtl: { key: string; active: string; dragging: boolean; dragModel: string; dragStart: V | null; distance: number } = { key: '', active: '', dragging: false, dragModel: '', dragStart: null, distance: 0 };
  private scoutCtlState(): { key: string; active: string; dragging: boolean; dragModel: string; dragStart: V | null; distance: number } {
    const key = `${String(this.state.meta.battle_round)}:${String(this.state.meta.phase)}`;
    if (this.scoutCtl.key !== key) this.scoutCtl = { key, active: '', dragging: false, dragModel: '', dragStart: null, distance: 0 };
    return this.scoutCtl;
  }

  private scoutMain(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.SCOUT) throw new UnsupportedScript(`Main scout controller (${String(s.op)}) outside the Scout phase`);
    const c = this.scoutCtlState();
    const L = (((this.state.phase_state ?? {}) as Dict).scout ?? {}) as Dict;
    const moves = (L.active_scout_moves ?? {}) as Dict;
    switch (String(s.op)) {
      case 'read_active': return this.mappedOutcome(s, { status: 'pass' }, c.active);
      case 'set': {
        const v = s.value;
        switch (String(s.field)) {
          case '_scout_active_unit_id': c.active = String(v ?? ''); break;
          case '_scout_dragging_model': c.dragging = v === true; break;
          case '_scout_drag_model_id': c.dragModel = String(v ?? ''); break;
          case '_scout_drag_start_pos': c.dragStart = vec(Number((v as Dict).x), Number((v as Dict).y)); break;
          case '_scout_move_distance': c.distance = Number(v); break;
          default: throw new UnsupportedScript(`Main.set('${String(s.field)}')`);
        }
        return { status: 'pass' };
      }
      case 'select': {
        const uid = String(s.unit_id);
        const unit = ((this.state.units ?? {}) as Dict)[uid] as Dict | undefined;
        if (unit === undefined) return { status: 'pass' }; // "Unit not found": nothing happens
        if (Number(unit.status) === UnitStatus.IN_RESERVES) throw new UnsupportedScript(`${uid}: a reserve Scout unit (_begin_scout_reserves_placement) is not modelled`);
        // _scout_reset_previous_unit: the previous unit's active move is erased from the phase in place.
        if (c.active !== '' && c.active !== uid && Object.prototype.hasOwnProperty.call(moves, c.active)) {
          applyStateChanges(this.state, [{ op: 'remove', path: `phase_state.scout.active_scout_moves.${c.active}` }] as never);
        }
        c.active = uid;
        const r = dispatch(this.ctx, this.state, { type: 'BEGIN_SCOUT_MOVE', unit_id: uid, player: Number(this.state.meta.active_player) } as Action);
        this.logDispatch(r);
        this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
        this.endOfFrame();
        if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
        const now = ((((this.state.phase_state ?? {}) as Dict).scout ?? {}) as Dict).active_scout_moves ?? {};
        if (!r.success && !Object.prototype.hasOwnProperty.call(now, uid)) c.active = '';
        return { status: 'pass' };
      }
      case 'motion': return { status: 'pass' };
      case 'release': {
        if (!c.dragging) return { status: 'pass' };
        c.dragging = false;
        const out = this.clickDispatch({ type: 'SET_SCOUT_MODEL_DEST', unit_id: c.active, model_id: c.dragModel, destination: { x: Number(s.x), y: Number(s.y) }, player: Number(this.state.meta.active_player) }, c.active);
        c.dragModel = '';
        return out;
      }
      case 'confirm': return this.scoutConfirm();
    }
    throw new UnsupportedScript(`Main scout controller op ${String(s.op)}`);
  }

  /** Main._on_scout_confirm_pressed: the active unit (else the phase's first active scout move), CONFIRM_SCOUT_MOVE. */
  private scoutConfirm(): StepOutcome {
    const c = this.scoutCtlState();
    let uid = c.active;
    if (uid === '') {
      const moves = (((((this.state.phase_state ?? {}) as Dict).scout ?? {}) as Dict).active_scout_moves ?? {}) as Dict;
      const keys = Object.keys(moves);
      if (keys.length > 0) uid = c.active = keys[0];
    }
    if (uid === '') return { status: 'pass' };
    const r = dispatch(this.ctx, this.state, { type: 'CONFIRM_SCOUT_MOVE', unit_id: uid, player: Number(this.state.meta.active_player) } as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
    if (r.success) { c.active = ''; c.dragging = false; c.dragModel = ''; }
    return { status: 'pass' };
  }

  /** The deployment_controller reads / confirm() the scripts make (main.deployment_controller is null outside a session only before Main creates it). */
  // ── Deployment-phase DeploymentController session (Z4) ───────────────────────────────────────────────
  // begin_deploy(unit) -> try_place_at(pos) per model (temp_positions; the ghost only: no state change until the
  // DEPLOY_UNIT a Confirm / the scenario dispatches). try_place_at's checks, in Godot's order (DeploymentController.gd:602):
  // off the board (Measurement.model_outside_board), wholly within the active player's zone, overlap with existing models,
  // walls the unit can't cross; each failure is a toast and the model stays unplaced. Not modelled (unsupported): the
  // Combat Squads offer, combined deployment (attached characters), the formation-state repair, the exclusion clamp
  // (Deep Strike / Infiltrators modes), a rotated ghost.
  private deploySess: { key: string; unitId: string; positions: Array<V | null>; rotations: number[]; modelIdx: number } | null = null;

  private deployCtlDeployment(s: ScenarioStep): StepOutcome | null {
    if (Number(this.state.meta.phase) !== Phase.DEPLOYMENT) return null;
    const op = String(s.op);
    if (this.deploySess !== null && this.deploySess.key !== this.reinfKey()) this.deploySess = null;
    const units = (this.state.units ?? {}) as Dict;
    if (op === 'begin_deploy') {
      const uid = String(s.unit_id ?? '');
      const unit = units[uid] as Dict | undefined;
      if (unit === undefined) return { status: 'fail', error: `begin_deploy: no unit ${uid}` };
      const attached = ((unit.attachment_data ?? {}) as Dict).attached_characters ?? [];
      if (Array.isArray(attached) && attached.length > 0) throw new UnsupportedScript('begin_deploy of a unit with attached characters (combined deployment) is not modelled');
      if (((unit.models ?? []) as Dict[]).length >= 10) throw new UnsupportedScript('begin_deploy of a 10-model unit (the Combat Squads offer) is not modelled');
      const n = ((unit.models ?? []) as Dict[]).length;
      this.deploySess = { key: this.reinfKey(), unitId: uid, positions: new Array(n).fill(null), rotations: new Array(n).fill(0), modelIdx: 0 };
      this.ctx.logger.info(`[scenario harness] begin_deploy ${uid} (${n} model(s))`);
      return { status: 'pass' };
    }
    const sess = this.deploySess;
    if (op === 'unit_id') return this.mappedOutcome(s, { status: 'pass' }, sess?.unitId ?? '');
    if (op === 'temp_position') {
      const p = sess?.positions[Number(s.index)] ?? null;
      // str(Vector2): "(x, y)" with Godot's float formatting (880 -> "880.0")
      const f = (v: number): string => (Number.isInteger(v) ? `${v}.0` : String(v));
      return this.mappedOutcome(s, { status: 'pass' }, p === null ? '(0.0, 0.0)' : `(${f(p.x)}, ${f(p.y)})`);
    }
    // (AI3) confirm() (DeploymentController.gd:971): the coherency check once every model is placed (a toast on a
    // failure), then — formations are always declared at 11e, so no attach / embark dialog — _complete_deployment's
    // DEPLOY_UNIT {unit_id, model_positions, model_rotations, phase} through the action system; the session ends.
    if (op === 'confirm') {
      if (sess === null) return { status: 'pass' };
      const unit = units[sess.unitId] as Dict;
      const placedIdx = sess.positions.map((p, i) => (p === null ? -1 : i)).filter((i) => i >= 0);
      if (placedIdx.length > 1 && placedIdx.length === sess.positions.length) {
        const coh = checkUnitCoherency(placedIdx.map((i) => ({ ...((unit.models ?? []) as Dict[])[i], position: { x: sess.positions[i]!.x, y: sess.positions[i]!.y }, rotation: sess.rotations[i], alive: true, id: `coh_${i}` })));
        if (!coh.coherent) {
          this.ctx.logger.info(`[scenario harness] deployment confirm ${sess.unitId}: not in coherency — a toast in Godot`);
          return { status: 'pass' };
        }
      }
      // Formations not declared (a pre-formations fixture): the attach dialog first (a non-CHARACTER unit with attachable
      // characters), then the embark dialog (a transport); neither dialog is modelled.
      if (this.state.meta.formations_declared !== true) {
        const kws = ((((unit.meta ?? {}) as Dict).keywords ?? []) as unknown[]).map(String);
        if (!kws.includes('CHARACTER') && getAttachableCharacters({ ctx: this.ctx, state: this.state }, sess.unitId, Number(unit.owner ?? 0)).length > 0) throw new UnsupportedScript('deployment_controller.confirm(): the character attach dialog (formations not declared) is not modelled');
        if (Number(((unit.transport_data ?? {}) as Dict).capacity ?? 0) > 0) throw new UnsupportedScript('deployment_controller.confirm(): the transport embark dialog (formations not declared) is not modelled');
      }
      this.deploySess = null;
      const action: Dict = { type: 'DEPLOY_UNIT', unit_id: sess.unitId, model_positions: sess.positions.map((p) => (p === null ? null : { x: p.x, y: p.y })), model_rotations: [...sess.rotations], phase: Phase.DEPLOYMENT };
      return this.mappedOutcome(s, this.clickDispatch(action, sess.unitId), null);
    }
    if (op !== 'try_place_at') return null;
    if (sess === null || sess.modelIdx >= sess.positions.length) return { status: 'pass' };
    const unit = units[sess.unitId] as Dict;
    const model = ((unit.models ?? []) as Dict[])[sess.modelIdx];
    const player = Number(this.state.meta.active_player);
    const rotation = 0.0;
    const pos = vec(Number(s.x), Number(s.y));
    const toast = (m: string): StepOutcome => { this.ctx.logger.info(`[scenario harness] try_place_at (${pos.x}, ${pos.y}): ${m} — a toast in Godot`); return { status: 'pass' }; };
    if (modelOutsideBoard(pos, { ...model, rotation }, null)) return toast('Models cannot be placed off the board');
    const zone = zonePolyPx(deploymentZoneForPlayer(this.state, player));
    if (zone.length < 3 || !shapeWhollyInPolygon(pos, { ...model, position: { x: pos.x, y: pos.y }, rotation }, rotation, zone)) return toast('Must be wholly within your deployment zone');
    const me = { ...model, position: { x: pos.x, y: pos.y }, rotation };
    const placedHit = sess.positions.some((p, i) => p !== null && modelsOverlapPx(me, { ...((unit.models ?? []) as Dict[])[i], position: { x: p.x, y: p.y }, rotation: sess.rotations[i] }));
    const deployedHit = (Object.values(units) as Dict[]).some((u) => Number(u.status) === UnitStatus.DEPLOYED && ((u.models ?? []) as Dict[]).some((m) => {
      const mp = m.position;
      if (mp === null || mp === undefined || typeof mp !== 'object' || (Number(mp.x ?? 0) === 0 && Number(mp.y ?? 0) === 0)) return false;
      return modelsOverlapPx(me, { ...m, rotation: m.rotation ?? 0.0 });
    }));
    if (placedHit || deployedHit) return toast('Cannot overlap with existing models');
    if (modelOverlapsAnyWall(this.ctx, this.state, model, pos, rotation, ((unit.meta ?? {}) as Dict).keywords ?? [])) return toast("Cannot overlap with walls this unit can't cross");
    sess.positions[sess.modelIdx] = pos;
    sess.rotations[sess.modelIdx] = rotation;
    sess.modelIdx += 1;
    this.ctx.logger.info(`[scenario harness] deploy ${sess.unitId} model ${sess.modelIdx - 1} ghost placed at (${pos.x}, ${pos.y})`);
    return { status: 'pass' };
  }

  private deployCtl(s: ScenarioStep): StepOutcome {
    const dep = this.deployCtlDeployment(s);
    if (dep !== null) return dep;
    const sw = Number(this.state.meta.phase) === Phase.MOVEMENT ? this.reinfSession() : null;
    const placed = sw === null ? 0 : sw.positions.filter((p) => p !== null).length;
    switch (String(s.op)) {
      case 'is_reinforcement_mode': return this.mappedOutcome(s, { status: 'pass' }, sw !== null);
      case 'is_placing': return this.mappedOutcome(s, { status: 'pass' }, sw !== null);
      case 'not_placing': return this.mappedOutcome(s, { status: 'pass' }, sw === null);
      case 'placing_reinf': return this.mappedOutcome(s, { status: 'pass' }, sw !== null);
      case 'placed_count': return this.mappedOutcome(s, { status: 'pass' }, placed);
      case 'confirm': return this.mappedOutcome(s, this.reinforcementConfirm(), true);
      default: throw new UnsupportedScript(`deployment_controller ${String(s.op)}`);
    }
  }

  /** UnitCard ConfirmButton (Main._on_confirm_pressed): in the Movement phase, the reinforcement placement's confirm. */
  private unitCardConfirm(): StepOutcome {
    // (AI3) SCOUT: the card's Confirm Move is wired to Main._on_scout_confirm_pressed (_setup_scout_unit_card_buttons).
    // With no active unit the handler recovers the phase's first active scout move (or does nothing).
    if (Number(this.state.meta.phase) === Phase.SCOUT) return this.scoutConfirm();
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT || this.reinfSession() === null) throw new UnsupportedScript('UnitCard ConfirmButton outside a reinforcement placement (Confirm Move) is not modelled');
    return this.reinforcementConfirm();
  }

  /** DeploymentController.confirm (reinforcement mode) -> Main._on_reinforcement_confirmed. */
  private reinforcementConfirm(): StepOutcome {
    const sw = Number(this.state.meta.phase) === Phase.MOVEMENT ? this.reinfSession() : null;
    if (sw === null) return { status: 'pass' };
    const unit = ((this.state.units ?? {}) as Dict)[sw.unitId] as Dict;
    const placedIdx = sw.positions.map((p, i) => (p === null ? -1 : i)).filter((i) => i >= 0);
    if (placedIdx.length > 1 && placedIdx.length === sw.positions.length) {
      const coh = checkUnitCoherency(placedIdx.map((i) => ({ ...((unit.models ?? []) as Dict[])[i], position: { x: sw.positions[i]!.x, y: sw.positions[i]!.y }, rotation: sw.rotations[i], alive: true, id: `coh_${i}` })));
      if (!coh.coherent) {
        this.ctx.logger.info(`[scenario harness] reinforcement confirm ${sw.unitId}: not in coherency — a toast in Godot`);
        return { status: 'pass' };
      }
    }
    this.reinf = null;
    applyStateChanges(this.state, [{ op: 'set', path: `units.${sw.unitId}.status`, value: UnitStatus.IN_RESERVES }] as never);
    const action: Dict = { type: 'PLACE_REINFORCEMENT', unit_id: sw.unitId, model_positions: sw.positions.map((p) => (p === null ? null : { x: p.x, y: p.y })), model_rotations: [...sw.rotations], phase: Phase.MOVEMENT };
    return this.clickDispatch(action, sw.unitId);
  }

  /**
   * The SweepingAdvanceDialog's Confirm Move / Confirm Fall Back by its text (_on_confirm_pressed ->
   * FightController._on_sweeping_advance_accepted): the moved models (get_pile_in_movements) by model index,
   * SWEEPING_ADVANCE {unit_id, movements: {str(i): pos}, player: the unit's owner}. With no such dialog up the click
   * is not modelled (MovementController / Main's scout card also say "Confirm Move").
   */
  private sweepingConfirmText(text: string): StepOutcome {
    const sw = this.sweepingDialog();
    if (sw === null) throw new UnsupportedScript(`click_node "${text}" with no SweepingAdvanceDialog up`);
    const want = sw.inEng ? 'Confirm Fall Back' : 'Confirm Move';
    if (text !== want) return { status: 'fail', error: `click_node: no visible button "${text}" (the SweepingAdvanceDialog shows "${want}")` };
    const models = ((((this.state.units ?? {}) as Dict)[sw.unitId]?.models ?? []) as Dict[]);
    const movements: Dict = {};
    for (const [k, p] of sw.current) {
      const o = sw.original.get(k)!;
      if (p.x === o.x && p.y === o.y) continue;
      const i = models.findIndex((m) => String(m.id ?? '') === k);
      if (i >= 0) movements[String(i)] = { x: p.x, y: p.y };
    }
    const owner = Number(((this.state.units ?? {}) as Dict)[sw.unitId]?.owner ?? 0);
    this.sweep = null;
    return this.windowDispatch({ type: 'SWEEPING_ADVANCE', unit_id: sw.unitId, movements, player: owner }, 'SweepingAdvanceDialog Confirm');
  }

  /** The FightPanel step's end button pressed by its text (a visible "End Pile In / End Consolidation (Player N)"), else "none". */
  private pressStepEndText(s: ScenarioStep): StepOutcome {
    const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
    for (const label of (s.labels ?? []) as string[]) {
      // (Z5) The phase-end confirm's OK (ok_button_text = the phase action's bare label), while it is shown: pressed as
      // phase_end_text presses it. The PhaseActionButton itself reads "[Enter] <label>", so it never matches a bare label.
      if (this.phaseEnd.confirm && label === this.phaseActionLabel()) {
        this.phaseEnd.confirm = false;
        const out = this.phaseActionPress(true);
        return this.mappedOutcome(s, out, out.status === 'pass' ? label : 'none');
      }
      const m = /^End (Pile In|Consolidation) \(Player ([12])\)$/.exec(label);
      if (m === null || L === undefined || Number(this.state.meta.phase) !== Phase.FIGHT) continue;
      const which = m[1] === 'Pile In' ? 'pile_in' : 'consolidation';
      const player = Number(which === 'pile_in' ? L.piling_in_player_11e : L.consolidating_player_11e);
      if (Number(L[`${which}_step_11e`]) !== 1 || player !== Number(m[2])) continue;
      const out = this.endFightStep(which, false);
      return this.mappedOutcome(s, out, out.status === 'pass' ? label : 'none');
    }
    return this.mappedOutcome(s, { status: 'pass' }, 'none');
  }

  /** A Use click whose offer has a secondary pick (StratagemTargetDialog / StratagemChoiceDialog open). */
  private pendingSecondary: { action: Dict; options: string[]; kind?: string } | null = null;

  /** The window dialog's action (Main._dispatch_window_action), as the Decline mapping dispatches it. */
  /**
   * ShootingPhase's call_deferred("_auto_continue_next_weapon") (ShootingPhase.gd:4316, 7621; a Fast Roll All's
   * auto_continue): the engine returns it as result.continuation (src/phases/shooting/interactive.ts), for the caller
   * to dispatch once the step's frame is done.
   */
  private followContinuation(r: { success: boolean; result?: unknown }, depth: number): void {
    const cont = ((r.result ?? {}) as Dict).continuation as Dict | undefined;
    if (!r.success || cont === undefined || cont === null || depth > 16) return;
    this.ctx.logger.info(`[scenario harness] ShootingPhase deferred continuation: ${String(cont.type)}`);
    this.controllerDispatch(structuredClone(cont), depth, false);
  }

  private windowDispatch(action: Dict, what: string): StepOutcome {
    const r = dispatch(this.ctx, this.state, action as Action);
    this.logDispatch(r);
    this.noteMoveDialog(r.events as Array<{ type: string; kind?: string; data?: Dict }>);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (r.success) this.shootingControllerFrame(r.events);
    this.followContinuation(r as never, 0);
    if (!r.success && (r.failure === 'unported_action' || r.failure === 'no_handler')) throw new UnsupportedScript(`engine: ${r.error}`);
    return r.success ? { status: 'pass' } : { status: 'fail', error: `${what}: ${r.error}` };
  }

  /**
   * StratagemDialog .../Use_<sid>_<uid|none>[_<variant>] (StratagemDialog._create_offer_card names; Main._on_window_stratagem_selected):
   * USE_WINDOW_STRATAGEM {player, window_id, stratagem_id, target_unit_id, context: {variant_id}} for the pending
   * window's matching offer; with a secondary pick the dialog opens and the Pick_/Choice_ click sends it.
   */
  private useWindowOffer(node: string, optional: boolean): StepOutcome {
    node = this.nodeAliases.get(node) ?? node; // a button a script renamed (Z5)
    const missing = (why: string): StepOutcome => (optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: ${why}` });
    if (!hasPendingStratagemWindow(this.state)) {
      if (Number(this.state.meta.phase) === Phase.SHOOTING && (this.state.phase_state as Dict)?.shooting?.awaiting_reactive_stratagem === true) return this.useReactiveOffer(node, optional);
      return missing('no stratagem window is open');
    }
    const w = getPendingStratagemWindow(this.state) as Dict;
    const parts = node.split('/');
    const card = parts[parts.length - 3];
    const button = parts[parts.length - 1];
    for (const o of (w.offers ?? []) as Dict[]) {
      const sid = String(o.stratagem_id ?? 'unknown');
      const safe = validateNodeName(sid);
      if (card !== `Card_${safe}`) continue;
      for (const t of (o.targets ?? []) as Dict[]) {
        const uid = String(t.unit_id ?? '');
        const uidPart = uid !== '' ? uid : 'none';
        const variants = ((t.variants ?? []) as Dict[]).map((v) => String(v.id ?? '')).filter((v) => v !== '');
        const variantOnly = !!t.require_variant && variants.length > 0;
        let variant: string | null = null;
        if (!variantOnly && button === `Use_${safe}_${uidPart}`) variant = '';
        else for (const v of variants) if (button === `Use_${safe}_${uidPart}_${validateNodeName(v)}`) variant = v;
        if (variant === null) continue;
        const context: Dict = variant !== '' ? { variant_id: variant } : {};
        const action = { type: 'USE_WINDOW_STRATAGEM', player: Number(w.player), window_id: String(w.window_id), stratagem_id: sid, target_unit_id: uid, context };
        const sec = t.secondary;
        const options = sec && typeof sec === 'object' ? ((sec.options ?? []) as Dict[]).map((x) => String(x.id ?? '')) : [];
        if (options.length > 0) {
          this.pendingSecondary = { action, options, kind: String((sec as Dict).kind ?? 'unit') };
          return { status: 'pass' };
        }
        return this.windowDispatch(action, `StratagemDialog ${button}`);
      }
    }
    return missing(`no offer of window ${String(w.window_id)} has that button`);
  }

  /**
   * The legacy shooting reactive dialog (StratagemDialog in reactive mode, ShootingPhase awaiting_reactive_stratagem):
   * Card_<sid>/Buttons/Use_<sid>_<uid>[_<variant>] -> ShootingController._on_reactive_stratagem_selected[_with_context]:
   * USE_REACTIVE_STRATAGEM {stratagem_id, target_unit_id[, context.variant_id]} as the defending player.
   */
  private useReactiveOffer(node: string, optional: boolean): StepOutcome {
    const parts = node.split('/');
    const card = parts[parts.length - 3].replace(/^Card_/, '');
    const button = parts[parts.length - 1];
    // A card of the dialog: a registry stratagem, or a folded-in offer (codex ability cards) of the last opportunity.
    const cardIds = this.reactiveCards.map((c) => String(((c.offer ?? {}) as Dict).stratagem_id ?? ((c.stratagem ?? {}) as Dict).id ?? ''));
    const sid = Object.keys(stratagemRegistry(this.ctx, this.state).stratagems).find((id) => validateNodeName(id) === card) ?? cardIds.find((id) => id !== '' && validateNodeName(id) === card);
    const rest = sid !== undefined && button.startsWith(`Use_${card}_`) ? button.slice(`Use_${card}_`.length) : null;
    const uid = rest === null ? undefined : Object.keys(this.state.units ?? {}).sort((a, b) => b.length - a.length).find((u) => rest === u || rest.startsWith(`${u}_`));
    if (sid === undefined || rest === null || uid === undefined) return optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: no reactive offer matches` };
    const variant = rest.length > uid.length ? rest.slice(uid.length + 1) : '';
    const action: Dict = { type: 'USE_REACTIVE_STRATAGEM', stratagem_id: sid, target_unit_id: uid, player: 3 - Number(this.state.meta.active_player) };
    if (variant !== '') action.context = { variant_id: variant };
    // A folded-in offer whose target has a secondary pick (GROT SHIELDS' shielded unit): ShootingController.
    // _on_reactive_stratagem_selected_with_context (ShootingController.gd:3726-3745) opens the same
    // StratagemTargetDialog / StratagemChoiceDialog as window mode and sends the action with context.secondary_id
    // only after the Pick_ / Choice_ click (Z1).
    const offer = this.reactiveCards.map((c) => (c.offer ?? null) as Dict | null).find((o) => o !== null && String(o.stratagem_id ?? '') === sid);
    const target = ((offer?.targets ?? []) as Dict[]).find((t) => String(t.unit_id ?? '') === uid);
    const sec = target?.secondary;
    const options = sec && typeof sec === 'object' ? ((sec.options ?? []) as Dict[]).map((x) => String(x.id ?? '')) : [];
    if (options.length > 0) {
      this.pendingSecondary = { action, options, kind: String((sec as Dict).kind ?? 'unit') };
      return { status: 'pass' };
    }
    return this.windowDispatch(action, `reactive StratagemDialog ${button}`);
  }

  // ── (Z4) DatasheetModal (40k/scripts/DatasheetModal.gd): open_for / t39_synthesize_i_press, visible, its text mirrors ──

  /** DatasheetModal.current_unit_id ('' = closed: open_for sets it and shows the modal, close() hides it). */
  private datasheetUnit = '';

  /** DatasheetModal: op open (t39_synthesize_i_press(uid) = open_for(uid): false for an unknown unit), visible, read. */
  private datasheetStep(s: ScenarioStep): StepOutcome {
    const op = String(s.op ?? '');
    if (op === 'open') {
      const uid = String(s.unit_id ?? '');
      const unit = (this.state.units as Dict)[uid];
      const ok = uid !== '' && unit !== null && typeof unit === 'object' && Object.keys(unit).length > 0;
      if (ok) this.datasheetUnit = uid;
      return this.mappedOutcome(s, { status: 'pass' }, ok);
    }
    if (op === 'close') {
      this.datasheetUnit = '';
      return this.mappedOutcome(s, { status: 'pass' }, null);
    }
    if (op === 'visible') return this.datasheetUnit !== '' ? { status: 'pass' } : { status: 'fail', error: 'expected node /root/Main/DatasheetModal to be visible (the datasheet is not open)' };
    if (op === 'read') {
      const field = String(s.field ?? '');
      const unit = (this.state.units as Dict)[this.datasheetUnit];
      let text: string;
      if (field === 'visible') return this.mappedOutcome(s, { status: 'pass' }, this.datasheetUnit !== '');
      if (field === 'current_unit_id') text = this.datasheetUnit;
      else if (unit === null || typeof unit !== 'object') return { status: 'fail', error: `DatasheetModal.${field}: the datasheet was never opened` };
      else if (field === 'stats_text') text = datasheetStatsText(unit);
      else if (field === 'weapons_text') text = datasheetWeaponsText(unit, this.ctx.data.loadout?.resolver);
      else throw new UnsupportedScript(`DatasheetModal.${field}`);
      return this.mappedOutcome(s, { status: 'pass' }, s.contains !== undefined ? text.includes(String(s.contains)) : text);
    }
    throw new UnsupportedScript(`DatasheetModal op ${op}`);
  }

  // ── The S (Stratagem) panel (Y5): StratagemPanelButton -> Use_<sid> -> Main's prompt chain -> StratagemManager.use_stratagem ──

  /** Main._stratagem_panel: open / closed (StratagemPanelButton toggles it; the ReviveSetupDialog closes it). */
  private sPanelOpen = false;
  /** The prompt Main has open for a panel Use (StratagemTargetDialog / StratagemChoiceDialog / ReviveSetupDialog). */
  private sPanelPrompt: { dialog: string; options: Array<{ id: string; action: Dict }> } | null = null;

  /** Main._stratagem_panel_player: the active player, or the human seat while the AI takes its turn (not networked). */
  private sPanelPlayer(): number {
    const active = Number(this.state.meta.active_player ?? 1);
    const other = active === 1 ? 2 : 1;
    return this.ctx.seats.isAi(active) && !this.ctx.seats.networked && !this.ctx.seats.isAi(other) ? other : active;
  }

  /** Main._toggle_stratagem_panel. */
  private sPanelToggle(): StepOutcome {
    this.sPanelOpen = !this.sPanelOpen;
    return { status: 'pass' };
  }

  /**
   * StratagemPanel .../Strat_<sid>/Row/Use_<sid> -> Main._on_stratagem_panel_use_requested. A disabled Use (StratagemPanel:
   * can_use_stratagem false) does nothing, as the Godot button.
   */
  private sPanelUse(node: string, optional: boolean): StepOutcome {
    const hook = this.ui.stratagemPanel;
    if (!hook) throw new UnsupportedScript('StratagemPanel Use: no panel model injected (run-all injects @w40k/ui-kit stratagemPanelRoute)');
    const name = (node.split('/').pop() ?? '').replace(/^Use_/, '');
    const sid = Object.keys(stratagemRegistry(this.ctx, this.state).stratagems).find((id) => validateNodeName(id) === name);
    if (!this.sPanelOpen || sid === undefined) return optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: ${sid === undefined ? 'no such panel row' : 'the S panel is closed'}` };
    const player = this.sPanelPlayer();
    if (canUseStratagem(this.ctx, this.state, player, sid, '').can_use !== true) return { status: 'pass' };
    return this.sPanelApply(hook.route(this.ctx, this.state, player, sid), `S panel ${sid}`);
  }

  /**
   * (Z5) A script calling Main._on_stratagem_panel_use_requested(sid) directly (no panel click: the panel need not be open,
   * and Main's own checks decide), then reading `"%s/%d" % [StratagemTargetDialog is null, CP spent by cp_player]`.
   */
  private sPanelUseDirect(s: ScenarioStep): StepOutcome {
    const hook = this.ui.stratagemPanel;
    if (!hook) throw new UnsupportedScript('Main._on_stratagem_panel_use_requested: no panel model injected (run-all injects @w40k/ui-kit stratagemPanelRoute)');
    const cpOf = (): number => Math.trunc(Number(((this.state.players as Dict)?.[String(s.cp_player)] as Dict)?.cp ?? 0));
    const cp0 = cpOf();
    const o = this.sPanelApply(hook.route(this.ctx, this.state, this.sPanelPlayer(), String(s.sid)), `Main._on_stratagem_panel_use_requested(${String(s.sid)})`);
    if (o.status !== 'pass') return o;
    const noTargetDialog = this.sPanelPrompt === null || this.sPanelPrompt.dialog !== 'StratagemTargetDialog';
    return this.mappedOutcome(s, { status: 'pass' }, `${String(noTargetDialog)}/${cpOf() - cp0}`);
  }

  /**
   * (Z5) ShootingController "Shoot All Remaining" (T5-UX3, ShootingController.gd:4512-4752), human seat, single player:
   * - ShootAllRemainingButton (_on_shoot_all_remaining_pressed): _build_auto_shoot_plan; an empty plan only logs, else a
   *   ConfirmationDialog "Shoot All Remaining" (its OK "Shoot All" runs the plan built at the press). Disabled
   *   ("Auto-shooting...") while a sequence runs.
   * - _execute_auto_shoot: one SHOOT {assignments} per plan entry queued; _dispatch_next_auto_shoot at once, then on a
   *   0.3 s timer after each dispatch. A pending stratagem window or a follow-up decider (> 0) makes the timer wait
   *   (framework F8); an empty queue ends the sequence (_finish_auto_shoot: _refresh_unit_list(), auto-select).
   * Time: the 0.3 s timers advance on wait_seconds / wait_for_script polls (autoShootTick). The plan is the board's
   * (ui.autoShootPlan, Y4), whose busy-shooter rule reads the phase's pending assignments.
   */
  private autoShoot: { queue: Dict[]; inProgress: boolean; confirm: Dict[] | null; confirmNamed: boolean } = { queue: [], inProgress: false, confirm: null, confirmNamed: false };
  /** Nodes a scenario script renamed (`b.name = "X"`): the renamed path -> the harness's own path for that node. */
  private nodeAliases = new Map<string, string>();

  /**
   * ShootingController._build_auto_shoot_plan (ShootingController.gd:4551-4618): Y4's port in the board
   * (@w40k/board/flows autoShootPlan over the offered SELECT_SHOOTERs), as run-all injects it (ui.autoShootPlan).
   */
  autoShootPlan(): Dict[] {
    const hook = this.ui.autoShootPlan;
    if (!hook) throw new UnsupportedScript('ShootingController._build_auto_shoot_plan: no plan model injected (run-all injects @w40k/board autoShootPlan)');
    return hook(this.ctx, this.state).map((e) => ({ unit_id: e.unitId, assignments: e.assignments }));
  }

  /** ShootAllRemainingButton (ShootingController._on_shoot_all_remaining_pressed). */
  private shootAllPressed(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
    if (this.autoShoot.inProgress) return { status: 'pass' }; // disabled ("Auto-shooting...")
    const plan = this.autoShootPlan();
    this.ctx.logger.info(`[scenario harness] Shoot All Remaining: plan of ${plan.length} unit(s)`);
    if (plan.length > 0) this.autoShoot = { ...this.autoShoot, confirm: plan, confirmNamed: false };
    return { status: 'pass' };
  }

  /** ConfirmationDialog "Shoot All Remaining" OK ("Shoot All"): _execute_auto_shoot(plan). */
  private shootAllOk(s: ScenarioStep): StepOutcome {
    const plan = this.autoShoot.confirm;
    if (plan === null || !this.autoShoot.confirmNamed) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
    this.autoShoot = { queue: plan.map((e) => ({ type: 'SHOOT', actor_unit_id: String(e.unit_id), payload: { assignments: structuredClone(e.assignments) } })), inProgress: true, confirm: null, confirmNamed: false };
    this.ctx.logger.info(`[scenario harness] T5-UX3: Starting auto-shoot for ${plan.length} units`);
    this.autoShootDispatchNext();
    return { status: 'pass' };
  }

  /** ShootingController._dispatch_next_auto_shoot (one timer callback). */
  private autoShootDispatchNext(): void {
    if (!this.autoShoot.inProgress) return;
    const sp = new ShootingPhase(this.ctx, this.state, null);
    if (Number(this.state.meta.phase) === Phase.SHOOTING && (hasPendingStratagemWindow(this.state) || sp.pendingStratagemWindowDecider() > 0)) return; // waits 0.3 s more
    const action = this.autoShoot.queue.shift();
    if (action === undefined) {
      // _finish_auto_shoot: _refresh_unit_list() (auto_select = true)
      this.autoShoot = { queue: [], inProgress: false, confirm: null, confirmNamed: false };
      this.ctx.logger.info('[scenario harness] T5-UX3: Auto-shoot sequence complete');
      if (Number(this.state.meta.phase) === Phase.SHOOTING) this.shootingAutoSelect(0);
      return;
    }
    this.ctx.logger.info(`[scenario harness] T5-UX3: Auto-shooting unit ${String(action.actor_unit_id)}, ${this.autoShoot.queue.length} remaining in queue`);
    this.controllerDispatch(action, 0, true);
  }

  /** `n` of the auto-shoot sequence's 0.3 s timers fire. */
  private autoShootTick(n: number): void {
    for (let i = 0; i < n && this.autoShoot.inProgress; i++) this.autoShootDispatchNext();
  }

  /** main.shooting_controller reads: _build_auto_shoot_plan().size() (after _refresh_unit_list(false)), _auto_shoot_in_progress, _auto_shoot_queue.size(). */
  private autoShootRead(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.SHOOTING) throw new UnsupportedScript('main.shooting_controller outside the Shooting phase');
    const v = s.read === 'plan_size' ? this.autoShootPlan().length : s.read === 'in_progress' ? this.autoShoot.inProgress : this.autoShoot.queue.length;
    return this.mappedOutcome(s, { status: 'pass' }, v);
  }

  /** The "name the Shoot All confirmation's OK button" script: true (and the names hold) while the dialog is shown. */
  private shootAllConfirmName(s: ScenarioStep): StepOutcome {
    const shown = this.autoShoot.confirm !== null;
    if (shown) this.autoShoot.confirmNamed = true;
    return this.mappedOutcome(s, { status: 'pass' }, shown);
  }

  /**
   * A script renaming the StratagemDialog's Use button of the pending window's ctx.unit_id
   * (Card_<sid>/Buttons/Use_<sid>_<uid> -> `alias`): returns the uid, or "" when the dialog has no such button.
   */
  private windowUseRename(s: ScenarioStep): StepOutcome {
    if (!hasPendingStratagemWindow(this.state)) throw new UnsupportedScript('StratagemDialog rename: no stratagem window is open');
    const w = getPendingStratagemWindow(this.state) as Dict;
    const uid = String(((w.ctx ?? {}) as Dict).unit_id ?? '');
    const sid = String(s.sid);
    const offer = ((w.offers ?? []) as Dict[]).find((o) => validateNodeName(String(o.stratagem_id ?? '')) === sid);
    const has = offer !== undefined && ((offer.targets ?? []) as Dict[]).some((t) => String(t.unit_id ?? '') === uid);
    if (!has) return this.mappedOutcome(s, { status: 'pass' }, '');
    const card = `/root/StratagemDialog/Content/StratScroll/StratList/Card_${sid}/Buttons/`;
    this.nodeAliases.set(`${card}${String(s.alias)}`, `${card}Use_${sid}_${uid !== '' ? uid : 'none'}`);
    return this.mappedOutcome(s, { status: 'pass' }, uid);
  }

  /** A panel route: a prompt opens; a refusal / no target is Main's toast (nothing happens); a use is StratagemManager.use_stratagem. */
  private sPanelApply(route: PanelRoute, what: string): StepOutcome {
    this.sPanelPrompt = null;
    if (route.kind === 'prompt') {
      this.sPanelPrompt = route.request;
      // Main._show_revive_setup_confirm closes the S panel so the marked spots show.
      if (route.request.dialog === 'ReviveSetupDialog') this.sPanelOpen = false;
      return { status: 'pass' };
    }
    if (route.kind !== 'use') return { status: 'pass' };
    // StratagemManager.use_stratagem(player, id, target, context), called by Main directly: no phase action.
    const a = route.action;
    const sid = String(a.stratagem_id ?? '');
    // Its GameEventLog line ("Used X (N CP) on Y", StratagemManager.gd:1449) goes to the Game Log as in Godot.
    const tx = new Tx(this.state);
    const r = withGameLogSink(tx, () => useStratagem(this.ctx, this.state, tx, Number(a.player), sid, String(a.target_unit_id ?? ''), (a.context ?? {}) as Dict));
    this.logEvents(tx.events);
    if (!r.success) return { status: 'fail', error: `${what}: ${String(r.error ?? 'use_stratagem failed')}` };
    // UNLEASH THE LIONS adds one-model units: Main._recreate_unit_visuals stamps their loadouts.
    if (String((getStratagem(this.ctx, this.state, sid) as Dict).csv_id ?? '') === 'unleash-the-lions-lions-of-the-emperor') applyTokenLoadoutStamping(this.state, this.ctx.data.loadout as never);
    this.endOfFrame();
    return { status: 'pass' };
  }

  /** A Pick_ / Choice_ button of the panel's prompt: the option's next route. */
  private sPanelPick(node: string, optional: boolean): StepOutcome {
    const p = this.sPanelPrompt;
    const name = node.split('/').pop() ?? '';
    const opt = p?.options.find((o) => {
      const id = o.id.replace(/^(pick|choice):/, '');
      return name === `Pick_${validateNodeName(id)}` || name === `Choice_${validateNodeName(id)}`;
    });
    if (!p || !opt) return optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: no such pick is open` };
    const next = this.ui.stratagemPanel!.next(opt.action);
    return next === null ? { status: 'fail', error: `click_node ${node}: the pick leads nowhere` } : this.sPanelApply(next, `S panel ${name}`);
  }

  /** ReviveSetupDialog Content/ConfirmButton (uses the stratagem) / CancelButton (spends nothing). */
  private sPanelRevive(confirm: boolean, node: string, optional: boolean): StepOutcome {
    const p = this.sPanelPrompt;
    if (!p || p.dialog !== 'ReviveSetupDialog') return optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: no ReviveSetupDialog is open` };
    if (!confirm) {
      this.sPanelPrompt = null;
      return { status: 'pass' };
    }
    const next = this.ui.stratagemPanel!.next(p.options[0].action);
    return next === null ? { status: 'fail', error: `click_node ${node}: Confirm leads nowhere` } : this.sPanelApply(next, 'ReviveSetupDialog Confirm');
  }

  /**
   * (Z5) The window-mode StratagemDialog's Use buttons (StratagemDialog._create_offer_card :533-640) for the pending window of
   * a human seat (Main._on_stratagem_window_opened: Skip Overwatch ON drops FIRE OVERWATCH; nothing left = no dialog):
   * Card_<sid>/Buttons/Use_<sid>_<uid|none> (no plain use when require_variant) and Use_<sid>_<uid|none>_<variant>, with
   * their texts. null when no window dialog is up.
   */
  private windowDialogButtons(): Array<{ card: string; name: string; text: string }> | null {
    if (!hasPendingStratagemWindow(this.state) || this.ctx.seats.networked) return null;
    const w = getPendingStratagemWindow(this.state) as Dict;
    if (this.ctx.seats.isAi(Number(w.player))) return null;
    let offers = (w.offers ?? []) as Dict[];
    if (this.skipOverwatch) offers = offers.filter((o) => String(o.stratagem_id ?? '') !== 'fire_overwatch_11e');
    if (offers.length === 0) return null;
    const out: Array<{ card: string; name: string; text: string }> = [];
    // StratagemDialog.variant_display_label: a leading "+N CP:" is dropped.
    const vLabel = (l: string): string => { const o = l.replace(/^\s*\+\s*\d+\s*CP\s*:\s*/, '').trim(); return o !== '' ? o : l; };
    for (const o of offers) {
      const sid = String(o.stratagem_id ?? 'unknown');
      const safe = validateNodeName(sid);
      const card = `Card_${safe}`;
      const isKatah = String(o.kind ?? '') === 'katah';
      const isRule = !!o.rule;
      const isAbility = !!o.is_ability;
      const cp = Math.trunc(Number(o.cp_cost ?? 1));
      for (const t of (o.targets ?? []) as Dict[]) {
        const uid = String(t.unit_id ?? '');
        const uidPart = uid !== '' ? uid : 'none';
        const label = String(t.label ?? (uid !== '' ? windowUnitName(this.state, uid) : 'Use'));
        const variants = ((t.variants ?? []) as Dict[]);
        const variantOnly = !!t.require_variant && variants.length > 0;
        const hasUpgrade = !variantOnly && variants.length > 0;
        if (!variantOnly) out.push({ card, name: `Use_${safe}_${uidPart}`, text: `${uid !== '' ? `Use on ${label}` : 'Use'}${hasUpgrade ? ` (${cp} CP)` : ''}` });
        for (const v of variants) {
          const vid = String(v.id ?? '');
          if (vid === '') continue;
          const vCost = Math.trunc(Number(v.cp_cost ?? o.cp_cost ?? 1));
          const vText = vLabel(String(v.label ?? vid));
          const text = isKatah ? vText : hasUpgrade ? (uid !== '' ? `Upgrade on ${label} (${vCost} CP): ${vText}` : `Upgrade (${vCost} CP): ${vText}`) : isAbility || isRule ? vText : `${vText} (${vCost} CP)`;
          out.push({ card, name: `Use_${safe}_${uidPart}_${validateNodeName(vid)}`, text });
        }
      }
    }
    return out;
  }

  /**
   * (Z5) Reads of the open stratagem dialogs: a Use button's text (get_node(...).text[.contains(x)]), the Use button names
   * (find_children("Use_*")), and whether a secondary pick dialog (StratagemTargetDialog Pick_ / StratagemChoiceDialog
   * Choice_, window or S panel) has a row (get_node_or_null(...) == null).
   */
  private windowDialogRead(s: ScenarioStep): StepOutcome {
    const op = String(s.op);
    if (op === 'pick_exists') {
      const child = String(s.child);
      const dialog = String(s.dialog);
      const id = child.replace(/^(Pick|Choice)_/, '');
      const prefix = dialog === 'StratagemTargetDialog' ? 'Pick_' : 'Choice_';
      let exists = false;
      const ps = this.pendingSecondary;
      if (ps !== null && (String(ps.kind ?? 'unit') === 'unit') === (dialog === 'StratagemTargetDialog')) exists = ps.options.some((o) => `${prefix}${validateNodeName(o)}` === child);
      const sp = this.sPanelPrompt;
      if (!exists && sp !== null && sp.dialog === dialog) exists = sp.options.some((o) => `${prefix}${validateNodeName(o.id.replace(/^(pick|choice):/, ''))}` === child && child.startsWith(prefix) && id !== '');
      return this.mappedOutcome(s, { status: 'pass' }, s.negate ? exists : !exists);
    }
    const buttons = this.windowDialogButtons();
    if (buttons === null) throw new UnsupportedScript('StratagemDialog read with no window dialog up (a null node in Godot)');
    if (op === 'use_text') {
      const b = buttons.find((x) => x.card === String(s.card) && x.name === String(s.button));
      if (b === undefined) throw new UnsupportedScript(`StratagemDialog ${String(s.card)}/Buttons/${String(s.button)}: no such button (a null node in Godot)`);
      return this.mappedOutcome(s, { status: 'pass' }, s.contains !== undefined ? b.text.includes(String(s.contains)) : b.text);
    }
    if (op === 'use_names') {
      const names = buttons.map((b) => b.name);
      return this.mappedOutcome(s, { status: 'pass' }, names.includes(String(s.has)) && names.length === Number(s.size));
    }
    throw new Error(`windowDialogRead: ${op}`);
  }

  /**
   * (Z5) Is the unit's board token missing or hidden? Main._recreate_unit_visuals (Main.gd:11504-11545; Main redraws on every
   * state change) makes a token per alive, placed model of a unit that is not embarked and is DEPLOYED or later but not
   * IN_RESERVES; ScenarioRunner._find_unit_token finds any of them. A `main._recreate_unit_visuals()` first stamps loadouts.
   */
  private tokenHidden(s: ScenarioStep): StepOutcome {
    if (s.redraw) applyTokenLoadoutStamping(this.state, this.ctx.data.loadout as LoadoutContext | undefined);
    const u = (this.state.units ?? {})[String(s.unit_id)] as Dict | undefined;
    const status = Math.trunc(Number(u?.status ?? 0));
    const IN_RESERVES = UNIT_STATUS_NAMES.indexOf('IN_RESERVES');
    const DEPLOYED = UNIT_STATUS_NAMES.indexOf('DEPLOYED');
    const shown = u !== undefined && (u.embarked_in === null || u.embarked_in === undefined) && status >= DEPLOYED && status !== IN_RESERVES
      && ((u.models ?? []) as Dict[]).some((m) => m.position !== null && m.position !== undefined && m.alive !== false);
    return this.mappedOutcome(s, { status: 'pass' }, !shown);
  }

  /** (Z5) The last FightPhase.fight_selection_required data (FightController._on_fight_selection_required builds the panel). */
  private fightSelectionData: Dict | null = null;
  /** (Z5) The last command_reroll_opportunity data ({unit_id, player, roll_context}; the controllers' CommandRerollDialog.setup). */
  private rerollOffer: Dict | null = null;
  private noteFightSelection(events: readonly unknown[] | undefined): void {
    for (const e of (events ?? []) as Dict[]) {
      if (e?.type !== 'decision_required') continue;
      if (e.kind === 'fight_selection') this.fightSelectionData = (e.data ?? {}) as Dict;
      if (e.kind === 'command_reroll' || e.kind === 'ability_reroll') this.rerollOffer = { ...((e.data ?? {}) as Dict), __kind: e.kind, __player: e.player };
    }
  }

  /**
   * (Z5) CommandRerollDialog HeaderLabel (CommandRerollDialog.gd:78): "<FREE ABILITY> — FREE RE-ROLL" or "COMMAND RE-ROLL",
   * for the dialogs MovementController (advance) and ChargeController (charge: ability / command re-roll) show for a human
   * seat, not networked. Other phases' dialogs are not modelled.
   */
  private rerollHeaderRead(s: ScenarioStep): StepOutcome {
    const ph = Number(this.state.meta.phase);
    if (ph !== Phase.MOVEMENT && ph !== Phase.CHARGE) throw new UnsupportedScript(`CommandRerollDialog header in phase ${ph} is not modelled`);
    const o = this.rerollOffer;
    const on = (n: string): boolean => {
      try { return this.phaseProperty(n) === true; } catch (e) { if (e instanceof UnsupportedScript) return false; throw e; }
    };
    const kind = String(o?.__kind ?? '');
    // MovementController._on_command_reroll_opportunity (free_ability_name from the roll context); ChargeController's
    // _on_ability_reroll_opportunity (the ability's name, free) / _on_command_reroll_opportunity (no free name).
    const waiting = kind === 'ability_reroll' ? on('awaiting_ability_reroll') : on('_awaiting_reroll_decision') || on('awaiting_reroll_decision');
    const player = Number(o?.player ?? o?.__player ?? 0);
    if (o === null || !waiting || this.ctx.seats.isAi(player) || this.ctx.seats.networked) throw new UnsupportedScript('CommandRerollDialog not shown (a null node in Godot)');
    const rc = (o.roll_context ?? {}) as Dict;
    const free = ph === Phase.MOVEMENT ? String(rc.free_ability_name ?? '') : kind === 'ability_reroll' ? String(rc.ability_name ?? '') : '';
    const text = free !== '' ? `${free.toUpperCase()} — FREE RE-ROLL` : 'COMMAND RE-ROLL';
    const want = ((s.contains ?? []) as string[]);
    return this.mappedOutcome(s, { status: 'pass' }, want.length > 0 ? want.every((w) => text.includes(w)) : text);
  }


  /**
   * (Z5) FightSelectionPanel/UnitList/Fight_<uid> unusable (null, hidden or disabled)? The panel's rows
   * (FightController._add_selection_subphase_units :1941-2014) from the last fight_selection_required data: one button per
   * unit of fights_first_units / remaining_units / fights_last_units, disabled when it fought, is not in eligible_units, or
   * (networked) is the other seat's pick.
   */
  private fightSelectionRead(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.FIGHT) throw new UnsupportedScript('FightSelectionPanel outside the Fight phase');
    const d = this.fightSelectionData;
    if (d === null) throw new UnsupportedScript('FightSelectionPanel: no fight_selection_required seen this run');
    const uid = String(s.unit_id);
    const listed = ['fights_first_units', 'remaining_units', 'fights_last_units'].some((k) => Object.values((d[k] ?? {}) as Dict).some((l) => ((l ?? []) as unknown[]).map(String).includes(uid)));
    const fought = ((d.units_that_fought ?? []) as unknown[]).map(String).includes(uid);
    const eligible = Object.prototype.hasOwnProperty.call((d.eligible_units ?? {}) as Dict, uid);
    const enabled = listed && !fought && eligible && !this.ctx.seats.networked;
    return this.mappedOutcome(s, { status: 'pass' }, !enabled);
  }

  /**
   * (Z5) Main.unit_list's rows after refresh_unit_list() in the Movement phase (Main._refresh_unit_list_inner MOVEMENT
   * branch, Main.gd:8772-8875; the list is hidden there, the rows are still built): the REINFORCEMENTS section (round 1:
   * only the first-round ingress units: Orks Impulsive Recon, Custodes Lightning Descent, SM Corporeum Reliquary), then
   * the deployed units with attached characters, wound summary and [MOVED]. The T-104 filter is empty (no rows hidden).
   */
  private mainUnitListMovement(): string[] {
    const st = this.state as Dict;
    const units = (st.units ?? {}) as Dict;
    const active = Number(st.meta.active_player);
    const round = Math.trunc(Number(st.meta.battle_round ?? 1));
    const IN_RESERVES = UNIT_STATUS_NAMES.indexOf('IN_RESERVES');
    const DEPLOYED = UNIT_STATUS_NAMES.indexOf('DEPLOYED');
    const nameOf = (u: Dict, id: string): string => String(((u.meta ?? {}) as Dict).name ?? id);
    const rows: string[] = [];
    const reserves = Object.keys(units).filter((id) => Number((units[id] as Dict).owner) === active && Math.trunc(Number((units[id] as Dict).status)) === IN_RESERVES);
    let independent: string[] = [];
    const attachedIn: { [bg: string]: string[] } = {};
    for (const rid of reserves) {
      const ru = units[rid] as Dict;
      const at = ru.attached_to;
      if (at !== null && at !== undefined && at !== '') (attachedIn[String(at)] ??= []).push(nameOf(ru, rid));
      else independent.push(rid);
    }
    if (round < 2) {
      const o5 = orkFirstRoundIngressUnits(st, independent);
      independent = independent.filter((rid) => o5.includes(rid) || cusCanIngressFirstRound(st, (units[rid] ?? {}) as Dict) || smDetBCanIngressFirstRound(st, (units[rid] ?? {}) as Dict));
    }
    if (independent.length > 0) {
      rows.push('--- REINFORCEMENTS (Reserves) ---');
      for (const rid of independent) {
        const ru = units[rid] as Dict;
        const tag = String(ru.reserve_type ?? 'strategic_reserves') === 'deep_strike' ? '[DS]' : '[SR]';
        const suffix = attachedIn[rid] ? ` + ${attachedIn[rid].join(', ')}` : '';
        rows.push(`${tag} ${nameOf(ru, rid)}${suffix} (${((ru.models ?? []) as unknown[]).length} models) - DEPLOY`);
      }
      rows.push('--- DEPLOYED UNITS ---');
    } else if (reserves.length > 0 && round < 2) {
      rows.push(`(${reserves.length} units in reserves - arrive Turn 2+)`);
    }
    for (const [uid, u] of unitsForPlayer(this.state, active)) {
      const status = Math.trunc(Number(u.status ?? 0));
      if (status === IN_RESERVES) continue;
      if (u.attached_to !== null && u.attached_to !== undefined) continue;
      if (status < DEPLOYED) continue;
      let models = ((u.models ?? []) as unknown[]).length;
      const chars: string[] = [];
      for (const cid of (((u.attachment_data ?? {}) as Dict).attached_characters ?? []) as unknown[]) {
        const cu = (units[String(cid)] ?? {}) as Dict;
        if (Object.keys(cu).length === 0) continue;
        chars.push(nameOf(cu, String(cid)));
        models += ((cu.models ?? []) as unknown[]).length;
      }
      // Main._get_unit_wound_summary
      let max = 0, cur = 0;
      for (const m of (u.models ?? []) as Dict[]) { const mw = Number(m.max_wounds ?? m.wounds ?? 1); max += mw; cur += Number(m.wounds ?? mw); }
      const wounds = ((u.models ?? []) as unknown[]).length === 0 || cur >= max ? '' : ` [${cur}/${max}W]`;
      rows.push(`${nameOf(u, uid)}${chars.length > 0 ? ` + ${chars.join(', ')}` : ''} (${models} models)${wounds}${((u.flags ?? {}) as Dict).moved ? ' [MOVED]' : ''}`);
    }
    return rows;
  }

  /** (Z5) Main.refresh_unit_list() + unit_list item texts joined " | ", checked with contains / not contains. */
  private mainUnitListRead(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.MOVEMENT) throw new UnsupportedScript('Main.unit_list rows outside the Movement phase are not modelled');
    const joined = this.mainUnitListMovement().join(' | ');
    const ok = ((s.has ?? []) as string[]).every((w) => joined.includes(w)) && ((s.lacks ?? []) as string[]).every((w) => !joined.includes(w));
    return this.mappedOutcome(s, { status: 'pass' }, ok);
  }

  /** (Z5) The FormationsDialog SM grant pickers' selected rows (OptionButton.selected), by "<holder>_<slug>"; reset on rebuild. */
  private formationPicks = new Map<string, number>();

  /**
   * (Z5) FormationsDialog's CODEX: SPACE MARINES section (FormationsDeclarationDialog._build_sm11e_grant_section :229-262):
   * shown in the Formations phase for the declaring seat (Main._setup_formations_phase: the active player, single
   * player / hot-seat), one row per SMAbilitiesC.formation_choices holder x slug: SM11EGrantPick_<hid>_<slug> (the
   * formation_candidates; an OptionButton selects its first item when filled) and SM11EGrantApply_<hid>_<slug>.
   */
  private formationGrantRows(): Array<{ key: string; hid: string; slug: string; candidates: string[] }> | null {
    if (Number(this.state.meta.phase) !== Phase.FORMATIONS || this.ctx.seats.networked) return null;
    const player = Number(this.state.meta.active_player);
    if (this.ctx.seats.isAi(player)) return null;
    const env = { ctx: this.ctx, state: this.state as Dict };
    const rows: Array<{ key: string; hid: string; slug: string; candidates: string[] }> = [];
    const choices = smFormationChoices(env, player);
    for (const hid of Object.keys(choices)) for (const slug of (choices[hid] ?? []) as string[]) rows.push({ key: `${hid}_${slug}`, hid, slug, candidates: smFormationCandidates(env, hid, slug) });
    return rows;
  }

  private formationGrantStep(s: ScenarioStep): StepOutcome {
    const rows = this.formationGrantRows();
    if (rows === null) throw new UnsupportedScript('FormationsDialog not shown (not the Formations phase of a local human seat)');
    const op = String(s.op);
    const sel = (r: { key: string; candidates: string[] }): number => this.formationPicks.get(r.key) ?? (r.candidates.length > 0 ? 0 : -1);
    if (op === 'exists') {
      const names = new Set<string>(rows.length > 0 ? ['SM11EGrantHeader'] : []);
      for (const r of rows) for (const p of ['SM11EGrantRow_', 'SM11EGrantPick_', 'SM11EGrantApply_']) names.add(`${p}${r.key}`);
      const ok = ((s.clauses ?? []) as Array<{ name: string; present: boolean }>).every((c) => names.has(c.name) === c.present);
      return this.mappedOutcome(s, { status: 'pass' }, ok);
    }
    if (op === 'pick' || op === 'names') {
      const r = rows.find((x) => x.key === String(s.key));
      if (r === undefined) throw new UnsupportedScript(`FormationsDialog SM11EGrantPick_${String(s.key)}: no such row (a null node in Godot)`);
      if (op === 'names') {
        const ok = ((s.has ?? []) as string[]).every((u) => r.candidates.includes(u)) && ((s.lacks ?? []) as string[]).every((u) => !r.candidates.includes(u));
        return this.mappedOutcome(s, { status: 'pass' }, ok);
      }
      const at = r.candidates.lastIndexOf(String(s.unit_id));
      if (at >= 0) this.formationPicks.set(r.key, at);
      const cur = sel(r);
      if (cur < 0) throw new UnsupportedScript('OptionButton.get_item_metadata(-1) (an empty picker)');
      return this.mappedOutcome(s, { status: 'pass' }, r.candidates[cur]);
    }
    if (op === 'apply_first') {
      // ScenarioRunner._find_visible_button_by_text("Apply"): the first row's Apply (the dialog's only "Apply" buttons).
      const r = rows[0];
      if (r === undefined) throw new UnsupportedScript('click_node "Apply": no SM grant row is shown');
      const i = sel(r);
      // _on_sm11e_grant_pressed: an empty picker does nothing; else SM11E_FORMATION_GRANT, then the form rebuilds.
      if (i < 0) return { status: 'pass' };
      const player = Number(this.state.meta.active_player);
      const o = this.windowDispatch({ type: 'SM11E_FORMATION_GRANT', holder_id: r.hid, slug: r.slug, unit_id: r.candidates[i], player }, `FormationsDialog SM11EGrantApply_${r.key}`);
      this.formationPicks.clear();
      // a refused grant is a push_warning in Godot, not a failed click
      return o.status === 'fail' ? { status: 'pass' } : o;
    }
    throw new Error(`formationGrantStep: ${op}`);
  }

  /** StratagemTargetDialog Pick_<id> / StratagemChoiceDialog Choice_<id>: the Use click's secondary pick. */
  private pickWindowSecondary(node: string, optional: boolean): StepOutcome {
    // The same dialogs Main raises for an S panel Use (Main._show_stratagem_pick_dialog / _show_stratagem_choice_dialog).
    if (this.sPanelPrompt !== null && this.pendingSecondary === null) return this.sPanelPick(node, optional);
    const p = this.pendingSecondary;
    const name = node.split('/').pop() ?? '';
    const id = p?.options.find((o) => name === `Pick_${validateNodeName(o)}` || name === `Choice_${validateNodeName(o)}`);
    if (!p || id === undefined) return optional ? { status: 'pass' } : { status: 'fail', error: `click_node ${node}: no such pick is open` };
    this.pendingSecondary = null;
    return this.windowDispatch({ ...p.action, context: { ...(p.action.context as Dict), secondary_id: id } }, `secondary pick ${name}`);
  }

  /**
   * ShootingController's own dispatches (a human seat, single player), which a
   * scenario's steps never show (ScenarioRunner calls phase.execute_action; the
   * controller reacts to the phase's signals and to Main's phase change):
   * - set_phase -> _refresh_unit_list(auto_select = true) (ShootingController.gd:1177,
   *   1303-1450): on SHOOTING entry, with no active shooter, no pending stratagem
   *   window / follow-up decider and the active player not AI, SELECT_SHOOTER
   *   {payload: {auto_selected: true}} for the first unit-list row (BasePhase
   *   get_units_for_player order; attached characters fold into their bodyguard's
   *   row; the default "Show all units" OFF filter) that has not shot and has
   *   eligible targets. Routed through Main, which refreshes the list again
   *   (update_after_shooting_action): the in-flight guard skips that re-entry.
   * - weapon_order_required -> _activate_resolution_dock -> call_deferred
   *   _dock_auto_start_single_weapon (ShootingController.gd:3303, 3397-3425): with ONE
   *   weapon type, RESOLVE_WEAPON_SEQUENCE {payload: {weapon_order: assignments,
   *   fast_roll: false}}; routed through Main, whose update_after_shooting_action
   *   runs _refresh_unit_list(auto_select = true) afterwards.
   * Not emulated: Shoot All Remaining (_auto_shoot_in_progress never set by a step),
   * the controller's own active_shooter_id (read as the phase's), networked play.
   */
  private shootingControllerFrame(events: ReadonlyArray<{ type: string; phase?: number; name?: string; data?: unknown }>, depth = 0): void {
    // ShootingController._refresh_unit_list on entering the Shooting phase: its RulesEngine queries stamp the listed
    // units' loadouts (token-stamping.ts stampShootingPanel over the live engine data, which carries the stratagem
    // tables since Y4's d9d755d8c; AI4's note). A cache of the resolved loadout: the state hash, no rule reads differently.
    if (Number(this.state.meta.phase) === Phase.SHOOTING && events.some((e) => e.type === 'phase_changed' && Number(e.phase) === Phase.SHOOTING)) {
      if ((this.ctx.data as Dict | undefined)?.loadout) stampShootingPanel(this.state, this.ctx.data as never);
    }
    this.dockTrack(events);
    this.fightDockTrack(events);
    // a fast-finishing FightResolutionDock answers each later staged pause of the activation (fightDockFast)
    if (this.fightFast && depth <= 16) this.fightFastContinue(depth);
    this.soleTargetAutoAssign(events, depth);
    this.moveTrack(events);
    this.chargeTrack(events);
    if (depth > 16 || Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) return;
    const player = Number(this.state.meta.active_player);
    if (this.ctx.seats.isAi(player)) return;
    // ResolutionDockBase._on_stage_paused (ResolutionDockBase.gd:377-400): a staged hit / wound pause the
    // pause policy does not stop at (_pause_should_stop: "never" never; "decisions" only with a usable
    // Command Re-roll and a failed die) is continued (call_deferred _auto_continue_stage).
    const paused = events.find((e) => e.type === 'phase_signal' && e.name === 'shooting_stage_paused');
    if (paused !== undefined) {
      const info = (paused.data ?? {}) as Dict;
      const stage = String(info.stage ?? '');
      if ((stage === 'hits' || stage === 'wounds') && !this.pauseShouldStop(info)) {
        this.ctx.logger.info(`[scenario harness] ResolutionDock auto-continue (${this.pausePolicy}) at ${stage}`);
        this.controllerDispatch({ type: stage === 'hits' ? 'CONTINUE_TO_WOUNDS' : 'CONTINUE_TO_SAVES' }, depth, true);
      }
      return;
    }
    const order = events.find((e) => e.type === 'phase_signal' && e.name === 'weapon_order_required');
    if (order !== undefined) {
      const assignments = ((order.data ?? {}) as Dict).assignments as Dict[] ?? [];
      if (new Set(assignments.map((a) => String(a.weapon_id ?? ''))).size === 1) {
        this.ctx.logger.info('[scenario harness] ShootingController._dock_auto_start_single_weapon: RESOLVE_WEAPON_SEQUENCE (one weapon type)');
        this.controllerDispatch({ type: 'RESOLVE_WEAPON_SEQUENCE', payload: { weapon_order: structuredClone(assignments), fast_roll: false } }, depth, true);
      }
      return;
    }
    if (events.some((e) => e.type === 'phase_changed' && Number(e.phase) === Phase.SHOOTING)) this.shootingAutoSelect(depth);
  }

  /**
   * ShootingController.resolution_dock (ShootingResolutionDock.gd / ResolutionDockBase.gd), driven by the phase's
   * signals as the controller relays them (human seat, single player): weapon_order_required -> activate ("queued");
   * shooting_stage_paused that the pause policy stops at -> "staged_hits" / "staged_wounds"; saves_required ->
   * on_saves_pending ("awaiting_saves"); next_weapon_confirmation_required -> on_next_weapon ("between" /
   * "complete_ready"); shooting_resolved or leaving the phase -> deactivate ("idle").
   */
  private dock: { state: string; shooter: string; assignments: Dict[] } = { state: 'idle', shooter: '', assignments: [] };

  private dockTrack(events: ReadonlyArray<{ type: string; phase?: number; name?: string; data?: unknown }>): void {
    if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) {
      this.dock = { state: 'idle', shooter: '', assignments: [] };
      return;
    }
    const human = !this.ctx.seats.isAi(Number(this.state.meta.active_player));
    for (const e of events) {
      if (e.type !== 'phase_signal') continue;
      const d = (e.data ?? {}) as Dict;
      switch (e.name) {
        case 'weapon_order_required':
          if (human) this.dock = { state: 'queued', shooter: String(((this.state.phase_state ?? {}) as Dict).shooting?.active_shooter_id ?? ''), assignments: structuredClone((d.assignments ?? []) as Dict[]) };
          break;
        case 'shooting_stage_paused': {
          if (this.dock.state === 'idle') break;
          const stage = String(d.stage ?? '');
          if (stage !== 'hits' && stage !== 'wounds') { this.dock.state = `unmodelled:${stage}`; break; }
          if (this.pauseShouldStop(d)) this.dock.state = stage === 'hits' ? 'staged_hits' : 'staged_wounds';
          break;
        }
        case 'saves_required':
          if (this.dock.state !== 'idle') this.dock.state = 'awaiting_saves';
          break;
        case 'next_weapon_confirmation_required':
          if (human && this.dock.state !== 'idle') this.dock.state = ((d.remaining_weapons ?? []) as unknown[]).length === 0 ? 'complete_ready' : 'between';
          break;
        case 'shooting_resolved':
          this.dock = { state: 'idle', shooter: '', assignments: [] };
          break;
      }
    }
  }

  /** ResolutionDockBase._on_primary_pressed (+ ShootingResolutionDock._primary_pressed_other), routed as Main routes the dock's actions. */
  private dockPress(): void {
    const st = this.dock.state;
    if (st.startsWith('unmodelled:')) throw new UnsupportedScript(`ShootingResolutionDock in a state the harness does not model (${st})`);
    const action: Dict | null =
      st === 'staged_hits' ? { type: 'CONTINUE_TO_WOUNDS' }
      : st === 'staged_wounds' ? { type: 'CONTINUE_TO_SAVES' }
      : st === 'queued' ? { type: 'RESOLVE_WEAPON_SEQUENCE', payload: { weapon_order: structuredClone(this.dock.assignments), fast_roll: false } }
      : st === 'between' ? { type: 'CONTINUE_SEQUENCE' }
      : st === 'complete_ready' ? { type: 'COMPLETE_SHOOTING_FOR_UNIT', actor_unit_id: this.dock.shooter }
      : null; // idle / awaiting_saves: _primary_pressed_other does nothing
    if (action !== null) this.controllerDispatch(action, 0, true);
  }

  /**
   * ScenarioRunner._find_visible_button_by_text("Fast Roll ⏩" / "Fast Roll All ⏩") on the resolution dock's DockFastButton
   * (visible only in these states: _set_state_queued "Fast Roll All ⏩", ResolutionDockBase._on_stage_paused
   * "Fast Roll ⏩"), pressed: ShootingResolutionDock._on_fast_pressed -- queued: RESOLVE_WEAPON_SEQUENCE {weapon_order,
   * fast_roll: true}; staged_hits / staged_wounds: FAST_FINISH_SHOOTING. No such visible button: the step fails, as
   * Godot's click_node does. The Fight dock's Fast Roll by text is not bound here (its node path is Y6's binding).
   */
  private dockFastText(text: string): StepOutcome {
    const phase = Number(this.state.meta.phase);
    if (phase === Phase.FIGHT && text === 'Fast Roll ⏩' && (this.fightDock.state === 'staged_hits' || this.fightDock.state === 'staged_wounds')) throw new UnsupportedScript('FightResolutionDock Fast Roll by button text (the fight dock\'s fast-finish)');
    const st = phase === Phase.SHOOTING ? this.dock.state : 'idle';
    if (st.startsWith('unmodelled:')) throw new UnsupportedScript(`ShootingResolutionDock in a state the harness does not model (${st})`);
    const action: Dict | null =
      text === 'Fast Roll All ⏩' && st === 'queued' ? { type: 'RESOLVE_WEAPON_SEQUENCE', payload: { weapon_order: structuredClone(this.dock.assignments), fast_roll: true } }
      : text === 'Fast Roll ⏩' && (st === 'staged_hits' || st === 'staged_wounds') ? { type: 'FAST_FINISH_SHOOTING' }
      : null;
    if (action === null) return { status: 'fail', error: `no visible button with text "${text}" (resolution dock ${st})` };
    this.ctx.logger.info(`[scenario harness] ShootingResolutionDock "${text}" (${st}): ${String(action.type)}`);
    this.controllerDispatch(action, 0, true);
    return { status: 'pass' };
  }

  /** ScenarioRunner._find_visible_button_by_text on the dock's primary button (its label per state, as dockStep's read): pressed. */
  private dockPrimaryText(text: string): StepOutcome {
    const st = Number(this.state.meta.phase) === Phase.SHOOTING ? this.dock.state : 'idle';
    if (st.startsWith('unmodelled:')) throw new UnsupportedScript(`ShootingResolutionDock in a state the harness does not model (${st})`);
    const label: { [k: string]: string } = { queued: 'Roll to Hit ▶', staged_hits: 'Roll to Wound ▶', staged_wounds: 'Continue to Saving Throws ▶', between: 'Next Weapon ▶', complete_ready: 'Complete Shooting' };
    if (label[st] !== text) return { status: 'fail', error: `no visible button with text "${text}" (resolution dock ${st})` };
    this.dockPress();
    return { status: 'pass' };
  }

  private dockStep(s: ScenarioStep): StepOutcome {
    const st = this.dock.state;
    switch (s.op) {
      case 'press': {
        if (s.unless_dialog && (hasPendingStratagemWindow(this.state) || ((this.state.phase_state ?? {}) as Dict).shooting?.awaiting_reactive_stratagem === true)) return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
        if (s.guarded && st === 'idle') return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
        if (Number(this.state.meta.phase) !== Phase.SHOOTING) return { status: 'fail', error: 'main.get_node("ShootingController") is null outside the Shooting phase' };
        this.dockPress();
        return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
      }
      case 'click_through': {
        // ResolutionDockBase.debug_click_through(max): press while enabled, up to the terminal state.
        for (let i = 0; i < Number(s.max ?? 12) && this.dock.state !== 'idle' && this.dock.state !== 'complete_ready' && this.dock.state !== 'awaiting_saves'; i++) this.dockPress();
        return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
      }
      case 'read': {
        if (Number(this.state.meta.phase) !== Phase.SHOOTING) return { status: 'fail', error: 'main.get_node("ShootingController") is null outside the Shooting phase' };
        if (st.startsWith('unmodelled:')) throw new UnsupportedScript(`ShootingResolutionDock in a state the harness does not model (${st})`);
        if (s.read === 'active') return this.mappedOutcome(s, { status: 'pass' }, st !== 'idle');
        if (s.read === 'state') return this.mappedOutcome(s, { status: 'pass' }, st);
        if (s.read === 'staged') return this.mappedOutcome(s, { status: 'pass' }, st === 'staged_hits' || st === 'staged_wounds');
        const text: { [k: string]: string } = { queued: 'Roll to Hit ▶', staged_hits: 'Roll to Wound ▶', staged_wounds: 'Continue to Saving Throws ▶', between: 'Next Weapon ▶', complete_ready: 'Complete Shooting' };
        if (!(st in text)) throw new UnsupportedScript(`ShootingResolutionDock primary_button.text in state ${st}`);
        return this.mappedOutcome(s, { status: 'pass' }, text[st]);
      }
    }
    throw new Error(`dockStep: ${String(s.op)}`);
  }

  /**
   * FightController.fight_resolution_dock (FightResolutionDock.gd / ResolutionDockBase.gd). Godot activates it on
   * fighting_begun when FightPhase.fight_activation_will_stage, and moves it on fight_stage_paused / saves pending;
   * the engine keeps that in phase_state.fight.staged_fight_state.stage ("hits_pending" / "wounds_pending" /
   * "saves_pending"), so the dock is read from it: staged_hits / staged_wounds / awaiting_saves, "rolling" between,
   * "complete" once the activation's attacks_resolved arrive (until Done or the Consolidate step dismisses it).
   * Only the fresh-install pause policy (every_step: every pause stops) is modelled.
   */
  private fightDock: { state: string } = { state: 'idle' };

  private fightDockTrack(events: ReadonlyArray<{ type: string; phase?: number; name?: string; data?: unknown; melee?: unknown }>): void {
    if (Number(this.state.meta.phase) !== Phase.FIGHT || this.ctx.seats.networked) {
      this.fightDock = { state: 'idle' };
      return;
    }
    const L = (((this.state.phase_state ?? {}) as Dict).fight ?? {}) as Dict;
    if (Number(L.consolidation_step_11e ?? 0) === 1) {
      this.fightDock = { state: 'idle' }; // _dismiss_blocking_fight_dialogs before the Consolidate step
      return;
    }
    const sfs = (L.staged_fight_state ?? {}) as Dict;
    const staged = Object.keys(sfs).length > 0;
    if (staged) {
      const stage = String(sfs.stage ?? '');
      this.fightDock.state = stage === 'hits_pending' ? 'staged_hits' : stage === 'wounds_pending' ? 'staged_wounds' : stage === 'saves_pending' ? 'awaiting_saves' : 'rolling';
      return;
    }
    if (this.fightDock.state !== 'idle' && this.fightDock.state !== 'complete' && events.some((e) => e.type === 'attacks_resolved' && e.melee === true)) this.fightDock.state = 'complete';
  }

  private fightDockPress(): void {
    const st = this.fightDock.state;
    if (st === 'staged_hits') this.controllerDispatch({ type: 'CONTINUE_TO_WOUNDS' }, 0, false);
    else if (st === 'staged_wounds') this.controllerDispatch({ type: 'CONTINUE_TO_SAVES' }, 0, false);
    else if (st === 'complete') this.fightDock.state = 'idle'; // Done: deactivate()
    // rolling / awaiting_saves: the primary button is disabled; idle: nothing
  }

  /**
   * FightResolutionDock._on_fast_pressed (FightResolutionDock.gd:258-270): at a staged hit / wound pause, the dock answers
   * this pause and every later one of the activation at once (_fast_finishing: _pause_should_stop is false, so
   * _on_stage_paused call_deferred _auto_continue_stage), until the activation completes (_handle_complete) or the dock
   * deactivates. The engine pauses as in manual play; only the dock's answers come sooner.
   */
  private fightFast = false;

  private fightDockFast(): void {
    if (this.pausePolicy !== 'every_step') throw new UnsupportedScript(`FightResolutionDock with pause policy ${this.pausePolicy} (auto-continue not modelled)`);
    this.fightFast = true;
    this.ctx.logger.info(`[scenario harness] FightResolutionDock Fast Roll at ${this.fightDock.state}`);
    this.fightFastContinue(0);
  }

  /** The fast-finishing dock's answer to the pause it is at (none once the activation left its staged pauses). */
  private fightFastContinue(depth: number): void {
    for (let i = 0; i < 8 && this.fightFast; i++) {
      const st = this.fightDock.state;
      if (st === 'complete' || st === 'idle') {
        this.fightFast = false;
        return;
      }
      if (st !== 'staged_hits' && st !== 'staged_wounds') return; // rolling / awaiting_saves: the next pause continues it
      this.controllerDispatch({ type: st === 'staged_hits' ? 'CONTINUE_TO_WOUNDS' : 'CONTINUE_TO_SAVES' }, depth, false);
    }
  }

  private fightDockStep(s: ScenarioStep): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.FIGHT) return { status: 'fail', error: 'main.get_node("FightController") is null outside the Fight phase' };
    if (this.pausePolicy !== 'every_step') throw new UnsupportedScript(`FightResolutionDock with pause policy ${this.pausePolicy} (auto-continue not modelled)`);
    const st = this.fightDock.state;
    switch (s.op) {
      case 'read': {
        if (s.read === 'modifiers') {
          // ResolutionDockBase._populate_modifiers(stage, info) at the fight_stage_paused pause: info.modifier_ledger is the
          // staged hit / wound context's (FightPhase.gd:1815, :1879); rows "✦ <ModifierLedger.lines text>" of that kind.
          if (st !== 'staged_hits' && st !== 'staged_wounds') throw new UnsupportedScript(`FightResolutionDock modifier rows at ${st} (only the staged hit / wound pauses are modelled)`);
          const sfs = ((((this.state.phase_state ?? {}) as Dict).fight ?? {}) as Dict).staged_fight_state as Dict;
          const ctxOf = ((st === 'staged_hits' ? sfs.hit_context : sfs.wound_context) ?? {}) as Dict;
          const rows = ledgerLines(ctxOf.modifier_ledger ?? [], st === 'staged_hits' ? LEDGER_KIND_HIT : LEDGER_KIND_WOUND).map((e) => `✦ ${e.text}`);
          const txt = rows.map((r) => `${r}|`).join('');
          this.ctx.logger.info(`[scenario harness] FightResolutionDock modifiers: ${txt}`);
          return this.mappedOutcome(s, { status: 'pass' }, rows.length > 0 && txt.includes(String(s.contains)));
        }
        return this.mappedOutcome(s, { status: 'pass' }, s.read === 'active' ? st !== 'idle' : st);
      }
      case 'press':
        this.fightDockPress();
        return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
      case 'click_through': {
        // ResolutionDockBase.debug_click_through(max): press while the primary is enabled, up to "complete".
        for (let i = 0; i < Number(s.max ?? 12); i++) {
          const cur = this.fightDock.state;
          if (cur !== 'staged_hits' && cur !== 'staged_wounds') break;
          this.fightDockPress();
        }
        return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
      }
    }
    throw new Error(`fightDockStep: ${String(s.op)}`);
  }

  /**
   * ShootingController._refresh_weapon_tree's single-eligible-target auto-assign (ShootingController.gd:1714-1751,
   * _flush_pending_auto_assigns 6600-6619, _auto_assign_target 6711-6760), as the controller hears targets_available
   * (_on_targets_available -> _refresh_weapon_tree, human seat, single player): with exactly one eligible target every
   * enabled weapon row is queued (a fresh refresh replaces the queue); the queue is flushed deferred, held while a
   * stratagem window / follow-up waits (_phase_window_blocks_actions; re-flushed when it closes), each entry dropped
   * when the shooter changed, and sent as ASSIGN_TARGET {weapon_id, target_unit_id, model_ids: the bearers that can
   * reach it, auto_assigned: true} unless the phase would reject it (F4: preview/shooting.ts autoAssignSoleTarget).
   */
  private autoAssigns: Array<{ weapon: string; target: string; shooter: string }> = [];

  private soleTargetAutoAssign(events: ReadonlyArray<{ type: string; name?: string; data?: unknown }>, depth: number): void {
    if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) {
      this.autoAssigns = [];
      return;
    }
    const human = !this.ctx.seats.isAi(Number(this.state.meta.active_player));
    for (const e of events) {
      if (e.type !== 'phase_signal' || e.name !== 'targets_available' || !human) continue;
      const d = (e.data ?? {}) as Dict;
      const shooter = String(d.unit_id ?? '');
      this.autoAssigns = [];
      const sole = soleAutoAssignTarget((d.eligible_targets ?? {}) as never);
      if (sole === null || shooter === '') continue;
      for (const row of weaponRows(this.ctx, this.state, shooter)) if (!row.disabled) this.autoAssigns.push({ weapon: row.weapon_id, target: sole, shooter });
    }
    if (this.autoAssigns.length === 0 || depth > 16) return;
    if (hasPendingStratagemWindow(this.state) || new ShootingPhase(this.ctx, this.state, null).pendingStratagemWindowDecider() > 0) return; // held
    const entries = this.autoAssigns;
    this.autoAssigns = [];
    for (const a of entries) {
      const shooting = (((this.state.phase_state ?? {}) as Dict).shooting ?? {}) as Dict;
      if (String(shooting.active_shooter_id ?? '') !== a.shooter) continue; // the shooter changed since the refresh
      const payload = autoAssignSoleTarget(this.ctx, this.state, a.shooter, a.weapon, a.target, shootingAssignValidator(this.ctx, this.state));
      if (payload === null) continue;
      this.ctx.logger.info(`[scenario harness] ShootingController auto-assign (sole eligible target): ${a.weapon} -> ${a.target}`);
      this.controllerDispatch({ type: 'ASSIGN_TARGET', actor_unit_id: a.shooter, payload }, depth, false);
    }
  }

  /**
   * ScenarioRunner._find_visible_button_by_text on the ShootingPanel's Confirm Targets, whose label
   * ShootingController._update_ui_state writes: "Confirm (N weapons)" / "Confirm (N weapons, M unassigned)" with N the
   * controller's weapon_assignments (the pending assignments by weapon) and M _count_unassigned_weapons
   * (preview/shooting.ts unassignedWeapons); "Confirm Targets" (disabled) with none. Pressed: CONFIRM_TARGETS.
   */
  private confirmTargetsText(text: string): StepOutcome {
    if (Number(this.state.meta.phase) !== Phase.SHOOTING) return { status: 'fail', error: `no visible button with text "${text}"` };
    const shooter = String(((((this.state.phase_state ?? {}) as Dict).shooting ?? {}) as Dict).active_shooter_id ?? '');
    const n = Object.keys(weaponAssignmentsOf(pendingAssignmentsOf(this.state as Dict))).length;
    const u = shooter !== '' ? unassignedWeapons(this.ctx, this.state as Dict, shooter) : 0;
    const label = n === 0 ? 'Confirm Targets' : u > 0 ? `Confirm (${n} weapons, ${u} unassigned)` : `Confirm (${n} weapons)`;
    if (n === 0 || label !== text) return { status: 'fail', error: `no visible button with text "${text}" (Confirm Targets reads "${label}")` };
    this.controllerDispatch({ type: 'CONFIRM_TARGETS' }, 0, true);
    return { status: 'pass' };
  }

  /**
   * ShootingPanel ActionOnlyButton (ShootingController._update_action_only_button / _on_action_only_pressed,
   * ShootingController.gd:4834-4872): shown while a unit of the active player that has not shot and cannot be selected
   * to shoot can start an 11e action (16.01); pressed, it opens the ActionChoiceDialog with one Pick_<unit>_<action> per
   * startable action (_show_action_choice_dialog), whose press sends START_ACTION {actor_unit_id, payload: {action_id}}
   * (_dispatch_start_action), routed through Main.
   */
  private actionChoice: Array<{ node: string; unit: string; action: string }> | null = null;

  private actionOnlyButton(optional: boolean, node: string): StepOutcome {
    const missing = (): StepOutcome => (optional ? { status: 'pass' } : { status: 'fail', error: `${node} not visible` });
    if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.networked) return missing();
    const sp = new ShootingPhase(this.ctx, this.state, null);
    const shot = (sp.L.units_that_shot ?? []) as string[];
    const options: Array<{ node: string; unit: string; action: string }> = [];
    for (const [uid, unit] of sp.unitsForPlayer(sp.currentPlayer())) {
      if (shot.includes(uid) || sp.canUnitShoot(unit)) continue;
      for (const a of sp.startable11eActions(uid)) options.push({ node: `/root/ActionChoiceDialog/Content/Pick_${uid}_${String(a.id ?? '')}`, unit: uid, action: String(a.id ?? '') });
    }
    if (options.length === 0) return missing();
    if (this.actionChoice === null) this.actionChoice = options; // an open chooser is not re-opened
    return { status: 'pass' };
  }

  private actionChoicePick(node: string, optional: boolean): StepOutcome {
    const o = this.actionChoice?.find((x) => x.node === node);
    if (o === undefined) return optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${node}` };
    this.actionChoice = null;
    this.ctx.logger.info(`[scenario harness] ActionChoiceDialog: START_ACTION ${o.unit} ${o.action}`);
    this.controllerDispatch({ type: 'START_ACTION', actor_unit_id: o.unit, payload: { action_id: o.action } }, 0, true);
    return { status: 'pass' };
  }

  /** ResolutionDockBase._pause_should_stop (no fast-finish in a scenario). */
  private pauseShouldStop(info: Dict): boolean {
    if (this.pausePolicy === 'never') return false;
    if (this.pausePolicy === 'decisions') {
      if (info.reroll_available !== true) return false;
      const rolls = (info.hit_rolls ?? info.wound_rolls ?? []) as unknown[];
      return Number(info.hits ?? info.wounds ?? 0) < rolls.length;
    }
    return true;
  }

  /** ShootingController._refresh_unit_list(auto_select = true)'s auto-selection (see shootingControllerFrame). */
  private shootingAutoSelect(depth: number): void {
    const sp = new ShootingPhase(this.ctx, this.state, null);
    if (String(sp.L.active_shooter_id ?? '') !== '') return;
    if (hasPendingStratagemWindow(this.state) || sp.pendingStratagemWindowDecider() > 0) return;
    // ShootingController.gd:1410: auto-select skipped while Shoot All Remaining is running (Z5).
    if (this.autoShoot.inProgress) return;
    const shot = (sp.L.units_that_shot ?? []) as string[];
    for (const [id, unit] of sp.unitsForPlayer(sp.currentPlayer())) {
      if (sp.shootingActorFor(id) !== id) continue;
      if (!(sp.canUnitShoot(unit) || shot.includes(id))) continue;
      if (!shot.includes(id) && !sp.unitHasShootingPhaseActivity(id)) continue;
      if (shot.includes(id) || !sp.hasEligibleTargets(id)) continue;
      this.ctx.logger.info(`[scenario harness] ShootingController._refresh_unit_list: auto-select ${id}`);
      this.controllerDispatch({ type: 'SELECT_SHOOTER', actor_unit_id: id, payload: { auto_selected: true } }, depth, false);
      return;
    }
  }

  /** A controller action routed through Main (NetworkIntegration.route_action), then Main.update_after_shooting_action. */
  private controllerDispatch(action: Dict, depth: number, refreshAfter: boolean): void {
    const r = dispatch(this.ctx, this.state, action as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (!r.success) {
      this.ctx.logger.info(`[scenario harness] ShootingController ${String(action.type)} rejected: ${r.error ?? ''}`);
      return;
    }
    this.shootingControllerFrame(r.events, depth + 1);
    if (refreshAfter && Number(this.state.meta.phase) === Phase.SHOOTING) this.shootingAutoSelect(depth + 1);
    this.followContinuation(r as never, depth + 1);
  }

  /** SettingsService.shooting_pause_policy (fresh-install default "every_step"). */
  pausePolicy = 'every_step';

  /** phase.execute_action(action) -> the Godot-shaped result dict. */
  execute(action: Dict): Dict {
    const r = dispatch(this.ctx, this.state, structuredClone(action) as Action);
    this.logDispatch(r);
    this.applyKatah(r.events as Array<{ type: string; phase?: number }>);
    this.endOfFrame();
    if (r.success) this.shootingControllerFrame(r.events);
    this.followContinuation(r as never, 0);
    const out: Dict = { ...(r.result ?? {}), success: r.success, changes: r.changes };
    if (!r.success) {
      if (r.failure === 'unported_action' || r.failure === 'no_handler') throw new UnsupportedScript(`engine: ${r.error}`);
      out.error = r.error ?? '';
      if (r.errors) out.errors = r.errors;
    }
    this.lastResult = out;
    return out;
  }

  phaseProperty(name: string): unknown {
    const phase = Number(this.state.meta.phase);
    const ps = (this.state.phase_state ?? {}) as Dict;
    const section = PHASE_SECTION[phase];
    // FightPhase.sequencer_11e (a FightSequencer object in Godot): its fields read live, its queries run the TS reducer.
    if (phase === Phase.FIGHT && name === 'sequencer_11e') return this.fightSequencer();
    if (section && ps[section] && Object.prototype.hasOwnProperty.call(ps[section], name)) return ps[section][name];
    if (phase === Phase.MOVEMENT && Object.prototype.hasOwnProperty.call(movementDefaults(), name)) return (movementDefaults() as Dict)[name];
    // ScoringPhase members (Z1): phase_state.scoring over the generated ScoringLocal defaults (scoring.ts sl()).
    if (phase === Phase.SCORING && Object.prototype.hasOwnProperty.call(SCORING_DEFAULT, name)) return structuredClone((SCORING_DEFAULT as unknown as Dict)[name]);
    // FightPhase.PileInStep11e / ConsolidationStep11e (FightPhase.gd:137, :150): the same ints as phase_state.fight.
    if (phase === Phase.FIGHT && (name === 'PileInStep11e' || name === 'ConsolidationStep11e')) return { NOT_STARTED: 0, ACTIVE: 1, DONE: 2 };
    // (Z5) FightPhase.sm11e_fight_move (FightPhase.gd:59, default {}): phase_state.fight.sm11e_fight_move once a WIND-SWIFT
    // EVASION move starts (src/codex/space_marines/codex-a-movement.ts), {} before.
    if (phase === Phase.FIGHT && name === 'sm11e_fight_move') return {};
    // ShootingPhase._SAVE_LOCKED_ACTIONS (ShootingPhase.gd:523): the engine's SAVE_LOCKED_ACTIONS.
    if (phase === Phase.SHOOTING && name === '_SAVE_LOCKED_ACTIONS') return [...SAVE_LOCKED_ACTIONS];
    const b = windowBase(this.state) as Dict;
    if (Object.prototype.hasOwnProperty.call(b, name)) return b[name];
    throw new UnsupportedScript(`phase member '${name}' has no engine equivalent (phase ${phase})`);
  }

  /** FightPhase.sequencer_11e as a host object over phase_state.fight.sequencer_11e (null when unset). */
  private fightSequencer(): HostObject | null {
    const run = this;
    const L = () => ((run.state.phase_state ?? {}) as Dict).fight as Dict;
    if (L()?.sequencer_11e == null) return null;
    const seq = () => L().sequencer_11e as FightSequencerState;
    return {
      __host: 'FightSequencer',
      getMember: (n) => {
        if (!Object.prototype.hasOwnProperty.call(seq(), n)) throw new UnsupportedScript(`FightSequencer.${n}`);
        return (seq() as unknown as Dict)[n];
      },
      callMethod: (n, a) => {
        const env = fightMoveEnv(run.ctx, run.state);
        const board = (a[a.length - 1] ?? run.state) as Dict;
        switch (n) {
          case 'eligible_to_fight': return eligibleToFight(env, seq(), String(a[0]), board);
          case 'peek_selection': return { ...peekSelection(env, seq(), board) };
          // FightSequencer.next_selection(board) (FightSequencer.gd:249): advances picker / step in place (AI3).
          case 'next_selection': {
            const r = nextSelection(env, seq(), board);
            L().sequencer_11e = r.state;
            return { ...r.selection };
          }
          case 'mark_fought': L().sequencer_11e = markFought(seq(), String(a[0]), board); return null;
          // FightSequencer.selectable_units(board, player, only_fights_first) (FightSequencer.gd:185).
          case 'selectable_units': return selectableUnits(env, seq(), (a[0] ?? run.state) as Dict, Number(a[1]), !!a[2]);
        }
        throw new UnsupportedScript(`FightSequencer.${n}()`);
      },
    };
  }

  private globals(): Record<string, unknown> {
    const run = this;
    const phaseObj: HostObject = {
      __host: 'PhaseInstance',
      // game_state_snapshot: Godot's phase copy of the state, refreshed per action; the engine
      // phases read the live state, so it reads as the state and a refresh (`= create_snapshot()`)
      // is a no-op.
      getMember: (n) => (n === 'game_state_snapshot' ? run.state : run.phaseProperty(n)),
      // `"<member>" in phase` (GDScript: the phase script declares the var): the members scenarios test, by the Godot
      // class that declares them (read in 40k/phases/*.gd); any other member is unsupported, never guessed.
      hasMember: (n) => {
        const declaredIn = PHASE_MEMBER_DECLARED_IN[n];
        if (declaredIn === undefined) throw new UnsupportedScript(`'${n}' in <PhaseInstance>: which phase scripts declare it is not tabled`);
        return declaredIn.includes(Number(run.state.meta.phase));
      },
      setMember: (n) => {
        if (n === 'game_state_snapshot') return;
        throw new UnsupportedScript(`phase.${n} = ... (Godot phase member)`);
      },
      callMethod: (n, a) => {
        switch (n) {
          // (AI3) has_method(name): BasePhase's own methods the harness models (every phase has them).
          case 'has_method': {
            const m = String(a[0]);
            if (['has_pending_stratagem_window', 'get_pending_stratagem_window', 'get_pending_stratagem_window_decider', 'execute_action', 'validate_action'].includes(m)) return true;
            throw new UnsupportedScript(`phase.has_method("${m}"): which phase scripts declare it is not tabled`);
          }
          case 'has_pending_stratagem_window': return hasPendingStratagemWindow(run.state);
          case 'get_pending_stratagem_window': return hasPendingStratagemWindow(run.state) ? structuredClone(getPendingStratagemWindow(run.state)) : {};
          case 'get_pending_stratagem_window_decider': return run.phaseDecider();
          case 'execute_action': return run.execute(a[0] as Dict);
          case 'validate_action': {
            const h = run.ctx.registry.get(Number(run.state.meta.phase));
            if (!h) throw new UnsupportedScript('no engine handler for the current phase');
            return h.validate(run.ctx, run.state, a[0] as Action);
          }
          case 'get_current_player': return Number(run.state.meta.active_player);
          // Object.get(property) (Z1): the member, as `phase.<name>` reads it (a member the engine has no equivalent of stays unsupported).
          case 'get': return run.phaseProperty(String(a[0]));
          case 'get_available_actions': {
            const ph = Number(run.state.meta.phase);
            if (ph === Phase.MOVEMENT) return movementAvailableActions(run.ctx, run.state);
            if (ph === Phase.COMMAND) return commandAvailableActions(run.ctx, run.state);
            if (ph === Phase.FIGHT) return fightAvailableActionsFor(run.ctx, run.state);
            // Any other handler exposing the AI driver's duck-type (PhaseHandler.availableActions).
            const ah = run.ctx.registry.get(ph) as { availableActions?: (c: EngineContext, s: State) => unknown } | undefined;
            if (ah?.availableActions) return ah.availableActions(run.ctx, run.state);
            throw new UnsupportedScript(`get_available_actions for phase ${ph} is not ported`);
          }
          case 'get_unit': return run.state.units[String(a[0])] ?? {};
          // MovementPhase.get_active_move_data(unit_id) (MovementPhase.gd:8075): active_moves[unit_id], else {}.
          case 'get_active_move_data':
            if (Number(run.state.meta.phase) !== Phase.MOVEMENT) throw new UnsupportedScript('get_active_move_data outside the Movement phase');
            return ((((run.state.phase_state ?? {}) as Dict).movement?.active_moves ?? {}) as Dict)[String(a[0])] ?? {};
          // ShootingPhase.get_startable_11e_actions(unit_id) (ShootingPhase.gd:2718; engine actions-11e.ts startable11eActions).
          case 'get_startable_11e_actions':
            if (Number(run.state.meta.phase) !== Phase.SHOOTING) throw new UnsupportedScript('get_startable_11e_actions outside the Shooting phase');
            return new ShootingPhase(run.ctx, run.state, null).startable11eActions(String(a[0]));
          // ShootingPhase._should_complete_phase (ShootingPhase.gd:6405): every unit of the current player that can shoot
          // has shot (units_that_shot).
          case '_should_complete_phase': {
            if (Number(run.state.meta.phase) !== Phase.SHOOTING) throw new UnsupportedScript('_should_complete_phase outside the Shooting phase');
            const sp = new ShootingPhase(run.ctx, run.state, null);
            const shot = ((sp.L as Dict).units_that_shot ?? []) as string[];
            for (const [uid, u] of sp.unitsForPlayer(sp.currentPlayer())) if (sp.canUnitShoot(u) && !shot.includes(uid)) return false;
            return true;
          }
          case 'get_eligible_charge_units':
            if (Number(run.state.meta.phase) !== Phase.CHARGE) throw new UnsupportedScript('get_eligible_charge_units outside the Charge phase');
            return eligibleChargeUnits(run.ctx, run.state);
        }
        // MovementPhase._position_overlaps_other_models (Y3, src/phases/movement/geometry.ts)
        if (Number(run.state.meta.phase) === Phase.MOVEMENT && n === '_position_overlaps_other_models') {
          const p = (a[2] ?? {}) as Dict;
          return positionOverlapsOtherModels(run.ctx, run.state, String(a[0]), String(a[1]), toV(p), (a[3] ?? {}) as Dict);
        }
        // MovementPhase._validate_confirm_disembark(action) (Z5, src/phases/movement/transports.ts): {valid, errors}, a read.
        if (Number(run.state.meta.phase) === Phase.MOVEMENT && n === '_validate_confirm_disembark') {
          return structuredClone(validateConfirmDisembark(mctx(run.ctx, run.state, new Tx(run.state)), structuredClone(a[0] ?? {}) as Action));
        }
        // MovementPhase._ork11e_greedy_disembark_payload(unit_id, group, transport_id, player) (Z1, src/phases/movement/assault-disembark.ts)
        if (Number(run.state.meta.phase) === Phase.MOVEMENT && n === '_ork11e_greedy_disembark_payload') {
          return ork11eGreedyDisembarkPayload(run.ctx, run.state, String(a[0]), ((a[1] ?? []) as unknown[]).map(String), String(a[2]), Number(a[3]));
        }
        // ShootingPhase._compute_engagement_flags() (ShootingPhase.gd:470): flags.in_engagement written on the live state
        // (Y4, src/phases/shooting/index.ts computeShootingEngagementFlags; Z1's ork11e scenario cuts).
        if (Number(run.state.meta.phase) === Phase.SHOOTING && n === '_compute_engagement_flags') {
          computeShootingEngagementFlags(run.ctx, run.state);
          return null;
        }
        // CommandPhase._identify_units_needing_tests() (Z1, src/phases/command/battle-shock.ts): a setup privilege; it
        // rewrites _units_needing_test / _units_tested on the live state (as the Godot members).
        if (Number(run.state.meta.phase) === Phase.COMMAND && n === '_identify_units_needing_tests') {
          identifyUnitsNeedingTests(run.ctx, run.state, new Tx(run.state));
          return null;
        }
        // CommandPhase.get_battle_shock_queue(include_tested = false) (Z5, src/phases/command/battle-shock.ts): the roll call's rows.
        if (Number(run.state.meta.phase) === Phase.COMMAND && n === 'get_battle_shock_queue') return structuredClone(getBattleShockQueue(run.ctx, run.state, a.length > 0 ? Boolean(a[0]) : false));
        // Phase queries the engine ports (Z1): ChargePhase.has_pending_charge / get_charge_distance (ChargePhase.gd:3165, :3480),
        // ShootingPhase._can_unit_shoot / ork11e_reactive_move_info, MovementPhase.get_unit_movement / _terrain_rule_keywords /
        // _position_intersects_terrain / _cus11e_lightning_descent_reserves, FightPhase._fights_first_units_11e /
        // _remaining_units_11e (FightPhase.gd:3429, :3436) / _pile_in_eligible_units_11e.
        {
          const ph = Number(run.state.meta.phase);
          if (ph === Phase.CHARGE && (n === 'has_pending_charge' || n === 'get_charge_distance')) {
            const pc = (run.phaseProperty('pending_charges') ?? {}) as Dict;
            const has = Object.prototype.hasOwnProperty.call(pc, String(a[0]));
            if (n === 'has_pending_charge') return has;
            return has && Object.prototype.hasOwnProperty.call(pc[String(a[0])], 'distance') ? pc[String(a[0])].distance : 0;
          }
          if (ph === Phase.SHOOTING && n === '_can_unit_shoot') return new ShootingPhase(run.ctx, run.state, null).canUnitShoot(a[0] as Dict);
          // ShootingPhase._check_reactive_stratagems (ShootingPhase.gd:5053; Z1): a read of the defender's reactive offers.
          if (ph === Phase.SHOOTING && n === '_check_reactive_stratagems') return new ShootingPhase(run.ctx, run.state, null).checkReactiveStratagems();
          if (ph === Phase.SHOOTING && n === 'ork11e_reactive_move_info') return new ShootingPhase(run.ctx, run.state, null).ork11eReactiveMoveInfo((a[0] ?? null) as never);
          // ShootingPhase._cus11e_reroll_label(stage) (ShootingPhase.gd:4434; Z4): the dice panel's PRIME TARGET free re-roll header.
          if (ph === Phase.SHOOTING && n === '_cus11e_reroll_label') return cus11eRerollLabel(new ShootingPhase(run.ctx, run.state, null), String(a[0]));
          if (ph === Phase.MOVEMENT && n === 'is_ork11e_assault_disembark_pending') return isAssaultDisembarkPending(run.state, String(a[0]));
          // (Z1) ChargePhase._charge_terrain_keywords(unit_id): keywords + MOBILE under STOMPING JUGGERNAUT (src/rules/charge.ts).
          if (ph === Phase.CHARGE && n === '_charge_terrain_keywords') return [...chargeTerrainKeywords(run.state as Dict, String(a[0]))];
          // (Z1) ChargePhase.get_completed_charges() / get_failed_charge_attempts(): the phase's own arrays (ChargePhase.gd:3118-3122).
          if (ph === Phase.CHARGE && n === 'get_completed_charges') return [...((run.phaseProperty('completed_charges') ?? []) as unknown[])];
          if (ph === Phase.CHARGE && n === 'get_failed_charge_attempts') return [...((run.phaseProperty('failed_charge_attempts') ?? []) as unknown[])];
          if (ph === Phase.MOVEMENT && n === 'get_unit_movement') return unitMovement(mctx(run.ctx, run.state, new Tx(run.state)), a[0] as Dict);
          // (AI3) phase queries a scenario reads directly (the engine's own phase code): MovementPhase
          // get_units_requiring_selection(player) / _get_vertical_climb_cost(from, to, unit_id), FightPhase
          // melee_targets_for_component(component, candidates), ShootingPhase get_phase_shooting_summary() /
          // _get_secondary_action_options(unit_id), ChargePhase _validate_no_wall_overlaps(unit_id, paths),
          // DeploymentPhase _validate_infiltrators_position(pos, unit, model_index, owner, rotation).
          if (ph === Phase.MOVEMENT && n === 'get_units_requiring_selection') return unitsRequiringSelection(mctx(run.ctx, run.state, new Tx(run.state)), Number(a[0]));
          if (ph === Phase.MOVEMENT && n === '_get_vertical_climb_cost') {
            const v = (x: unknown): V => vec(Number((x as Dict).x), Number((x as Dict).y));
            return verticalClimbCost(run.state, v(a[0]), v(a[1]), String(a[2] ?? ''));
          }
          if (ph === Phase.FIGHT && n === 'melee_targets_for_component') return meleeTargetsForComponent(new FightRt(run.ctx, run.state, new Tx(run.state), FIGHT_SPEC), String(a[0]), ((a[1] ?? []) as unknown[]).map(String));
          if (ph === Phase.SHOOTING && n === 'get_phase_shooting_summary') return structuredClone(phaseShootingSummary(new ShootingPhase(run.ctx, run.state, null)));
          if (ph === Phase.SHOOTING && n === '_get_secondary_action_options') return structuredClone(secondaryActionOptions(new ShootingPhase(run.ctx, run.state, null), String(a[0])));
          if (ph === Phase.CHARGE && n === '_validate_no_wall_overlaps') return phaseNoWallOverlaps(fightMoveEnv(run.ctx, run.state), run.state as Dict, String(a[0]), (a[1] ?? {}) as Dict);
          if (ph === Phase.DEPLOYMENT && n === '_validate_infiltrators_position') {
            const errors = validateInfiltratorsPosition(run.ctx, run.state, vec(Number((a[0] as Dict).x), Number((a[0] as Dict).y)), (a[1] ?? {}) as Dict, Number(a[2]), Number(a[3]), Number(a[4] ?? 0.0));
            return errors.length > 0 ? { valid: false, errors } : { valid: true, errors: [] };
          }
          if (ph === Phase.MOVEMENT && n === '_terrain_rule_keywords') return terrainRuleKeywords(run.state, String(a[0]), (a[1] ?? {}) as Dict);
          if (ph === Phase.MOVEMENT && n === '_cus11e_lightning_descent_reserves') return lightningDescentReserves(mctx(run.ctx, run.state, new Tx(run.state)), Number(a[0]));
          // max_passable_height (the third argument) is not in the port: only its default 0.0 binds.
          if (ph === Phase.MOVEMENT && n === '_position_intersects_terrain' && Number(a[2] ?? 0) === 0) return positionIntersectsTerrain(run.state, toV((a[0] ?? {}) as Dict), (a[1] ?? {}) as Dict);
          if (ph === Phase.FIGHT && (n === '_fights_first_units_11e' || n === '_remaining_units_11e')) {
            const seq = ((run.state.phase_state ?? {}) as Dict).fight?.sequencer_11e as FightSequencerState | null | undefined;
            const d: Dict = { '1': [], '2': [] };
            if (seq == null) return d;
            const env = fightMoveEnv(run.ctx, run.state);
            for (const p of [1, 2]) {
              d[String(p)] = n === '_fights_first_units_11e' ? eligibleUnits(env, seq, run.state, p, true) : eligibleUnits(env, seq, run.state, p, false).filter((u) => !groupIsFightsFirst(env, u, run.state));
            }
            return d;
          }
          if (ph === Phase.FIGHT && n === '_pile_in_eligible_units_11e') return pileInEligibleUnits(new FightRt(run.ctx, run.state, new Tx(run.state), FIGHT_SPEC), Number(a[0]));
        }
        // DeploymentPhase.get_undeployed_unit_names (Y2, src/phases/setup/deployment.ts)
        if (n === 'get_undeployed_unit_names') return deploymentUndeployedUnitNames(run.state, a.length > 0 ? Number(a[0]) : 0);
        // FormationsPhase._get_declared_reserves_points / _count (Y2, src/phases/setup/formations.ts)
        if (Number(run.state.meta.phase) === Phase.FORMATIONS && n === '_get_declared_reserves_points') return declaredReservesPoints(run.ctx, run.state, Number(a[0]));
        if (Number(run.state.meta.phase) === Phase.FORMATIONS && n === '_get_declared_reserves_count') return declaredReservesCount(run.state, Number(a[0]));
        // ScoringPhase._get_incoherent_human_units (Y1, src/phases/scoring/scoring.ts)
        if (Number(run.state.meta.phase) === Phase.SCORING && n === '_get_incoherent_human_units') return incoherentHumanUnits(run.ctx, run.state);
        // FightPhase queries (src/phases/fight/preview.ts)
        if (Number(run.state.meta.phase) === Phase.FIGHT) {
          switch (n) {
            case 'get_end_fight_status': return fightEndStatus(run.ctx, run.state);
            case 'get_fight_step_11e': return fightStep(run.state);
            case 'get_unfought_eligible_units': return fightUnfoughtEligibleUnits(run.ctx, run.state, a.length > 0 ? Number(a[0]) : -1);
            case 'get_current_fight_state': return currentFightState(run.ctx, run.state);
            case 'get_eligible_melee_targets':
            case '_get_eligible_melee_targets': return fightEligibleMeleeTargets(run.ctx, run.state, String(a[0]));
            case 'fight_activation_will_stage': return fightActivationWillStage(run.ctx, run.state);
            // FightController's caps (FightPhase._get_consolidation_distance / _fight_effective_move_cap, src/phases/fight/preview.ts).
            case '_get_consolidation_distance': return fightConsolidationDistance(run.ctx, run.state, String(a[0]));
            case '_fight_effective_move_cap': return fightEffectiveMoveCap(run.ctx, run.state, (a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict, (a[2] ?? {}) as Dict, String(a[3] ?? ''), a.length > 4 ? Number(a[4]) : 3.0);
            // A scenario's setup privilege (FightPhase._begin_consolidation_step_11e called directly): the members it
            // sets persist and its in-place writes land, the returned result's changes are not applied (as in Godot).
            case '_begin_consolidation_step_11e': {
              const rt = new FightRt(run.ctx, run.state, new Tx(run.state), FIGHT_SPEC);
              const r = beginConsolidationStep(rt);
              rt.flush();
              return r;
            }
            case '_subphase_string_11e': {
              const seq = ((run.state.phase_state ?? {}) as Dict).fight?.sequencer_11e as Dict | null | undefined;
              return seq && String(seq.step ?? '') === 'fights_first' ? 'FIGHTS_FIRST' : 'REMAINING_COMBATS';
            }
          }
        }
        // CommandPhase.battle_shock_step_window_opened() (Z1): the Battle-shock step's window has been offered this phase.
        if (Number(run.state.meta.phase) === Phase.COMMAND && n === 'battle_shock_step_window_opened') return battleShockStepWindowOpened(run.state);
        // (AI3) BasePhase.enter_phase(snapshot) on the current phase (a scenario re-entering it after its set-up): the
        // engine's phase entry without an exit step (core startPhase -> enterPhase), its log lines and frame as a transition's.
        if (n === 'enter_phase') {
          const r = startPhase(run.ctx, run.state);
          run.logEvents(r.events ?? []);
          run.applyKatah((r.events ?? []) as Array<{ type: string; phase?: number }>);
          run.endOfFrame();
          return null;
        }
        throw new UnsupportedScript(`phase.${n}() has no engine equivalent`);
      },
    };
    const gameState: HostObject = {
      __host: 'GameState',
      getMember: (n) => {
        if (n === 'state') return run.state;
        // GameStateData.UnitStatus (GameState.UnitStatus.IN_RESERVES etc.).
        if (n === 'UnitStatus') return Object.fromEntries(UNIT_STATUS_NAMES.map((k, i) => [k, i]));
        throw new UnsupportedScript(`GameState.${n}`);
      },
      callMethod: (n, a) => {
        switch (n) {
          case 'get_unit': return run.state.units[String(a[0])] ?? {};
          case 'get_current_phase': return Number(run.state.meta.phase);
          case 'get_active_player': return Number(run.state.meta.active_player);
          case 'get_battle_round': return Number(run.state.meta.battle_round ?? 1);
          case 'get_turn_number': return Number(run.state.meta.turn_number ?? 1);
          case 'get_edition': return 11;
          case 'set_edition':
            if (Number(a[0]) !== 11) throw new UnsupportedScript('10e is out of scope (11e only)');
            return 11; // GameState.set_edition returns GameConstants.edition
          case 'set_active_player': run.state.meta.active_player = Number(a[0]); return null;
          case 'get_first_turn_player': { const f = Math.trunc(Number(run.state.meta.first_turn_player ?? 0)); return f === 1 || f === 2 ? f : 1; }
          case 'get_bonus_cp_gained_this_round': return (run.state.players as Dict)?.[String(a[0])]?.bonus_cp_gained_this_round ?? 0;
          case 'unit_is_aircraft': return ((run.state.units[String(a[0])]?.meta?.keywords ?? []) as unknown[]).some((k) => String(k).toUpperCase() === 'AIRCRAFT');
          case 'unit_has_scout': return unitHasScout(run.ctx, run.state, String(a[0]));
          case 'unit_has_deep_strike': return unitHasDeepStrike(run.ctx, run.state, String(a[0]));
          // GameState reserves / army totals (Y2, src/phases/setup/queries.ts)
          case 'get_reserves_points': return setupQueries.reservesPoints(run.ctx, run.state, Number(a[0]));
          case 'get_total_unit_count': return setupQueries.totalUnitCount(run.state, Number(a[0]));
          case 'get_reserves_unit_count': return setupQueries.reservesUnitCount(run.state, Number(a[0]));
          case 'get_total_army_points': return setupQueries.totalArmyPoints(run.state, Number(a[0]));
          case 'unit_has_infiltrators': return unitHasInfiltrators(run.ctx, run.state, String(a[0]));
          case 'is_at_half_strength_combined': return isAtHalfStrengthCombined(run.state, String(a[0]));
          case 'create_snapshot': return structuredClone(run.state);
          case 'is_last_turn_of_round': return isLastTurnOfRound(run.state, Number(a[0]));
          case 'get_reserves_for_player': return reservesForPlayer(run.state, Number(a[0]));
          case 'is_below_half_strength_combined': return isBelowHalfStrengthCombined(run.state, String(a[0]));
          case 'unit_must_start_in_reserves': return unitMustStartInReserves(run.state, String(a[0]));
          case 'get_scout_reserve_units_for_player': return scoutReserveUnitsForPlayer(run.ctx, run.state, Number(a[0]));
          case 'get_scout_units_for_player': return scoutUnitsForPlayer(run.ctx, run.state, Number(a[0]));
          case 'is_unit_destroyed': return ((run.state.units[String(a[0])]?.models ?? []) as Dict[]).every((m) => m.alive === false);
          // GameState.get_units_for_player(player, include_destroyed = false): the player's units by id (a destroyed unit,
          // every model dead or no model, is left out unless include_destroyed), as Godot (R1, the MainMenu-start scenarios).
          case 'get_units_for_player': {
            const out: Dict = {};
            for (const [id, u] of Object.entries(run.state.units as Dict)) {
              if (Number((u as Dict).owner) !== Number(a[0])) continue;
              const ms = ((u as Dict).models ?? []) as Dict[];
              if (!a[1] && (ms.length === 0 || ms.every((m) => m.alive === false))) continue;
              out[id] = u;
            }
            return out;
          }
          // GameState.get_eligible_bodyguards_for_character (src/phases/setup/queries.ts eligibleBodyguardsForCharacter).
          case 'get_eligible_bodyguards_for_character': return setupQueries.eligibleBodyguardsForCharacter(run.ctx, run.state, String(a[0]));
          // (AI3) GameState.get_deployment_zone_poly_px(player) (:365): the zone's inch points x 40.
          // (AI3) GameState.ingress_opponent_dz_ban_applies(round, is_deep_strike) (:385).
          case 'ingress_opponent_dz_ban_applies': return Number(a[0]) < 3 && !a[1];
          case 'get_deployment_zone_poly_px': return zonePolyPx(deploymentZoneForPlayer(run.state, Number(a[0]))).map((v) => ({ x: v.x, y: v.y }));
        }
        throw new UnsupportedScript(`GameState.${n}() has no engine equivalent here`);
      },
    };
    const phaseManager: HostObject = {
      __host: 'PhaseManager',
      getMember: (n) => {
        if (n === 'current_phase_instance') return phaseObj;
        throw new UnsupportedScript(`PhaseManager.${n}`);
      },
      callMethod: (n, a) => {
        switch (n) {
          case 'get_current_phase_instance': return phaseObj;
          case 'get_current_phase': return Number(run.state.meta.phase);
          case 'transition_to_phase': run.transition(Number(a[0])); return null;
          case 'apply_state_changes': applyStateChanges(run.state, structuredClone(a[0]) as never); return null;
          // PhaseManager.get_available_actions: the current phase instance's.
          case 'get_available_actions': return phaseObj.callMethod!('get_available_actions', []);
        }
        throw new UnsupportedScript(`PhaseManager.${n}()`);
      },
    };
    const constants: HostObject = {
      __host: 'GameConstants',
      getMember: (n) => {
        if (n === 'edition') return 11;
        throw new UnsupportedScript(`GameConstants.${n}`);
      },
      // (AI3) the 11e distances (GameConstants.gd:32, :49, :60).
      callMethod: (n) => {
        if (n === 'engagement_range_inches') return engagementRangeInches();
        if (n === 'reinforcement_min_enemy_distance_inches') return 8.0;
        if (n === 'infiltrators_min_enemy_distance_inches') return 8.0;
        throw new UnsupportedScript(`GameConstants.${n}() is not supported`);
      },
      setMember: (n, v) => {
        if (n === 'edition' && Number(v) === 11) return;
        throw new UnsupportedScript(`GameConstants.${n} = ${gdStr(v)} (11e only)`);
      },
    };
    /** The engine's TargetingDeps (the attack env's, as ShootingPhase uses) over `board`. */
    const targetingDeps = (board: Dict): TargetingDeps => createAttackEnv(run.ctx, board, loadoutOf(run.ctx)).targeting;
    // RulesEngine.RNGService (RulesEngine.gd:550-592; Z1): RNGService.new(seed) is new GodotRng(seed) for a seed >= 0,
    // else the test-mode / fresh factory (ctx.seeds.make(): hash([test_mode_seed, ++counter]) as Godot's _init).
    const rngOf = new WeakMap<object, GodotRng>();
    const rngHost = (g: GodotRng): HostObject => {
      const inner: HostObject = {
        __host: 'RandomNumberGenerator',
        getMember: (n) => {
          if (n === 'seed') return Number(g.seed);
          throw new UnsupportedScript(`RandomNumberGenerator.${n}`);
        },
        callMethod: (n, a) => {
          if (n === 'randi_range') return g.randiRange(Number(a[0]), Number(a[1]));
          throw new UnsupportedScript(`RandomNumberGenerator.${n}()`);
        },
      };
      const h: HostObject = {
        __host: 'RNGService',
        getMember: (n) => {
          if (n === 'rng') return inner;
          throw new UnsupportedScript(`RNGService.${n}`);
        },
        callMethod: (n, a) => {
          if (n === 'roll_d6') return g.rollD6(Number(a[0]));
          throw new UnsupportedScript(`RNGService.${n}()`);
        },
      };
      rngOf.set(h, g);
      return h;
    };
    const rngClass: HostObject = {
      __host: 'RNGService(class)',
      getMember: (n) => {
        if (n === 'test_mode_seed') return run.ctx.seeds.testModeSeed === null ? -1 : Number(run.ctx.seeds.testModeSeed);
        throw new UnsupportedScript(`RNGService.${n}`);
      },
      callMethod: (n, a) => {
        if (n !== 'new') throw new UnsupportedScript(`RNGService.${n}()`);
        const seed = a.length > 0 ? Number(a[0]) : -1;
        return rngHost(seed >= 0 ? new GodotRng(seed) : (run.ctx.seeds.make() as GodotRng));
      },
    };
    const diceOf = (v: unknown): GodotRng => {
      const g = v !== null && typeof v === 'object' ? rngOf.get(v) : undefined;
      if (g === undefined) throw new UnsupportedScript('RulesEngine: the rng argument is not an RNGService');
      return g;
    };
    const rules: HostObject = {
      __host: 'RulesEngine',
      getMember: (n) => {
        if (n === 'RNGService') return rngClass;
        // RulesEngine.HitModifier / WoundModifier (RulesEngine.gd enums, src/rules/modifiers.ts): the dice-log modifier bits.
        if (n === 'HitModifier') return { ...HitModifier };
        if (n === 'WoundModifier') return { ...WoundModifier };
        throw new UnsupportedScript(`RulesEngine.${n}`);
      },
      callMethod: (n, a) => {
        if (n === 'is_unit_engaged') return isUnitEngaged(String(a[0]), (a[1] ?? run.state) as Dict);
        // RulesEngine.is_attached_character (:4285) / is_attached_unit_engaged (:18504)
        if (n === 'is_attached_character') return isAttachedCharacter(String(a[0]), (a[1] ?? run.state) as Dict);
        if (n === 'is_attached_unit_engaged') {
          const board = (a[1] ?? run.state) as Dict;
          return attachedUnitComponentIds(attachedUnitTargetId(String(a[0]), board), board).some((id) => isUnitEngaged(String(id), board));
        }
        if (n === 'check_units_in_engagement_range') return checkUnitsInEngagementRange(a[0] as Dict, a[1] as Dict, (a[2] ?? run.state) as Dict);
        if (n === 'count_alive_models') return countAliveModels(a[0] as Dict);
        // RulesEngine targeting / loadout queries (src/rules/targeting.ts, src/data/loadout/stamping.ts), over the
        // board the snippet passes (GameState.state, a snapshot, or the phase's game_state_snapshot).
        if (n === 'get_eligible_targets') {
          const board = (a[1] ?? run.state) as Dict;
          const only = a[3] && typeof a[3] === 'object' ? Object.keys(a[3] as Dict) : null;
          return getEligibleTargets(String(a[0]), board, targetingDeps(board), a[2] === true, only);
        }
        // RulesEngine.prepare_save_resolution(wounds, target, shooter, profile, board, dev, melta, precision) and
        // precision_eligible_groups_11e(save_data, board) (24.28 visibility: the default LoS check).
        if (n === 'prepare_save_resolution') {
          const board = (a[4] ?? run.state) as Dict;
          return prepareSaveResolution(createAttackEnv(run.ctx, board, loadoutOf(run.ctx)), Number(a[0]), String(a[1]), String(a[2]), a[3] as Dict, board, (a[5] ?? {}) as Dict, (a[6] ?? {}) as Dict, (a[7] ?? {}) as Dict);
        }
        if (n === 'precision_eligible_groups_11e') return precisionEligibleGroups11e({ ctx: run.ctx, state: run.state }, a[0] as never, (a[1] ?? run.state) as Dict, null);
        if (n === 'get_target_ineligibility_reason') return explainTargetIneligibility(String(a[0]), String(a[1]), a[2] as Dict, targetingDeps(a[2] as Dict)).reason;
        if (n === 'explain_target_ineligibility') return explainTargetIneligibility(String(a[0]), String(a[1]), a[2] as Dict, targetingDeps(a[2] as Dict));
        if (n === '_check_target_visibility') return checkTargetVisibility(String(a[0]), String(a[1]), String(a[2]), a[3] as Dict, targetingDeps(a[3] as Dict));
        if (n === 'get_eligible_shooter_models') return getEligibleShooterModels(String(a[0]), String(a[1]), String(a[2]), a[3] as Dict, targetingDeps(a[3] as Dict));
        if (n === 'get_unit_weapons') return getUnitWeapons(String(a[0]), (a[1] && Object.keys(a[1] as Dict).length > 0 ? a[1] : run.state) as Dict, loadoutOf(run.ctx));
        if (n === 'get_surge_move_inches') return surgeMoveInches(a[0] as Dict);
        // RulesEngine.get_weapon_profile(weapon_id, board) (src/weapons/catalog.ts via the attack env's tables).
        // RulesEngine.get_cleave_value(weapon_id, board) (11e 24.06; Z1, src/rules/attack-keywords.ts).
        if (n === 'get_cleave_value') {
          const board = (a[1] && typeof a[1] === 'object' && Object.keys(a[1] as Dict).length > 0 ? a[1] : run.state) as Dict;
          return getCleaveValue(String(a[0]), board, { getWeaponProfile: (id: string, b: Dict) => profileOf(createAttackEnv(run.ctx, b, loadoutOf(run.ctx)), id, b) });
        }
        if (n === 'get_weapon_profile') {
          const board = (a[1] && typeof a[1] === 'object' && Object.keys(a[1] as Dict).length > 0 ? a[1] : run.state) as Dict;
          return structuredClone(profileOf(createAttackEnv(run.ctx, board, loadoutOf(run.ctx)), String(a[0]), board));
        }
        // RulesEngine.get_test_seed (:646): RNGService.test_mode_seed (-1 when unset).
        if (n === 'get_test_seed') return run.ctx.seeds.testModeSeed === null ? -1 : Number(run.ctx.seeds.testModeSeed);
        // RulesEngine._resolve_melee_assignment_hits(assignment, actor_unit_id, board, rng) / resolve_shoot(action, board, rng)
        // (src/attack/melee.ts, src/attack/ranged.ts), over the board the snippet passes and its RNGService (Z1).
        if (n === '_resolve_melee_assignment_hits') {
          const board = a[2] as Dict;
          return resolveMeleeAssignmentHits(createAttackEnv(run.ctx, board, loadoutOf(run.ctx)), a[0] as Dict, String(a[1]), board, diceOf(a[3]));
        }
        // RulesEngine.resolve_melee_attacks(action, board, rng) (the auto path; Z1, src/attack/melee.ts resolveMeleeAttacks).
        if (n === 'resolve_melee_attacks') {
          const board = a[1] as Dict;
          return resolveMeleeAttacks(createAttackEnv(run.ctx, board, loadoutOf(run.ctx)), a[0] as Dict, board, diceOf(a[2]));
        }
        if (n === 'resolve_shoot') {
          const board = a[1] as Dict;
          return resolveShoot(createAttackEnv(run.ctx, board, loadoutOf(run.ctx)), a[0] as Dict, board, diceOf(a[2]));
        }
        if (n === 'set_test_seed') {
          const s = Number(a[0]);
          run.ctx.seeds.testModeSeed = s >= 0 ? BigInt(s) : null;
          run.ctx.seeds.counter = 0;
          return null;
        }
        // RulesEngine.ork11e_ab_mods(actor, target, weapon, is_melee, board, bearer_ids) (:10501; Z1, src/attack/faction.ts)
        // RulesEngine.ork11e_glowin_dakka_ap_bonus(actor, target, board) (:10648; Z1, src/attack/faction.ts)
        if (n === 'ork11e_glowin_dakka_ap_bonus') return ork11eGlowinDakkaApBonus(a[0] as Dict, a[1] as Dict, (a[2] ?? {}) as Dict);
        if (n === 'ork11e_ab_mods') return ork11eAbMods({ ctx: run.ctx, state: run.state }, a[0] as Dict, a[1] as Dict, a[2] as Dict, a[3] === true, (a[4] ?? run.state) as Dict, (a[5] ?? []) as unknown[]);
        // (Z5) RulesEngine.get_unit_fnp(unit) (:16699, src/damage/fnp.ts), _get_model_effective_invuln(model, unit, default)
        // (:7659, src/rules/model-stats.ts), has_effect_precision_melee(unit) (:9628 -> EffectPrimitivesData, src/effects/query.ts).
        if (n === 'get_unit_fnp') return getUnitFnp((a[0] ?? {}) as Dict, { ctx: run.ctx, state: run.state as Dict });
        // (Z5) RulesEngine.make_rng() (a fresh RNG; the engine's convention is ctx.seeds.make(), src/codex/space_wolves/
        // abilities-cards.ts) and apply_mortal_wounds(target_id, n, board, rng) on that board (src/damage/mortal-wounds.ts).
        if (n === 'make_rng') {
          const rng = run.ctx.seeds.make();
          return { __host: 'RandomNumberGenerator', __rng: rng, getMember: (m: string) => { throw new UnsupportedScript(`RandomNumberGenerator.${m}`); }, callMethod: (m: string) => { throw new UnsupportedScript(`RandomNumberGenerator.${m}()`); } } as HostObject;
        }
        if (n === 'apply_mortal_wounds') {
          const board = (a[2] ?? run.state) as Dict;
          const rng = a[3] === null || a[3] === undefined ? null : ((a[3] as Dict).__rng as DiceRng | undefined) ?? null;
          if (a[3] !== null && a[3] !== undefined && rng === null) throw new UnsupportedScript('RulesEngine.apply_mortal_wounds with a non-make_rng RNG');
          return applyMortalWounds({ ctx: run.ctx, state: board }, String(a[0]), Math.trunc(Number(a[1])), board, rng) as unknown as Dict;
        }
        // (Z5) RulesEngine.get_unit_fnp_vs(unit, is_psychic, is_mortal) (src/damage/fnp.ts getUnitFnpVs).
        if (n === 'get_unit_fnp_vs') return getUnitFnpVs((a[0] ?? {}) as Dict, a[1] === true, a[2] === true, { ctx: run.ctx, state: run.state as Dict });
        // (Z5) RulesEngine.eligible_to_charge(unit_id, board) (:12057, src/rules/charge.ts) over the phases' move environment.
        if (n === 'eligible_to_charge') return eligibleToCharge(fightMoveEnv(run.ctx, run.state), String(a[0]), (a[1] ?? run.state) as Dict);
        if (n === '_get_model_effective_invuln') return getModelEffectiveInvuln((a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict, Math.trunc(Number(a[2] ?? 0)));
        if (n === 'has_effect_precision_melee') return hasEffectPrecisionMelee((a[0] ?? {}) as Dict);
        // (AI3) RulesEngine._has_los_to_target_unit(actor, target, board) (src/rules/visibility.ts, the codex hooks over the
        // live state) and get_lone_operative_range(unit) (src/rules/targeting.ts).
        if (n === '_has_los_to_target_unit') {
          const board = (a[2] ?? run.state) as Dict;
          return hasLosToTargetUnit(String(a[0]), String(a[1]), board, { memo: createTargetingMemo(), env: { ctx: run.ctx, state: run.state } });
        }
        if (n === 'get_lone_operative_range') return getLoneOperativeRange((a[0] ?? {}) as Dict);
        if (n === '_get_min_distance_to_target_rules') return minDistanceToTargetRules(String(a[0]), String(a[1]), (a[2] ?? run.state) as Dict);
        // (AI3) has_lone_operative(unit), _indirect_hit_fail_band_11e(actor, target, board) (src/rules/targeting.ts,
        // thresholds.ts) and get_eligible_melee_model_indices(unit, board) (src/rules/fight.ts), over the targeting deps.
        if (n === 'has_lone_operative') return hasLoneOperative((a[0] ?? {}) as Dict, targetingDeps(run.state));
        if (n === '_indirect_hit_fail_band_11e') {
          const board = (a[2] ?? run.state) as Dict;
          return indirectHitFailBand11e(String(a[0]), String(a[1]), board, targetingDeps(board));
        }
        if (n === 'get_eligible_melee_model_indices') return eligibleMeleeModelIndices((a[0] ?? {}) as Dict, (a[1] ?? run.state) as Dict);
        throw new UnsupportedScript(`RulesEngine.${n}() (rules queries are checked by the engine's own tests)`);
      },
    };
    /**
     * SettingsService.shooting_pause_policy (ResolutionDockBase._pause_policy): the staged resolution
     * docks' auto-continue (emulated for the shooting dock in shootingControllerFrame).
     */
    const pausePolicy = (v: unknown): void => {
      if (!['every_step', 'decisions', 'never'].includes(String(v))) throw new UnsupportedScript(`SettingsService.shooting_pause_policy = ${String(v)}`);
      run.pausePolicy = String(v);
    };
    const settings: HostObject = {
      __host: 'SettingsService',
      getMember: (n) => {
        if (n === 'disable_vehicle_collision') return run.ctx.settings.disableVehicleCollision;
        if (n === 'auto_allocate_wounds') return run.ctx.settings.autoAllocateWounds;
        if (n === 'shooting_pause_policy') return run.pausePolicy;
        throw new UnsupportedScript(`SettingsService.${n}`);
      },
      // The rules-relevant settings the engine has (ctx.settings); the rest are presentation.
      setMember: (n, v) => {
        if (n === 'disable_vehicle_collision') { (run.ctx.settings as Dict).disableVehicleCollision = !!v; return; }
        if (n === 'auto_allocate_wounds') { (run.ctx.settings as Dict).autoAllocateWounds = !!v; return; }
        if (n === 'shooting_pause_policy') { pausePolicy(v); return; }
        throw new UnsupportedScript(`SettingsService.${n} = ...`);
      },
      callMethod: (n, a) => {
        if (n === 'set_disable_vehicle_collision') { (run.ctx.settings as Dict).disableVehicleCollision = !!a[0]; return null; }
        if (n === 'get_disable_vehicle_collision') return run.ctx.settings.disableVehicleCollision;
        // ShootingController's "show all units" list filter (ShootingController.gd:791): UI only.
        if (n === 'set_shooting_show_all_units') return null;
        // Presentation-only preferences (menus, pad, terrain decoration): no engine effect.
        if (['set_menu_scroll_speed', 'set_pad_swap_sticks', 'set_show_terrain_scatter'].includes(n)) return null;
        if (n === 'set' && String(a[0]) === 'auto_allocate_wounds') { (run.ctx.settings as Dict).autoAllocateWounds = !!a[1]; return null; }
        if (n === 'set_auto_allocate_wounds') { (run.ctx.settings as Dict).autoAllocateWounds = !!a[0]; return null; }
        if (n === 'get_auto_allocate_wounds') return run.ctx.settings.autoAllocateWounds;
        if (n === 'set_shooting_pause_policy') { pausePolicy(a[0]); return null; }
        if (n === 'get_shooting_pause_policy') return run.pausePolicy;
        throw new UnsupportedScript(`SettingsService.${n}()`);
      },
    };
    const strat: HostObject = {
      __host: 'StratagemManager',
      getMember: (n) => {
        // StratagemManager.stratagems: every registered definition (core + both armies' faction rows; Z1).
        if (n === 'stratagems') return structuredClone(stratagemRegistry(run.ctx, run.state).stratagems);
        // StratagemManager.active_effects (Y5): state.stratagem_manager.active_effects (registry.ts activeEffects).
        if (n === 'active_effects') return structuredClone(activeEffects(run.state));
        // (Z5) StratagemManager._usage_history ({"1": [], "2": []}, StratagemManager.gd:190): state.stratagem_manager.usage_history.
        if (n === '_usage_history') return structuredClone({ 1: [], 2: [], ...((((run.state as Dict).stratagem_manager ?? {}) as Dict).usage_history ?? {}) as Dict });
        throw new UnsupportedScript(`StratagemManager.${n}`);
      },
      callMethod: (n, a) => {
        if (n === 'load_faction_stratagems_for_player') {
          const p = String(a[0]);
          applyStateChanges(run.state, loadAllFactionStratagemsDiffs(run.ctx, run.state).filter((c) => !c.path.startsWith('stratagem_manager.player_faction_stratagems.') || c.path.endsWith(`.${p}`)) as never);
          return null;
        }
        if (n === 'get_stratagem') return structuredClone(getStratagem(run.ctx, run.state, String(a[0])));
        // (AI3) StratagemManager.get_fire_overwatch_offer_targets_11e(player) (src/stratagems/core/overwatch.ts).
        if (n === 'get_fire_overwatch_offer_targets_11e') return structuredClone(fireOverwatchOfferTargets11e(run.ctx, run.state, Number(a[0])));
        // StratagemManager.use_stratagem(player, id, target = "", context = {}) (Z5, src/stratagems/use.ts useStratagem): the
        // manager's own use, called directly (no phase action); its writes land on the state as Godot's do.
        if (n === 'use_stratagem') {
          // StratagemManager.use_stratagem's own GameEventLog line reaches the Game Log (core/game-log.ts sink).
          const tx = new Tx(run.state);
          const r = withGameLogSink(tx, () => useStratagem(run.ctx, run.state, tx, Number(a[0]), String(a[1]), a.length > 2 ? String(a[2]) : '', (a[3] ?? {}) as Dict));
          run.logEvents(tx.events);
          return structuredClone(r);
        }
        if (n === 'can_use_stratagem') return canUseStratagem(run.ctx, run.state, Number(a[0]), String(a[1]), a.length > 2 ? String(a[2]) : '', (a[3] ?? {}) as Dict);
        // StratagemManager.is_command_reroll_available(player, unit_id = "") (StratagemManager.gd:3653): can_use_stratagem
        // for command_re_roll on that unit -> {available, reason}.
        if (n === 'is_command_reroll_available') {
          const v = canUseStratagem(run.ctx, run.state, Number(a[0]), 'command_re_roll', a.length > 1 ? String(a[1]) : '');
          return v.can_use ? { available: true, reason: '' } : { available: false, reason: v.reason };
        }
        // StratagemManager queries ported in src/stratagems (StratagemManager.gd:857, 1603, 1616, 1646, 1734, 3276).
        if (n === 'find_faction_stratagem_by_name') return findFactionStratagemByName(run.ctx, run.state, Number(a[0]), String(a[1]));
        if (n === 'get_player_cp') return Number((run.state.players as Dict)?.[String(a[0])]?.cp ?? 0);
        if (n === 'get_implemented_faction_stratagems_for_player') return structuredClone(getImplementedFactionStratagemsForPlayer(run.ctx, run.state, Number(a[0])));
        if (n === 'get_window_offers') return structuredClone(getWindowOffers(run.ctx, run.state, Number(a[0]), String(a[1]), (a[2] ?? {}) as Dict));
        if (n === 'get_all_window_offers') return structuredClone(getAllWindowOffers(run.ctx, run.state, Number(a[0]), String(a[1]), (a[2] ?? {}) as Dict));
        if (n === 'get_grenade_eligible_units') return structuredClone(grenadeEligibleUnits(run.ctx, run.state, Number(a[0])));
        // Z1: preview_cp_cost(player, id, target="") (:108), get_stratagem_enemy_targets(id, friendly) (:3200),
        // get_fire_overwatch_eligible_units(player, enemy, snapshot) (:4068), fire_overwatch_shooter_reason_11e(player,
        // unit, board={}, cheap_only=false) (:4205), get_heroic_intervention_eligible_units_11e(player) (:4339),
        // is_faction_stratagem / get_stratagem_owner (:829, :833).
        if (n === 'preview_cp_cost') return previewCpCost(run.ctx, run.state, Number(a[0]), String(a[1]), a.length > 2 ? String(a[2]) : '');
        if (n === 'get_stratagem_enemy_targets') return structuredClone(stratagemEnemyTargets(run.ctx, run.state, String(a[0]), String(a[1])));
        if (n === 'get_fire_overwatch_eligible_units') return structuredClone(getFireOverwatchEligibleUnits(run.ctx, (a[2] ?? run.state) as State, Number(a[0]), String(a[1])));
        if (n === 'fire_overwatch_shooter_reason_11e') {
          const board = (a[2] && typeof a[2] === 'object' && Object.keys(a[2] as Dict).length > 0 ? a[2] : run.state) as State;
          return fireOverwatchShooterReason11e(run.ctx, board, run.ctx.stratagemRules as never, Number(a[0]), String(a[1]), a[3] === true);
        }
        if (n === 'get_heroic_intervention_eligible_units_11e') return structuredClone(heroicInterventionEligibleUnits11e(run.ctx, run.state, Number(a[0])));
        if (n === 'is_faction_stratagem') return isFactionStratagem(String(a[0]));
        if (n === 'get_stratagem_owner') return getStratagemOwner(run.state, String(a[0]));
        throw new UnsupportedScript(`StratagemManager.${n}()`);
      },
    };
    // NetworkIntegration.route_action, single-player path: fill `player` (active player, or the
    // pending window's decider) and `timestamp`, then the phase's execute_action.
    const network: HostObject = {
      __host: 'NetworkIntegration',
      getMember: (n) => { throw new UnsupportedScript(`NetworkIntegration.${n}`); },
      callMethod: (n, a) => {
        if (n !== 'route_action') throw new UnsupportedScript(`NetworkIntegration.${n}()`);
        const action = { ...(a[0] as Dict) };
        if (!Object.prototype.hasOwnProperty.call(action, 'type')) return { success: false, error: "Action missing 'type' field" };
        if (!Object.prototype.hasOwnProperty.call(action, 'player')) {
          const decider = getPendingStratagemWindowDecider(run.state);
          action.player = decider > 0 ? decider : Number(run.state.meta.active_player);
        }
        if (!Object.prototype.hasOwnProperty.call(action, 'timestamp')) action.timestamp = 0;
        return run.execute(action);
      },
    };
    // FactionAbilityManager (src/abilities/faction.ts) and CharacterAttachmentManager (src/rules/attachments.ts): the
    // calls the windowed scenarios' setup scripts make (Y2 batch 3); anything else stays unsupported.
    const fam: HostObject = {
      __host: 'FactionAbilityManager',
      getMember: (n) => { throw new UnsupportedScript(`FactionAbilityManager.${n}`); },
      callMethod: (n, a) => {
        switch (n) {
          case 'detect_player_detachment': return detectPlayerDetachment(run.state, new Tx(run.state), Number(a[0]));
          case 'get_player_detachment': return getPlayerDetachment(run.state, Number(a[0]));
          case 'get_player_detachments': return getPlayerDetachments(run.state, Number(a[0]));
          // The Waaagh! queries (src/codex/orks/army-rules.ts).
          case 'is_waaagh_available': return isWaaaghAvailable(run.state, Number(a[0]));
          case 'is_waaagh_active': return isWaaaghActive(run.state, Number(a[0]));
          case 'is_boss_watchin_waaagh_available': return isBossWatchinWaaaghAvailable(run.state, Number(a[0]));
          case 'waaagh_melee_bonus_applies': return waaaghMeleeBonusApplies(a[0] as Dict);
        }
        throw new UnsupportedScript(`FactionAbilityManager.${n}()`);
      },
    };
    const cam: HostObject = {
      __host: 'CharacterAttachmentManager',
      getMember: (n) => { throw new UnsupportedScript(`CharacterAttachmentManager.${n}`); },
      callMethod: (n, a) => {
        const env = { ctx: run.ctx, state: run.state };
        if (n === 'attach_character') { applyStateChanges(run.state, attachCharacter(env, String(a[0]), String(a[1])).diffs as never); return null; }
        if (n === 'detach_character') { applyStateChanges(run.state, detachCharacter(env, String(a[0])).diffs as never); return null; }
        if (n === 'can_attach') { const v = canAttach(env, String(a[0]), String(a[1])) as Dict; return { valid: !!v.valid, reason: String(v.reason ?? '') }; }
        if (n === 'attachment_role') return attachmentRole(env, a[0] as Dict);
        throw new UnsupportedScript(`CharacterAttachmentManager.${n}()`);
      },
    };
    // Measurement (src/geometry, state px models as geometry inches models): the pure model / unit conversions scenarios position models with (classify.ts PARTLY_BOUND).
    const measurement: HostObject = {
      __host: 'Measurement',
      getMember: (n) => { throw new UnsupportedScript(`Measurement.${n}`); },
      callMethod: (n, a) => {
        switch (n) {
          case 'inches_to_px': return inchesToPx(Number(a[0]));
          case 'px_to_inches': return pxToInches(Number(a[0]));
          case 'base_radius_px': return baseRadiusPx(Number(a[0]));
          case 'base_extent_px': return baseExtentPx(baseShape(geomModel(a[0] as Dict)));
          case 'model_to_model_distance_px': return modelDistancePx(geomModel(a[0] as Dict), geomModel(a[1] as Dict));
          case 'model_to_model_distance_inches': return modelDistance(geomModel(a[0] as Dict), geomModel(a[1] as Dict));
          case 'models_overlap': return modelsOverlap(geomModel(a[0] as Dict), geomModel(a[1] as Dict));
        }
        throw new UnsupportedScript(`Measurement.${n}()`);
      },
    };
    // MissionManager.initialize_mission(id) (Y1, src/missions/init.ts initializeMission: exact against Godot goldens).
    const missionManager: HostObject = {
      __host: 'MissionManager',
      getMember: (n) => {
        // MissionManager.objective_control_state (Z1): the controller per objective, as the engine's mission state keeps it.
        // A read view: a script writing to it (Godot would change the manager in place) is not an engine script here.
        if (n === 'objective_control_state') {
          return new Proxy(structuredClone(missionState(run.state).objective_control_state ?? {}) as Dict, {
            set: () => { throw new UnsupportedScript('MissionManager.objective_control_state is read-only in the harness'); },
            deleteProperty: () => { throw new UnsupportedScript('MissionManager.objective_control_state is read-only in the harness'); },
          });
        }
        throw new UnsupportedScript(`MissionManager.${n}`);
      },
      callMethod: (n, a) => {
        if (n === 'initialize_mission') {
          initializeMission(run.ctx, run.state, new Tx(run.state), String(a[0]));
          return null;
        }
        // MissionManager._check_objective_control(objective, units) (MM:878; Z5, src/missions/control.ts checkObjectiveControl):
        // one objective's controller over the given units. Outside a check_all_objectives _secured_lock_break_enabled is
        // true (MM:311); its writes (objective_contested_state, a broken sticky lock, a cleared VIGILANCE ETERNAL flag)
        // land on the state as Godot's land on the manager.
        if (n === '_check_objective_control') {
          const work = newControlWork(run.state as Dict);
          const controller = checkObjectiveControl((a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict, run.state as Dict, run.ctx, work, true, stateTerrainPieces(run.state as Dict));
          applyStateChanges(run.state, work.changes as never);
          return controller;
        }
        // MissionManager.check_all_objectives(phase_end = true) (MM:360; Y1, src/missions/init.ts mmCheckAllObjectives).
        if (n === 'check_all_objectives') {
          mmCheckAllObjectives(run.ctx, run.state, a.length > 0 ? Boolean(a[0]) : true);
          return null;
        }
        // (Z5) refresh_objective_control_display() is check_all_objectives(false) (MM:404); model_oc(unit, model) (MM:659,
        // src/missions/oc.ts modelOc).
        if (n === 'refresh_objective_control_display') {
          mmCheckAllObjectives(run.ctx, run.state, false);
          return null;
        }
        if (n === 'model_oc') return modelOc((a[0] ?? {}) as Dict, (a[1] ?? {}) as Dict, run.ctx, run.state as Dict);
        // (AI3) on_turn_start_11e(player) (src/missions/primary/lifecycle.ts onTurnStart11e) and
        // initialize_dispositions_11e(p1, p2) (initializeDispositions11e): a scenario's own primary set-up.
        if (n === 'on_turn_start_11e') {
          onTurnStart11e(run.ctx, run.state, new Tx(run.state), Number(a[0]));
          return null;
        }
        // (AI3) _setup_objectives_for_deployment(type) (MM:222; src/missions/objectives.ts: the layout's own markers when
        // the board's layout has them, else the deployment's) and score_primary_eot_11e(player).
        if (n === '_setup_objectives_for_deployment') {
          applyStateChanges(run.state, setupObjectivesChanges(run.state as Dict, run.ctx as never, String(a[0] ?? '')).changes as never);
          return null;
        }
        if (n === 'score_primary_eot_11e') {
          scorePrimaryEot11e(run.ctx, run.state, new Tx(run.state), Number(a[0]));
          return null;
        }
        if (n === 'initialize_dispositions_11e') {
          initializeDispositions11e(run.ctx, run.state, new Tx(run.state), String(a[0] ?? ''), String(a[1] ?? ''));
          return null;
        }
        // (Z5) _unit_oc_in_range(unit_id, unit, objective, host_areas, units) (MM:753, src/missions/oc.ts unitOcInRange; the
        // host areas a script passes are [] in every scenario: a non-empty one is not modelled) and the has_method guard.
        if (n === '_unit_oc_in_range') {
          if (((a[3] ?? []) as unknown[]).length > 0) throw new UnsupportedScript('MissionManager._unit_oc_in_range with host areas');
          return unitOcInRange(String(a[0]), (a[1] ?? {}) as Dict, (a[2] ?? {}) as Dict, [], (a[4] ?? {}) as Dict, run.ctx, run.state as Dict);
        }
        if (n === 'has_method') return String(a[0]) === '_unit_oc_in_range' || String(a[0]) === 'model_oc';
        throw new UnsupportedScript(`MissionManager.${n}()`);
      },
    };
    // SecondaryMissionManager.initialize_for_game() (SMM.gd:89-99; Y1, src/missions/init.ts smmInitializeForGame): the
    // per-game reset alone, no fixed set-up, the deck RNG untouched.
    // (AI3) _player_state[p]: the player's secondary state; .merge(dict, overwrite) writes it as Dictionary.merge does
    // (through SmmWork, as the manager's own writes), its keys read. SecondaryMissionData.get_mission_by_id(id): the card.
    const smmPlayer = (pk: string): HostObject => ({
      __host: `SecondaryMissionManager._player_state[${pk}]`,
      getMember: (k) => structuredClone((playerSecondaryState(run.state as Dict, Number(pk)) as Dict)[k]),
      callMethod: (m, a) => {
        if (m === 'merge') {
          const w = new SmmWork(run.ctx, run.state, new Tx(run.state));
          const ps = w.ps(pk) as Dict;
          const src = (a[0] ?? {}) as Dict;
          for (const k of Object.keys(src)) if (a[1] === true || !Object.prototype.hasOwnProperty.call(ps, k)) ps[k] = structuredClone(src[k]);
          w.commit();
          return null;
        }
        throw new UnsupportedScript(`SecondaryMissionManager._player_state[${pk}].${m}()`);
      },
    });
    const smmPlayerState: HostObject = {
      __host: 'SecondaryMissionManager._player_state',
      getMember: (k) => {
        if (k !== '1' && k !== '2') throw new UnsupportedScript(`SecondaryMissionManager._player_state[${k}]`);
        return smmPlayer(k);
      },
    };
    const smmCards: HostObject = {
      __host: 'SecondaryMissionData',
      getMember: (n) => { throw new UnsupportedScript(`SecondaryMissionData.${n}`); },
      callMethod: (n, a) => {
        if (n === 'get_mission_by_id') return structuredClone(missionById(run.ctx, String(a[0] ?? '')));
        throw new UnsupportedScript(`SecondaryMissionData.${n}()`);
      },
    };
    const secondaryMissionManager: HostObject = {
      __host: 'SecondaryMissionManager',
      getMember: (n) => {
        if (n === '_player_state') return smmPlayerState;
        if (n === 'SecondaryMissionData') return smmCards;
        throw new UnsupportedScript(`SecondaryMissionManager.${n}`);
      },
      callMethod: (n, a) => {
        if (n === '_create_active_mission') return createActiveMission((a[0] ?? {}) as Dict);
        // (AI3) draw_missions_to_hand(player[, count]) (SMM:214-279) and voluntary_discard(player, index) (SMM:604-652):
        // the engine's own deck code (src/missions/secondary/deck.ts), as the Command phase calls it.
        if (n === 'draw_missions_to_hand') return drawMissionsToHandTx(run.ctx, run.state, new Tx(run.state), Number(a[0]), a.length > 1 ? Number(a[1]) : 0);
        if (n === 'voluntary_discard') return voluntaryDiscardTx(run.ctx, run.state, new Tx(run.state), Number(a[0]), Number(a[1]));
        if (n === 'initialize_for_game') {
          smmInitializeForGame(run.ctx, run.state);
          return null;
        }
        // SecondaryMissionManager.setup_tactical_deck(player) (SMM:101-147; Y1, smmSetupTacticalDeck: the Command
        // entry's own deck build, reseeded from meta.game_seed or drawn from the run's seed).
        if (n === 'setup_tactical_deck') {
          smmSetupTacticalDeck(run.ctx, run.state, Number(a[0]));
          return null;
        }
        throw new UnsupportedScript(`SecondaryMissionManager.${n}()`);
      },
    };
    // AIPlayer (Z1): configure(player_types) (AIPlayer.gd:257: ai_players from the types, enabled = any AI seat) re-seats
    // the game (ctx.seats, what is_ai_player answers) and starts the AI driver for an AI seat; the driver evaluates once
    // per action delay of a wait step, which is what _request_evaluation schedules (AIPlayer.gd:212).
    const reseat = (ai: Set<number>): void => {
      run.ctx.seats = { ...run.ctx.seats, isAi: (p: number) => ai.has(p) };
      if (ai.size === 0) { run.ai = null; return; }
      if (run.ai === null) {
        if (run.aiFactory === null) throw new UnsupportedScript('an AI seat needs the AI driver (a needs_ai run)');
        run.ai = run.aiFactory(run.ctx, run.state, run.aiHooks);
      }
    };
    const aiPlayersHost: HostObject = {
      __host: 'AIPlayer.ai_players',
      getMember: (k) => run.ctx.seats.isAi(Number(k)),
      callMethod: (m, a) => {
        if (m === 'merge') {
          const ai = new Set([1, 2].filter((p) => run.ctx.seats.isAi(p)));
          const src = (a[0] ?? {}) as Dict;
          for (const k of Object.keys(src)) {
            const p = Number(k);
            if (p !== 1 && p !== 2) continue;
            if (a[1] !== true && ai.has(p) !== run.ctx.seats.isAi(p)) continue;
            if (src[k]) ai.add(p); else ai.delete(p);
          }
          reseat(ai);
          return null;
        }
        if (m === 'get') return run.ctx.seats.isAi(Number(a[0])) ? true : (a.length > 1 ? a[1] : null);
        throw new UnsupportedScript(`AIPlayer.ai_players.${m}()`);
      },
    };
    const aiPlayer: HostObject = {
      __host: 'AIPlayer',
      getMember: (n) => {
        if (n === 'enabled') return [1, 2].some((p) => run.ctx.seats.isAi(p));
        // (AI3) ai_players ({player: bool}): reads, and .merge({p: bool}, true) re-seats as configure does.
        if (n === 'ai_players') return aiPlayersHost;
        throw new UnsupportedScript(`AIPlayer.${n}`);
      },
      callMethod: (n, a) => {
        switch (n) {
          case 'configure': {
            const types = (a[0] ?? {}) as Dict;
            const ai = new Set([1, 2].filter((p) => String(types[p] ?? types[String(p)] ?? 'HUMAN') === 'AI'));
            run.ctx.seats = { ...run.ctx.seats, isAi: (p: number) => ai.has(p) };
            if (ai.size === 0) { run.ai = null; return null; }
            if (run.ai === null) {
              if (run.aiFactory === null) throw new UnsupportedScript('AIPlayer.configure with an AI seat needs the AI driver (a needs_ai run)');
              run.ai = run.aiFactory(run.ctx, run.state, run.aiHooks);
            }
            return null;
          }
          case 'is_ai_player': return run.ctx.seats.isAi(Number(a[0]));
          case 'set_ai_speed_preset': { const preset = Number(a[0]); if (preset >= 0 && preset <= 2) run.aiSpeedPreset = preset; return null; }
          case '_request_evaluation':
            if (run.ai === null) throw new UnsupportedScript('AIPlayer._request_evaluation without an AI seat');
            return null;
        }
        throw new UnsupportedScript(`AIPlayer.${n}()`);
      },
    };
    // load("res://tests/helpers/<x>_scen.gd"): the ported scenario helpers (helpers.ts); `tree` only for
    // the `var main = tree.current_scene` header those scripts carry.
    const tree = treeHost(run);
    const load = helperLoader({ ctx: run.ctx, state: run.state, execute: (a) => run.execute(a), phaseProperty: (n) => run.phaseProperty(n), phaseObject: () => phaseObj, chargeMove: run.ui.chargeMove });
    // DebugLogger + FileAccess (Z1): the debug-log reads ("count the [ERROR lines"), over the run's engine logger lines.
    const LOG_PATH = 'user://logs/debug_scenario_harness.log';
    const debugLogger: HostObject = {
      __host: 'DebugLogger',
      getMember: (n) => { throw new UnsupportedScript(`DebugLogger.${n}`); },
      callMethod: (n) => {
        if (n === '_flush_buffer') return null;
        if (n === 'get_real_log_file_path') return LOG_PATH;
        // (Z5) get_log_file_path: log_file_path, the user:// path get_real_log_file_path globalizes (DebugLogger.gd:271).
        if (n === 'get_log_file_path') return LOG_PATH;
        throw new UnsupportedScript(`DebugLogger.${n}()`);
      },
    };
    const fileAccess: HostObject = {
      __host: 'FileAccess',
      getMember: (n) => {
        if (n === 'READ') return 1;
        throw new UnsupportedScript(`FileAccess.${n}`);
      },
      callMethod: (n, a) => {
        // FileAccess.get_file_as_string on a test save (res://tests/saves / res://saves): the file's text (Z4).
        if (n === 'get_file_as_string') {
          const m = /^res:\/\/(tests\/saves|saves)\/([\w.-]+\.w40ksave)$/.exec(String(a[0]));
          if (!m) throw new UnsupportedScript(`FileAccess.get_file_as_string(${gdStr(a[0])})`);
          const fp = REPO + '40k/' + m[1] + '/' + m[2];
          return existsSync(fp) ? readFileSync(fp, 'utf8') : '';
        }
        if (n !== 'open' || String(a[0]) !== LOG_PATH || Number(a[1]) !== 1) throw new UnsupportedScript(`FileAccess.${n}(${gdStr(a[0])})`);
        // A snapshot of the file as written so far: the lines, then eof (DebugLogger ends each entry with "\n").
        const lines = run.debugLogLines();
        let i = 0;
        const file: HostObject = {
          __host: 'FileAccess(file)',
          getMember: (m) => { throw new UnsupportedScript(`FileAccess file .${m}`); },
          callMethod: (m) => {
            switch (m) {
              case 'eof_reached': return i >= lines.length;
              case 'get_line': return i < lines.length ? lines[i++] : '';
              case 'get_as_text': return lines.map((l) => `${l}\n`).join('');
              case 'close': return null;
            }
            throw new UnsupportedScript(`FileAccess file .${m}()`);
          },
        };
        return file;
      },
    };
    // StateSerializer._decompress_json (StateSerializer.gd:1008: base64 -> gzip -> utf8) (Z4; JSON.parse_string is the gdscript.ts builtin).
    const stateSerializer: HostObject = {
      __host: 'StateSerializer',
      getMember: (n) => { throw new UnsupportedScript(`StateSerializer.${n}`); },
      callMethod: (n, a) => {
        if (n === '_decompress_json') return new TextDecoder().decode(gunzipSync(Uint8Array.from(atob(String(a[0] ?? '')), (c) => c.charCodeAt(0))));
        throw new UnsupportedScript(`StateSerializer.${n}()`);
      },
    };
    return { StateSerializer: stateSerializer, NetworkIntegration: network, GameState: gameState, PhaseManager: phaseManager, GameConstants: constants, RulesEngine: rules, SettingsService: settings, StratagemManager: strat, load, tree, SceneRefs: sceneRefsHost(tree), AIPlayer: aiPlayer, FactionAbilityManager: fam, CharacterAttachmentManager: cam, Measurement: measurement, MissionManager: missionManager, SecondaryMissionManager: secondaryMissionManager, DebugLogger: debugLogger, FileAccess: fileAccess, AIDecisionMaker: aiDecisionMakerHost({ ctx: run.ctx, chargeMove: run.ui.chargeMove }), ResourceLoader: resourceLoaderHost(load), Engine: engineMetaHost(), TransportManager: transportManagerHost(run), EffectPrimitivesData: effectPrimitivesDataHost(run), InputDeviceManager: inputDeviceManagerHost(), TerrainManager: terrainManagerHost(run), HandoffManager: handoffManagerHost(), ModifierStack: modifierStackHost() };
  }

  /** Run one step. */
  step(s: ScenarioStep): StepOutcome {
    // The harness and Godot test snippets write the live state directly (outside the pipeline,
    // no applier). Every step therefore starts a new state epoch, so no epoch-keyed cache
    // (core/epoch.ts) answers from before such a write; a bump only drops cached answers.
    bumpStateEpoch(this.state);
    try {
      switch (s.act) {
        case 'wait_seconds': case 'wait_frames': case 'wait_for_tweens': {
          // The time the step waits is AIPlayer's: one evaluation per action delay.
          if (this.ai !== null) {
            // wait_for_tweens ends as soon as the board's tweens clear (well under one action delay).
            const seconds = s.act === 'wait_seconds' ? Number(s.seconds ?? 0) : s.act === 'wait_frames' ? Number(s.frames ?? 1) / 60 : 0;
            const n = Math.floor(seconds / aiActionDelay(this.ctx, this.aiSpeedPreset));
            if (n > 0) {
              this.ai.tick(n);
              this.endOfFrame();
            }
          }
          // (Z5) The Shoot All Remaining sequence's 0.3 s timers.
          if (this.autoShoot.inProgress && s.act === 'wait_seconds') this.autoShootTick(Math.floor(Number(s.seconds ?? 0) / AUTO_SHOOT_TIMER_S + 1e-9));
          return { status: 'pass' };
        }
        case 'screenshot':
          return { status: 'pass' };
        case 'dispatch_action':
          this.execute(s.action ?? {});
          return { status: 'pass' };
        case 'decline_pending_window':
          return this.declineDialog(s);
        case 'saves_done':
          return this.savesDone(!!s.optional);
        case 'saves_confirm':
        case 'saves_keep_rolls':
        case 'saves_reroll_die':
        case 'saves_auto_pick':
        case 'saves_confirm_removal':
          return this.savesOverlayStep(String(s.act), String(s.node ?? ''), !!s.optional);
        case 'window_header':
          return this.windowHeaderRead(s);
        case 'end_pile_in':
          return this.endFightStep('pile_in', !!s.optional);
        case 'end_consolidation':
          return this.endFightStep('consolidation', !!s.optional);
        case 'keep_roll':
          return this.keepRoll(!!s.optional);
        case 'use_reroll':
          return this.useReroll(!!s.optional);
        case 'controller_read': {
          // MovementController.active_unit_id: the unit the harness's click_unit selected this phase.
          // ShootingController.active_shooter_id: read as the phase's (see shootingControllerFrame).
          if (s.read === 'shooter_agrees') {
            if (Number(this.state.meta.phase) !== Phase.SHOOTING) throw new UnsupportedScript('main.shooting_controller outside the Shooting phase');
            return this.mappedOutcome(s, { status: 'pass' }, String((new ShootingPhase(this.ctx, this.state, null).L as Dict).active_shooter_id ?? '') !== '');
          }
          if (Number(this.state.meta.phase) !== Phase.MOVEMENT) throw new UnsupportedScript('main.movement_controller outside the Movement phase');
          const id = this.moveCtlActive();
          if (s.read === 'move_cap' || s.read === 'move_cap_label_begins') {
            if (s.read === 'move_cap') {
              if (this.moveCtl.cap === null) throw new UnsupportedScript('MovementController.move_cap_inches: not set by a modelled path (only _on_unit_move_begun is)');
              return this.mappedOutcome(s, { status: 'pass' }, this.moveCtl.cap);
            }
            if (this.moveCtl.capLabel === null) throw new UnsupportedScript('MovementController.move_cap_label: not set by a modelled path (only _on_unit_move_begun is)');
            return this.mappedOutcome(s, { status: 'pass' }, this.moveCtl.capLabel.startsWith(String(s.prefix ?? '')));
          }
          return this.mappedOutcome(s, { status: 'pass' }, s.read === 'move_active_set' ? id !== '' : id);
        }
        case 'click_unit_board':
          return this.clickUnit(s);
        case 'select_all_models':
          return this.selectAllModels();
        case 'token_badges':
          return this.tokenBadges(s);
        case 'charge_panel':
          return this.chargePanel(s);
        case 'drag_board_controller':
          return this.dragBoard(s);
        case 'move_panel':
          return this.movePanel(s);
        case 'fight_dock':
          return this.fightDockStep(s);
        case 'aad_all':
        case 'aad_best':
        case 'aad_back':
        case 'aad_confirm':
          return this.attackDialogStep(String(s.act), String(s.node ?? ''));
        case 'quick_assign':
          return this.quickAssign(String(s.node ?? ''), !!s.optional);
        case 'fight_dock_button':
          // DockPrimaryButton: the dock's primary press (a disabled / hidden button does nothing).
          if (Number(this.state.meta.phase) !== Phase.FIGHT) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
          return this.fightDockStep({ ...s, op: 'press' });
        case 'fight_dock_fast':
          // DockFastButton: visible only at a staged hit / wound pause (ResolutionDockBase._on_stage_paused); hidden (a
          // click_if_visible no-op) otherwise.
          if (Number(this.state.meta.phase) !== Phase.FIGHT || (this.fightDock.state !== 'staged_hits' && this.fightDock.state !== 'staged_wounds')) return s.optional ? { status: 'pass' } : { status: 'fail', error: `node ${String(s.node)} not visible` };
          this.fightDockFast();
          return { status: 'pass' };
        case 'confirm_targets_text':
          return this.confirmTargetsText(String(s.text ?? ''));
        case 'action_only_button':
          return this.actionOnlyButton(!!s.optional, String(s.node ?? ''));
        case 'action_choice_pick':
          return this.actionChoicePick(String(s.node ?? ''), !!s.optional);
        case 'confirm_targets_button': {
          // ShootingPanel/DeclarationBox/TargetButtonRow/ConfirmTargetsButton: shown in the Shooting phase; disabled while
          // the controller's weapon_assignments (the phase's pending assignments) are empty (_update_ui_state) -- a click
          // on it then does nothing. Pressed: _on_confirm_pressed -> CONFIRM_TARGETS, routed through Main as the dock's.
          if (Number(this.state.meta.phase) !== Phase.SHOOTING) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
          const pendingAssignments = ((((this.state.phase_state ?? {}) as Dict).shooting ?? {}) as Dict).pending_assignments as unknown[] | undefined;
          if (!Array.isArray(pendingAssignments) || pendingAssignments.length === 0) return { status: 'pass' };
          this.controllerDispatch({ type: 'CONFIRM_TARGETS' }, 0, true);
          return { status: 'pass' };
        }
        case 'shooting_dock_fast': {
          // ResolutionDock/DockFastButton: visible as "Fast Roll All ⏩" (queued) or "Fast Roll ⏩" (a staged pause), else hidden
          const st = Number(this.state.meta.phase) === Phase.SHOOTING ? this.dock.state : 'idle';
          const text = st === 'queued' ? 'Fast Roll All ⏩' : st === 'staged_hits' || st === 'staged_wounds' ? 'Fast Roll ⏩' : '';
          if (text === '' && !st.startsWith('unmodelled:')) return s.optional ? { status: 'pass' } : { status: 'fail', error: `${String(s.node)} not visible (resolution dock ${st})` };
          return this.dockFastText(text || 'Fast Roll ⏩');
        }
        case 'dock_fast_text':
          return this.dockFastText(String(s.text ?? ''));
        case 'dock_primary_text':
          return this.dockPrimaryText(String(s.text ?? ''));
        case 'shooting_dock_button':
          if (Number(this.state.meta.phase) !== Phase.SHOOTING) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
          if (this.dock.state === 'idle' && s.optional) return { status: 'pass' };
          return this.dockStep({ ...s, op: 'press' });
        case 'key_suggest':
        case 'key_escape':
        case 'suggest_read':
          return this.suggestStep(s);
        case 'shooting_dock':
          return this.dockStep(s);
        case 'battle_shock_roll_call':
          return this.battleShockRollCall();
        case 'roll_call_button':
          return this.rollCallButton(s);
        case 'sw_doctrine_button':
          return this.swDoctrineButton(s);
        case 'scout_read': {
          // (Z5) GameState.unit_has_scout + get_scout_distance (src/phases/setup/queries.ts), str(float) as Godot prints it.
          const uid = String(s.unit_id);
          return this.mappedOutcome(s, { status: 'pass' }, `${unitHasScout(this.ctx, this.state, uid) ? 'true' : 'false'},${strFloat(setupQueries.scoutDistance(this.ctx, this.state, uid))}`);
        }
        case 'formations_grant':
          return this.formationGrantStep(s);
        case 'formations_hide':
          return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
        case 'datasheet':
          return this.datasheetStep(s);
        case 'main_unit_list_read':
          return this.mainUnitListRead(s);
        case 'sw_doctrine_read':
          return this.swDoctrineRead(s);
        case 'reroll_header':
          return this.rerollHeaderRead(s);
        case 'fight_selection_read':
          return this.fightSelectionRead(s);
        case 'token_hidden':
          return this.tokenHidden(s);
        case 'window_dialog_read':
          return this.windowDialogRead(s);
        case 'skip_overwatch_toggle':
          return this.skipOverwatchToggle(!!s.optional);
        case 'key_shoot_skip': {
          // ShootingController._unhandled_input shoot_skip_unit (ShootingController.gd:5345, _keyboard_skip_unit): SKIP_UNIT for
          // the active shooter, then the unit list refreshes (auto-select). Outside the Shooting phase N is Main's
          // toggle_unit_labels: a view toggle.
          if (Number(this.state.meta.phase) !== Phase.SHOOTING || this.ctx.seats.isAi(Number(this.state.meta.active_player))) return { status: 'pass' };
          const active = String(new ShootingPhase(this.ctx, this.state, null).L.active_shooter_id ?? '');
          if (active === '') return { status: 'pass' };
          this.controllerDispatch({ type: 'SKIP_UNIT', actor_unit_id: active }, 0, true);
          return { status: 'pass' };
        }
        case 'decline_text':
          return this.declineText(s);
        case 'examine_board_toggle':
          // ReactiveDecisionUI.set_examining (ReactiveDecisionUI.gd:147): the StratagemDialog hides while the player looks at
          // the board; nothing is decided. Escape (or the toggle again) brings it back. The dialog shows while a window waits.
          if (!hasPendingStratagemWindow(this.state)) return s.optional ? { status: 'pass' } : { status: 'fail', error: 'ExamineBoardToggle: no StratagemDialog' };
          this.examining = !this.examining;
          return { status: 'pass' };
        case 'end_consolidation_if': {
          // The script presses End Consolidation only while player N consolidates; it returns true either way.
          const L = ((this.state.phase_state ?? {}) as Dict).fight as Dict | undefined;
          if (Number(this.state.meta.phase) === Phase.FIGHT && Number(L?.consolidating_player_11e ?? 0) === Number(s.player)) {
            const o = this.endFightStep('consolidation', false);
            if (o.status !== 'pass') return o;
          }
          return this.mappedOutcome(s, { status: 'pass' }, true);
        }
        case 'command_end_button':
          // CommandController._on_end_command_pressed: END_COMMAND through Main._on_command_action_requested (a refusal is a
          // log line there, the click itself still lands). The panel exists in the Command phase only.
          if (Number(this.state.meta.phase) !== Phase.COMMAND) return s.optional ? { status: 'pass' } : { status: 'fail', error: 'EndCommandPhaseButton: no CommandPanel outside the Command phase' };
          this.rollCallRoute({ type: 'END_COMMAND' });
          return { status: 'pass' };
        case 'sw_howling_button': {
          // SWDetachments11e.build_command_ui: the button exists while HOWLING ONSLAUGHT is available and not active.
          const p = Number(this.state.meta.active_player);
          const st = this.state as Dict;
          const shown = Number(this.state.meta.phase) === Phase.COMMAND && swShowCommandUi(st, p) && swHasDet(st, p, SW_GREAT_WOLF) && !swHowlingActive(st, p) && swHowlingAvailable(st, p);
          if (!shown) return s.optional ? { status: 'pass' } : { status: 'fail', error: 'SW11eHowlingOnslaughtButton: not shown' };
          return this.windowDispatch({ type: 'USE_HOWLING_ONSLAUGHT', player: p }, 'HOWLING ONSLAUGHT');
        }
        case 'roll_call_read':
          return this.rollCallRead(s);
        case 'command_controller_refresh':
          // Main sets up CommandController in the Command phase only (_setup_phase_controllers); _refresh_ui only redraws.
          return this.mappedOutcome(s, { status: 'pass' }, Number(this.state.meta.phase) === Phase.COMMAND ? true : 'NO_CONTROLLER');
        case 'decline_heroic_intervention':
          return this.declineHeroicIntervention(!!s.optional);
        case 'guard_selection_dialog':
          return this.guardSelectionDialog(String(s.node ?? ''), !!s.optional);
        case 'card_action_dialog':
          return this.cardActionDialog(String(s.node ?? ''), !!s.optional);
        case 'coherency_removal':
          return this.coherencyRemoval(String(s.node ?? ''), !!s.optional);
        case 'rapid_ingress_dialog':
          return this.rapidIngressDialog(String(s.node ?? ''), !!s.optional);
        case 'use_heroic_intervention':
          return this.useHeroicIntervention(String(s.node ?? ''), !!s.optional);
        case 'roll_off_dialog':
          return this.rollOffDialog(String(s.node ?? '').split('/').pop()!, !!s.optional);
        case 'event_log_count':
          return this.eventLogCount(s);
        case 'tempting_target_pick':
          return this.temptingTargetPick(s);
        case 'reactive_move_panel':
          return this.reactiveMovePanel(s);
        case 'decline_tank_shock':
          return this.declineTankShock(!!s.optional);
        case 'decline_dont_offer_again':
          return this.declineDialog({ ...s, dont_offer_again: true });
        case 'disembark_dialog_script': {
          // (Z5) the DisembarkDialog found at /root or by its script (H.dialog_by_script) and its OK pressed: "NO DIALOG" / "ok".
          if (!this.disembarkDialogShown()) return this.mappedOutcome(s, { status: 'pass' }, 'NO DIALOG');
          const o = this.disembarkDialogStep({ ...s, act: 'disembark_dialog_ok' } as ScenarioStep);
          return o.status === 'pass' ? this.mappedOutcome(s, o, 'ok') : o;
        }
        case 'disembark_dialog_cancel':
        case 'disembark_dialog_ok':
        case 'disembark_dialog_window':
        case 'disembark_dialog_visible':
          return this.disembarkDialogStep(s);
        case 'call_waaagh': {
          // CommandController._build_faction_abilities_section (:767-795): CallWaaaghButton while the Waaagh! is available
          // and not active, else BossWatchinWaaaghButton while Da Boss Is Watchin' is; both send CALL_WAAAGH (:830).
          const p = Number(this.state.meta.active_player);
          const boss = String(s.node ?? '').endsWith('/BossWatchinWaaaghButton');
          const shown = Number(this.state.meta.phase) === Phase.COMMAND && !isWaaaghActive(this.state, p)
            && (boss ? !isWaaaghAvailable(this.state, p) && isBossWatchinWaaaghAvailable(this.state, p) : isWaaaghAvailable(this.state, p));
          if (!shown) return s.optional ? { status: 'pass' } : { status: 'fail', error: `no node at path ${String(s.node)}` };
          return this.windowDispatch({ type: 'CALL_WAAAGH', player: p }, boss ? 'BossWatchinWaaaghButton' : 'CallWaaaghButton');
        }
        case 'phase_action':
        case 'phase_end_ok':
        case 'phase_end_read':
        case 'phase_end_text':
        case 'phase_action_text':
        case 'confirm_end_fight':
        case 'confirm_end_shooting':
        case 'mission_discard_skip':
          return this.phaseEndStep(s);
        case 'decline_epic_challenge':
          return this.declineEpicChallenge(s);
        case 'decline_counter_offensive':
          return this.declineCounterOffensive(!!s.optional);
        case 'movement_list_select':
          return this.movementListSelect(s);
        case 'board_click':
          return this.boardClick(s);
        case 'scout_main':
          return this.scoutMain(s);
        case 'deploy_ctl':
          return this.deployCtl(s);
        case 'unit_card_confirm':
          return this.unitCardConfirm();
        case 'sweeping_confirm_text':
          return this.sweepingConfirmText(String(s.text ?? ''));
        case 'pile_in_dialog_read':
          return this.pileInDialogRead(s);
        case 'pile_in_dialog_auto':
        case 'consolidate_dialog_auto':
          return this.moveDialogAuto(s.act === 'pile_in_dialog_auto' ? 'pile_in' : 'consolidation', !!s.optional);
        case 'pile_in_dialog_confirm':
        case 'consolidate_dialog_confirm':
          return this.moveDialogConfirm(s.act === 'pile_in_dialog_confirm' ? 'pile_in' : 'consolidation', !!s.optional);
        case 'press_step_end_text':
          return this.pressStepEndText(s);
        case 'pile_in_step_unit':
        case 'consolidation_step_unit':
          return this.stepUnitRow(s.act === 'pile_in_step_unit' ? 'pile_in' : 'consolidation', String(s.node ?? ''), !!s.optional);
        case 'select_fighter': {
          // FightController._on_fight_selection_unit_chosen: SELECT_FIGHTER {unit_id, player: the unit's owner}.
          const uid = String(s.node ?? '').split('/').pop()!.replace(/^Fight_/, '');
          const owner = Number(((this.state.units ?? {}) as Dict)[uid]?.owner ?? this.state.meta.active_player);
          return this.windowDispatch({ type: 'SELECT_FIGHTER', unit_id: uid, player: owner }, `Fight_${uid}`);
        }
        case 's_panel_use_direct':
          return this.sPanelUseDirect(s);
        case 'consolidate_dialog_read':
          return this.consolidateDialogRead(s);
        case 'consolidate_mode_pick':
          return this.consolidateModePick(s);
        case 'shoot_all_remaining':
          return this.shootAllPressed(s);
        case 'shoot_all_ok':
          return this.shootAllOk(s);
        case 'shoot_all_confirm_name':
          return this.shootAllConfirmName(s);
        case 'auto_shoot_read':
          return this.autoShootRead(s);
        case 'window_use_rename':
          return this.windowUseRename(s);
        case 'ai_takeover': {
          // Main._on_disconnect_continue_single_player(N) (Main.gd:12632): NetworkManager.finalize_disconnect_as_single_player,
          // AIPlayer.ai_players[N] = true / [other] = false, enabled, _request_evaluation (the AI answers what the departed
          // player owes between the next steps).
          const p = Number(s.player);
          this.ctx.seats = { ...this.ctx.seats, isAi: (q: number) => q === p };
          if (this.ai === null) {
            if (this.aiFactory === null) throw new UnsupportedScript('Main._on_disconnect_continue_single_player needs the AI driver (a needs_ai run)');
            this.ai = this.aiFactory(this.ctx, this.state, this.aiHooks);
          }
          this.ctx.logger.info(`[scenario harness] Main: AI enabled for Player ${p} (disconnect: continuing in single-player)`);
          // AIPlayer AI-01 (AIPlayer.gd:1868-1990): the AI then answers what the departed seat owes, a pending window or a
          // stratagem follow-up (the @w40k/ai driver's #answerAiOwnedPendingWindow, AI4 6e2a76b43).
          return this.mappedOutcome(s, { status: 'pass' }, true);
        }
        case 'ai_all_human':
          // AIPlayer.configure({1: HUMAN, 2: HUMAN}) / enabled = false: is_ai_player() is false for every seat.
          this.ai = null;
          this.ctx.seats = { ...this.ctx.seats, isAi: () => false };
          return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
        case 'ai_speed_preset':
          // Pacing of AIPlayer's actions: no effect while no seat is played by the AI here.
          // AIPlayer.set_ai_speed_preset (AIPlayer.gd:3128): an out-of-range preset is ignored; STEP_BY_STEP (3) pauses
          // for a manual continue, which the harness does not model.
          {
            const preset = Number(s.preset);
            if (preset === 3) throw new UnsupportedScript('AIPlayer.set_ai_speed_preset(STEP_BY_STEP) (a manual continue)');
            if (preset >= 0 && preset <= 2) this.aiSpeedPreset = preset;
          }
          return { status: 'pass' };
        case 'dice_tray_label': {
          // DiceRollVisual.show_dice_roll(block) (DiceRollVisual.gd:370): the tray's header for the phase's last dice_log
          // block of that context; no game effect. None: the script returns false.
          const log = ((this.phaseProperty('dice_log') ?? []) as unknown[]).filter((b): b is Dict => b !== null && typeof b === 'object' && !Array.isArray(b));
          for (let i = log.length - 1; i >= 0; i--) {
            if (String(log[i].context ?? '') === String(s.context)) return this.mappedOutcome(s, { status: 'pass' }, diceTrayLabel(log[i]).endsWith(String(s.ends_with)));
          }
          return this.mappedOutcome(s, { status: 'pass' }, false);
        }
        case 'game_log_tab':
          // GameLogPanel (Main's HUD_Left) switched to a tab: a view toggle; the panel exists for the whole game, so the
          // script's own return value is true.
          return this.mappedOutcome(s, { status: 'pass' }, true);
        case 'recreate_unit_visuals':
          // Main._recreate_unit_visuals: TokenVisual stamps each unit's resolved loadout again.
          applyTokenLoadoutStamping(this.state, this.ctx.data.loadout as never);
          return { status: 'pass' };
        case 'use_window_offer':
          return this.useWindowOffer(String(s.node ?? ''), !!s.optional);
        case 'pick_window_secondary':
          return this.pickWindowSecondary(String(s.node ?? ''), !!s.optional);
        case 's_panel_toggle':
          return this.sPanelToggle();
        case 's_panel_hide':
          this.sPanelOpen = false;
          return this.mappedOutcome(s, { status: 'pass' }, s.returns ?? null);
        case 's_panel_use':
          return this.sPanelUse(String(s.node ?? ''), !!s.optional);
        case 's_panel_revive_confirm':
        case 's_panel_revive_cancel':
          return this.sPanelRevive(s.act === 's_panel_revive_confirm', String(s.node ?? ''), !!s.optional);
        case 'expect_state':
          return compare(s, walk(this.state, String(s.path ?? '')), `state[${s.path}]`);
        case 'expect_phase':
          return compare(s, this.state.meta.phase ?? -1, 'meta.phase');
        case 'expect_cp': {
          const pid = String(Math.trunc(Number(s.player)));
          const cp = (this.state.players as Dict)?.[pid]?.cp ?? null;
          if (Object.prototype.hasOwnProperty.call(s, 'delta_from_start')) {
            const d = Number(cp) - Number(this.startCp[pid]);
            return d === Number(s.delta_from_start) ? { status: 'pass' } : { status: 'fail', error: `CP delta: expected ${s.delta_from_start}, got ${d} (start ${this.startCp[pid]}, now ${cp})` };
          }
          return compare(s, cp, `players.${pid}.cp`);
        }
        case 'expect_action_result':
          if (this.lastResult === null) return { status: 'fail', error: 'no prior dispatch_action result' };
          return compare(s, s.path ? walk(this.lastResult, String(s.path)) : this.lastResult, `last_result[${s.path ?? ''}]`);
        case 'expect_phase_property':
          return compare(s, this.phaseProperty(String(s.property)), `phase.${s.property}`);
        case 'execute_script':
        case 'wait_for_script': {
          const multiline = s.act === 'wait_for_script' ? true : !!s.multiline;
          // A script's setup privileges poke phase members in place (Godot's phase instance fields).
          // The engine may store a section as an owned (shared) value (core/diff.ts owned): give the
          // script a fresh copy of each section first (same values), so its pokes never reach a
          // stored change record (and pass the W40K_OWNED_FREEZE gate).
          const ps = this.state.phase_state as Dict | undefined;
          if (ps) for (const k of Object.keys(ps)) if (ps[k] !== null && typeof ps[k] === 'object') ps[k] = cloneValue(ps[k]);
          // A snippet runs like a handler (core/epoch.ts): it may write the state directly and read it
          // back in the same snippet, so no epoch cache is read or filled while it runs, and leaving
          // bumps the epoch (nothing cached before the snippet is read after it).
          const script = parseScript(String(s.script ?? ''), multiline);
          const evalScript = (): unknown => {
            enterPipeline(this.state);
            try {
              return this.interp.run(script);
            } finally {
              exitPipeline(this.state);
            }
          };
          let actual: unknown = evalScript();
          const probe = s.act === 'wait_for_script' && !hasExpectation(s) ? { ...s, equals: true } : s;
          if (!hasExpectation(probe)) return { status: 'pass' };
          const what = `script[${String(s.script).slice(0, 60)}]`;
          if (s.act === 'wait_for_script' && this.ai !== null) {
            // ScenarioRunner._do_wait_for_script (ScenarioRunner.gd:1741-1763) with an AI seat playing: check, then wait
            // poll_s (AIPlayer acts once per action delay meanwhile), until it holds or timeout_s has elapsed.
            const timeout = Number(s.timeout_s ?? 60.0);
            const poll = Math.max(0.1, Number(s.poll_s ?? 1.0));
            const n = Math.floor(poll / aiActionDelay(this.ctx, this.aiSpeedPreset));
            let elapsed = 0.0;
            for (;;) {
              const o = compare(probe, actual, what);
              if (o.status === 'pass') return o;
              if (n > 0) {
                this.ai.tick(n);
                this.endOfFrame();
              }
              elapsed += poll;
              if (!(elapsed <= timeout)) return o;
              actual = evalScript();
            }
          }
          if (s.act === 'wait_for_script' && this.autoShoot.inProgress) {
            // (Z5) no AI seat, Shoot All Remaining running: its 0.3 s timers fire while the step polls.
            const timeout = Number(s.timeout_s ?? 60.0);
            const poll = Math.max(0.1, Number(s.poll_s ?? 1.0));
            for (let elapsed = 0.0; ;) {
              const o = compare(probe, actual, what);
              if (o.status === 'pass' || !this.autoShoot.inProgress) return o;
              this.autoShootTick(Math.max(1, Math.floor(poll / AUTO_SHOOT_TIMER_S + 1e-9)));
              elapsed += poll;
              actual = evalScript();
              if (!(elapsed <= timeout)) return compare(probe, actual, what);
            }
          }
          // wait_for_script polls; with no AI seat the engine has no frames: the state cannot change while waiting.
          return compare(probe, actual, what);
        }
      }
      return { status: 'unsupported', error: `act ${s.act} is UI-only` };
    } catch (e) {
      if (e instanceof UnsupportedScript) return { status: 'unsupported', error: e.message };
      if (e instanceof ScriptRuntimeError) return { status: 'fail', error: `script error: ${e.message}` };
      throw e;
    }
  }
}

/** String.validate_node_name (Godot 4): the characters a node name cannot hold become '_'. */
export function validateNodeName(s: string): string {
  return s.replace(/[.:@/"%]/g, '_');
}

export function hasExpectation(s: Dict): boolean {
  return ['equals', 'not_equals', 'exists', 'expect_min', 'expect_max'].some((k) => Object.prototype.hasOwnProperty.call(s, k));
}

/** ScenarioRunner._walk_path. */
export function walk(root: unknown, path: string): unknown {
  if (path === '') return root;
  let cur: any = root;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return null;
    if (Array.isArray(cur)) {
      const i = Math.trunc(Number(seg)) || 0;
      if (i < 0 || i >= cur.length) return null;
      cur = cur[i];
    } else if (typeof cur === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cur, seg)) return null;
      cur = cur[seg];
    } else return null;
  }
  return cur === undefined ? null : cur;
}

/** ScenarioRunner._values_equal (loose: int/float widen, "true"/"false" vs bool). */
function valuesEqual(a: unknown, b: unknown): boolean {
  if (typeof a === 'string' && typeof b === 'boolean') return a === String(b);
  if (typeof a === 'boolean' && typeof b === 'string') return String(a) === b;
  return gdEquals(a, b);
}

/** ScenarioRunner._compare + the execute_script numeric bounds. */
export function compare(s: Dict, actual: unknown, label: string): StepOutcome {
  if (Object.prototype.hasOwnProperty.call(s, 'expect_min') || Object.prototype.hasOwnProperty.call(s, 'expect_max')) {
    if (typeof actual !== 'number') return { status: 'fail', error: `${label}: bounds need a number, got ${gdStr(actual)}` };
    if (Object.prototype.hasOwnProperty.call(s, 'expect_min') && !(actual >= Number(s.expect_min))) return { status: 'fail', error: `${label}: expected >= ${s.expect_min}, got ${actual}` };
    if (Object.prototype.hasOwnProperty.call(s, 'expect_max') && !(actual <= Number(s.expect_max))) return { status: 'fail', error: `${label}: expected <= ${s.expect_max}, got ${actual}` };
    return { status: 'pass' };
  }
  if (Object.prototype.hasOwnProperty.call(s, 'equals')) {
    return valuesEqual(actual, s.equals) ? { status: 'pass' } : { status: 'fail', error: `${label}: expected ${gdStr(s.equals)}, got ${gdStr(actual)}` };
  }
  if (Object.prototype.hasOwnProperty.call(s, 'not_equals')) {
    return !valuesEqual(actual, s.not_equals) ? { status: 'pass' } : { status: 'fail', error: `${label}: expected NOT ${gdStr(s.not_equals)}, got ${gdStr(actual)}` };
  }
  if (Object.prototype.hasOwnProperty.call(s, 'exists')) {
    const got = actual !== null && actual !== undefined;
    return got === !!s.exists ? { status: 'pass' } : { status: 'fail', error: `${label}: expected exists=${s.exists}, got ${gdStr(actual)}` };
  }
  return { status: 'fail', error: `${label}: no expectation specified` };
}

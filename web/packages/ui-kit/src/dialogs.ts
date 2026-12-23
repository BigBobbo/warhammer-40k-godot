// The 33 Godot decision dialogs (40k/dialogs/*.gd minus PlanBrowserDialog and
// PlanSaveDialog, the AI plan-maker's tooling) and the ONE prompt variant each
// becomes. `use` / `decline` are the engine action types the dialog sends (from
// the Godot controllers wired to its signals); a phase handler offering one of
// them (its availableActions) raises that dialog's prompt.

export type PromptVariant =
  /** yes / no before an irreversible step (ending a phase with work left). */
  | 'confirm'
  /** one option among N (units, targets, objectives, placements), optionally declined. */
  | 'choose'
  /** pick k of N (missions to keep, targets to mark). */
  | 'multi'
  /** a stratagem window: offers x targets (x variants), or decline. */
  | 'stratagem'
  /** rows assigned to targets (weapons -> enemy units). */
  | 'assign'
  /** a roll and its result, then roll / re-roll / continue. */
  | 'dice'
  /** an instruction while the board does the input (pile in, consolidate), with confirm / skip. */
  | 'board';

export interface DialogSpec {
  /** Godot script (40k/dialogs/<id>.gd). */
  id: string;
  variant: PromptVariant;
  title: string;
  /** Engine action types that answer it. */
  use: readonly string[];
  decline: readonly string[];
  /** Where the request comes from in the engine. */
  source: string;
}

export const DIALOGS: readonly DialogSpec[] = [
  { id: 'AcrobaticEscapeDialog', variant: 'choose', title: 'Acrobatic Escape', use: ['ACROBATIC_ESCAPE', 'ACROBATIC_ESCAPE_VANISH'], decline: ['DECLINE_ACROBATIC_ESCAPE', 'DECLINE_ACROBATIC_ESCAPE_VANISH'], source: 'FightPhase end-of-fight ability offer' },
  { id: 'AttackAssignmentDialog', variant: 'assign', title: 'Assign attacks', use: ['ASSIGN_ATTACKS', 'CONFIRM_AND_RESOLVE_ATTACKS'], decline: ['SKIP_UNIT'], source: 'FightPhase selected fighter (weapons -> targets)' },
  { id: 'BattleShockConfirmationDialog', variant: 'confirm', title: 'End Command phase?', use: ['END_COMMAND'], decline: [], source: 'CommandPhase: Battle-shock tests left to auto-resolve' },
  { id: 'BattleShockSequenceDialog', variant: 'dice', title: 'Battle-shock tests', use: ['BATTLE_SHOCK_TEST', 'USE_STRATAGEM'], decline: [], source: 'CommandPhase battle-shock queue (+ INSANE BRAVERY, Command Re-roll)' },
  { id: 'CommandRerollDialog', variant: 'dice', title: 'Command Re-roll', use: ['USE_COMMAND_REROLL', 'USE_ABILITY_REROLL'], decline: ['DECLINE_COMMAND_REROLL', 'DECLINE_ABILITY_REROLL'], source: 'decision_required command_reroll / ability_reroll (charge, advance, battle-shock)' },
  { id: 'ConsolidateDialog', variant: 'board', title: 'Consolidate', use: ['CONSOLIDATE'], decline: ['SKIP_CONSOLIDATE', 'END_CONSOLIDATION'], source: 'FightPhase consolidation step' },
  { id: 'CounterOffensiveDialog', variant: 'choose', title: 'Counter-offensive', use: ['USE_COUNTER_OFFENSIVE'], decline: ['DECLINE_COUNTER_OFFENSIVE'], source: 'FightPhase core stratagem offer' },
  { id: 'DeepStrikePlacementDialog', variant: 'choose', title: 'Reserves placement', use: ['PLACE_IN_RESERVES'], decline: [], source: 'Deployment: Deep Strike or Strategic Reserves' },
  { id: 'DeploymentSummaryDialog', variant: 'confirm', title: 'End deployment?', use: ['END_DEPLOYMENT'], decline: [], source: 'DeploymentPhase end with a summary' },
  { id: 'DisconnectDialog', variant: 'choose', title: 'Opponent disconnected', use: [], decline: [], source: 'network (host UI only, no engine action)' },
  { id: 'EndFightConfirmationDialog', variant: 'confirm', title: 'End Fight phase?', use: ['END_FIGHT'], decline: [], source: 'FightPhase p.74 pass with eligible units left' },
  { id: 'EpicChallengeDialog', variant: 'choose', title: 'Epic Challenge', use: ['USE_EPIC_CHALLENGE'], decline: ['DECLINE_EPIC_CHALLENGE'], source: 'FightPhase core stratagem offer' },
  { id: 'FireOverwatchDialog', variant: 'choose', title: 'Fire Overwatch', use: ['USE_FIRE_OVERWATCH'], decline: ['DECLINE_FIRE_OVERWATCH'], source: 'Movement / Charge core stratagem offer' },
  { id: 'FixedMissionSelectionDialog', variant: 'multi', title: 'Select Fixed Secondary Missions', use: ['SELECT_FIXED_MISSIONS'], decline: [], source: 'new-game setup (MainMenu Fixed mode, missions.ts fixedMissionsRequest): a host action folded into the game config (withFixedMissions), not an engine action' },
  { id: 'GrenadeResultDialog', variant: 'dice', title: 'Grenade result', use: [], decline: [], source: 'ShootingPhase GRENADE result (acknowledge)' },
  { id: 'GrenadeTargetDialog', variant: 'choose', title: 'Grenade', use: ['USE_GRENADE_STRATAGEM'], decline: [], source: 'ShootingPhase GRENADE stratagem' },
  { id: 'HereBeLootDialog', variant: 'choose', title: 'Here Be Loot', use: ['SELECT_LOOT_OBJECTIVE'], decline: [], source: 'Ork detachment rule (objective pick)' },
  { id: 'HeroicInterventionDialog', variant: 'choose', title: 'Heroic Intervention', use: ['USE_HEROIC_INTERVENTION'], decline: ['DECLINE_HEROIC_INTERVENTION'], source: 'ChargePhase end-of-phase offer (11e 15.11)' },
  { id: 'KrumpAndRunDialog', variant: 'choose', title: 'Krump and Run', use: ['USE_KRUMP_AND_RUN'], decline: ['DECLINE_KRUMP_AND_RUN'], source: 'Ork stratagem offer (MovementPhase)' },
  { id: 'MarkedForDeathDialog', variant: 'multi', title: 'Marked for Death', use: ['RESOLVE_MARKED_FOR_DEATH'], decline: [], source: 'secondary interaction (opponent selects units)' },
  { id: 'MissionDiscardDialog', variant: 'choose', title: 'Discard a Secondary Mission?', use: ['DISCARD_SECONDARY', 'HOLD_SECONDARY'], decline: [], source: 'end of turn with active secondaries (missions.ts missionDiscardRequest: Score / Hold, Discard then END_SCORING, End Turn)' },
  { id: 'PileInDialog', variant: 'board', title: 'Pile in', use: ['PILE_IN'], decline: ['SKIP_PILE_IN', 'END_PILE_IN'], source: 'FightPhase pile-in step' },
  { id: 'RapidIngressDialog', variant: 'choose', title: 'Rapid Ingress Available', use: ['USE_RAPID_INGRESS'], decline: ['DECLINE_RAPID_INGRESS'], source: "core stratagem offer at the end of the opponent's Movement phase (forms.ts rapidIngressRequest from the pending state, then rapidIngressPlacementRequest: a 'reinforcement' board move)" },
  { id: 'RollOffDialog', variant: 'dice', title: 'Roll-off', use: ['ROLL_OFF_FIRST_TURN', 'CHOOSE_DEPLOYMENT'], decline: [], source: 'pre-deployment / first-turn roll-off' },
  { id: 'ScatterDialog', variant: 'choose', title: 'Scatter!', use: ['USE_SCATTER'], decline: ['DECLINE_SCATTER'], source: 'Ork ability offer (MovementPhase)' },
  { id: 'SecondaryMissionReviewDialog', variant: 'choose', title: 'Secondary Missions Drawn', use: ['REPLACE_SECONDARY_MISSION'], decline: [], source: 'Command phase draw review (missions.ts secondaryReviewRequest: Replace this mission (1 CP) per drawn card, a free Continue the host dismisses)' },
  { id: 'ShootingPhaseSummaryDialog', variant: 'confirm', title: 'End Shooting phase?', use: ['END_SHOOTING'], decline: [], source: 'ShootingPhase end with a summary' },
  { id: 'StratagemDialog', variant: 'stratagem', title: 'Stratagem', use: ['USE_WINDOW_STRATAGEM', 'USE_REACTIVE_STRATAGEM'], decline: ['DECLINE_WINDOW_STRATAGEM', 'DECLINE_REACTIVE_STRATAGEM'], source: 'stratagem / event windows (phase_state.base._window_pending), the shooting reactive dialog' },
  { id: 'SweepingAdvanceDialog', variant: 'choose', title: 'Sweeping Advance', use: ['SWEEPING_ADVANCE'], decline: ['DECLINE_SWEEPING_ADVANCE'], source: 'FightPhase end-of-fight ability offer' },
  { id: 'TankShockDialog', variant: 'choose', title: 'Tank Shock', use: ['USE_TANK_SHOCK'], decline: ['DECLINE_TANK_SHOCK'], source: 'ChargePhase core stratagem offer' },
  { id: 'TankShockResultDialog', variant: 'dice', title: 'Tank Shock result', use: [], decline: [], source: 'ChargePhase TANK SHOCK result (acknowledge)' },
  { id: 'TemptingTargetDialog', variant: 'choose', title: 'A Tempting Target', use: ['RESOLVE_TEMPTING_TARGET'], decline: [], source: 'secondary interaction (opponent selects objective)' },
  { id: 'UnitSwitchConfirmDialog', variant: 'confirm', title: 'Switch unit?', use: [], decline: [], source: 'host UI (active unit change mid-action, no engine action)' },
];

/** 40k/dialogs scripts that are not decision dialogs (AI plan-maker tooling). */
export const NOT_DIALOGS: readonly string[] = ['PlanBrowserDialog', 'PlanSaveDialog'];

/** The dialog an engine action type answers (USE_X / DECLINE_X), or null. */
export function dialogForAction(type: string): DialogSpec | null {
  for (const d of DIALOGS) if (d.use.includes(type) || d.decline.includes(type)) return d;
  return null;
}

export const dialogById = (id: string): DialogSpec | null => DIALOGS.find((d) => d.id === id) ?? null;

/**
 * The other Godot dialogs (40k/scripts/*Dialog.gd; DialogConstants.gd and
 * DialogUtils.gd are helpers, not dialogs): setup / shooting / host dialogs a
 * player opens rather than reactive decisions. `builder` is the forms.ts /
 * prompt.ts function that makes the request; null = not ported, with why.
 */
export interface ScriptDialogSpec {
  id: string;
  variant: PromptVariant | 'panel';
  builder: string | null;
  note: string;
}

export const SCRIPT_DIALOGS: readonly ScriptDialogSpec[] = [
  { id: 'CharacterAttachDialog', variant: 'multi', builder: 'characterAttachRequest', note: 'ATTACH_CHARACTER_DEPLOYMENT (COMPOSITE_DEPLOY attach_data)' },
  { id: 'DeploymentTransportDialog', variant: 'choose', builder: null, note: 'unused in Godot: no script loads it, nor DeploymentTransportUI; deployment embarks go through TransportEmbarkDialog (DeploymentController._show_transport_embark_dialog)' },
  { id: 'DisembarkDialog', variant: 'confirm', builder: 'disembarkRequest', note: 'DISEMBARK_UNIT; the board places the models (CONFIRM_DISEMBARK)' },
  { id: 'FiringDeckDialog', variant: 'multi', builder: 'firingDeckRequest', note: 'not reached in Godot: ShootingPhase._compute_firing_deck_plan is always mode "auto" (the transport is loaned its embarked models\' guns on SELECT_SHOOTER, flags.firing_deck_weapons; the board assigns them). firingDeckRequest (FIRING_DECK_SELECT) stays for a dialog-mode plan' },
  { id: 'FormationsDeclarationDialog', variant: 'assign', builder: 'formationsRequest', note: 'the FORMATIONS phase offers' },
  { id: 'GameOverDialog', variant: 'confirm', builder: 'gameOverRequest', note: 'meta.game_ended / winner; host returns to its menu' },
  { id: 'NextWeaponDialog', variant: 'dice', builder: 'requestFromResult', note: 'sequential_pause: CONTINUE_SEQUENCE / COMPLETE_SHOOTING_FOR_UNIT' },
  { id: 'SaveLoadDialog', variant: 'panel', builder: 'mountSaveLoad', note: 'host storage; no engine action' },
  { id: 'TransportEmbarkDialog', variant: 'multi', builder: 'transportEmbarkRequest', note: 'EMBARK_UNITS_DEPLOYMENT (COMPOSITE_DEPLOY embark_data)' },
  { id: 'WeaponOrderDialog', variant: 'choose', builder: 'weaponOrderRequest', note: 'RESOLVE_WEAPON_SEQUENCE / CANCEL_WEAPON_ORDER after weapon_order_required' },
];

export const DIALOG_HELPERS: readonly string[] = ['DialogConstants', 'DialogUtils'];

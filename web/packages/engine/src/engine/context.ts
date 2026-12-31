// The engine context (plan §2.3 rule 5; port-inventory checklist 1.4, §5.1):
// everything Godot reached through autoload singletons and static variables
// that is not game state is handed to the engine here, explicitly. No module
// of the engine keeps a global; a context per game (or per simulation) also
// removes Godot's "process state leaks between games" category.
//
// What replaces what:
//   registry         PhaseManager.phase_classes (the phase handlers / rules registry)
//   hooks            core pipeline hook sites (CoreHooks); by default backed by `codex`
//   codex            every engine -> codex call site, typed (src/codex/hooks.ts)
//   turnEndingHooks  PhaseManager.register_turn_ending_hook registry
//   seats            AIPlayer.is_ai_player / NetworkManager.is_networked (flow that depends on seats, §6 N15)
//   options          platform knobs that must not depend on the platform (history size)
//   settings         SettingsService values that change rules (port-inventory §1.1)
//   data             read-only data tables (Phase 1.5 loaders fill it)
//   seeds            RulesEngine.RNGService seed factories (rng/seeds.ts, plan §2.3 rule 3)
//   logger           DebugLogger / print: never required for correctness
//   decider          AI/player decisions Godot takes inside an action (§6 N16), or null
//   windowDecider    AI stratagem-window decisions (BasePhase._ai_decide_window -> AIDecisionMaker
//                    .decide_window_stratagem): scripted from a bundle's ai_window_decisions for
//                    replay (src/engine/windows/decider.ts), the AI port in Phase 4
//   stratagemRules   rules queries the stratagem layer needs from items ported elsewhere
//                    (src/stratagems/deps.ts); missing ones throw UnportedRuleError
//   memo             per-context caches (LoS, weapon ids, OC; §5.1): never serialised
//   edition          GameConstants.edition: 11 only (plan §10.1)

import { GODOT_FAITHFUL } from './defects.ts';
import type { GodotDefectId } from './defects.ts';
import { CodexHooks } from '../codex/hooks.ts';
import type { HookEnv } from '../codex/hooks.ts';
import type { Change } from '../core/diff.ts';
import type { CoreHooks, EngineOptions, PhaseRegistry, SeatConfig, State, TurnEndingHook } from '../core/registry.ts';
import { onMovesEnded } from '../missions/primary/published.ts';
import { freeLeaders } from '../rules/free-leaders.ts';
import { SeedSource } from '../rng/seeds.ts';
import type { LeaderPairings, LeaderPairingsData } from '../data/leaders/pairings.ts';
import type { TerrainLayouts } from '../data/terrain/layouts.ts';
import type { DeploymentZones } from '../data/zones/deployment-zones.ts';
import type { MissionCardsData } from '../data/missions/missions.ts';
import type { AbilityTablesData } from '../data/abilities/tables.ts';
import type { LoadoutContext } from '../data/loadout/index.ts';
import type { StratagemTables } from '../stratagems/registry.ts';
import type { RulesServices } from '../phases/services.ts';
import type { StratagemRules } from '../stratagems/deps.ts';

/** SettingsService values that change rules (port-inventory §1.1, §6 N15). Everything else in SettingsService is UI. */
export interface EngineSettings {
  /** SettingsService.disable_vehicle_collision (unit_skips_collision: VEHICLE models ignore model collision). Default false. */
  disableVehicleCollision: boolean;
  /** SettingsService.auto_allocate_wounds ("Computer allocates wounds" for a human defender). Default false (SettingsService.gd:164). */
  autoAllocateWounds: boolean;
  /** Codex "offer" prompts suppressed (the offers_suppressed test policy, CustodesAbilities.gd:864 and the SM/SW copies, §5.1). */
  offersSuppressed: boolean;
  /**
   * The copied Godot defects this context reproduces (src/engine/defects.ts; read with godotDefect).
   * Absent = GODOT_FAITHFUL (every one). A game's own set comes from its meta.rules_profile.
   */
  godotDefects?: ReadonlySet<GodotDefectId>;
}

export const DEFAULT_SETTINGS: EngineSettings = Object.freeze({
  disableVehicleCollision: false,
  autoAllocateWounds: false,
  offersSuppressed: false,
  godotDefects: GODOT_FAITHFUL,
});

export const DEFAULT_OPTIONS: EngineOptions = Object.freeze({ maxHistoryEntries: 200 });

/**
 * `ctx.data`: read-only data tables (src/data loaders, checklist 1.5), one key
 * per table. Conventions:
 *   * camelCase key named after the table, the value the src/data class that
 *     loads it (or, where noted, its raw parsed data);
 *   * every key is optional: a reader whose table is absent behaves as Godot
 *     does without the file (documented at the reader), or throws when no such
 *     fallback exists — never guesses;
 *   * game state never lives here (it is per context, shared by every game the
 *     context runs, and never serialised); mission set-up data that Godot
 *     re-reads from files on load (layout objectives, zones) does.
 * New tables: add the key below with its type, Godot source and readers.
 */
export interface EngineDataTables {
  /**
   * LeaderPairingsLoader (data/leader_pairings: Datasheets + Datasheets_leader
   * CSVs). A LeaderPairings or its raw LeaderPairingsData. Read by
   * src/rules/attachments.ts (canonical can_lead keywords); absent = the
   * loader found no files (no canonical keywords).
   */
  readonly leaderPairings?: LeaderPairings | LeaderPairingsData;
  /**
   * TerrainManager's layout files (data/terrain_layouts). Read by
   * src/missions/objectives.ts (layout_objectives of board.terrain_layout);
   * absent = no layout objectives (falls back to deploymentZones).
   */
  readonly terrainLayouts?: TerrainLayouts;
  /**
   * DeploymentZoneData (data/deployment_zones). Read by src/missions
   * (objective set-up fallback, zone helpers); needed only when objectives must
   * be set up without layout objectives (throws then if absent).
   */
  readonly deploymentZones?: DeploymentZones;
  /**
   * PrimaryMissionData11e + SecondaryMissionData (+ MissionData) post-load dump
   * (src/data/generated/missions-cards.json, MissionCardsData). Read by
   * src/missions/{secondary,primary} through secondaryCards / primaryCards
   * (throws when absent: Godot always has the tables).
   */
  readonly missionCards?: MissionCardsData;
  /**
   * FactionStratagemLoader + StratagemManager core registry
   * (generated/stratagems-faction.json, stratagems-core.json). Read by
   * src/stratagems (stratagemTables); required there (throws if absent).
   */
  readonly stratagems?: StratagemTables;
  /**
   * UnitAbilityManager.ABILITY_EFFECTS + EffectPrimitives constants
   * (generated/abilities-tables.json). Read by src/abilities (abilityTables);
   * required there (throws if absent).
   */
  readonly abilityTables?: AbilityTablesData;
  /**
   * UnitLoadoutResolver + RulesEngine.WEAPON_PROFILES (generated/loadout-index.json,
   * loadout-legacy-weapons.json): the LoadoutContext that get_unit_weapons /
   * get_weapon_profile read. Read by src/replay/godot-ui-effects.ts; attack
   * callers pass it to createAttackEnv from here.
   */
  readonly loadout?: LoadoutContext;
}

/** ctx.data: the documented tables (EngineDataTables) plus any table not documented yet. */
export interface EngineData extends EngineDataTables {
  readonly [table: string]: unknown;
}

/**
 * A log line, or a thunk producing it (perf M5: deferred formatting). The
 * text is the same either way; a thunk is formatted only when a logger keeps
 * the line, so SILENT_LOGGER (the default) never builds it. Every line is still
 * logged: only WHEN it is formatted changes. A thunk must read values that do
 * not change before it runs (primitives, or objects formatted eagerly).
 */
export type LogMessage = string | (() => string);

/** The text of a LogMessage. */
export function logText(message: LogMessage): string {
  return typeof message === 'function' ? message() : message;
}

export interface Logger {
  debug(message: LogMessage, data?: unknown): void;
  info(message: LogMessage, data?: unknown): void;
  warn(message: LogMessage, data?: unknown): void;
  error(message: LogMessage, data?: unknown): void;
}

/** What a logger implementation receives: always the formatted string (createContext wraps it with textLogger). */
export interface TextLogger {
  debug(message: string, data?: unknown): void;
  info(message: string, data?: unknown): void;
  warn(message: string, data?: unknown): void;
  error(message: string, data?: unknown): void;
}

const noop = (): void => {};
export const SILENT_LOGGER: Logger = Object.freeze({ debug: noop, info: noop, warn: noop, error: noop });

const textLoggers = new WeakMap<object, Logger>();

/**
 * A Logger over an implementation that takes strings: thunks are formatted
 * before the call, so the implementation sees exactly the text it saw before
 * (createContext applies it to `parts.logger`). SILENT_LOGGER stays as is.
 */
export function textLogger(impl: TextLogger | Logger): Logger {
  if (impl === SILENT_LOGGER) return SILENT_LOGGER;
  const known = textLoggers.get(impl);
  if (known !== undefined) return known;
  const t = impl as TextLogger;
  const out: Logger = {
    debug: (m, d) => (d === undefined ? t.debug(logText(m)) : t.debug(logText(m), d)),
    info: (m, d) => (d === undefined ? t.info(logText(m)) : t.info(logText(m), d)),
    warn: (m, d) => (d === undefined ? t.warn(logText(m)) : t.warn(logText(m), d)),
    error: (m, d) => (d === undefined ? t.error(logText(m)) : t.error(logText(m), d)),
  };
  textLoggers.set(impl, out);
  textLoggers.set(out, out);
  return out;
}

/**
 * A decision Godot takes inside an action without recording it (window
 * stratagems, disembark positions, reactive moves, melee auto-assign: §6 N16).
 * Phase 2 feeds recorded decisions back through a scripted decider; Phase 4
 * plugs in the AI.
 */
export interface DecisionRequest {
  kind: string;
  player: number;
  data: { [key: string]: unknown };
}

export interface Decider {
  decide(state: State, request: DecisionRequest): unknown;
}

/** The window a WindowDecider answers (BasePhase._ai_decide_window's arguments). */
export interface WindowRequest {
  player: number;
  window_id: string;
  /** GameStateData.Phase int of the phase that opened the window (BasePhase.phase_type). */
  phase_type: number;
  ctx: { [key: string]: unknown };
}

/** AIDecisionMaker.decide_window_stratagem's answer: {use: false} or {use, stratagem_id, target_unit_id, context?, reason?}. */
export interface WindowDecision {
  use: boolean;
  stratagem_id?: string;
  target_unit_id?: string;
  context?: { [key: string]: unknown };
  [key: string]: unknown;
}

/** Answers stratagem windows for AI seats (ctx.seats.isAi(player)). */
export interface WindowDecider {
  decide(window: WindowRequest, offers: ReadonlyArray<{ [key: string]: unknown }>, state: State): WindowDecision;
}

export interface EngineContext {
  registry: PhaseRegistry;
  hooks: CoreHooks;
  codex: CodexHooks;
  turnEndingHooks: readonly TurnEndingHook[];
  seats: SeatConfig;
  options: EngineOptions;
  settings: EngineSettings;
  data: EngineData;
  seeds: SeedSource;
  logger: Logger;
  decider: Decider | null;
  /** AI stratagem-window decisions; null: an AI seat's window throws UnportedRuleError (Phase 4 AI). */
  windowDecider: WindowDecider | null;
  /** Rules queries of not-yet-ported items for the stratagem layer (src/stratagems/deps.ts), by Godot name. */
  stratagemRules: Partial<StratagemRules>;
  memo: Map<string, unknown>;
  /**
   * Not-yet-ported Godot managers the setup phases call (CharacterAttachmentManager,
   * TransportManager, FactionAbilityManager: checklist 2.5 / 2.8). Partial: anything
   * missing falls back to src/phases/services.ts defaults, which throw
   * UnportedRuleError when a game actually needs them.
   */
  services: Partial<RulesServices>;
  /** GameConstants.edition. The JS engine is 11th edition only (plan §10.1). */
  readonly edition: 11;
}

/** GameStateData.Phase names as Godot's `str(Phase.find_key(p)).capitalize()` gives them (BasePhase.gd:247). */
const PHASE_NAMES = ['Formations', 'Deployment', 'Redeployment', 'Roll Off', 'Scout', 'Scout Moves', 'Command', 'Movement', 'Shooting', 'Charge', 'Fight', 'Scoring', 'Morale', 'First Turn Rolloff'];

/**
 * The core pipeline's hook sites, backed by the codex registry. With no codex
 * implementation registered each returns no changes, so the pipeline behaves
 * exactly as with no hooks at all.
 *   onPhaseExit       PhaseManager.gd:141 CustodesEnhancements.resolve_superior_creation (host rolls; diffs)
 *   onPhaseTransition PhaseManager.gd:159-170 on_phase_transition × 7 codex modules
 *   onActionApplied   BasePhase.gd:247 SMCodex11e.on_action_applied (MORTIS SNARES)
 */
export function coreHooksFromCodex(codex: CodexHooks): CoreHooks {
  return {
    onPhaseExit(ctx, state, _from, _to, tx): Change[] | void {
      freeLeaders(ctx, state, Object.keys((state.units ?? {}) as object), 'phase_exit', tx); // GODOT DEFECT LEADER-LEFT-BEHIND: whatever killed the unit
      if (!codex.has('resolve_superior_creation')) return;
      const env: HookEnv = { ctx, state };
      const r = codex.first('resolve_superior_creation', env) as { diffs?: Change[] } | undefined;
      return Array.isArray(r?.diffs) ? r.diffs : undefined;
    },
    onPhaseTransition(ctx, state, from, to, tx): Change[] | void {
      if (!codex.has('on_phase_transition')) return;
      // Each module's in-place expiry sees the previous module's (PhaseManager.gd:160-174).
      codex.eachApplied('on_phase_transition', { ctx, state }, (d) => tx.apply('phase_transition', d), from, to);
    },
    onActionApplied(ctx, state, phase, tx): Change[] | void {
      tx.apply('action_hook', onMovesEnded(ctx, state, tx)); // GODOT DEFECT MISSION-CARDS fixed: 16.01, Surveil the Foe
      if (!codex.has('on_action_applied')) return;
      return codex.concat('on_action_applied', { ctx, state }, PHASE_NAMES[phase] ?? String(phase)) as Change[];
    },
  };
}

export interface ContextParts extends Partial<Omit<EngineContext, 'edition' | 'options' | 'settings'>> {
  registry: PhaseRegistry;
  options?: Partial<EngineOptions>;
  settings?: Partial<EngineSettings>;
}

/**
 * Build a context. Anything not given gets a neutral default: an empty codex
 * registry (every hook a no-op), no turn-ending hooks, human seats, offline,
 * Godot's default settings, no data, a SeedSource with no seed (it throws if
 * asked for a fresh one: inject `seeds`), a silent logger, no decider.
 * `hooks` given explicitly override the codex-backed ones key by key.
 */
export function createContext(parts: ContextParts): EngineContext {
  const codex = parts.codex ?? new CodexHooks();
  return {
    registry: parts.registry,
    hooks: { ...coreHooksFromCodex(codex), ...(parts.hooks ?? {}) },
    codex,
    turnEndingHooks: parts.turnEndingHooks ?? [],
    seats: parts.seats ?? { isAi: () => false, networked: false },
    options: { ...DEFAULT_OPTIONS, ...(parts.options ?? {}) },
    settings: { ...DEFAULT_SETTINGS, ...(parts.settings ?? {}) },
    data: parts.data ?? {},
    seeds: parts.seeds ?? new SeedSource(),
    logger: parts.logger ? textLogger(parts.logger) : SILENT_LOGGER,
    decider: parts.decider ?? null,
    windowDecider: parts.windowDecider ?? null,
    stratagemRules: parts.stratagemRules ?? {},
    memo: parts.memo ?? new Map(),
    services: parts.services ?? {},
    edition: 11,
  };
}

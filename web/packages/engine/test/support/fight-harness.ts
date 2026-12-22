// A minimal live game for the Fight phase Godot-test ports: the state the
// Godot tests build (units on a bare board, meta.phase = FIGHT), the real
// engine context (registry, stratagem / ability tables, loadout resolver,
// mission core listeners), and helpers that mirror how the tests poke the
// FightPhase instance (`fp.<member>`, `fp._validate_*`, `fp.execute_action`).
import { createContext } from '../../src/engine/context.ts';
import type { EngineContext } from '../../src/engine/context.ts';
import type { Action, State } from '../../src/core/registry.ts';
import { dispatch, startPhase } from '../../src/core/pipeline.ts';
import type { DispatchResult } from '../../src/core/pipeline.ts';
import { Tx } from '../../src/core/tx.ts';
import { engineRegistry } from '../../src/replay/registry.ts';
import { engineDataTables } from '../../src/replay/engine-data.ts';
import { nodeLoadoutContext } from '../../src/replay/godot-ui-effects.ts';
import { liveStratagemRules } from '../../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../../src/missions/hooks.ts';
import { SeedSource } from '../../src/rng/seeds.ts';
import { Phase } from '../../src/state/schema.ts';
import { FightRt, SPEC, fightAvailableActionsFor } from '../../src/phases/fight/index.ts';
import { readFileSync } from 'node:fs';
import { GENERATED_DIR } from '../../src/data/build.ts';
import { DeploymentZones } from '../../src/data/zones/deployment-zones.ts';
import type { DeploymentZoneFiles } from '../../src/data/zones/deployment-zones.ts';

let zones: DeploymentZones | null = null;
const deploymentZones = (): DeploymentZones => (zones ??= new DeploymentZones(JSON.parse(readFileSync(GENERATED_DIR + 'zones-deployment.json', 'utf8')) as DeploymentZoneFiles));
import type { FightLocal } from '../../src/phases/state.generated.ts';

export type Obj = { [key: string]: any };

export interface FightGame {
  ctx: EngineContext;
  state: State;
  /** phase_state.fight (the FightPhase members), live. */
  fp(): FightLocal;
  /** Mutate the members as a Godot test does (`fp.x = …`). */
  setFp(f: (L: FightLocal) => void): void;
  /** fp.execute_action(action): Godot's result dict (success + result fields). */
  exec(action: Action): Obj;
  /** fp.validate_action(action) */
  validate(action: Action): { valid: boolean; errors?: string[] };
  /** A throwaway working copy for calling one phase function (`fp._validate_pile_in` …). */
  rt(): FightRt;
  /** Call phase functions on a live working copy (writes flushed), like a Godot test calling fp._x(). */
  live<T>(f: (rt: FightRt) => T): T;
  available(): Obj[];
  /** dispatch results kept for assertions on events / batches */
  last: DispatchResult | null;
}

export interface FightGameOptions {
  activePlayer?: number;
  battleRound?: number;
  cp?: [number, number];
  /** seats that are AI (default: none — both human, as Godot's headless tests without AIPlayer) */
  ai?: number[];
  autoAllocateWounds?: boolean;
  testSeed?: number;
  objectives?: Obj[];
  factions?: Obj;
}

export function fightGame(units: Obj, opts: FightGameOptions = {}): FightGame {
  const ai = new Set(opts.ai ?? []);
  const state: State = {
    meta: { game_id: '', deployment_type: 'hammer_anvil', turn_number: 1, battle_round: opts.battleRound ?? 1, active_player: opts.activePlayer ?? 1, phase: Phase.FIGHT, created_at: 0, version: '1.1.0' },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: opts.objectives ?? [], terrain: [], terrain_features: [] },
    units: structuredClone(units),
    players: {
      '1': { cp: opts.cp?.[0] ?? 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
      '2': { cp: opts.cp?.[1] ?? 3, vp: 0, primary_vp: 0, secondary_vp: 0, bonus_cp_gained_this_round: 0 },
    },
    factions: opts.factions ?? {},
    phase_state: {},
    phase_log: [],
    history: [],
  };
  const ctx = createContext({
    registry: engineRegistry(),
    seats: { isAi: (p: number) => ai.has(p), networked: false },
    seeds: new SeedSource({ testModeSeed: opts.testSeed ?? 4242, counter: 0 }),
    data: { ...engineDataTables(), loadout: nodeLoadoutContext(), deploymentZones: deploymentZones() },
    hooks: missionCoreHooks(),
    settings: { autoAllocateWounds: opts.autoAllocateWounds ?? false },
  });
  ctx.stratagemRules = liveStratagemRules(ctx);
  startPhase(ctx, state);
  const g: FightGame = {
    ctx,
    state,
    last: null,
    fp: () => state.phase_state.fight as FightLocal,
    setFp(f) {
      f(state.phase_state.fight as FightLocal);
    },
    exec(action) {
      const r = dispatch(ctx, state, structuredClone(action));
      g.last = r;
      return { success: r.success, error: r.error, errors: r.errors, ...(r.result ?? {}) };
    },
    validate(action) {
      return ctx.registry.get(Phase.FIGHT)!.validate(ctx, state, action);
    },
    rt() {
      const rt = new FightRt(ctx, state, new Tx(state), SPEC);
      rt.dead = true;
      return rt;
    },
    live(f) {
      const rt = new FightRt(ctx, state, new Tx(state), SPEC);
      const r = f(rt);
      rt.flush();
      return r;
    },
    available: () => fightAvailableActionsFor(ctx, state),
  };
  return g;
}

/** A one-model infantry unit on a 25 mm round base. */
export function infantry(id: string, owner: number, x: number, y: number, flags: Obj = {}, extra: Obj = {}): Obj {
  return {
    id,
    owner,
    status: 2,
    flags,
    meta: { name: extra.name ?? id, keywords: extra.keywords ?? ['INFANTRY'], abilities: extra.abilities ?? [], stats: { move: 6, toughness: 4, save: 4, wounds: 1, ...(extra.stats ?? {}) }, weapons: extra.weapons ?? [] },
    models: [{ id: extra.modelId ?? `${id}_m0`, alive: true, wounds: 1, current_wounds: 1, base_mm: 25, base_type: 'circular', position: { x, y } }],
    ...(extra.unit ?? {}),
  };
}

// A synthetic mini-game on the REAL engine pipeline, for testing and
// benchmarking the simulator before the battle phases (Y2-Y6) and the AI
// driver (AI4) land. It is not 40k: it only has to be a game whose outcome
// depends on decisions and dice, that ends through the real phase machine.
//
//   setup      the engine's real setup handlers (formations, roll-offs,
//              deployment, redeployment, scout); units start deployed
//   COMMAND    +1 CP on entry, completes itself (deferred completion)
//   MOVEMENT   MINI_MOVE a unit to "objective" (scores, but is easy to hit) or
//              "cover" (hard to hit); END_MOVEMENT
//   SHOOTING   MINI_SHOOT: 2 dice per alive model, hits on 3+ / 4+ / 5+
//              (target on objective / in the open / in cover), each hit
//              removes one wound; END_SHOOTING. Dice come from ctx.seeds
//              (forAction), i.e. the play-out's keyed dice stream
//   CHARGE     auto-skipped on entry (complete: 'now')
//   FIGHT      auto-skipped on entry (complete: 'now')
//   SCORING    END_SCORING: VP += alive units on the objective (max 3); the
//              turn passes; after the second player's turn the battle round
//              advances. The engine ends the game after round 5 (the real
//              SCORING completion -> handleGameEnd, winner on VP)

import { createContext, PhaseRegistry } from '@w40k/engine/core';
import type { Action, Change, EngineContext, PhaseHandler, State, Validation } from '@w40k/engine/core';
import { Phase, UnitStatus } from '@w40k/engine/state';
import {
  SETUP_PHASE_HANDLERS,
  deploymentAvailableActions,
  firstTurnAvailableActions,
  formationsAvailableActions,
  rollOffAvailableActions,
} from '@w40k/engine/phases/setup';
import type { JsonValue } from '../json.ts';
import type { Policy, SeatPolicies } from '../policy.ts';
import { firstLegalPolicy, randomPolicy } from '../policy.ts';
import type { Scenario } from '../scenario.ts';
import type { KeyedSeedSource } from '../seeds.ts';
import { isUnitDestroyed } from '../metrics.ts';

// Engine state is untyped JSON (core State is { [key: string]: any } too).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Dict = { [k: string]: any };

export const MINI_POSITIONS = ['objective', 'open', 'cover'] as const;
export type MiniPosition = (typeof MINI_POSITIONS)[number];
const HIT_ON: Record<MiniPosition, number> = { objective: 3, open: 4, cover: 5 };
const MAX_SCORING_UNITS = 3;

interface MiniLocal {
  done: boolean;
  moved: string[];
  shot: string[];
}

function local(state: State): MiniLocal {
  const l = state.phase_state?.mini as MiniLocal | undefined;
  return l ?? { done: false, moved: [], shot: [] };
}

const freshLocal = (): Change => ({ op: 'set', path: 'phase_state.mini', value: { done: false, moved: [], shot: [] } });
const ap = (state: State): number => Number(state.meta.active_player);
const units = (state: State): Record<string, Dict> => (state.units ?? {}) as Record<string, Dict>;
export const positionOf = (u: Dict): MiniPosition => (u.flags?.mini_position as MiniPosition | undefined) ?? 'open';

function aliveUnits(state: State, player: number): string[] {
  return Object.keys(units(state)).filter((id) => Number(units(state)[id].owner) === player && !isUnitDestroyed(units(state)[id]));
}

function invalid(...errors: string[]): Validation {
  return { valid: false, errors };
}

function endAction(phase: number, type: string): Pick<PhaseHandler, 'shouldComplete'> & { validateEnd(a: Action): Validation | null; processEnd(): Change[] } {
  return {
    shouldComplete: (_ctx, state) => Number(state.meta.phase) === phase && local(state).done === true,
    validateEnd: (a) => (a.type === type ? { valid: true } : null),
    processEnd: () => [{ op: 'set', path: 'phase_state.mini.done', value: true }],
  };
}

const commandPhase: PhaseHandler = {
  phase: Phase.COMMAND,
  actionTypes: new Set<string>(),
  enter(_ctx, state) {
    const p = ap(state);
    const cp = Number(state.players?.[String(p)]?.cp ?? 0);
    return { changes: [freshLocal(), { op: 'set', path: `players.${p}.cp`, value: cp + 1 }], complete: 'deferred' };
  },
  validate: () => invalid('COMMAND has no actions in the mini game'),
  process: () => ({ success: false, error: 'COMMAND has no actions in the mini game' }),
};

const moveEnd = endAction(Phase.MOVEMENT, 'END_MOVEMENT');
const movementPhase: PhaseHandler = {
  phase: Phase.MOVEMENT,
  actionTypes: new Set(['MINI_MOVE', 'END_MOVEMENT']),
  enter: () => ({ changes: [freshLocal()] }),
  validate(_ctx, state, a) {
    const end = moveEnd.validateEnd(a);
    if (end) return end;
    const id = String(a.unit_id ?? '');
    const u = units(state)[id];
    if (u === undefined) return invalid(`no unit ${id}`);
    if (Number(u.owner) !== ap(state)) return invalid(`${id} is not the active player's`);
    if (isUnitDestroyed(u)) return invalid(`${id} is destroyed`);
    if (local(state).moved.includes(id)) return invalid(`${id} already moved`);
    if (!MINI_POSITIONS.includes(a.to as MiniPosition)) return invalid(`bad destination ${String(a.to)}`);
    return { valid: true };
  },
  process(_ctx, state, a) {
    if (a.type === 'END_MOVEMENT') return { success: true, changes: moveEnd.processEnd(), log_text: 'End movement' };
    const id = String(a.unit_id);
    return {
      success: true,
      changes: [
        { op: 'set', path: `units.${id}.flags.mini_position`, value: a.to },
        { op: 'set', path: 'phase_state.mini.moved', value: [...local(state).moved, id] },
      ],
      log_text: `${id} -> ${String(a.to)}`,
    };
  },
  shouldComplete: moveEnd.shouldComplete,
};

const shootEnd = endAction(Phase.SHOOTING, 'END_SHOOTING');
const shootingPhase: PhaseHandler = {
  phase: Phase.SHOOTING,
  actionTypes: new Set(['MINI_SHOOT', 'END_SHOOTING']),
  enter: () => ({ changes: [freshLocal()] }),
  validate(_ctx, state, a) {
    const end = shootEnd.validateEnd(a);
    if (end) return end;
    const id = String(a.unit_id ?? '');
    const tid = String(a.target_id ?? '');
    const u = units(state)[id];
    const t = units(state)[tid];
    if (u === undefined || t === undefined) return invalid(`no unit ${u === undefined ? id : tid}`);
    if (Number(u.owner) !== ap(state)) return invalid(`${id} is not the active player's`);
    if (Number(t.owner) === ap(state)) return invalid(`${tid} is friendly`);
    if (isUnitDestroyed(u) || isUnitDestroyed(t)) return invalid('shooter or target destroyed');
    if (local(state).shot.includes(id)) return invalid(`${id} already shot`);
    return { valid: true };
  },
  process(ctx, state, a) {
    if (a.type === 'END_SHOOTING') return { success: true, changes: shootEnd.processEnd(), log_text: 'End shooting' };
    const id = String(a.unit_id);
    const tid = String(a.target_id);
    const shooter = units(state)[id];
    const target = units(state)[tid];
    const shots = 2 * (shooter.models as Dict[]).filter((m) => m.alive !== false).length;
    const need = HIT_ON[positionOf(target)];
    const rng = ctx.seeds.forAction(a as { payload?: unknown });
    const dice = rng.rollD6(shots);
    let hits = dice.filter((d) => d >= need).length;
    const changes: Change[] = [];
    const models = target.models as Dict[];
    for (let i = 0; i < models.length && hits > 0; i++) {
      if (models[i].alive === false) continue;
      let w = Number(models[i].current_wounds);
      while (w > 0 && hits > 0) { w -= 1; hits -= 1; }
      changes.push({ op: 'set', path: `units.${tid}.models.${i}.current_wounds`, value: w });
      if (w === 0) changes.push({ op: 'set', path: `units.${tid}.models.${i}.alive`, value: false });
    }
    changes.push({ op: 'set', path: 'phase_state.mini.shot', value: [...local(state).shot, id] });
    return { success: true, changes, dice: [{ context: 'mini_hit', rolls: dice, need }], log_text: `${id} shoots ${tid}: ${dice.join(',')} (${need}+)` };
  },
  shouldComplete: shootEnd.shouldComplete,
};

const skipPhase = (phase: number): PhaseHandler => ({
  phase,
  actionTypes: new Set<string>(),
  enter: () => ({ complete: 'now' }),
  validate: () => invalid('skipped in the mini game'),
  process: () => ({ success: false, error: 'skipped in the mini game' }),
});

const scoringPhase: PhaseHandler = {
  phase: Phase.SCORING,
  actionTypes: new Set(['END_SCORING']),
  enter: () => ({ changes: [freshLocal()] }),
  validate: (_ctx, _state, a) => (a.type === 'END_SCORING' ? { valid: true } : invalid(`unknown ${a.type}`)),
  process(_ctx, state) {
    const p = ap(state);
    const scoring = aliveUnits(state, p).filter((id) => positionOf(units(state)[id]) === 'objective').length;
    const vp = Number(state.players?.[String(p)]?.vp ?? 0) + Math.min(MAX_SCORING_UNITS, scoring);
    const ftp = Number(state.meta.first_turn_player ?? 1);
    const round = Number(state.meta.battle_round ?? 1);
    return {
      success: true,
      changes: [
        { op: 'set', path: `players.${p}.vp`, value: vp },
        { op: 'set', path: 'meta.active_player', value: 3 - p },
        { op: 'set', path: 'meta.battle_round', value: p === ftp ? round : round + 1 },
        { op: 'set', path: 'phase_state.mini.done', value: true },
      ],
      log_text: `Player ${p} scores ${Math.min(MAX_SCORING_UNITS, scoring)}`,
    };
  },
  shouldComplete: (_ctx, state) => local(state).done === true,
};

export const MINI_PHASE_HANDLERS: readonly PhaseHandler[] = [commandPhase, movementPhase, shootingPhase, skipPhase(Phase.CHARGE), skipPhase(Phase.FIGHT), scoringPhase];

export function miniRegistry(): PhaseRegistry {
  return new PhaseRegistry([...SETUP_PHASE_HANDLERS, ...MINI_PHASE_HANDLERS]);
}

/** Legal actions of the mini game (setup phases through the engine's own available-actions queries). */
export function miniLegalActions(ctx: EngineContext, state: State, player: number): Action[] {
  const phase = Number(state.meta.phase);
  const out: Action[] = [];
  switch (phase) {
    case Phase.FORMATIONS:
      return formationsAvailableActions(ctx, state) as Action[];
    case Phase.ROLL_OFF:
      return rollOffAvailableActions(state) as Action[];
    case Phase.DEPLOYMENT:
      return deploymentAvailableActions(state) as Action[];
    case Phase.FIRST_TURN_ROLLOFF:
      return firstTurnAvailableActions(state) as Action[];
    case Phase.MOVEMENT: {
      const moved = local(state).moved;
      for (const id of aliveUnits(state, player)) {
        if (moved.includes(id)) continue;
        for (const to of MINI_POSITIONS) if (to !== positionOf(units(state)[id])) out.push({ type: 'MINI_MOVE', unit_id: id, to });
      }
      out.push({ type: 'END_MOVEMENT' });
      return out;
    }
    case Phase.SHOOTING: {
      const shot = local(state).shot;
      const enemies = aliveUnits(state, 3 - player);
      for (const id of aliveUnits(state, player)) {
        if (shot.includes(id)) continue;
        for (const t of enemies) out.push({ type: 'MINI_SHOOT', unit_id: id, target_id: t });
      }
      out.push({ type: 'END_SHOOTING' });
      return out;
    }
    case Phase.SCORING:
      return [{ type: 'END_SCORING' }];
    default:
      return out;
  }
}

/** Sensible play: everyone onto the objective, shoot the biggest enemy unit on the objective (else the biggest). */
export function greedyMiniPolicy(id = 'greedy'): Policy {
  const first = firstLegalPolicy();
  return {
    id,
    decide(view) {
      const state = view.state;
      const phase = Number(state.meta.phase);
      if (phase === Phase.MOVEMENT) {
        const moved = local(state).moved;
        const todo = aliveUnits(state, view.player).find((u) => !moved.includes(u) && positionOf(units(state)[u]) !== 'objective');
        return todo ? { type: 'MINI_MOVE', unit_id: todo, to: 'objective' } : { type: 'END_MOVEMENT' };
      }
      if (phase === Phase.SHOOTING) {
        const shooter = aliveUnits(state, view.player).find((u) => !local(state).shot.includes(u));
        const enemies = aliveUnits(state, 3 - view.player);
        if (!shooter || enemies.length === 0) return { type: 'END_SHOOTING' };
        const size = (u: string): number => (units(state)[u].models as Dict[]).filter((m) => m.alive !== false).length;
        const score = (u: string): number => (positionOf(units(state)[u]) === 'objective' ? 100 : 0) + size(u);
        const target = enemies.reduce((best, u) => (score(u) > score(best) ? u : best), enemies[0]);
        return { type: 'MINI_SHOOT', unit_id: shooter, target_id: target };
      }
      return first.decide(view);
    },
  };
}

export type MiniPolicyKind = 'random' | 'first' | 'greedy';

function makePolicy(kind: unknown): Policy {
  switch (kind ?? 'random') {
    case 'random':
      return randomPolicy();
    case 'first':
      return firstLegalPolicy();
    case 'greedy':
      return greedyMiniPolicy();
    default:
      throw new Error(`unknown mini policy ${String(kind)}`);
  }
}

/** Policy spec: "random" | "first" | "greedy" for both seats, or {"1": kind, "2": kind}. */
export function miniPolicies(spec: JsonValue | undefined): SeatPolicies {
  if (spec !== null && typeof spec === 'object' && !Array.isArray(spec)) return { 1: makePolicy(spec['1']), 2: makePolicy(spec['2']) };
  return { 1: makePolicy(spec), 2: makePolicy(spec) };
}

export function createMiniScenario(): Scenario {
  return {
    id: 'mini',
    createContext(seeds: KeyedSeedSource): EngineContext {
      return createContext({ registry: miniRegistry(), seeds, seats: { isAi: () => true, networked: false } });
    },
    createPolicies: (spec) => miniPolicies(spec),
    legalActions: miniLegalActions,
    actor(_ctx, state) {
      // The roll-off winner makes the deployment choice.
      if (Number(state.meta.phase) === Phase.ROLL_OFF) {
        const a = rollOffAvailableActions(state)[0] as Dict | undefined;
        if (a && a.type === 'CHOOSE_DEPLOYMENT' && (a.player === 1 || a.player === 2)) return a.player;
      }
      return ap(state);
    },
  };
}

export interface MiniStateOptions {
  unitsPerSide?: number;
  modelsPerUnit?: number;
  woundsPerModel?: number;
  /** 'setup' (FORMATIONS, not entered: run with startPhase) or 'movement' (round 1, player 1's MOVEMENT, entered). */
  start?: 'setup' | 'movement';
}

/** A mini-game state. */
export function miniState(o: MiniStateOptions = {}): State {
  const per = o.unitsPerSide ?? 3;
  const models = o.modelsPerUnit ?? 5;
  const wounds = o.woundsPerModel ?? 1;
  const us: Record<string, Dict> = {};
  for (const owner of [1, 2]) {
    for (let i = 0; i < per; i++) {
      const id = `U${owner}_${i}`;
      us[id] = {
        id,
        owner,
        status: UnitStatus.DEPLOYED,
        meta: { name: id, display_name: id, keywords: ['INFANTRY'], stats: {}, points: 100 + 10 * i },
        models: Array.from({ length: models }, (_, m) => ({
          id: `m${m + 1}`,
          wounds,
          current_wounds: wounds,
          base_mm: 32,
          position: { x: 200 + 60 * i + 10 * m, y: owner === 1 ? 200 : 2200 },
          alive: true,
          status_effects: [],
        })),
        flags: { mini_position: 'cover' },
      };
    }
  }
  const movement = o.start === 'movement';
  return {
    meta: {
      game_id: 'mini',
      turn_number: 1,
      battle_round: 1,
      active_player: 1,
      phase: movement ? Phase.MOVEMENT : Phase.FORMATIONS,
      first_turn_player: 1,
      // Both formations already confirmed: FORMATIONS completes on entry (the
      // engine's own formations query offers reserve declarations that its
      // validator then rejects for these point-less units, as Godot does).
      formations_p1_confirmed: true,
      formations_p2_confirmed: true,
      created_at: 0,
      version: '1.1.0',
    },
    board: { size: { width: 44, height: 60 }, deployment_zones: [], objectives: [], terrain: [], terrain_features: [] },
    units: us,
    players: { '1': { cp: 0, vp: 0 }, '2': { cp: 0, vp: 0 } },
    factions: {},
    phase_log: [],
    history: [],
    phase_state: movement ? { mini: { done: false, moved: [], shot: [] } } : {},
  };
}

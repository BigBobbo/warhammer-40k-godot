// The Combat Calc's live table -> an engine game state, and the board view of
// it (one board for the calc, the game and the what-if: .llm/one-board-plan.md
// S2). Moved from @w40k/whatif (calc-table.ts, which re-exports it): the calc's
// board-plan tokens + its army lists -> an engine game state.
//
// The calc hands over plain data it already has (CalcLiveTable): per side,
// the army in the Godot army format (its own adapter armyToGame), which game
// units each combat unit (token) is made of (rosterToGame keys units in roster
// order: the calc maps roster index -> game id), and, per placed token, the
// models as the board draws them (centre, facing, offsets from tokenModels).
// The adapter never re-derives formations, so the engine sees exactly the
// models the player sees.
//
// Mapping (calc -> engine):
//   token x, y, model dx, dy (inches, origin top-left, y down, 44 x 60)  -> model.position px (x 40)
//   rot (degrees, clockwise on screen)                                    -> model.rotation (radians, same sense)
//   oval / rectangular bases: the calc runs a base's LONG axis along the token's x (board.mjs footprint);
//   the engine runs base_dimensions.length along local x (geometry/bases.ts makeShape), and the Godot
//   army format often has length < width (bikes: {length: 52, width: 90}). Such models get +90° so the
//   footprint is the one the calc drew (else a row of bikes the calc keeps within 9" breaks 03.03 in the engine).
//   one token = bodyguard + leaders (one calc combat unit)                -> separate engine units, leaders attached_to
//   models the board no longer draws (lost)                               -> the last engine models of that unit: alive false
//   token.in (embarked)                                                   -> embarked_in + transport_data.embarked_units
//   no token, not out                                                     -> IN_RESERVES
//   lv.out (not in this game)                                             -> removed
//   lv.shock                                                              -> flags.battle_shocked
// The state starts at the COMMAND phase of `round` for the active side, NOT
// entered yet: play-outs from it run with startPhase (the engine enters it).

import type { State } from '@w40k/engine/core';
import type { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { newGameState } from '@w40k/engine/phases/setup';
import { PX_PER_INCH, Phase, UnitStatus } from '@w40k/engine/state';
import { buildObjectives } from '@w40k/engine/missions';
import { boardView } from './view.ts';
import type { BoardView, ViewOptions } from './view.ts';

type Side = 'A' | 'B';
type Dict = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface CalcTokenModel {
  /** Offset from the token centre, inches, facing applied (the calc's tokenModels). */
  dx: number;
  dy: number;
  /** Datasheet name of the member this model belongs to. */
  label: string;
  leader: boolean;
  /** Facing, degrees clockwise (rotateFormation). */
  rot?: number;
}

export interface CalcToken {
  x: number;
  y: number;
  rot?: number;
  /** Embarked: the token key of the transport. */
  in?: string;
  /** The models as drawn (alive ones only). Required for a token on the table. */
  models?: CalcTokenModel[];
}

export interface CalcLiveSide {
  /** 1 or 2: the engine player of this side. */
  player: 1 | 2;
  /** The army in the Godot army format (calc adapter armyToGame(army).game). */
  army: Dict;
  /** Every combat unit: its token key (cu.key) and its members' game unit ids (roster order -> rosterToGame keys). */
  units: Array<{ key: string; members: Array<{ gameId: string | null; name: string; leader: boolean; models: number }> }>;
}

export interface CalcLiveTable {
  /** Terrain layout id (calc LAYOUTS[].id = engine terrain layout id). */
  layout: string;
  /** Deployment type (calc layout.deployment = engine deployment zone type). */
  deployment: string;
  round: number;
  /** The side whose turn it is. */
  active: Side;
  /** The side that took the first turn (default: A). */
  firstTurn?: Side;
  /** The live step's tokens, keyed 'A:u3'. */
  tokens: Record<string, CalcToken>;
  sides: Record<Side, CalcLiveSide>;
  /** Token keys of units not in this game (lv.out). */
  out?: string[];
  /** Token keys of battle-shocked units (lv.shock). */
  shock?: string[];
  vp?: Partial<Record<Side, number>>;
  cp?: Partial<Record<Side, number>>;
}

export interface CalcTableResult {
  state: State;
  warnings: string[];
  /** Token key -> the engine unit ids it became (bodyguard first). */
  unitIds: Record<string, string[]>;
}

export interface CalcTableDeps {
  zones: DeploymentZones;
  layouts?: TerrainLayouts;
  gameId?: string;
}

const deg2rad = (d: number): number => (d * Math.PI) / 180;

/** Degrees to add so an engine base's long axis lies along local x, as the calc draws every base. */
export function longAxisTurn(model: Dict): number {
  const t = model.base_type;
  const d = model.base_dimensions ?? {};
  if ((t === 'oval' || t === 'rectangular') && Number(d.length) < Number(d.width)) return 90;
  return 0;
}

/** Build the engine state of a calc live table. */
export function calcTableToState(t: CalcLiveTable, deps: CalcTableDeps): CalcTableResult {
  const warnings: string[] = [];
  const bySide = (p: 1 | 2): Side => (t.sides.A.player === p ? 'A' : 'B');
  if (t.sides.A.player === t.sides.B.player) throw new Error('calc table: both sides have the same player');
  const state = newGameState({
    gameId: deps.gameId ?? 'whatif-calc',
    createdAt: 0,
    zones: deps.zones,
    layouts: deps.layouts,
    deploymentType: t.deployment,
    terrainLayout: deps.layouts ? t.layout : undefined,
    gameConfig: { player1_type: 'AI', player2_type: 'AI', source: 'calc-live-table', terrain_layout: t.layout, deployment: t.deployment },
    armies: { 1: t.sides[bySide(1)].army, 2: t.sides[bySide(2)].army },
  }) as State;
  if (!deps.layouts) warnings.push('no terrain layouts given: the state has no terrain');

  // applyArmyToGameState renames a clashing id to <id>_P<player>.
  const engineId = (gameId: string, player: number): string | null => {
    if (Number(state.units[gameId]?.owner) === player) return gameId;
    const alt = `${gameId}_P${player}`;
    return Number(state.units[alt]?.owner) === player ? alt : null;
  };

  const unitIds: Record<string, string[]> = {};
  const out = new Set(t.out ?? []);
  const shock = new Set(t.shock ?? []);
  const embarked: Array<{ tk: string; ids: string[]; transportTk: string }> = [];

  for (const X of ['A', 'B'] as const) {
    const side = t.sides[X];
    const mapped = new Set<string>();
    for (const cu of side.units) {
      const tk = `${X}:${cu.key}`;
      const members = cu.members
        .map((m) => ({ ...m, id: m.gameId === null ? null : engineId(m.gameId, side.player) }))
        .filter((m) => {
          if (m.id === null) warnings.push(`${tk}: ${m.name} is not in the game army (unresolved by the calc's converter): left out`);
          return m.id !== null;
        }) as Array<{ gameId: string; name: string; leader: boolean; models: number; id: string }>;
      if (members.length === 0) continue;
      // Bodyguard first (the non-leader member), then the leaders.
      members.sort((a, b) => Number(a.leader) - Number(b.leader));
      const ids = members.map((m) => m.id);
      for (const id of ids) mapped.add(id);
      unitIds[tk] = ids;
      if (out.has(tk)) {
        for (const id of ids) delete state.units[id];
        // A leader the game army attaches to a unit left out stays (it is not in this token): it
        // would point at a unit that is gone, so it is detached and stands alone.
        for (const [lid, lu] of Object.entries(state.units as Record<string, { attached_to?: string | null }>)) {
          if (lu.attached_to && ids.includes(lu.attached_to)) {
            warnings.push(`${tk}: ${lid} was attached to ${lu.attached_to}, which is out: the leader stands alone`);
            lu.attached_to = null;
          }
        }
        continue;
      }
      const bodyguard = members.find((m) => !m.leader) ?? members[0];
      const leaders = members.filter((m) => m !== bodyguard);
      for (const l of leaders) state.units[l.id].attached_to = bodyguard.id;
      if (leaders.length) state.units[bodyguard.id].attachment_data = { ...(state.units[bodyguard.id].attachment_data ?? {}), attached_characters: leaders.map((l) => l.id) };
      if (shock.has(tk)) for (const id of ids) state.units[id].flags = { ...(state.units[id].flags ?? {}), battle_shocked: true };

      const tok = t.tokens[tk];
      if (!tok) {
        for (const id of ids) state.units[id].status = UnitStatus.IN_RESERVES;
        continue;
      }
      if (tok.in) {
        embarked.push({ tk, ids, transportTk: tok.in });
        continue;
      }
      // Hand the drawn models to the members: leaders by name (in order), the rest to the bodyguard.
      const drawn = tok.models ?? [];
      if (drawn.length === 0) warnings.push(`${tk}: on the table with no models drawn`);
      const pools = new Map<string, CalcTokenModel[]>(members.map((m) => [m.id, []]));
      const leaderQueue = [...leaders];
      for (const dm of drawn) {
        let owner = bodyguard;
        if (dm.leader) {
          const i = leaderQueue.findIndex((l) => l.name === dm.label);
          if (i >= 0) owner = leaderQueue.splice(i, 1)[0];
          else warnings.push(`${tk}: a leader model "${dm.label}" matches no leader of the unit: given to ${bodyguard.name}`);
        }
        pools.get(owner.id)!.push(dm);
      }
      for (const m of members) {
        const unit = state.units[m.id];
        const models = (unit.models ?? []) as Dict[];
        const pool = pools.get(m.id)!;
        if (pool.length > models.length) warnings.push(`${tk}: ${m.name} has ${pool.length} models drawn but ${models.length} in the army: ${pool.length - models.length} ignored`);
        models.forEach((model, i) => {
          const dm = pool[i];
          if (dm) {
            model.position = { x: (tok.x + dm.dx) * PX_PER_INCH, y: (tok.y + dm.dy) * PX_PER_INCH };
            model.rotation = deg2rad((dm.rot ?? tok.rot ?? 0) + longAxisTurn(model));
            model.alive = true;
          } else {
            // Lost models: the board draws only the ones left.
            model.alive = false;
            model.current_wounds = 0;
            model.position = null;
          }
        });
        unit.status = UnitStatus.DEPLOYED;
      }
    }
    for (const id of Object.keys(side.army.units ?? {})) {
      const eid = engineId(id, side.player);
      if (eid !== null && !mapped.has(eid)) warnings.push(`${X}: game unit ${id} belongs to no calc unit: left undeployed`);
    }
  }

  for (const e of embarked) {
    const transport = unitIds[e.transportTk]?.[0];
    if (!transport || !state.units[transport] || t.tokens[e.transportTk]?.in || !t.tokens[e.transportTk]) {
      warnings.push(`${e.tk}: embarked in ${e.transportTk}, which is not on the table: in reserves`);
      for (const id of e.ids) state.units[id].status = UnitStatus.IN_RESERVES;
      continue;
    }
    for (const id of e.ids) {
      state.units[id].embarked_in = transport;
      state.units[id].status = UnitStatus.DEPLOYED;
    }
    const td = (state.units[transport].transport_data ??= {});
    td.embarked_units = [...(td.embarked_units ?? []), ...e.ids.filter((id) => !(td.embarked_units ?? []).includes(id))];
  }

  const player = (X: Side) => t.sides[X].player;
  state.meta.phase = Phase.COMMAND;
  state.meta.battle_round = t.round;
  state.meta.turn_number = t.round;
  state.meta.active_player = player(t.active);
  state.meta.first_turn_player = player(t.firstTurn ?? 'A');
  state.meta.formations_declared = true;
  for (const X of ['A', 'B'] as const) {
    const p = String(player(X));
    if (t.vp?.[X] !== undefined) state.players[p].vp = t.vp[X];
    if (t.cp?.[X] !== undefined) state.players[p].cp = t.cp[X];
  }
  return { state, warnings, unitIds };
}

/** The live table as a what-if start (the state enters COMMAND when a run starts). */

/**
 * The calc live table as the shared board draws it: the engine state of the table
 * (calcTableToState: inches -> board px, the +90° long-axis rule) as a BoardView, so the
 * calc, the game and the what-if render the same primitives (renderBoardSvg). Objectives: the
 * ones the engine places when the phase starts (the state carries none before that).
 */
export function calcBoardView(t: CalcLiveTable, deps: CalcTableDeps, opts: ViewOptions = {}): { view: BoardView; state: State; warnings: string[] } {
  const r = calcTableToState(t, deps);
  // The table's state is not entered yet: the engine's MissionManager places the objectives when
  // the phase starts (_setup_objectives_for_deployment). Draw the ones it will place — the engine's
  // own buildObjectives on a copy, the state itself (and its hash, the what-if's seeds) unchanged.
  let drawn: State = r.state;
  const board = (r.state.board ?? {}) as Dict;
  if (!Array.isArray(board.objectives) || board.objectives.length === 0) {
    const layoutObjectives = deps.layouts ? ((deps.layouts.load(t.layout).layout_objectives ?? []) as unknown[]) : [];
    drawn = { ...r.state, board: { ...board, objectives: buildObjectives(r.state as Dict, t.deployment, layoutObjectives, deps.zones) } } as State;
  }
  return { view: boardView(drawn, opts), state: r.state, warnings: r.warnings };
}

// Shared by the 11e primary-mission oracle ports (primary-missions-11e,
// card-action-prompts-11e): the autoload state the Godot tests start from
// (40k/tools/parity/export_primary_test_fixture.gd), decoded to the TS state
// shape (Vector2 -> GodotVector2, PackedVector2Array -> GodotPackedVector2Array;
// TerrainManager.terrain_features mirrored into board.terrain_features as
// GameState.create_snapshot does; MissionManager's dump in state.mission_manager),
// and a "manager" facade: one call = one Godot call through a fresh Tx.
import { MISSION_CARDS } from './mission-cards.ts';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createContext } from '../../src/engine/index.ts';
import { PhaseRegistry } from '../../src/core/index.ts';
import { Tx } from '../../src/core/tx.ts';
import { applyStrictOps } from '../../src/core/diff.ts';
import type { EngineContext } from '../../src/engine/index.ts';
import { GodotPackedVector2Array, GodotVector2 } from '../../src/state/schema.ts';
import * as P from '../../src/missions/primary/index.ts';

type O = { [k: string]: any };

export const FIXTURE = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/godot-primary-11e-test-fixture.json.gz', import.meta.url))).toString('utf8')) as O;

export function decode(v: unknown): any {
  if (Array.isArray(v)) return v.map(decode);
  if (v !== null && typeof v === 'object') {
    const o = v as O;
    if (Array.isArray(o.__v2)) return new GodotVector2(o.__v2[0], o.__v2[1]);
    if (Array.isArray(o.__pv2)) return new GodotPackedVector2Array(o.__pv2.map((p: O) => new GodotVector2(p.__v2[0], p.__v2[1])));
    const out: O = {};
    for (const k of Object.keys(o)) out[k] = decode(o[k]);
    return out;
  }
  return v;
}

/** The Godot test's starting state (a fresh copy). */
export function initialState(): O {
  const state = decode(FIXTURE.state);
  state.board.terrain_features = decode(FIXTURE.terrain_features);
  state.mission_manager = decode(FIXTURE.mission_manager);
  return state;
}

export const PV = (pts: [number, number][]): GodotPackedVector2Array => new GodotPackedVector2Array(pts.map(([x, y]) => new GodotVector2(x, y)));
export const V2 = (x: number, y: number): GodotVector2 => new GodotVector2(x, y);

/** `mgr.<call>` with Godot's globals: the state, a context, a fresh Tx per call. */
export class Mgr {
  readonly state: O;
  readonly ctx: EngineContext;
  readonly logs: string[] = [];
  constructor(state: O) {
    this.state = state;
    const logs = this.logs;
    const push = (m: string): void => {
      logs.push(m);
    };
    this.ctx = createContext({ data: { missionCards: MISSION_CARDS }, registry: new PhaseRegistry(), logger: { debug: push, info: push, warn: push, error: push } });
  }
  get mm(): O {
    return this.state.mission_manager;
  }
  tx(): Tx {
    return new Tx(this.state);
  }
  /**
   * The GDScript tests' direct `mm.<key>... = value` writes between calls, made
   * through the strict-op applier (segments under mission_manager) instead of
   * in place: the applier copies the value and copies-on-write any container a
   * producer stored uncopied (core/diff.ts owned values), so the W40K_OWNED_FREEZE
   * gate holds, and the write bumps the state epoch the control caches key on.
   */
  put(segs: Array<string | number>, value: unknown): void {
    applyStrictOps(this.state, [{ op: 'put', segs: ['mission_manager', ...segs], value }]);
  }
  /** `mm.<key>....erase(k)` through the applier (see put). */
  unset(segs: Array<string | number>): void {
    applyStrictOps(this.state, [{ op: 'unset', segs: ['mission_manager', ...segs] }]);
  }
  initializeDispositions11e(p1: string, p2: string): void {
    P.initializeDispositions11e(this.ctx, this.state, this.tx(), p1, p2);
  }
  scorePrimaryObjectives(): void {
    P.scorePrimaryObjectives11e(this.ctx, this.state, this.tx());
  }
  scorePrimaryEot11e(player: number): void {
    P.scorePrimaryEot11e(this.ctx, this.state, this.tx(), player);
  }
  scorePrimaryEog11e(): void {
    P.scorePrimaryEog11e(this.ctx, this.state, this.tx());
  }
  onTurnStart11e(player: number): void {
    P.onTurnStart11e(this.ctx, this.state, this.tx(), player);
  }
  awardPrimaryVp11e(player: number, vp: number, reason: string, timing: string): void {
    P.withMm(this.ctx, this.state, this.tx(), (w) => P.awardPrimaryVp11eWork(w, player, vp, reason, timing));
  }
  evaluatePrimaryRule11e(player: number, rule: O, round: number): number {
    return P.evaluatePrimaryRule11e(P.mmView(this.state), player, rule, round);
  }
  getPrimaryMissionForPlayer(player: number): O {
    return P.getPrimaryMissionForPlayer(this.state, player);
  }
  getPendingCardAction11e(player: number): O {
    return P.getPendingCardAction11e(this.ctx, this.state, player);
  }
  resolveCardAction11e(player: number, ids: unknown[]): O {
    return P.resolveCardAction11e(this.ctx, this.state, this.tx(), player, ids);
  }
  declineCardAction11e(player: number): O {
    return P.declineCardAction11e(this.ctx, this.state, this.tx(), player);
  }
  getPendingCondemnChoice11e(player: number): O {
    return P.getPendingCondemnChoice11e(this.ctx, this.state, player);
  }
  resolveCondemnChoice11e(player: number, ids: unknown[]): O {
    return P.resolveCondemnChoice11e(this.ctx, this.state, this.tx(), player, ids);
  }
  dismissCondemnPrompt11e(player: number): O {
    return P.dismissCondemnPrompt11e(this.ctx, this.state, this.tx(), player);
  }
  /** Godot's get_pending_relic_setup_11e (with its side effect: the tx form). */
  getPendingRelicSetup11e(player: number): O {
    return P.getPendingRelicSetup11e(this.ctx, this.state, player, this.tx());
  }
  resolveRelicSetup11e(player: number, ids: unknown[]): O {
    return P.resolveRelicSetup11e(this.ctx, this.state, this.tx(), player, ids);
  }
  dismissRelicSetup11e(player: number): O {
    return P.dismissRelicSetup11e(this.ctx, this.state, this.tx(), player);
  }
  onMissionActionStarted11e(actionId: string, unitId: string, player: number): void {
    P.onMissionActionStarted11e(this.ctx, this.state, this.tx(), actionId, unitId, player);
  }
  /** PhaseManager._complete_actions_11e. */
  completeActions11e(player: number): void {
    P.completeActions11e(this.ctx, this.state, this.tx(), player);
  }
  /** PhaseManager.apply_state_changes. */
  applyStateChanges(changes: O[]): void {
    this.tx().apply('test', changes as any);
  }
  /** MissionManager.get_state_for_save (the dump, deep-copied). */
  getStateForSave(): O {
    return structuredClone(this.state.mission_manager);
  }
  /** MissionManager.load_state(data). */
  loadState(data: O): void {
    this.state.mission_manager = structuredClone(data);
  }
}

export function findObjByZone(state: O, zone: string): string {
  for (const obj of state.board.objectives ?? []) if ((obj.zone ?? '') === zone) return obj.id ?? '';
  return '';
}

export function objPosition(state: O, objId: string): { x: number; y: number } {
  for (const obj of state.board.objectives ?? []) if ((obj.id ?? '') === objId) return { x: obj.position.x, y: obj.position.y };
  return { x: 0, y: 0 };
}

/** The tests' `_reset_vp`. */
export function resetVp(m: Mgr): void {
  for (const pk of ['1', '2']) {
    m.state.players[pk].vp = 0;
    m.state.players[pk].primary_vp = 0;
  }
  m.put(['primary_vp_this_turn'], { '1': 0, '2': 0 });
}

/** The tests' `_clear_control`. */
export function clearControl(m: Mgr): void {
  for (const id of Object.keys(m.mm.objective_control_state)) m.put(['objective_control_state', id], 0);
}

/** test_card_action_prompts_11e `_spawn_unit`. */
export function spawnUnit(state: O, unitId: string, owner: number, at: { x: number; y: number }): void {
  state.units[unitId] = {
    id: unitId,
    owner,
    meta: { name: unitId, keywords: [], stats: { objective_control: 1 } },
    models: [{ id: 'm1', alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: at.x, y: at.y } }],
  };
}

/**
 * The Godot oracle tests' own log lines (MissionManager 11e / P3-128 and
 * PhaseManager [11e ACTIONS] prints after the test header), recorded from
 * `godot --headless --path 40k --script res://tests/<test>.gd` on a clean
 * tree. The ports compare the TS logger output line for line: every log line
 * carries the values Godot computed (picks, markers, VP, labels), so equal
 * logs mean equal intermediate results, not only equal asserted values.
 */
export const GODOT_LOGS = JSON.parse(gunzipSync(readFileSync(new URL('../fixtures/godot-primary-11e-test-logs.json.gz', import.meta.url))).toString('utf8')) as O;

const LOG_LINE = /^(MissionManager: (11e|P3-128)|PhaseManager: \[11e ACTIONS\])/;

/** The TS log lines comparable with GODOT_LOGS. */
export function comparableLogs(lines: readonly string[]): string[] {
  return lines.filter((l) => LOG_LINE.test(l));
}

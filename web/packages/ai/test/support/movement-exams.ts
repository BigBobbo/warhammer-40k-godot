// The movement tactical exams (40k/tests/exams/mv0*.json, sec01, slow/sc02) as
// TS: the exam's fixture save (engine loadSave), its GDScript `setup` translated
// to TS, then the player's whole Movement phase decided by decide() and
// executed by the AI's own driver (driver/movement.ts), and the exam's
// assertions over the resulting state / decision records.
//
// Every action goes through the engine pipeline with the real Movement phase
// handler (session Y3): validation, Advance dice (seeded from the exam seed),
// the Command Re-roll pause (answered by evaluate_command_reroll_advance as
// AIPlayer._on_command_reroll_opportunity does), staging and confirm.
// Differences from Godot's exam run: the Command phase is not played first (the
// phase is entered directly) and the dice stream is the engine's, not Godot's,
// so outcomes that ride on dice can differ.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { cloneValue, dispatch, startPhase, type Action, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../../src/context.ts';
import { configLayers } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide } from '../../src/decide.ts';
import { afterMovementBegin, onUnitMoveBegun, type MoveDriverIo, type RouteResult } from '../../src/driver/movement.ts';
import { handleFailedReinforcement } from '../../src/driver/reinforcement-fallback.ts';
import { evaluateCommandRerollAdvance } from '../../src/phases/movement-reactive.ts';
import { ABILITY_EFFECTS, REPLAY_DIR, loadAiData } from './setup-oracle.ts';
import { movementAvailableActions } from './movement-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- save state is untyped JSON
type Obj = { [k: string]: any };

const SAVES = join(REPLAY_DIR, '..', '..', '..', '..', '..', '..', '40k', 'tests', 'saves');

export function loadFixture(name: string): Obj {
  const r = loadSave(new Uint8Array(readFileSync(join(SAVES, `${name}.w40ksave`))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`cannot load fixture ${name}: ${r.error}`);
  return r.state as unknown as Obj;
}

export interface ExamRun {
  state: Obj;
  decisions: Obj[];
  /** Every decision record decide() attached (AIPlayer._all_decision_records' records). */
  records: Obj[];
}

function route(engine: EngineContext, state: Obj, a: Obj): RouteResult {
  const r = dispatch(engine, state as State, cloneValue(a) as Action);
  const out: RouteResult = { success: r.success, error: r.error, errors: r.errors };
  const res = (r.result ?? {}) as Obj;
  if (res.awaiting_reroll) out.awaiting_reroll = true;
  if ('stratagem_window_opened' in res) out.stratagem_window_opened = res.stratagem_window_opened;
  lastResult = res;
  return out;
}

let lastResult: Obj = {};

/** Run `player`'s Movement phase on `state` (mutated) with a fresh AI seeded `seed`. */
export function runMovementExam(state: Obj, player: number, seed: number, guard = 200): ExamRun {
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, seed);
  state.meta.phase = Phase.MOVEMENT;
  state.meta.active_player = player;
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: seed, counter: 0 } } as unknown as ReplaySource);
  startPhase(engine, state as State);
  const out: ExamRun = { state, decisions: [], records: [] };
  const capOf = (uid: string) => Number(state.units[uid]?.flags?.move_cap_inches ?? 0);
  for (let i = 0; i < guard; i++) {
    if (Number(state.meta.phase) !== Phase.MOVEMENT || Number(state.meta.active_player) !== player) break;
    const c: AiContext = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state: state as State });
    const failed = mem.driver.failedReinforcementUnitIds;
    const available = movementAvailableActions(engine, state as State).filter((a) => !(a.type === 'PLACE_REINFORCEMENT' && failed.includes(String(a.unit_id))));
    const d = decide(c, Phase.MOVEMENT, cloneValue(state) as Obj, available, player) as Obj;
    d.player = player;
    out.decisions.push(d);
    for (const r of (d._ai_decision_records ?? []) as Obj[]) out.records.push(r);
    if (d.type === undefined) break;
    const io: MoveDriverIo = { submit: (a) => answerRerolls(c, engine, state, player, route(engine, state, a)), snapshot: () => cloneValue(state) as Obj };
    const r = route(engine, state, d);
    if (!r.success) {
      if (d.type === 'PLACE_REINFORCEMENT') handleFailedReinforcement(c, cloneValue(state) as Obj, player, d, (a) => route(engine, state, a));
      else if (String(d.type).startsWith('BEGIN_')) route(engine, state, { type: 'REMAIN_STATIONARY', actor_unit_id: d.actor_unit_id, player });
      else break;
      continue;
    }
    if (d.type === 'END_MOVEMENT') break;
    const roll = Number(((lastResult.dice ?? []) as Obj[])[0]?.rolls?.[0] ?? 0);
    afterMovementBegin(c, player, d, r, io, capOf);
    if (r.awaiting_reroll) {
      const use = evaluateCommandRerollAdvance(c, player, roll, cloneValue(state) as Obj);
      route(engine, state, { type: use ? 'USE_COMMAND_REROLL' : 'DECLINE_COMMAND_REROLL', actor_unit_id: d.actor_unit_id, player });
      onUnitMoveBegun(c, String(d.actor_unit_id), io, capOf);
    }
  }
  return out;
}

/** A driver re-begin that pauses for the Advance re-roll keeps the roll (AIPlayer :2771-2783 submits the decline itself). */
function answerRerolls(_c: AiContext, _engine: EngineContext, _state: Obj, _player: number, r: RouteResult): RouteResult {
  return r;
}

/** The exams' standard "park everyone else" grid (P1 top-right, P2 bottom-right). */
export function parkOthers(st: Obj, keep: readonly string[]): void {
  for (const uid of Object.keys(st.units)) {
    if (keep.includes(uid)) continue;
    const u = st.units[uid];
    let j = 0;
    for (const m of (u.models ?? []) as Obj[]) {
      if (m.position === null || m.position === undefined) continue;
      // GDScript float(j / 6): integer division first.
      if (Number(u.owner) === 1) m.position = { x: 1500.0 + (j % 6) * 40.0, y: 120.0 + Math.trunc(j / 6) * 40.0 };
      else m.position = { x: 1500.0 + (j % 6) * 40.0, y: 2300.0 - Math.trunc(j / 6) * 40.0 };
      j += 1;
    }
  }
}

/** min over alive models of distance(model, p) / 40 (the exams' Vector2 distance_to). */
export function closestInches(st: Obj, uid: string, p: { x: number; y: number }): number {
  let best = 1e9;
  for (const m of st.units[uid].models as Obj[]) {
    if (!(m.alive ?? true)) continue;
    const dx = Math.fround(Number(m.position.x) - p.x);
    const dy = Math.fround(Number(m.position.y) - p.y);
    best = Math.min(best, Math.fround(Math.sqrt(Math.fround(Math.fround(dx * dx) + Math.fround(dy * dy)))) / 40.0);
  }
  return best;
}

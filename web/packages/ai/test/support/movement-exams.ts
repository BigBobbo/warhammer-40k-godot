// The movement tactical exams (40k/tests/exams/mv0*.json, sec01, slow/sc02) as
// TS: the exam's fixture save (engine loadSave), its GDScript `setup` translated
// to TS, then the player's whole Movement phase decided by decide() and
// executed by the AI's own driver (driver/movement.ts), and the exam's
// assertions over the resulting state / decision records.
//
// STAND-IN (flagged): Godot runs the phase through MovementPhase; the engine's
// Movement phase handler (session Y3) is not merged yet, so `applyMove` below
// accepts every action and writes only what the exam reads (staged positions
// on CONFIRM, moved flags, reinforcement placement). The Advance roll is the
// planned M+2" (no dice), so the driver never re-plans. Swap applyMove for the
// engine pipeline when the phase handler lands.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { cloneValue, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../../src/context.ts';
import { configLayers } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide } from '../../src/decide.ts';
import { afterMovementBegin, type MoveDriverIo, type RouteResult } from '../../src/driver/movement.ts';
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

/** The stand-in executor (see header): accept and apply. */
function applyMove(state: Obj, staged: Map<string, Map<string, number[]>>, a: Obj): RouteResult {
  const units = state.units as Obj;
  const t = String(a.type);
  const uid = String(a.actor_unit_id ?? a.unit_id ?? '');
  const u = units[uid];
  if (u === undefined && t !== 'END_MOVEMENT') return { success: false, error: 'unknown unit' };
  const flags = (u.flags ??= {}) as Obj;
  switch (t) {
    case 'BEGIN_NORMAL_MOVE':
    case 'BEGIN_ADVANCE':
    case 'BEGIN_FALL_BACK': {
      const m = Number(u.meta?.stats?.move ?? 6);
      flags.movement_active = true;
      flags.move_cap_inches = t === 'BEGIN_ADVANCE' ? m + 2 : m;
      if (t === 'BEGIN_ADVANCE') flags.advanced = true;
      if (t === 'BEGIN_FALL_BACK') flags.fell_back = true;
      staged.set(uid, new Map());
      return { success: true };
    }
    case 'STAGE_MODEL_MOVE':
      staged.get(uid)?.set(String(a.payload.model_id), a.payload.dest as number[]);
      return { success: true };
    case 'CONFIRM_UNIT_MOVE': {
      for (const m of u.models as Obj[]) {
        const d = staged.get(uid)?.get(String(m.id));
        if (d !== undefined) m.position = { x: Math.fround(d[0]), y: Math.fround(d[1]) };
      }
      flags.moved = true;
      delete flags.movement_active;
      staged.delete(uid);
      return { success: true };
    }
    case 'RESET_UNIT_MOVE':
      staged.delete(uid);
      delete flags.movement_active;
      delete flags.move_cap_inches;
      return { success: true };
    case 'REMAIN_STATIONARY':
      flags.moved = true;
      return { success: true };
    case 'PLACE_REINFORCEMENT': {
      const ps = (a.model_positions ?? []) as (Obj | null)[];
      (u.models as Obj[]).forEach((m, i) => {
        if (ps[i]) m.position = { x: Math.fround(Number(ps[i]!.x)), y: Math.fround(Number(ps[i]!.y)) };
      });
      u.status = 2;
      flags.moved = true;
      return { success: true };
    }
    default:
      return { success: true };
  }
}

/** Run `player`'s Movement phase on `state` (mutated) with a fresh AI seeded `seed`. */
export function runMovementExam(state: Obj, player: number, seed: number, guard = 200): ExamRun {
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, seed);
  state.meta.phase = Phase.MOVEMENT;
  state.meta.active_player = player;
  const engine = engineContextFor({ initialState: state } as unknown as ReplaySource);
  const out: ExamRun = { state, decisions: [], records: [] };
  const staged = new Map<string, Map<string, number[]>>();
  for (let i = 0; i < guard; i++) {
    const c: AiContext = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state: state as State });
    const available = movementAvailableActions(engine, state as State);
    const d = decide(c, Phase.MOVEMENT, cloneValue(state) as Obj, available, player) as Obj;
    d.player = player;
    out.decisions.push(d);
    for (const r of (d._ai_decision_records ?? []) as Obj[]) out.records.push(r);
    if (d.type === 'END_MOVEMENT' || d.type === undefined) break;
    const io: MoveDriverIo = { submit: (a) => applyMove(state, staged, a), snapshot: () => cloneValue(state) as Obj };
    const r = applyMove(state, staged, d);
    afterMovementBegin(c, player, d, r, io, (uid) => Number(state.units[uid]?.flags?.move_cap_inches ?? 0));
  }
  return out;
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

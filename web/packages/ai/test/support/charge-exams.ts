// The charge tactical exams (40k/tests/exams/ch02, aspirational/ch01) as TS:
// the exam's fixture save (engine loadSave), its GDScript `setup` translated to
// TS, then the player's whole Charge phase run on the ENGINE's ChargePhase
// (enterPhase, chargeAvailableActions, dispatch) with every AI decision made by
// decide() (Phase.CHARGE plug-in) and every reactive charge window answered
// by the AI2 evaluators, as AIPlayer does. The exam's assertion reads
// AIPlayer._action_log (the actions the AI submitted); `submitted` is that log.
//
// Dice: the engine's SeedSource in test mode with the exam seed (Godot's
// exam runner seeds RNGService with it); roll parity with Godot is not checked.
// ch01 / ch02 assert on DECLARE_CHARGE, which comes before any roll.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadSave, Phase } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { cloneValue, dispatch, enterPhase, Tx, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { chargeAvailableActions } from '@w40k/engine/phases/charge';
import { SeedSource } from '@w40k/engine/rng';
import { createAiContext } from '../../src/context.ts';
import { configLayers } from '../../src/data.ts';
import { createAiMemory } from '../../src/memory.ts';
import { loadConfigOverrides } from '../../src/params.ts';
import { setAiSeed } from '../../src/rng.ts';
import { decide } from '../../src/decide.ts';
import { engineTerrainPort } from '../../src/eval/cf-geometry.ts';
import { evaluateCommandRerollCharge } from '../../src/reactive/charge-fight.ts';
import { CHARGE_WITHIN_TOLERANCE_INCHES } from '../../src/eval/melee.ts';
import { ABILITY_EFFECTS, REPLAY_DIR, loadAiData } from './setup-oracle.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- save state is untyped JSON
type Obj = { [k: string]: any };

const SAVES = join(REPLAY_DIR, '..', '..', '..', '..', '..', '..', '40k', 'tests', 'saves');

export function loadExamFixture(name: string): Obj {
  const r = loadSave(new Uint8Array(readFileSync(join(SAVES, `${name}.w40ksave`))), { codec: nodeGzipCodec });
  if (!r.ok) throw new Error(`cannot load fixture ${name}: ${r.error}`);
  return r.state as unknown as Obj;
}

/**
 * The exams' common setup tail: every unit not in `keep` is parked in a 6-wide
 * grid on its owner's back edge (player 1 from y=120 down, player 2 from y=2300 up).
 */
export function parkOthers(st: Obj, keep: readonly string[]): void {
  for (const uid of Object.keys(st.units)) {
    if (keep.includes(uid)) continue;
    const u = st.units[uid];
    let j = 0;
    for (const m of (u.models ?? []) as Obj[]) {
      if (m.position === null || m.position === undefined) continue;
      const row = Math.trunc(j / 6); // GDScript int / int
      m.position = Number(u.owner ?? 0) === 1 ? { x: 1500.0 + (j % 6) * 40.0, y: 120.0 + row * 40.0 } : { x: 1500.0 + (j % 6) * 40.0, y: 2300.0 - row * 40.0 };
      j += 1;
    }
  }
}

/** Place a unit's models in a row: x0 + k * dx, y. */
export function placeRow(st: Obj, uid: string, x0: number, y: number, dx = 32.0): void {
  (st.units[uid].models as Obj[]).forEach((m, k) => (m.position = { x: x0 + k * dx, y }));
}

export interface ChargeExamRun {
  state: Obj;
  /** AIPlayer._action_log: every action the AI submitted (decided or reactive), with its dispatch result. */
  submitted: Array<{ action: Obj; success: boolean; error?: string }>;
  /** Every decide() decision record. */
  records: Obj[];
  log: string[];
}

const REROLL = new Set(['USE_COMMAND_REROLL', 'DECLINE_COMMAND_REROLL']);

/** Run `player`'s Charge phase on `state` (mutated) with a fresh AI seeded `seed`. */
export function runChargeExam(state: Obj, player: number, seed: number, guard = 200): ChargeExamRun {
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  setAiSeed(mem, seed);
  state.meta.active_player = player;
  // The exam runner seeds Godot's RNGService in test mode with the exam seed; same scheme here.
  const engine = engineContextFor({ initialState: state } as unknown as ReplaySource, { seeds: new SeedSource({ testModeSeed: seed, counter: 0 }) });
  const out: ChargeExamRun = { state, submitted: [], records: [], log: [] };
  const log = (m: string): void => void out.log.push(m);
  enterPhase(engine, state as State, new Tx(state), Phase.CHARGE);
  let pendingReroll: Obj | null = null;
  for (let i = 0; i < guard && Number(state.meta.phase) === Phase.CHARGE; i++) {
    const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log, ports: { terrain: engineTerrainPort(engine, state as State) } });
    const available = chargeAvailableActions(engine, state as State);
    let d: Obj;
    if (pendingReroll !== null && available.some((a) => REROLL.has(String(a.type)))) {
      // AIPlayer._on_command_reroll_opportunity, charge_roll branch: needed = max(0, min_distance - 0.02"), ceil.
      const rc = pendingReroll.roll_context as Obj;
      const needed = Math.max(0.0, Number(rc.min_distance ?? 99.0) - CHARGE_WITHIN_TOLERANCE_INCHES);
      const use = evaluateCommandRerollCharge(c, player, Number(rc.total ?? 0), Math.ceil(needed), cloneValue(state) as Obj);
      d = { type: use ? 'USE_COMMAND_REROLL' : 'DECLINE_COMMAND_REROLL', actor_unit_id: String(pendingReroll.unit_id), player };
    } else {
      d = decide(c, Phase.CHARGE, cloneValue(state) as Obj, available as Obj[], player) as Obj;
      for (const r of (d._ai_decision_records ?? []) as Obj[]) out.records.push(r);
    }
    if (Object.keys(d).length === 0) break;
    d.player = player;
    const r = dispatch(engine, state as State, d as Action);
    out.submitted.push({ action: d, success: r.success, error: r.error });
    if (!r.success) break;
    // ChargePhase's command_reroll_opportunity signal (the engine's decision_required event).
    pendingReroll = null;
    for (const e of r.events as Obj[]) if (e.type === 'decision_required' && e.kind === 'command_reroll') pendingReroll = e.data as Obj;
  }
  return out;
}

export const declaredCharges = (run: ChargeExamRun): number => run.submitted.filter((s) => String(s.action.type) === 'DECLARE_CHARGE').length;

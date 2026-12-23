// phases/reserves-memo.ts: the worker-wide verdict memo for _decide_reserves_arrival. A repeat of a
// call (equal snapshot, player, actions and AI memory, except rng / prof / currentPhaseActions) in
// another "play-out" (another state object and memory) must give exactly what the search gives:
// the same verdict, the same log lines and the same memory (memoryToJSON, rng and prof included).
// Under node --test the check mode is on by default (every hit also recomputed and compared).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { isUnitEngaged } from '@w40k/engine/targeting';
import { UnitStatus } from '@w40k/engine/state';
import { createAiContext, type AiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory, memoryToJSON } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { decideReservesArrival } from '../src/phases/reserves.ts';
import { clearReservesMemo, decideReservesArrivalMemo, reservesMemoStats } from '../src/phases/reserves-memo.ts';
import { ABILITY_EFFECTS, loadAiData, readBundle } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FILE = 'cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz';
const BUNDLE = readBundle(FILE);
const DATA = loadAiData();

function ctxOver(state: State, lines: string[]): AiContext {
  const eng: EngineContext = engineContextFor(fromBundle(BUNDLE, FILE), {
    data: engineDataTables() as never,
    stratagemRules: { is_unit_engaged: (id: string, board: Obj) => isUnitEngaged(id, board) },
  });
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine: eng, state, log: (l: string) => { lines.push(`log ${l}`); }, ports: enginePorts(eng, state, nodeLoadoutContext()) });
  c.debug = (l: string) => { lines.push(`debug ${l}`); };
  return c;
}

/** The final state of the game with `n` deployed units of `player` put back into reserves, at round 2. */
function reservesState(player: number, n: number, nudge = 0): { state: State; actions: Obj[] } {
  const s = cloneValue(BUNDLE.final_snapshot) as Obj;
  s.meta.battle_round = 2;
  const actions: Obj[] = [];
  for (const [uid, u] of Object.entries(s.units) as Array<[string, Obj]>) {
    if (actions.length >= n) break;
    if (Number(u.owner) !== player || Number(u.status) !== UnitStatus.DEPLOYED) continue;
    if (!(u.models ?? []).some((m: Obj) => m.alive !== false)) continue;
    u.status = UnitStatus.IN_RESERVES;
    u.reserve_type = actions.length % 2 === 0 ? 'strategic_reserves' : 'deep_strike';
    for (const m of u.models as Obj[]) m.position = null;
    actions.push({ type: 'PLACE_REINFORCEMENT', unit_id: uid });
  }
  if (nudge !== 0) {
    // Move one deployed model of the other player: a different board.
    for (const u of Object.values(s.units) as Obj[]) {
      if (Number(u.owner) === player || Number(u.status) !== UnitStatus.DEPLOYED) continue;
      const m = (u.models as Obj[]).find((x) => x.alive !== false && x.position);
      if (m) {
        m.position = { x: m.position.x + nudge, y: m.position.y };
        break;
      }
    }
  }
  return { state: s as State, actions };
}

function run(fn: typeof decideReservesArrival, player: number, n: number, nudge = 0): { verdict: Obj; lines: string[]; mem: string } {
  const { state, actions } = reservesState(player, n, nudge);
  const lines: string[] = [];
  const c = ctxOver(state, lines);
  const verdict = fn(c, state as Obj, actions, player);
  return { verdict, lines, mem: JSON.stringify(memoryToJSON(c.mem)) };
}

test('reserves memo: a repeat in another play-out (other state and memory objects) equals the search, verdict, lines and memory', () => {
  clearReservesMemo();
  for (const [player, n] of [[1, 3], [2, 2], [2, 4]] as const) {
    const plain = run(decideReservesArrival, player, n);
    const s0 = reservesMemoStats();
    const first = run(decideReservesArrivalMemo, player, n);
    const second = run(decideReservesArrivalMemo, player, n);
    const s1 = reservesMemoStats();
    assert.equal(s1.misses - s0.misses, 1, 'the first call is a miss');
    assert.equal(s1.hits - s0.hits, 1, 'the repeat is a hit');
    for (const r of [first, second]) {
      assert.deepEqual(r.verdict, plain.verdict);
      assert.deepEqual(r.lines, plain.lines);
      assert.equal(r.mem, plain.mem);
    }
  }
});

test('reserves memo: another board (one enemy model moved) is not a hit', () => {
  clearReservesMemo();
  run(decideReservesArrivalMemo, 1, 3);
  const s0 = reservesMemoStats();
  const moved = run(decideReservesArrivalMemo, 1, 3, 40);
  const plain = run(decideReservesArrival, 1, 3, 40);
  assert.equal(reservesMemoStats().hits - s0.hits, 0);
  assert.deepEqual(moved.verdict, plain.verdict);
  assert.equal(moved.mem, plain.mem);
});

test('reserves memo: bypassed with rollout overrides or when the snapshot is not the live state', () => {
  clearReservesMemo();
  const { state, actions } = reservesState(1, 2);
  const lines: string[] = [];
  const c = ctxOver(state, lines);
  const s0 = reservesMemoStats();
  decideReservesArrivalMemo(c, cloneValue(state) as Obj, actions, 1);
  assert.equal(reservesMemoStats().bypassed - s0.bypassed, 1, 'a snapshot copy is not the live state');
  c.mem.config.rolloutOverrides.push({ kind: 'move', player: 2, unit_id: 'none', round: 9 });
  decideReservesArrivalMemo(c, state as Obj, actions, 1);
  assert.equal(reservesMemoStats().bypassed - s0.bypassed, 2, 'rollout overrides present');
});

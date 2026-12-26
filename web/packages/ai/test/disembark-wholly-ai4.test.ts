// GODOT DEFECT AI4-DISEMBARK-WHOLLY (.llm/godot-defects-copied.md). In Y1's human-game (g70, human P1, fixed profile,
// train head 2) the engine refuses the AI's CONFIRM_DISEMBARK with "Model must be set up wholly within 3" of transport
// (its base reaches 3.3" from the hull)": Burna Boyz B at #35 (5 models), Lootas A at #134 (10 models), #288, #393
// and #453. Each time _compute_disembark_positions' four direction grids (AIDecisionMaker.gd :8760-8811) cannot place
// every model: the small spiral search finds no spot clear of the transport and the other models. Godot then takes
// its fallback (:8813, "may still fail validation"): the first grid with no range check. Its end models are 3.3-4.2"
// from the hull.
//   - faithful (Godot): the fallback grid; the engine refuses it.
//   - fixed (AI4-DISEMBARK-WHOLLY): each grid is checked with the engine's own measures. When none passes, every
//     model is fitted wholly within 3" (on the board, clear of every model, out of Engagement Range, coherent).
//     The engine accepts it.
// Fixtures: the room's state at #35 and #134 (human-game dumps; P1's movement phase, battle round 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type DispatchResult, type State } from '@w40k/engine/core';
import { createEngineContext } from '@w40k/engine/engine-context';
import { nodeEngineData } from '@w40k/engine/replay/node-data';
import { SeedSource } from '@w40k/engine/rng';
import { godotDefectsWithout } from '@w40k/engine/engine';
import { nodeLoadoutContext } from '@w40k/engine/replay';
import { isPositionWithinDisembarkRange } from '@w40k/engine/rules/transports';
import { AiDriver } from '../src/driver/loop.ts';
import { decideTransportDisembark } from '../src/phases/disembark.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Dict = { [key: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts

const data = loadAiData();
const load = (seq: number): Dict => JSON.parse(gunzipSync(readFileSync(new URL(`./fixtures/ai4-disembark-wholly-g70-seq${seq}.json.gz`, import.meta.url))).toString()) as Dict;

function disembark(seq: number, fixed: boolean): { action: Dict; result: Dict; s: Dict; logs: string[] } {
  const FIX = load(seq);
  const s = cloneValue(FIX.before.state) as State & Dict;
  const player = Number(s.meta.active_player);
  const ctx = createEngineContext(nodeEngineData(), { initialState: s }, {
    seeds: new SeedSource({ testModeSeed: BigInt(FIX.rng0.testModeSeed), counter: FIX.rng0.counter }),
    seats: { isAi: () => true, networked: false },
    ...(fixed ? { settings: { godotDefects: godotDefectsWithout('AI4-DISEMBARK-WHOLLY') } } : {}),
  });
  const logs: string[] = [];
  const drv = new AiDriver({
    engine: ctx, state: s, mem: seededAiMemory(data, 1), data, abilityEffects: ABILITY_EFFECTS, loadout: nodeLoadoutContext(), isAi: () => true, installDecider: false,
    log: (l: string) => void logs.push(l),
    dispatch: (a) => dispatch(ctx, s, a as never) as DispatchResult,
  });
  const action = decideTransportDisembark(drv.c, s, player);
  const result = dispatch(ctx, s, cloneValue(action) as never) as DispatchResult & Dict;
  return { action, result, s, logs };
}

const unitOf = (seq: number): string => String(load(seq).aiAction.actor_unit_id);
const outOfRange = (s: Dict, a: Dict): number => {
  const u = s.units[a.actor_unit_id];
  const t = s.units[u.embarked_in];
  return (a.payload.positions as Dict[]).filter((p, i) => u.models[i].alive !== false && !isPositionWithinDisembarkRange(p as never, u.models[i], t, 3).within_range).length;
};

for (const [seq, unit, n] of [[35, 'U_BURNA_BOYZ_B', 5], [134, 'U_LOOTAS_A', 10]] as const) {
  test(`#${seq} faithful (Godot): the fallback grid for ${unit} is refused (not wholly within 3")`, () => {
    assert.equal(unitOf(seq), unit);
    const { action, result, s } = disembark(seq, false);
    assert.equal(action.type, 'CONFIRM_DISEMBARK');
    assert.equal(action.actor_unit_id, unit);
    assert.ok(outOfRange(cloneValue(load(seq).before.state) as Dict, action) > 0);
    assert.equal(result.success, false);
    assert.match(String(result.error ?? (result.errors ?? []).join('; ')), /wholly within 3" of transport/);
    assert.notEqual(s.units[unit].embarked_in, null, 'still embarked');
  });

  test(`#${seq} fixed (AI4-DISEMBARK-WHOLLY): ${n} models fitted wholly within 3", the engine accepts the disembark`, () => {
    const { action, result, s, logs } = disembark(seq, true);
    assert.equal(action.type, 'CONFIRM_DISEMBARK');
    assert.equal(action.actor_unit_id, unit);
    assert.equal(outOfRange(cloneValue(load(seq).before.state) as Dict, action), 0);
    assert.equal(result.success, true, String(result.error ?? (result.errors ?? []).join('; ')));
    assert.equal(s.units[unit].embarked_in ?? null, null, 'disembarked');
    assert.equal((s.units[unit].models as Dict[]).filter((m) => m.alive !== false && m.position).length, n);
    assert.ok(logs.some((l) => l.includes('AI4-DISEMBARK-WHOLLY: fitted')), logs.filter((l) => l.includes('MOV-7')).join('\n'));
  });
}

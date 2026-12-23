// AIDecisionMaker._compute_charge_move with action_type APPLY_HEROIC_INTERVENTION_MOVE (and
// APPLY_CHARGE_MOVE on the same inputs) against Godot: the move SELFLESS SERVICE asks the AI for
// (tests/scenarios/sp/cus11e_selfless_service.json). The charge-move oracle covers only the
// recorded APPLY_CHARGE_MOVEs; this covers the HI branches (no coherency gate, no
// target_unit_ids, ABORT_HEROIC_INTERVENTION_MOVE, the HI description).
// Golden: 40k/tools/parity/export_ai_hi_move_goldens.gd -> fixtures/godot-ai-hi-move.json.gz
// (cus11e_c5_reactive, every Custodes unit x 5 seeds of the SELFLESS SERVICE roll and pick, rolls
// 1..6, both action types, Godot's own snapshot). Every case must match exactly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { cloneValue, type State } from '@w40k/engine/core';
import { parseGodotJson } from '@w40k/engine/state';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { configLayers } from '../src/data.ts';
import { computeChargeMove } from '../src/move/charge-move.ts';
import { cfContext, diffDecision, type Obj } from './support/cf-oracle.ts';
import { loadAiData } from './support/setup-oracle.ts';

const golden = parseGodotJson(new TextDecoder().decode(gunzipSync(readFileSync(fileURLToPath(new URL('./fixtures/godot-ai-hi-move.json.gz', import.meta.url)))))) as Obj;

test('computeChargeMove (Heroic Intervention form) matches Godot on the SELFLESS SERVICE board', () => {
  const data = loadAiData();
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(data));
  const loadout = nodeLoadoutContext();
  const fails: string[] = [];
  const kinds = new Map<string, number>();
  for (const cs of golden.cases as Obj[]) {
    const state = cloneValue(golden.states[cs.state]) as State;
    const engine = engineContextFor({ initialState: state }, { data: { loadout } as never });
    const c = cfContext(mem, data, engine, state);
    const mine = computeChargeMove(c, cloneValue(state) as Obj, cs.unit_id, cs.rolled, cs.targets, cs.player, cs.action_type);
    const d = diffDecision(mine, cs.result);
    if (d !== '') fails.push(`${cs.action_type} ${cs.unit_id} -> ${cs.targets} rolled ${cs.rolled} (seed ${cs.seed}): ${d}`);
    kinds.set(String(cs.result.type), (kinds.get(String(cs.result.type)) ?? 0) + 1);
  }
  assert.deepEqual(fails, []);
  // Not vacuous: both forms, and the HI-only abort, are in the golden.
  for (const k of ['APPLY_HEROIC_INTERVENTION_MOVE', 'APPLY_CHARGE_MOVE', 'ABORT_HEROIC_INTERVENTION_MOVE', 'SKIP_CHARGE']) assert.ok((kinds.get(k) ?? 0) > 0, `golden has ${k}: ${[...kinds]}`);
});

// Wave-12 human games (Z3's report; cf_g01 --human 2 --active on claude/w40k-wave11-integration 95dbe4d35, the runner's
// default faithful profile): two AI fight moves the engine refused, both copied Godot defects that the fixed profile
// already avoids. Faithful = the human game's exact refused move; fixed (FIXED_DEFECT_IDS) = a move the engine accepts.
//   - phone seq 742: Deffkoptas Beta's PILE_IN, their 42x75 mm ovals on each other (AI2-OVAL-CONSOLIDATE: Godot's
//     average-radius circle);
//   - desktop seq 787: the Gretchin's CONSOLIDATE leaves m10 / m11 out of coherency (AI2-FIGHT-MOVE-COHERENCY).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { State } from '@w40k/engine/core';
import { FIXED_DEFECT_IDS, withGodotDefectsFixed } from '@w40k/engine/engine';
import { engineContextFor, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { seededAiMemory } from '../src/seat/index.ts';
import { computeConsolidateAction } from '../src/move/consolidate.ts';
import { computePileInAction } from '../src/move/pile-in.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- engine dicts
const DATA = loadAiData();
const dump = (f: string): Obj => JSON.parse(gunzipSync(readFileSync(new URL(`fixtures/human-game/${f}`, import.meta.url))).toString()) as Obj;

function run(d: Obj, fixed: boolean): { action: Obj; valid: boolean; errors: string[] } {
  const state = structuredClone(d.before.state) as State;
  const ctx = engineContextFor({ initialState: state });
  if (fixed) withGodotDefectsFixed(ctx as never, ...FIXED_DEFECT_IDS);
  const snap = structuredClone(state) as Obj;
  const c = createAiContext({ mem: seededAiMemory(DATA, Number(d.aiSeed)), data: DATA, abilityEffects: ABILITY_EFFECTS, engine: ctx, state: snap as State, loadout: nodeLoadoutContext() });
  const unit = String(d.aiAction.unit_id);
  const action = (d.aiAction.type === 'PILE_IN' ? computePileInAction(c, snap, unit, 2) : computeConsolidateAction(c, snap, unit, 2)) as Obj;
  const v = ctx.registry.get(Number((state as Obj).meta.phase))!.validate(ctx, state as never, { ...action, player: 2 } as never) as Obj;
  return { action, valid: v.valid === true, errors: (v.errors ?? []) as string[] };
}

for (const [file, errors] of [
  ['cf_g01-w12-pile-in-seq742.json.gz', ['Model 3 would overlap with U_DEFFKOPTAS_B/4', 'Model 4 would overlap with U_DEFFKOPTAS_B/3']],
  ['cf_g01-w12-consolidate-seq787.json.gz', ['unit not in coherency: ["m10", "m11"]']],
] as const) {
  const d = dump(file);
  test(`${file}, faithful: the AI repeats the human game's refused ${d.aiAction.type}`, () => {
    const r = run(d, false);
    assert.deepEqual(r.action.movements, d.aiAction.movements);
    assert.equal(r.valid, false);
    assert.deepEqual(r.errors, [...errors]);
  });
  test(`${file}, fixed: the engine accepts the AI's ${d.aiAction.type}`, () => {
    const r = run(d, true);
    // accepted; the coherency take-back may hold every model (an empty CONSOLIDATE: no model moves)
    assert.equal(r.valid, true, r.errors.join(' | '));
  });
}

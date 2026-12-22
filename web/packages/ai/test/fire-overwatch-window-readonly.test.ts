// The FIRE OVERWATCH window decision (_decide_fire_overwatch_window_11e) reads
// a SNAPSHOT: Godot runs it on gs.create_snapshot(), so the snap-shot queries'
// lazy loadout stamps (_ensure_loadout_resolved: ranged_loadout, _loadout_version,
// ...) land in that copy and never in GameState. The TS decider must leave the
// live state untouched (it reads stampSafeView). Regression: g27 (replay-astartes,
// 2.1.0) diverged from Godot's state hash at #126 END_MOVEMENT when the decider
// stamped U_REPULSOR_A.models[0].ranged_loadout into the live state.
//
// Guard: at every recorded movement_phase_end decision with a FIRE OVERWATCH
// offer, on Godot's own state (rebuilt as test/support/window-oracle.ts does),
// the decider runs on a DEEP-FROZEN state (any write throws) and answers exactly
// as on an unfrozen copy; and some of those states do hold an unstamped shooter,
// so the guard covers the case that regressed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { applyStateChanges, cloneValue, type EngineContext, type State } from '@w40k/engine/core';
import { unitNeedsLoadoutStamp } from '@w40k/engine/data';
import { engineContextFor, fromBundle, nodeLoadoutContext } from '@w40k/engine/replay';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { enginePorts } from '../src/ports/engine.ts';
import { decideFireOverwatchWindow11e } from '../src/reactive/window.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';
import { engineDataTables } from './support/engine-data.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };

const FIX = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'engine', 'test', 'fixtures');
const BUNDLES = ['replay', 'replay-astartes']
  .map((d) => join(FIX, d))
  .filter((d) => existsSync(d))
  .flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.json.gz')).sort().map((f) => join(d, f)));

function deepFreeze<T>(v: T): T {
  if (v !== null && typeof v === 'object' && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Obj)[k]);
  }
  return v;
}

test('FIRE OVERWATCH window decisions leave the live state untouched (deep-frozen state, same answers)', () => {
  const data = loadAiData();
  let asked = 0;
  let unstampedShooters = 0;
  for (const path of BUNDLES) {
    const b = JSON.parse(new TextDecoder().decode(gunzipSync(readFileSync(path)))) as Obj;
    const decisions = [...(b.ai_window_decisions ?? [])]
      .filter((d: Obj) => d.window_id === 'movement_phase_end' && (d.offers ?? []).some((o: Obj) => o.stratagem_id === 'fire_overwatch_11e'))
      .sort((x: Obj, y: Obj) => x.seq - y.seq) as Obj[];
    if (decisions.length === 0) continue;
    const label = path.split('/').slice(-2).join('/');
    const source = fromBundle(b, label);
    const engCtx: EngineContext = engineContextFor(source, { data: engineDataTables() as never });
    const state: State = cloneValue(source.initialState);
    const loadout = nodeLoadoutContext();
    const ask = (recs: Obj[]): void => {
      for (const rec of recs) {
        const offer = (rec.offers as Obj[]).find((o) => o.stratagem_id === 'fire_overwatch_11e')!;
        const run = (st: State): unknown => {
          const mem = createAiMemory();
          loadConfigOverrides(mem, configLayers(data));
          const c = createAiContext({ mem, data, abilityEffects: ABILITY_EFFECTS, engine: engCtx, state: st, log: () => {}, ports: enginePorts(engCtx, st, loadout) });
          return decideFireOverwatchWindow11e(c, cloneValue(offer), 3);
        };
        for (const t of offer.targets ?? []) if (unitNeedsLoadoutStamp(state.units?.[String(t.unit_id)])) unstampedShooters++;
        const want = run(cloneValue(state));
        const frozen = deepFreeze(cloneValue(state));
        let got: unknown;
        try {
          got = run(frozen);
        } catch (e) {
          assert.fail(`${label} #${rec.seq}: the decision wrote into the state (${(e as Error).message})`);
        }
        assert.deepEqual(got, want, `${label} #${rec.seq}: same decision on the frozen state`);
        asked++;
      }
    };
    let next = 0;
    for (const step of source.steps) {
      const at = step.aiWindowDecisionsAt;
      if (at !== undefined) {
        const recs: Obj[] = [];
        while (next < decisions.length && Number(decisions[next].seq) < at) recs.push(decisions[next++]);
        if (recs.length > 0) ask(recs);
      }
      for (const batch of step.batches ?? []) applyStateChanges(state, batch.changes);
    }
    if (next < decisions.length) ask(decisions.slice(next));
  }
  assert.ok(asked > 0, 'recorded FIRE OVERWATCH window decisions found');
  assert.ok(unstampedShooters > 0, `some decisions face an unstamped shooter (the regressed case): ${unstampedShooters} of ${asked} decisions`);
});

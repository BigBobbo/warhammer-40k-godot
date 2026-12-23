// A refused Rapid Ingress set-up after USE_RAPID_INGRESS, against Godot
// (40k/tools/parity/export_rapid_ingress_stuck_goldens.gd on ri_pretrigger;
// AI3's ledger AI3-RI1).
// GODOT DEFECT Y3-5 (copied, .llm/godot-defects-copied.md): USE clears
// _awaiting_rapid_ingress and selects the unit, so DECLINE_RAPID_INGRESS and a
// second USE are refused; only a valid PLACE_RAPID_INGRESS_REINFORCEMENT clears
// _rapid_ingress_unit_id. After a refused set-up the phase holds
// (has_pending_end_of_phase_prompt) and the active player's END_MOVEMENT
// succeeds without completing the phase or re-prompting: no exit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createContext, dispatch, PhaseRegistry, startPhase } from '../src/core/index.ts';
import type { Action, EngineContext, State } from '../src/core/index.ts';
import { SeedSource } from '../src/rng/seeds.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { registerCodexModules } from '../src/codex/register.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';
import { liveStratagemRules } from '../src/stratagems/live-rules.ts';
import { missionCoreHooks } from '../src/missions/index.ts';
import { getPendingStratagemWindow, hasPendingStratagemWindow } from '../src/engine/windows/state.ts';
import { movementPhase } from '../src/phases/movement/index.ts';
import { ml } from '../src/phases/movement/local.ts';
import { Phase } from '../src/state/schema.ts';
import { readFixture } from './support/stratagem-goldens.ts';

type Dict = { [key: string]: any };
const GOLDEN = new URL('./fixtures/godot-rapid-ingress-stuck.json.gz', import.meta.url);
const golden: Dict | null = existsSync(GOLDEN) ? (readFixture(GOLDEN) as Dict) : null;
const SAVES = new URL('../../../../40k/tests/saves/', import.meta.url);

function makeCtx(): EngineContext {
  const ctx = createContext({ registry: new PhaseRegistry([movementPhase]), seeds: new SeedSource({ testModeSeed: 1, counter: 0 }), codex: registerCodexModules(), data: nodeEngineData(), hooks: missionCoreHooks() });
  ctx.stratagemRules = liveStratagemRules(ctx);
  return ctx;
}

function members(st: State, unit: string): Dict {
  const l = ml(st) as Dict;
  const ri = String(l._rapid_ingress_unit_id ?? '');
  return {
    _awaiting_rapid_ingress: !!l._awaiting_rapid_ingress,
    _rapid_ingress_player: Math.trunc(Number(l._rapid_ingress_player ?? 0)),
    _rapid_ingress_unit_id: ri,
    pending_end_prompt: !!l._awaiting_rapid_ingress || ri !== '',
    unit_status: Number((st.units[unit] as Dict).status),
  };
}

test('a refused Rapid Ingress set-up after USE leaves no exit, as in Godot (GODOT DEFECT Y3-5 copied)', { skip: golden === null ? 'golden not exported' : false }, () => {
  const g = golden as Dict;
  const c = g.case as Dict;
  const unit = String(g.unit);
  const r = loadSave(readFileSync(new URL(`${g.fixture}.w40ksave`, SAVES)), { codec: nodeGzipCodec });
  assert.ok(r.ok, 'load');
  const st = r.state as State;
  st.meta.phase = Phase.MOVEMENT;
  const ctx = makeCtx();
  startPhase(ctx, st);
  for (let i = 0; i < 4 && hasPendingStratagemWindow(st); i++) {
    const p = getPendingStratagemWindow(st) as Dict;
    assert.ok(dispatch(ctx, st, { type: 'DECLINE_WINDOW_STRATAGEM', player: Number(p.player) } as Action).success);
  }
  const end = dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action);
  assert.ok(end.success, `END_MOVEMENT: ${end.error}`);
  assert.deepEqual(members(st, unit), c.after_end, 'after END_MOVEMENT (Rapid Ingress prompt)');
  const use = dispatch(ctx, st, { type: 'USE_RAPID_INGRESS', unit_id: unit, player: 1 } as Action);
  assert.equal(use.success, c.use_success, `USE: ${use.error}`);
  assert.deepEqual(members(st, unit), c.after_use, 'after USE');
  const bad = c.bad_place as Action;
  assert.equal(movementPhase.validate(ctx, st, bad).valid, c.bad_place_valid, 'off-board set-up refused');
  const place = dispatch(ctx, st, bad);
  assert.equal(place.success, c.bad_place_success, 'refused PLACE');
  assert.deepEqual(members(st, unit), c.after_bad_place, 'after the refused set-up: still selected, still holding');
  for (const e of c.exits as Dict[]) assert.equal(movementPhase.validate(ctx, st, e.action as Action).valid, e.valid, `validate ${JSON.stringify(e.action)}`);
  assert.equal(st.meta.phase, Phase.MOVEMENT, 'still Movement');
  const end2 = dispatch(ctx, st, { type: 'END_MOVEMENT', player: 2 } as Action);
  assert.equal(end2.success, c.end_again_success, `END_MOVEMENT again: ${end2.error}`);
  assert.equal(st.meta.phase === Phase.MOVEMENT, !c.end_again_completed, 'END_MOVEMENT again does not complete the phase');
  assert.deepEqual(members(st, unit), c.after_end_again, 'after END_MOVEMENT again: unchanged');
  assert.equal(movementPhase.allowsCrossTurnAction(ctx, st, { type: 'END_MOVEMENT', player: 1 } as Action), c.cross_turn_end_p1, "the stuck player can't END_MOVEMENT out of turn");
});

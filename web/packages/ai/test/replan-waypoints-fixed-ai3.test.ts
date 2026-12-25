// GODOT DEFECT AI3-REPLAN-WAYPOINTS (.llm/defect-fix-plan.md, wave 4), from AI2's fixed-profile refusal sweep on the
// wave-10 epic-bell (orks-vs-custodes seed 27, .llm/evidence/ai2-sweep/ai3-stage-dense-generator-s27.json.gz): a
// Battlewagon Advance re-rolled to a 15" cap is re-planned (AIPlayer._execute_pending_advance_move); the re-plan
// doglegs round generator-38 (TWO-LEG), but Godot replaces only the destinations, so the driver stages the final spot
// as a straight line through the dense feature and the Movement phase refuses it (13.06).
//   faithful: STAGE_MODEL_MOVE m1 refused ("Dense terrain blocks this model's path (rule 13.06): generator-38");
//   fixed: the re-plan's waypoint is staged first, then the destination; the move is confirmed.
// Both runs play AI3-MOVE-TERRAIN fixed (its 13.06 gate is what plans the dogleg), as the fixed profile does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { executePendingAdvanceMove, type MoveDriverIo, type RouteResult } from '../src/driver/movement.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const FILE = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep', 'ai3-stage-dense-generator-s27.json.gz');
const DATA = loadAiData();
const UID = 'U_BATTLEWAGON_A';

function run(fixes: GodotDefectId[]): { sent: { type: string; ok: boolean; error: string }[]; confirmed: boolean } {
  const d = JSON.parse(gunzipSync(readFileSync(FILE)).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, {
    settings: { godotDefects: godotDefectsWithout(...fixes) },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = 1; // the deciding seat (decide() sets it before the move is planned)
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const sent: { type: string; ok: boolean; error: string }[] = [];
  let confirmed = false;
  const io: MoveDriverIo = {
    submit: (a) => {
      const r = dispatch(engine, state as State, cloneValue(a) as Action);
      sent.push({ type: String(a.type), ok: r.success, error: String(r.error ?? (r.errors ?? []).join(' | ')) });
      if (a.type === 'CONFIRM_UNIT_MOVE' && r.success) confirmed = true;
      return { success: r.success, error: r.error, errors: r.errors } as RouteResult;
    },
    snapshot: () => cloneValue(state) as Obj,
  };
  const decision = cloneValue([...(state.phase_log as Obj[])].reverse().find((a) => a.type === 'BEGIN_ADVANCE' && a.actor_unit_id === UID)) as Obj;
  const cap = Number(state.phase_state.movement.active_moves[UID].move_cap_inches);
  assert.equal(cap, 15);
  executePendingAdvanceMove(c, 1, decision, UID, io, cap);
  return { sent, confirmed };
}

test('faithful: the re-planned dogleg is staged as a straight line through generator-38 and refused', () => {
  const { sent } = run(['AI3-MOVE-TERRAIN']);
  assert.equal(sent[0].type, 'STAGE_MODEL_MOVE');
  assert.equal(sent[0].ok, false);
  assert.match(sent[0].error, /Dense terrain blocks this model's path \(rule 13\.06\): generator-38/);
});

test('fixed: the re-plan\'s waypoint is staged first, then the destination, and the move is confirmed', () => {
  const { sent, confirmed } = run(['AI3-MOVE-TERRAIN', 'AI3-REPLAN-WAYPOINTS']);
  assert.deepEqual(sent.slice(0, 3).map((s) => [s.type, s.ok]), [['STAGE_MODEL_MOVE', true], ['STAGE_MODEL_MOVE', true], ['CONFIRM_UNIT_MOVE', true]]);
  assert.ok(confirmed);
  for (const s of sent) assert.ok(!/Dense terrain/.test(s.error), s.error);
});

test('new games play it fixed', () => {
  assert.ok(FIXED_DEFECT_IDS.includes('AI3-REPLAN-WAYPOINTS'));
});

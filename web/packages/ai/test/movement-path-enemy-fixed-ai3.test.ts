// GODOT DEFECT AI3-PATH-ENEMY (.llm/defect-fix-plan.md), from the AI-vs-AI refusal sweep (orks-vs-custodes,
// fixed profile, --swap, seed 4; .llm/evidence/ai3-sweep/fixed-swap-s4-advance-replan-through-enemies.json.gz).
// The fixture is {aiAction, error, before:{state}}: the state the refused STAGE_MODEL_MOVE was sent on. The
// Battlewagon (P2, round 5) began an Advance and declined the re-roll (cap 15"); the re-plan for the rolled cap
// sends m1 on a straight line through enemy bases. Faithful, the stage is refused ("Cannot move through enemy
// models during Normal Move or Advance"); fixed, the planner tests the path as the phase does.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { GODOT_FAITHFUL, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { enemyPathCrossTester, pathCrossesEnemyBases } from '@w40k/engine/phases/movement';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { executePendingAdvanceMove, type MoveDriverIo, type RouteResult } from '../src/driver/movement.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep');
const DATA = loadAiData();
const NAME = 'ai3-stage-advance-through-enemies';
const UID = 'U_BATTLEWAGON_A';
const ENEMY_MSG = /Cannot move through enemy models during Normal Move or Advance/;

interface Sent { action: Obj; ok: boolean; error: string }

function setup(fixed: boolean) {
  const d = JSON.parse(gunzipSync(readFileSync(join(DIR, `${NAME}.json.gz`))).toString('utf8')) as Obj;
  const state = cloneValue(d.before.state) as Obj;
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: d.seed, counter: 0 } } as unknown as ReplaySource, {
    settings: { godotDefects: fixed ? godotDefectsWithout('AI3-PATH-ENEMY') : GODOT_FAITHFUL },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  mem.caches.currentPlayer = 2;
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const sent: Sent[] = [];
  const io: MoveDriverIo = {
    submit: (a) => {
      const r = dispatch(engine, state as State, cloneValue(a) as Action);
      sent.push({ action: a, ok: r.success, error: String(r.error ?? (r.errors ?? []).join(' | ')) });
      const out: RouteResult = { success: r.success, error: r.error, errors: r.errors };
      return out;
    },
    snapshot: () => cloneValue(state) as Obj,
  };
  const decision = cloneValue([...(state.phase_log as Obj[])].reverse().find((a) => a.type === 'BEGIN_ADVANCE' && a.actor_unit_id === UID)) as Obj;
  return { d, state, engine, c, io, sent, decision };
}

const cap = (state: Obj): number => Number(state.phase_state.movement.active_moves[UID].move_cap_inches);

describe('AI3-PATH-ENEMY: Advance re-plan through enemy bases (Battlewagon, cap 15")', () => {
  test('the dump: an Advance with the re-roll declined, and the refused stage', () => {
    const { d, state } = setup(false);
    assert.equal(state.phase_state.movement.active_moves[UID].mode, 'ADVANCE');
    assert.equal(cap(state), 15);
    assert.equal(d.aiAction.type, 'STAGE_MODEL_MOVE');
    assert.match(String(d.error), ENEMY_MSG);
  });

  test('faithful: the re-plan stages a path through enemy bases, and the engine refuses it', () => {
    const { state, c, io, sent, decision } = setup(false);
    assert.equal(decision.type, 'BEGIN_ADVANCE');
    executePendingAdvanceMove(c, 2, decision, UID, io, cap(state));
    assert.ok(sent.some((s) => s.action.type === 'STAGE_MODEL_MOVE' && !s.ok && ENEMY_MSG.test(s.error)),
      JSON.stringify(sent.map((s) => [s.action.type, s.ok, s.error])));
  });

  test('fixed: no path crosses an enemy base; the move is staged and confirmed', () => {
    const { state, engine, c, io, sent, decision } = setup(true);
    const before = cloneValue(state.units[UID].models) as Obj[];
    executePendingAdvanceMove(c, 2, decision, UID, io, cap(state));
    assert.ok(sent.length > 0);
    for (const s of sent) assert.ok(!ENEMY_MSG.test(s.error), JSON.stringify([s.action, s.error]));
    const confirm = sent.find((s) => s.action.type === 'CONFIRM_UNIT_MOVE');
    assert.ok(confirm?.ok, JSON.stringify(sent.map((s) => [s.action.type, s.ok, s.error])));
    // The Battlewagon moved, and its straight path does not cross an enemy base (judged on the start state).
    const start = setup(true).state;
    for (const m of state.units[UID].models as Obj[]) {
      const from = before.find((b) => b.id === m.id)!;
      assert.ok(Math.hypot(m.position.x - from.position.x, m.position.y - from.position.y) > 40, `${m.id} moved`);
      assert.equal(pathCrossesEnemyBases(engine, start as State, from.position, m.position, UID, from), false);
    }
  });
});

// The TWO-LEG dogleg's legs (Y3's review of AI3-PATH-ENEMY): the s27 dense-generator state (AI3-REPLAN-WAYPOINTS'
// fixture: Battlewagon Advance re-rolled to 15", doglegging round generator-38 via a waypoint near (531, 1080)), with
// one enemy model moved next to that waypoint (a constructed case: U_SHIELD_CAPTAIN_B m1 to (540, 1040)). The legs
// were tested against terrain only, so the waypoint is staged beside the enemy and refused, then the straight line
// through the generator, and the unit stays put. Fixed, a dogleg whose legs cross an enemy base does not clear the
// terrain, and the planner finds another legal move.
describe('AI3-PATH-ENEMY: the TWO-LEG dogleg legs (enemy beside the waypoint)', () => {
  const S27 = join(DIR, 'ai3-stage-dense-generator-s27.json.gz');
  const others: GodotDefectId[] = ['AI3-MOVE-TERRAIN', 'AI3-REPLAN-WAYPOINTS'];
  function runS27(fixes: GodotDefectId[]) {
    const d = JSON.parse(gunzipSync(readFileSync(S27)).toString('utf8')) as Obj;
    const state = cloneValue(d.before.state) as Obj;
    state.units.U_SHIELD_CAPTAIN_B.models[0].position = { x: 540, y: 1040 };
    const start = cloneValue(state) as Obj;
    const engine = engineContextFor({ initialState: state, rng: { testModeSeed: 1, counter: 0 } } as unknown as ReplaySource, {
      settings: { godotDefects: godotDefectsWithout(...fixes) },
    } as never);
    const mem = createAiMemory();
    loadConfigOverrides(mem, configLayers(DATA));
    mem.caches.currentPlayer = 1;
    const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
    const sent: Sent[] = [];
    const io: MoveDriverIo = {
      submit: (a) => {
        const r = dispatch(engine, state as State, cloneValue(a) as Action);
        sent.push({ action: a, ok: r.success, error: String(r.error ?? (r.errors ?? []).join(' | ')) });
        return { success: r.success, error: r.error, errors: r.errors } as RouteResult;
      },
      snapshot: () => cloneValue(state) as Obj,
    };
    const decision = cloneValue([...(state.phase_log as Obj[])].reverse().find((a) => a.type === 'BEGIN_ADVANCE' && a.actor_unit_id === UID)) as Obj;
    executePendingAdvanceMove(c, 1, decision, UID, io, cap(state));
    return { sent, start, engine };
  }

  test('without the leg test: the waypoint is staged beside the enemy and refused, and the unit stays put', () => {
    const { sent } = runS27(others);
    assert.deepEqual(sent.slice(0, 2).map((s) => [s.action.type, s.ok]), [['STAGE_MODEL_MOVE', false], ['STAGE_MODEL_MOVE', false]]);
    assert.match(sent[0].error, /engagement range/);
    assert.match(sent[1].error, /Dense terrain blocks this model's path \(rule 13\.06\): generator-38/);
    assert.ok(!sent.some((s) => s.action.type === 'CONFIRM_UNIT_MOVE' && s.ok));
    assert.equal(sent.at(-1)?.action.type, 'REMAIN_STATIONARY');
  });

  test('fixed: no staged leg crosses an enemy base; the move is staged and confirmed', () => {
    const { sent, start, engine } = runS27([...others, 'AI3-PATH-ENEMY']);
    for (const s of sent) assert.ok(s.ok, JSON.stringify([s.action, s.error]));
    assert.ok(sent.some((s) => s.action.type === 'CONFIRM_UNIT_MOVE'));
    const model = (start.units[UID].models as Obj[])[0];
    let from = model.position as { x: number; y: number };
    for (const s of sent.filter((x) => x.action.type === 'STAGE_MODEL_MOVE')) {
      const [x, y] = s.action.payload.dest as number[];
      assert.equal(pathCrossesEnemyBases(engine, start as State, from, { x, y }, UID, model), false);
      from = { x, y };
    }
  });
});

// Perf (exact): enemyPathCrossTester (the AI planner's tester: enemy list gathered once, box pre-reject) answers
// what pathCrossesEnemyBases answers, path for path, on the seed-4 state (deterministic random paths).
test('enemyPathCrossTester = pathCrossesEnemyBases (seed-4 state, 3000 paths, three base shapes)', () => {
  const { state, engine } = setup(true);
  const tester = enemyPathCrossTester(engine, state as State, UID);
  let seed = 12345;
  const rnd = (): number => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const bw = (state.units[UID].models as Obj[])[0];
  const models: Obj[] = [bw, { ...bw, base_mm: 32, base_type: 'circular', base_dimensions: {} }, { ...bw, base_mm: 0, base_type: 'oval', base_dimensions: { length: 90, width: 52 }, rotation: 0.7 }];
  let hits = 0;
  for (let i = 0; i < 3000; i++) {
    const model = models[i % models.length];
    const from = { x: rnd() * 1760, y: rnd() * 2400 };
    const to = { x: from.x + (rnd() - 0.5) * 1200, y: from.y + (rnd() - 0.5) * 1200 };
    const want = pathCrossesEnemyBases(engine, state as State, from, to, UID, model);
    assert.equal(tester(from, to, model), want, JSON.stringify({ i, from, to }));
    if (want) hits += 1;
  }
  assert.ok(hits > 100 && hits < 2900, `a mix of crossing and clear paths (${hits})`);
});

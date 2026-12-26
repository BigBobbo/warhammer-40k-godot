// GODOT DEFECT AI3-ADV-CAP / AI3-MOVE-DEAD (.llm/defect-fix-plan.md, wave 4), from AI2's AI-vs-AI refusal
// sweep (orks-vs-custodes, fixed profile; .llm/evidence/ai2-sweep/). Each fixture is
// {aiAction, error, before:{state}}: the state the refused action was sent on.
//   AI3-ADV-CAP: an Advance whose roll resolved at once stages the M+2" plan (AIPlayer.gd:2726). Allarus M7
//     rolled 1 (cap 8"); the plan moves m2 8.55": faithful, the engine refuses it; fixed, the AI re-plans for 8".
//   AI3-MOVE-DEAD: a battle-shocked Battlewagon's Fall Back destroyed it at BEGIN (Desperate Escape);
//     faithful, the retries re-begin it and the engine refuses ("unit not on the battlefield"); fixed, it stops.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch, type Action, type State } from '@w40k/engine/core';
import { engineContextFor, type ReplaySource } from '@w40k/engine/replay';
import { FIXED_DEFECT_IDS, GODOT_FAITHFUL, godotDefectsWithout, type GodotDefectId } from '@w40k/engine/engine';
import { createAiContext } from '../src/context.ts';
import { configLayers } from '../src/data.ts';
import { createAiMemory } from '../src/memory.ts';
import { loadConfigOverrides } from '../src/params.ts';
import { afterMovementBegin, executeAiMovement, type MoveDriverIo, type RouteResult } from '../src/driver/movement.ts';
import { ABILITY_EFFECTS, loadAiData } from './support/setup-oracle.ts';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- dumped state JSON

const DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'refusal-sweep');
const DATA = loadAiData();
const dump = (name: string): Obj => JSON.parse(gunzipSync(readFileSync(join(DIR, `${name}.json.gz`))).toString('utf8')) as Obj;

interface Sent { action: Obj; ok: boolean; error: string }

function setup(name: string, fixedId: GodotDefectId | null, defects?: ReadonlySet<GodotDefectId>) {
  const d = dump(name);
  const state = cloneValue(d.before.state) as Obj;
  const engine = engineContextFor({ initialState: state, rng: { testModeSeed: d.seed, counter: 0 } } as unknown as ReplaySource, {
    settings: { godotDefects: defects ?? (fixedId === null ? GODOT_FAITHFUL : godotDefectsWithout(fixedId)) },
  } as never);
  const mem = createAiMemory();
  loadConfigOverrides(mem, configLayers(DATA));
  const c = createAiContext({ mem, data: DATA, abilityEffects: ABILITY_EFFECTS, engine, state: state as State, log: () => {} });
  const sent: Sent[] = [];
  const io: MoveDriverIo = {
    submit: (a) => {
      const r = dispatch(engine, state as State, cloneValue(a) as Action);
      const res = (r.result ?? {}) as Obj;
      sent.push({ action: a, ok: r.success, error: String(r.error ?? (r.errors ?? []).join(' | ')) });
      const out: RouteResult = { success: r.success, error: r.error, errors: r.errors };
      if (res.awaiting_reroll) out.awaiting_reroll = true;
      return out;
    },
    snapshot: () => cloneValue(state) as Obj,
  };
  const decision = cloneValue([...(state.phase_log as Obj[])].reverse().find((a) => String(a.type).startsWith('BEGIN_') && a.actor_unit_id === d.aiAction.actor_unit_id)) as Obj;
  return { d, state, c, io, sent, decision };
}

const capOf = (state: Obj) => (uid: string) => Number(state.units[uid]?.flags?.move_cap_inches ?? 0);
const inches = (a: Obj, b: Obj) => Math.hypot(a.x - b.x, a.y - b.y) / 40;

describe('AI3-ADV-CAP: Advance roll of 1 resolved at once (Allarus M7, cap 8")', () => {
  const UID = 'U_ALLARUS_CUSTODIANS_A';
  test('faithful: the M+2" plan is staged and refused (would exceed movement cap)', () => {
    const { state, c, io, sent, decision } = setup('ai3-stage-move-cap', null);
    assert.equal(decision.type, 'BEGIN_ADVANCE');
    assert.equal(state.phase_state.movement.active_moves[UID].move_cap_inches, 8);
    afterMovementBegin(c, 2, decision, { success: true }, io, capOf(state));
    const first = sent[0];
    assert.equal(first.action.type, 'STAGE_MODEL_MOVE');
    assert.equal(first.ok, false);
    assert.match(first.error, /would exceed movement cap: 8\.5" > 8\.0"/);
  });

  test('fixed: re-planned for the rolled 8", staged without a cap refusal and confirmed', () => {
    const { state, c, io, sent, decision } = setup('ai3-stage-move-cap', 'AI3-ADV-CAP');
    const before = cloneValue(state.units[UID].models) as Obj[];
    afterMovementBegin(c, 2, decision, { success: true }, io, capOf(state));
    assert.ok(sent.length > 0);
    for (const s of sent) assert.ok(!/exceed movement cap/.test(s.error), JSON.stringify(s.action));
    const confirm = sent.find((s) => s.action.type === 'CONFIRM_UNIT_MOVE');
    assert.ok(confirm?.ok, 'the move is confirmed');
    for (const m of state.units[UID].models as Obj[]) {
      if (m.alive === false) continue;
      const from = before.find((b) => b.id === m.id)!.position;
      assert.ok(inches(from, m.position) <= 8.0 + 1e-6, `${m.id} moved ${inches(from, m.position)}"`);
    }
  });
});

describe('AI3-MOVE-DEAD: the Fall Back destroyed the unit at BEGIN (battle-shocked Battlewagon)', () => {
  const UID = 'U_BATTLEWAGON_A';
  test('faithful: the retries keep sending actions for the destroyed unit, and the engine refuses them', () => {
    const { state, c, io, sent, decision } = setup('ai3-fall-back-not-on-board', null);
    assert.ok((state.units[UID].models as Obj[]).every((m) => m.alive === false));
    assert.equal(decision.type, 'BEGIN_FALL_BACK');
    assert.equal(executeAiMovement(c, 2, decision, io), false);
    assert.ok(sent.some((s) => s.action.type === 'BEGIN_FALL_BACK' && !s.ok && /not on the battlefield/.test(s.error)), JSON.stringify(sent.map((s) => [s.action.type, s.ok, s.error])));
    assert.ok(sent.filter((s) => !s.ok).length >= 2);
  });

  test('fixed: a destroyed unit sends nothing more', () => {
    const { c, io, sent, decision } = setup('ai3-fall-back-not-on-board', 'AI3-MOVE-DEAD');
    assert.equal(executeAiMovement(c, 2, decision, io), false);
    assert.deepEqual(sent, []);
  });
});

// GODOT DEFECT AI3-MOVE-ENEMY-PATH (wave 13, found on train head 2 by whatif's ai-refusal-sweep: orks-vs-custodes
// fixed swap seed 4, y3-stage-through-enemy): Godot's planner tests a path against MONSTER / VEHICLE bases only, so
// P2's Battlewagon Advance (R5) runs straight across the Custodes Shield-Captain (40 mm base, 19.5 px off the line)
// and MovementPhase refuses it: "Cannot move through enemy models during Normal Move or Advance" (11e: a model cannot
// be moved through enemy models; only FLY / move-through abilities may). Fixed: the planner asks the phase's own test.
describe('AI3-MOVE-ENEMY-PATH: an Advance planned across an enemy model (Battlewagon over the Shield-Captain)', () => {
  const UID = 'U_BATTLEWAGON_A';
  // the sweep's profile (every fix this build has), with this id copied / fixed: the other fixes shape the plan
  const ID: GodotDefectId = 'AI3-MOVE-ENEMY-PATH';
  const withId = godotDefectsWithout(...FIXED_DEFECT_IDS.filter((x) => x !== ID));
  const allFixed = godotDefectsWithout(...FIXED_DEFECT_IDS);
  test('copied (every other fix on): the straight-line plan is staged and refused (through enemy models)', () => {
    const { state, c, io, sent, decision } = setup('y3-stage-through-enemy', null, withId);
    assert.equal(decision.type, 'BEGIN_ADVANCE');
    assert.equal(state.phase_state.movement.active_moves[UID].mode, 'ADVANCE');
    afterMovementBegin(c, 2, decision, { success: true }, io, capOf(state));
    const refused = sent.filter((s) => s.action.type === 'STAGE_MODEL_MOVE' && !s.ok);
    assert.ok(refused.some((s) => /Cannot move through enemy models during Normal Move or Advance/.test(s.error)), JSON.stringify(sent.map((s) => [s.action.type, s.ok, s.error])));
  });

  test('fixed (every fix on): no stage is refused for crossing an enemy model, and the move is confirmed', () => {
    const { state, c, io, sent, decision } = setup('y3-stage-through-enemy', ID, allFixed);
    const from = cloneValue(state.units[UID].models[0].position) as Obj;
    afterMovementBegin(c, 2, decision, { success: true }, io, capOf(state));
    assert.ok(sent.length > 0);
    for (const s of sent) assert.ok(!/through enemy models/.test(s.error), JSON.stringify(s.action));
    const confirm = sent.find((s) => s.action.type === 'CONFIRM_UNIT_MOVE');
    assert.ok(confirm?.ok, `the move is confirmed (${JSON.stringify(sent.map((s) => [s.action.type, s.ok, s.error]))})`);
    assert.ok(inches(from, state.units[UID].models[0].position) > 0.5, 'the Battlewagon still advances');
  });
});

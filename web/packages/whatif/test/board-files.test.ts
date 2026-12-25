// The what-if UI's board (@w40k/board: renderBoardSvg, a LiveSession as the option builder
// makes it, unitMoveActions drags), the legal-action picker groups (src/legal.ts), Godot replay bundles as starts
// (src/bundle.ts) and the unified file loader (src/files.ts), on the real 40k
// scenario of the exit harness (engine phases, random legal play) and the
// committed Godot recordings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { startPhase } from '@w40k/engine/core';
import type { Action, EngineContext, State } from '@w40k/engine/core';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { computeStateHash, Phase } from '@w40k/engine/state';
import { renderBoardSvg } from '@w40k/board/svg';
import { LiveSession } from '@w40k/board/session';
import { unitMoveActions } from '@w40k/board/move';
import { actingUnit } from '@w40k/board/flows';
import { KeyedSeedSource } from '@w40k/sim';
import { actionKind, hasBoardUnits, mentionsUnit } from '../src/legal.ts';
import { bundleSource, bundleStateAt, bundleTimeline, isReplayBundle } from '../src/bundle.ts';
import { calcTableToState } from '../src/calc-table.ts';
import { loadStartFile } from '../src/files.ts';
import { legalIn, stateAfter } from '../src/options.ts';
import { createScenario } from '../scripts/exit/scenario.ts';

const gen = (f: string) => JSON.parse(readFileSync(fileURLToPath(new URL(`../../engine/src/data/generated/${f}`, import.meta.url)), 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const fixture = (name: string) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const calcRoot = (name: string): State => calcTableToState(JSON.parse(gunzipSync(readFileSync(fixture(`calc-live-${name}.json.gz`))).toString()), deps).state;
const BUNDLE = fileURLToPath(new URL('../../engine/test/fixtures/replay/g11_cvc_take_and_hold_mirror_2_4011.json.gz', import.meta.url));
const nodeGunzip = async (b: Uint8Array): Promise<Uint8Array> => new Uint8Array(gunzipSync(b));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- engine state is untyped JSON
type Dict = { [k: string]: any };
const placedUnits = (s: State, owner?: number): string[] =>
  Object.keys(s.units).filter((u) => (owner === undefined || Number(s.units[u].owner) === owner) && (s.units[u].models as Dict[]).some((m) => m.alive !== false && m.position));
const centre = (s: State, uid: string): { x: number; y: number } => {
  const ms = (s.units[uid].models as Dict[]).filter((m) => m.alive !== false && m.position);
  return { x: ms.reduce((a, m) => a + Number(m.position.x), 0) / ms.length, y: ms.reduce((a, m) => a + Number(m.position.y), 0) / ms.length };
};
const movedInchesOf = (a: State, b: State, uid: string): number => {
  const p = centre(a, uid);
  const q = centre(b, uid);
  return Math.hypot(q.x - p.x, q.y - p.y) / 40;
};

test('board (@w40k/board renderBoardSvg) of a calc start: zones, terrain, one unit group per placed unit, 44" x 60" in board px', () => {
  const s = calcRoot('orks-vs-custodes');
  assert.ok(hasBoardUnits(s), 'the builder shows the board for this state');
  const svg = renderBoardSvg(s);
  assert.equal((svg.match(/<g class="unit[ "]/g) ?? []).length, placedUnits(s).length);
  assert.ok(svg.includes('class="zone" data-player="1"') && svg.includes('class="zone" data-player="2"'), 'both deployment zones');
  assert.ok((svg.match(/class="terrain-piece"/g) ?? []).length > 10);
  assert.ok(svg.includes('viewBox="0 0 1760 2400"'), '44" x 60" at 40 px per inch');
});

test('option builder board on the 40k engine (LiveSession as the controller makes it): END_COMMAND, a 3" drag the engine accepts and the sim replays, a 25" one it rejects', async () => {
  const scenario = await createScenario({ policy: 'legal' });
  const root = calcRoot('orks-vs-custodes');
  const seed = 11;
  // controller.ts openBuilder: the scenario's context with the sim's keyed dice; the start enters its phase.
  const make = (): EngineContext => scenario.createContext(new KeyedSeedSource(seed), structuredClone(root) as State);
  const enter = (ctx: EngineContext, st: State): void => {
    if (scenario.start) scenario.start(ctx, st);
    else startPhase(ctx, st);
  };
  const session = new LiveSession(root, make, enter as never);
  assert.equal(session.phase, Phase.COMMAND);
  const end = legalIn(scenario, session.state as State, seed).actions.find((a) => a.type === 'END_COMMAND');
  assert.ok(end, 'END_COMMAND listed');
  assert.ok(session.dispatch(end as Dict).success);
  assert.equal(session.phase, Phase.MOVEMENT);
  const actor = Number(session.state.meta.active_player);
  const before = structuredClone(session.state) as State;
  let moved: { uid: string; d: number } | null = null;
  const rejected: string[] = [];
  for (const uid of placedUnits(before, actor).sort()) {
    const c = centre(before, uid);
    const dir = Math.sign(1200 - c.y) || 1;
    const acts = unitMoveActions(session.state, uid, 0, dir * 3 * 40, 'BEGIN_NORMAL_MOVE');
    assert.equal(acts[0].type, 'BEGIN_NORMAL_MOVE');
    assert.equal(acts.at(-1)!.type, 'CONFIRM_UNIT_MOVE');
    const v = session.trial(acts);
    if (!v.valid) {
      rejected.push(`${uid}: ${v.reason}`);
      continue;
    }
    const far = unitMoveActions(session.state, uid, 0, dir * 25 * 40, 'BEGIN_NORMAL_MOVE');
    assert.equal(session.trial(far).valid, false, 'a 25" normal move is rejected by the engine');
    assert.ok(session.dispatchAll(acts).valid);
    moved = { uid, d: movedInchesOf(before, session.state as State, uid) };
    break;
  }
  assert.ok(moved, `some unit could move 3": ${rejected.join(' | ')}`);
  assert.ok(Math.abs(moved!.d - 3) < 0.05, `moved ${moved!.d}"`);
  // The option = the session's history; the sim (play-outs, the builder's check) replays it to the same state.
  const steps = session.history.map((h) => h.action);
  assert.equal(steps[0].type, 'END_COMMAND');
  const r = stateAfter(scenario, root, steps as never, seed, { startPhase: true });
  assert.ok(r.ok, r.error);
  assert.ok(Math.abs(movedInchesOf(before, r.state, moved!.uid) - 3) < 0.05, 'the sim replays the same move');
});

test('picker groups: kind of an action, actions that name a unit', () => {
  assert.equal(actionKind({ type: 'BEGIN_NORMAL_MOVE' }), 'move');
  assert.equal(actionKind({ type: 'MINI_MOVE' }), 'move');
  assert.equal(actionKind({ type: 'SHOOT' }), 'shoot');
  assert.equal(actionKind({ type: 'DECLARE_CHARGE' }), 'charge');
  assert.equal(actionKind({ type: 'SKIP_CHARGE' }), 'charge');
  assert.equal(actionKind({ type: 'USE_STRATAGEM' }), 'stratagem');
  assert.equal(actionKind({ type: 'END_MOVEMENT' }), 'end');
  assert.equal(actionKind({ type: 'ASSIGN_ATTACKS' }, Phase.FIGHT), 'fight');
  assert.equal(actionKind({ type: 'ASSIGN_ATTACKS' }, Phase.SHOOTING), 'shoot');
  assert.ok(mentionsUnit({ type: 'SHOOT', actor_unit_id: 'U1', payload: { assignments: [{ target_unit_id: 'U9' }] } }, 'U9'));
  assert.ok(!mentionsUnit({ type: 'SHOOT', actor_unit_id: 'U1' }, 'U2'));
});

test('replay bundle as a start: Godot\'s recorded state before action N (state hashes of the recording), timeline per phase start, incremental', () => {
  const b = JSON.parse(gunzipSync(readFileSync(BUNDLE)).toString());
  assert.ok(isReplayBundle(b));
  const tl = bundleTimeline(b);
  assert.ok(tl.length > 30);
  assert.ok(tl.every((p, i) => i === 0 || p.index > tl[i - 1].index));
  // Before action N+1 = after action N and the phase events that followed it: the hash Godot recorded last at that point.
  let checked = 0;
  for (const n of [0, 37, 105, 212, 400, 640]) {
    const evs: Array<{ [k: string]: unknown }> = (b.phase_events as Array<{ [k: string]: unknown }>).filter((e) => Number(e.after_action_index) === n);
    const want: unknown = evs.length ? evs[evs.length - 1].state_hash : (b.actions as Array<{ [k: string]: unknown }>)[n].state_hash_after;
    assert.equal(computeStateHash(bundleStateAt(b, n + 1)), Number(want), `state before action ${n + 1}`);
    checked += 1;
  }
  assert.equal(checked, 6);
  // The source's incremental path gives the same states as a fresh replay, forwards and back.
  const src = bundleSource('g11', 'g11', b);
  for (const n of [50, 300, 120, 640]) assert.equal(computeStateHash(src.stateAt(n)), computeStateHash(bundleStateAt(b, n)), `incremental state at ${n}`);
  assert.equal(src.actionCount, b.actions.length);
});

test('file loader: replay bundle (.json.gz), calc live table, engine state, Godot save', async () => {
  const g = await loadStartFile(new Uint8Array(readFileSync(BUNDLE)), 'g11.json.gz', { gunzip: nodeGunzip });
  assert.ok(g.ok && g.kind === 'bundle', JSON.stringify(g).slice(0, 200));
  const calcBytes = new Uint8Array(readFileSync(fixture('calc-live-ironhands-vs-wolves.json.gz')));
  const noDeps = await loadStartFile(calcBytes, 'table.json.gz', { gunzip: nodeGunzip });
  assert.ok(!noDeps.ok && /deployment/.test(noDeps.error));
  const c = await loadStartFile(calcBytes, 'table.json.gz', { gunzip: nodeGunzip, calcDeps: async () => deps });
  assert.ok(c.ok && c.kind === 'calc' && c.startPhase === true);
  const st = await loadStartFile(new TextEncoder().encode(JSON.stringify(calcRoot('orks-vs-custodes'))), 'state.json', { gunzip: nodeGunzip });
  assert.ok(st.ok && st.kind === 'state' && st.startPhase === false);
  const save = await loadStartFile(new Uint8Array(readFileSync(fileURLToPath(new URL('../../../../40k/tests/saves/cus11e_c5_reactive.w40ksave', import.meta.url)))), 'x.w40ksave', { gunzip: nodeGunzip });
  assert.ok(save.ok && save.kind === 'save', JSON.stringify(save).slice(0, 200));
  const bad = await loadStartFile(new TextEncoder().encode('{"hello":1}'), 'x.json', { gunzip: nodeGunzip });
  assert.ok(!bad.ok);
});

test('board: an attached character is not pickable (it moves with its bodyguard unit); its bodyguard is', () => {
  // The option builder is @w40k/board's BoardUI: a click / drag on an attached character acts for its bodyguard
  // (flows.ts actingUnit), whose move carries the character's models (unitMoveActions); the bodyguard acts for itself.
  const s = calcRoot('ironhands-vs-wolves');
  const attached = Object.entries(s.units).filter(([, u]) => typeof (u as { attached_to?: unknown }).attached_to === 'string' && (u as { attached_to: string }).attached_to !== '');
  assert.ok(attached.length > 0, 'the Iron Hands vs Space Wolves table has attached leaders');
  for (const [uid, u] of attached) {
    const bodyguard = (u as { attached_to: string }).attached_to;
    assert.equal(actingUnit(s, uid), bodyguard, `${uid} (attached to ${bodyguard}) acts through its bodyguard`);
    assert.equal(actingUnit(s, bodyguard), bodyguard, `its bodyguard ${bodyguard} acts for itself`);
    const placed = (s.units[uid].models as Dict[]).filter((m) => m.alive !== false && m.position);
    if (placed.length === 0) continue;
    const staged = unitMoveActions(s, bodyguard, 0, 40, 'BEGIN_NORMAL_MOVE').filter((a) => a.type === 'STAGE_MODEL_MOVE');
    assert.ok(staged.some((a) => a.payload.model_source_unit_id === uid), `the bodyguard's move carries ${uid}'s models`);
    assert.equal(staged.every((a) => a.actor_unit_id === bodyguard), true, 'every staged model acts for the bodyguard');
  }
});

test('describeActions: an option as the player reads it: descriptions, and a unit\'s move as one line ("<unit>: normal move N\\"")', async () => {
  const { describeActions, describeMoves } = await import('../src/options.ts');
  const scenario = await createScenario({ policy: 'legal' });
  const root = calcRoot('orks-vs-custodes');
  const entered = stateAfter(scenario, root, [], 11, { startPhase: true });
  const end = legalIn(scenario, entered.state, 11).actions.find((a) => a.type === 'END_COMMAND')!;
  const inMove = stateAfter(scenario, root, [end], 11, { startPhase: true }).state;
  const uid = 'U_BATTLEWAGON_A';
  // the board's 4" drag of the unit (BoardUI: BEGIN … STAGE_MODEL_MOVE … CONFIRM, no description), named from the root
  const moved = unitMoveActions(inMove, uid, 0, 160, 'BEGIN_NORMAL_MOVE') as Action[];
  const acts = describeMoves(root, [end, ...moved]).slice(1);
  assert.deepEqual(describeActions([end, ...acts]), ['End Command Phase', 'Battlewagon: normal move 4.0"']);
  const r = stateAfter(scenario, root, [end, ...acts], 11, { startPhase: true });
  assert.ok(r.ok, `the engine takes the described move (the description is a panel field): ${r.error ?? ''}`);
  // a move with no description (an option saved before): the unit and its models
  const bare = acts.map(({ description: _d, ...a }) => a);
  assert.deepEqual(describeActions(bare), [`Battlewagon A: move (${acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length} model${acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length === 1 ? '' : 's'})`]);
  // an unfinished move (no CONFIRM) stays as its raw steps
  assert.equal(describeActions(acts.slice(0, 1))[0].startsWith('BEGIN_NORMAL_MOVE'), true);
});

// C1 x SIM: the board's own actions carry no description (its End Command button sends { type: 'END_COMMAND' }), so
// SIM's option lines ("End Command Phase → Boyz: normal move 4.0\"", the "Started from what-if" game-log note) read
// TYPE key=value. The builder names each board step from the legal list it was taken from (controller legalAt).
test('legalDescription: a board step named from the legal list it was taken from (End Command Phase, Move <unit>); move steps left to describeMoves', async () => {
  const { describeActions, describeMoves, legalDescription } = await import('../src/options.ts');
  const scenario = await createScenario({ policy: 'legal' });
  const root = calcRoot('orks-vs-custodes');
  const entered = stateAfter(scenario, root, [], 11, { startPhase: true });
  const legal0 = legalIn(scenario, entered.state, 11).actions;
  assert.equal(legalDescription({ type: 'END_COMMAND' } as Action, legal0), 'End Command Phase');
  assert.equal(legalDescription({ type: 'END_COMMAND', player: 1, payload: {} } as Action, legal0), 'End Command Phase', 'player / an empty payload do not tell actions apart');
  assert.equal(legalDescription({ type: 'END_MOVEMENT' } as Action, legal0), undefined, 'not on offer: no name');
  assert.equal(legalDescription({ type: 'END_COMMAND', description: 'mine' } as Action, legal0), 'mine', 'a step that has one keeps it');
  const end = { type: 'END_COMMAND' } as Action;
  const inMove = stateAfter(scenario, root, [end], 11, { startPhase: true }).state;
  const legal1 = legalIn(scenario, inMove, 11).actions;
  const uid = 'U_BATTLEWAGON_A';
  const moved = unitMoveActions(inMove, uid, 0, 160, 'BEGIN_NORMAL_MOVE') as Action[];
  const want = legal1.find((a) => a.type === 'BEGIN_NORMAL_MOVE' && a.actor_unit_id === uid)?.description;
  assert.ok(want, 'the legal list names the move');
  assert.equal(legalDescription(moved[0], legal1), want);
  assert.equal(legalDescription({ type: 'BEGIN_NORMAL_MOVE', actor_unit_id: 'U_NOT_THERE' } as Action, legal1), undefined, 'another unit: no match');
  assert.equal(legalDescription(moved.at(-1)!, legal1), undefined, 'CONFIRM is named by describeMoves, not the list');
  const named = [{ ...end, description: legalDescription(end, legal0) }, ...moved] as Action[];
  assert.deepEqual(describeActions(describeMoves(root, named)), ['End Command Phase', 'Battlewagon: normal move 4.0"']);
});

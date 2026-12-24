// The what-if UI's mini board (src/board.ts), Godot replay bundles as starts
// (src/bundle.ts) and the unified file loader (src/files.ts), on the real 40k
// scenario of the exit harness (engine phases, random legal play) and the
// committed Godot recordings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import type { State } from '@w40k/engine/core';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { computeStateHash, Phase } from '@w40k/engine/state';
import { actionKind, boardHtml, mentionsUnit, moveActions, movedInches, ownPlacedUnits, placedModels, centroid } from '../src/board.ts';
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

test('board: zones, terrain, one token group per placed unit, the selection, the pickable units', () => {
  const s = calcRoot('orks-vs-custodes');
  const placed = Object.keys(s.units).filter((u) => placedModels(s, u).length > 0);
  const mine = ownPlacedUnits(s, 1);
  const html = boardHtml(s, { selected: [...mine][0], pickable: mine });
  assert.equal((html.match(/<g class="wi-unit /g) ?? []).length, placed.length);
  assert.equal((html.match(/data-wi="board-unit"/g) ?? []).length, mine.size, 'only the actor\'s units are clickable');
  assert.equal((html.match(/class="wi-unit p\d sel/g) ?? []).length, 1);
  assert.ok(html.includes('class="wi-zone p1"') && html.includes('class="wi-zone p2"'));
  assert.ok((html.match(/class="wi-terrain"/g) ?? []).length > 10);
  assert.ok(html.includes('viewBox="0 0 1760 2400"'), '44" x 60" at 40 px per inch');
});

test('board move on the 40k engine: END_COMMAND, then a 3" normal move (BEGIN, STAGE per model, CONFIRM) the engine accepts; a 25" move it rejects', async () => {
  const scenario = await createScenario({ policy: 'legal' });
  const root = calcRoot('orks-vs-custodes');
  const seed = 11;
  const entered = stateAfter(scenario, root, [], seed, { startPhase: true });
  assert.ok(entered.ok, entered.error);
  assert.equal(Number(entered.state.meta.phase), Phase.COMMAND);
  const l = legalIn(scenario, entered.state, seed);
  const end = l.actions.find((a) => a.type === 'END_COMMAND');
  assert.ok(end, `END_COMMAND listed (${l.actions.map((a) => a.type).join(', ')})`);
  const inMove = stateAfter(scenario, root, [end!], seed, { startPhase: true });
  assert.ok(inMove.ok, inMove.error);
  assert.equal(Number(inMove.state.meta.phase), Phase.MOVEMENT);
  assert.equal(moveActions(entered.state, 'x', { x: 0, y: 0 }, 'NORMAL', 1), null, 'no board move outside the Movement phase');
  const actor = Number(inMove.state.meta.active_player);
  // A unit of the actor that moves 3" towards the board centre (away from its own edge) legally.
  let moved: { uid: string; d: number } | null = null;
  const rejected: string[] = [];
  for (const uid of [...ownPlacedUnits(inMove.state, actor)].sort()) {
    const c = centroid(placedModels(inMove.state, uid).map((m) => m.pos))!;
    const dir = Math.sign(1200 - c.y) || 1;
    const acts = moveActions(inMove.state, uid, { x: c.x, y: c.y + dir * 3 * 40 }, 'NORMAL', actor)!;
    assert.equal(acts[0].type, 'BEGIN_NORMAL_MOVE');
    assert.equal(acts.at(-1)!.type, 'CONFIRM_UNIT_MOVE');
    assert.equal(acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length, placedModels(inMove.state, uid).length);
    const r = stateAfter(scenario, root, [end!, ...acts], seed, { startPhase: true });
    if (r.ok) {
      moved = { uid, d: movedInches(inMove.state, r.state, uid) };
      const far = moveActions(inMove.state, uid, { x: c.x, y: c.y + dir * 25 * 40 }, 'NORMAL', actor)!;
      const r2 = stateAfter(scenario, root, [end!, ...far], seed, { startPhase: true });
      assert.equal(r2.ok, false, 'a 25" normal move is rejected by the engine');
      break;
    }
    rejected.push(`${uid}: ${r.error}`);
  }
  assert.ok(moved, `some unit could move 3": ${rejected.join(' | ')}`);
  assert.ok(Math.abs(moved!.d - 3) < 0.05, `moved ${moved!.d}"`);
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
  const s = calcRoot('ironhands-vs-wolves');
  const attached = Object.entries(s.units).filter(([, u]) => typeof (u as { attached_to?: unknown }).attached_to === 'string' && (u as { attached_to: string }).attached_to !== '');
  assert.ok(attached.length > 0, 'the Iron Hands vs Space Wolves table has attached leaders');
  for (const p of [1, 2]) {
    const mine = ownPlacedUnits(s, p);
    for (const [uid, u] of attached) {
      if (Number((u as { owner?: unknown }).owner) !== p) continue;
      assert.ok(!mine.has(uid), `${uid} (attached to ${(u as { attached_to: string }).attached_to}) is not pickable`);
      assert.ok(mine.has((u as { attached_to: string }).attached_to) || placedModels(s, (u as { attached_to: string }).attached_to).length === 0, `its bodyguard ${(u as { attached_to: string }).attached_to} is`);
    }
  }
});

test('describeActions: an option as the player reads it: descriptions, and a unit\'s move as one line ("<unit>: normal move N\\"")', async () => {
  const { describeActions } = await import('../src/options.ts');
  const scenario = await createScenario({ policy: 'legal' });
  const root = calcRoot('orks-vs-custodes');
  const entered = stateAfter(scenario, root, [], 11, { startPhase: true });
  const end = legalIn(scenario, entered.state, 11).actions.find((a) => a.type === 'END_COMMAND')!;
  const inMove = stateAfter(scenario, root, [end], 11, { startPhase: true }).state;
  const uid = 'U_BATTLEWAGON_A';
  const c = centroid(placedModels(inMove, uid).map((m) => m.pos))!;
  const acts = moveActions(inMove, uid, { x: c.x, y: c.y + 160 }, 'NORMAL', Number(inMove.meta.active_player))!;
  assert.deepEqual(describeActions([end, ...acts]), ['End Command Phase', 'Battlewagon: normal move 4.0"']);
  const r = stateAfter(scenario, root, [end, ...acts], 11, { startPhase: true });
  assert.ok(r.ok, `the engine takes the described move (the description is a panel field): ${r.error ?? ''}`);
  // a move with no description (an option saved before): the unit and its models
  const bare = acts.map(({ description: _d, ...a }) => a);
  assert.deepEqual(describeActions(bare), [`Battlewagon A: move (${acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length} model${acts.filter((a) => a.type === 'STAGE_MODEL_MOVE').length === 1 ? '' : 's'})`]);
  // an unfinished move (no CONFIRM) stays as its raw steps
  assert.equal(describeActions(acts.slice(0, 1))[0].startsWith('BEGIN_NORMAL_MOVE'), true);
});

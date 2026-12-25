// Per-model deployment (deploy-draft.ts, Godot DeploymentController temp_positions + Confirm) and its coherency
// helpers (parity rows 46 / 49 / 50), on a real new game in DEPLOYMENT judged by the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availableActionsFor } from '../src/index.ts';
import type { LiveSession } from '../src/index.ts';
import * as S from '../src/setup.ts';
import * as DD from '../src/deploy-draft.ts';
import { armyText, setupTables } from './support/tables.ts';
import type { Dict } from '../src/flows.ts';

function deploymentGame(): LiveSession {
  const T = setupTables();
  const lay = S.setupOptions(T).layoutsFor('take_and_hold', 'disruption')[0];
  const { session: s } = S.newGameSession(T, {
    armies: { 1: { name: 'adeptus_custodes', text: armyText('adeptus_custodes') }, 2: { name: 'orks', text: armyText('orks') } },
    dispositions: { 1: 'take_and_hold', 2: 'disruption' },
    deployment: lay.deployments[0],
    terrain: lay.id,
    seed: 4242,
  });
  for (let i = 0; i < 20 && s.phase !== 1; i++) {
    const av = availableActionsFor(s.ctx, s.state).actions;
    let act: Dict | undefined = av.find((a) => /CONFIRM|ROLL|CHOOSE/.test(a.type));
    if (act?.type === 'CONFIRM_FORMATIONS' && !s.trial([act]).valid) act = av.filter((a) => a.type === 'DESIGNATE_WARLORD').find((w) => s.trial([w, act!]).valid) ?? act;
    const { description: _d, ...clean } = act!;
    assert.ok(s.dispatch(clean).success);
  }
  assert.equal(s.phase, 1, 'DEPLOYMENT');
  return s;
}

const judge = (s: LiveSession) => (a: Dict) => s.validate(a);
const r2 = (v: number) => Math.round(v * 100) / 100;

/** The active player's deployable unit with the most models (>= 3), the zone's bounding box in px. */
function pickUnit(s: LiveSession): { u: string; box: { x0: number; y0: number; x1: number; y1: number } } {
  const ids = availableActionsFor(s.ctx, s.state).actions.filter((a) => a.type === 'DEPLOY_UNIT').map((a) => String(a.unit_id));
  const u = ids.sort((a, b) => s.state.units[b].models.length - s.state.units[a].models.length)[0];
  assert.ok(s.state.units[u].models.length >= 3, `a multi-model unit (${u}: ${s.state.units[u].models.length})`);
  const poly = (s.state.board.deployment_zones as Dict[]).find((z) => z.player === s.state.units[u].owner)!.poly as Dict[];
  const xs = poly.map((p) => p.x * 40);
  const ys = poly.map((p) => p.y * 40);
  return { u, box: { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) } };
}

test('formations: Spread puts bases 2" apart edge to edge in rows of 5, Tight 1 px; elongated Tight bases turn 90°', () => {
  const round = Array.from({ length: 7 }, () => ({ base_type: 'circular', base_mm: 32 }));
  const ext = (32 / 25.4) * 40;
  const sp = DD.spreadFormation({ x: 1000, y: 1000 }, round);
  assert.equal(sp.length, 7);
  assert.equal(r2(sp[1].x - sp[0].x), r2(ext + 80), 'centre to centre = extent + 2"');
  assert.equal(r2((sp[0].x + sp[4].x) / 2), 1000, 'the first row centred on the anchor');
  assert.equal(r2(sp[5].y - sp[0].y), r2(ext + 80), 'the next row one step down');
  assert.equal(r2((sp[5].x + sp[6].x) / 2), 1000, 'a short row centred too');
  const ti = DD.tightFormation({ x: 0, y: 0 }, round.slice(0, 3));
  assert.equal(r2(ti.positions[1].x - ti.positions[0].x), r2(ext + 1));
  assert.deepEqual(ti.rotations, [0, 0, 0]);
  const ov = DD.tightFormation({ x: 0, y: 0 }, [{ base_type: 'oval', base_mm: 90, base_dimensions: { length: 90, width: 52 } }, { base_type: 'oval', base_mm: 90, base_dimensions: { length: 90, width: 52 } }]);
  assert.equal(r2(ov.positions[1].x - ov.positions[0].x), r2((52 / 25.4) * 40 + 1), 'side by side on the short axis');
  assert.deepEqual(ov.rotations.map(r2), [r2(Math.PI / 2), r2(Math.PI / 2)]);
  const rot = DD.spreadFormation({ x: 0, y: 0 }, round.slice(0, 2), Math.PI / 2);
  assert.equal(r2(rot[1].y - rot[0].y), r2(ext + 80), 'formation_rotation turns the row');
});

test('Single: model by model into the draft (engine-judged), the coherency line / distance / circles, undo, Confirm -> one DEPLOY_UNIT', () => {
  const s = deploymentGame();
  const { u, box } = pickUnit(s);
  const ms = s.state.units[u].models as Dict[];
  let d = DD.newDeployDraft(s.state, u, 'SINGLE');
  assert.equal(DD.placedCount(d), 0);
  // the default facing points at the enemy zone (BoardState.get_default_facing_for_player)
  const face = DD.ghostRotation(s.state, d);
  assert.ok(Number.isFinite(face));
  // outside the zone: the engine's own reason
  const off = DD.judgeStep(judge(s), s.state, d, DD.nextStep(s.state, d, { x: 880, y: 1200 }));
  assert.equal(off.valid, false);
  assert.match(off.reason, /deployment zone|exclusion|Infiltrators/i);
  // the first legal spot in the zone
  let first: { x: number; y: number } | null = null;
  for (let y = box.y0 + 60; y < box.y1 && !first; y += 40) for (let x = box.x0 + 40; x < box.x1 - 200 && !first; x += 40) if (DD.judgeStep(judge(s), s.state, d, DD.nextStep(s.state, d, { x, y })).valid) first = { x, y };
  assert.ok(first, 'a legal spot for model 0');
  d = DD.placeStep(d, DD.nextStep(s.state, d, first!));
  assert.equal(DD.placedCount(d), 1);
  assert.equal(d.modelIdx, 1);
  assert.equal(d.lastRotation, face, 'the next ghost carries the placed facing');
  // on top of the placed model: refused (overlap with the draft)
  const on = DD.judgeStep(judge(s), s.state, d, DD.nextStep(s.state, d, first!));
  assert.equal(on.valid, false);
  assert.match(on.reason, /overlap/i);
  // ghost 1" edge to edge from model 0: green line + "1.0\"" label + a green circle round model 0
  const rad = (Number(ms[0].base_mm) / 25.4) * 20;
  const near = { x: first!.x + rad * 2 + 40, y: first!.y };
  const ghost = { index: 1, pos: near, rotation: DD.ghostRotation(s.state, d) };
  const np = DD.nearestPlaced(s.state, d, ghost)!;
  assert.equal(np.index, 0);
  assert.equal(r2(np.inches), 1);
  assert.deepEqual(DD.circleStates(s.state, d, ghost), [{ index: 0, inRange: true }]);
  const far = { ...ghost, pos: { x: first!.x + rad * 2 + 200, y: first!.y } };
  assert.deepEqual(DD.circleStates(s.state, d, far), [{ index: 0, inRange: false }], '5" away: red');
  const svg = DD.deployDraftSvg(s.state, d, '#2e6bd6', DD.nextStep(s.state, d, near), null);
  assert.match(svg, /class="coherency-line" data-in-range="true"/);
  assert.match(svg, /class="coherency-distance" data-inches="1.00" data-in-range="true"/);
  assert.match(svg, />1\.0&quot;</);
  assert.match(svg, /class="coherency-circle" data-index="0" data-in-range="true"/);
  // every remaining model 1" to the right of the last, then the unit is coherent and Confirm deploys it
  for (let i = 1; i < ms.length; i++) {
    const prev = d.positions[i - 1]!;
    let placed = false;
    for (const dy of [0, 40, -40, 80, -80]) {
      const step = DD.nextStep(s.state, d, { x: prev.x + rad * 2 + 40, y: prev.y + dy });
      if (DD.judgeStep(judge(s), s.state, d, step).valid) {
        d = DD.placeStep(d, step);
        placed = true;
        break;
      }
    }
    if (!placed) {
      // wrap to a new row under the first model
      const step = DD.nextStep(s.state, d, { x: d.positions[0]!.x + (i % 2) * (rad * 2 + 40), y: d.positions[0]!.y + rad * 2 + 40 });
      assert.ok(DD.judgeStep(judge(s), s.state, d, step).valid, `model ${i} placed`);
      d = DD.placeStep(d, step);
    }
  }
  assert.equal(DD.placedCount(d), ms.length);
  // undo takes the last one back and makes it the next model
  const back = DD.undoLast(d)!;
  assert.equal(DD.placedCount(back), ms.length - 1);
  assert.equal(back.modelIdx, ms.length - 1);
  assert.equal(back.positions[ms.length - 1], null);
  const st = DD.coherencyStatus(s.state, d);
  assert.equal(st.placed, ms.length);
  assert.deepEqual(st.incoherent, [], 'placed 1" apart: coherent');
  {
    assert.ok(DD.draftCoherent(st));
    const a = DD.draftAction(d);
    assert.equal(a.type, 'DEPLOY_UNIT');
    assert.equal(a.model_positions.length, ms.length);
    assert.deepEqual(a.model_rotations, d.rotations);
    const v = s.trial([a]);
    assert.ok(v.valid, v.reason);
    // the static circles (no ghost): every model green
    assert.ok(DD.circleStates(s.state, d, null).every((c) => c.inRange));
  }
});

test('coherency status / banner / Confirm gate: a model left 5" away is reported, and the unit cannot be confirmed', () => {
  const s = deploymentGame();
  const { u } = pickUnit(s);
  const ms = s.state.units[u].models as Dict[];
  const rad = (Number(ms[0].base_mm) / 25.4) * 20;
  let d = DD.newDeployDraft(s.state, u, 'SINGLE');
  // draft positions written directly (the geometry only): rows of 3, bases 1" apart; the last model 3" below the block
  const step = rad * 2 + 40;
  const rows = Math.ceil((ms.length - 1) / 3);
  d = { ...d, positions: ms.map((_m, i) => (i < ms.length - 1 ? { x: 400 + (i % 3) * step, y: 300 + Math.floor(i / 3) * step } : { x: 400, y: 300 + (rows - 1) * step + rad * 2 + 120 })), order: ms.map((_m, i) => i) };
  const st = DD.coherencyStatus(s.state, d);
  assert.equal(st.placed, ms.length);
  assert.ok(st.incoherent.includes(ms.length - 1), `the straggler is out (${st.incoherent.join()})`);
  assert.equal(st.isolation, true);
  assert.equal(DD.draftCoherent(st), false);
  assert.match(DD.coherencyWarning(st), /^Coherency warning: \d+ model\(s\) out of coherency — some are >2" from any mate$/);
  assert.match(DD.coherencyFailureMessage(st), /^Cannot deploy: \d+ model\(s\) out of coherency\. Every model must be within 2" of at least one other model in the unit AND within 9" of every other model in the unit\. Some models are more than 2" from their nearest mate\.$/);
  assert.deepEqual(DD.circleStates(s.state, d, null).filter((c) => !c.inRange).map((c) => c.index), st.incoherent.slice().sort((a, b) => a - b));
  // a partial draft is not gated (enforced once every model is down)
  assert.ok(DD.draftCoherent({ ...st, placed: st.total - 1 }));
});

test('Spread / Tight place up to 5 models a click; mode switch back to Single picks the first unplaced model', () => {
  const s = deploymentGame();
  const { u, box } = pickUnit(s);
  const n = s.state.units[u].models.length;
  let d = DD.newDeployDraft(s.state, u, 'SPREAD');
  let step: DD.DeployStep | null = null;
  for (let y = box.y0 + 100; y < box.y1 && !step; y += 40) for (let x = box.x0 + 40; x < box.x1 - 40 && !step; x += 20) {
    const t = DD.nextStep(s.state, d, { x, y });
    if (DD.judgeStep(judge(s), s.state, d, t).valid) step = t;
  }
  assert.ok(step, 'a legal spread spot');
  assert.equal(step!.indices.length, Math.min(5, n));
  d = DD.placeStep(d, step!);
  assert.equal(DD.placedCount(d), Math.min(5, n));
  assert.equal(DD.coherencyStatus(s.state, d).incoherent.length, 0, 'a spread group is coherent by construction');
  const single = DD.withMode(d, 'SINGLE');
  assert.equal(single.modelIdx, n > 5 ? 5 : n);
  assert.equal(DD.rotateGhost(s.state, DD.withMode(d, 'TIGHT'), DD.ROTATE_STEP).formationRotation, DD.ROTATE_STEP);
});

test('svg: the 2" circle (base radius + 80 px, faint, dashed 8/6), line colours, label', () => {
  const c = DD.coherencyCircleSvg(3, { x: 100, y: 200 }, 32, false);
  assert.match(c, /data-index="3" data-in-range="false" data-r="105.2"/);
  assert.match(c, /fill="rgb\(230,51,51\)" fill-opacity="0.08" stroke="rgb\(230,51,51\)" stroke-opacity="0.35" stroke-width="1.5" stroke-dasharray="8 6"/);
  assert.match(DD.coherencyCircleSvg(0, { x: 0, y: 0 }, 32, true), /rgb\(51,217,77\)/);
  assert.match(DD.coherencyLineSvg({ x: 0, y: 0 }, { x: 100, y: 0 }, 2.04), /stroke="rgb\(51,230,51\)" stroke-opacity="0.4" stroke-width="1.5" stroke-dasharray="6 4"/);
  assert.match(DD.coherencyLineSvg({ x: 0, y: 0 }, { x: 100, y: 0 }, 2.2), /stroke="rgb\(230,51,51\)"/);
  assert.equal(DD.coherencyLineSvg({ x: 0, y: 0 }, { x: 0.5, y: 0 }, 0), '');
  const l = DD.coherencyLabelSvg({ x: 100, y: 100 }, 3.14159);
  assert.match(l, /x="120" y="70" dominant-baseline="hanging" font-family="sans-serif" font-size="18" fill="rgb\(230,51,51\)">3\.1&quot;</);
});

test('repositioning (Shift+click): hit a placed model, judge the lift without itself, drop it with its new facing', () => {
  const s = deploymentGame();
  const { u, box } = pickUnit(s);
  const ms = s.state.units[u].models as Dict[];
  const rad = (Number(ms[0].base_mm) / 25.4) * 20;
  let d = DD.newDeployDraft(s.state, u, 'SINGLE');
  let a: { x: number; y: number } | null = null;
  for (let y = box.y0 + 100; y < box.y1 && !a; y += 40) for (let x = box.x0 + 80; x < box.x1 - 300 && !a; x += 40) {
    const s0 = DD.nextStep(s.state, d, { x, y });
    const s1 = { indices: [1], positions: [{ x: x + rad * 2 + 40, y }], rotations: [0] };
    if (DD.judgeStep(judge(s), s.state, d, s0).valid && DD.judgeStep(judge(s), s.state, d, s1).valid) a = { x, y };
  }
  assert.ok(a, 'two legal spots 1" apart');
  d = DD.placeStep(d, DD.nextStep(s.state, d, a!));
  d = DD.placeStep(d, DD.nextStep(s.state, d, { x: a!.x + rad * 2 + 40, y: a!.y }));
  // _get_deployed_model_at_position: inside model 2's base, not between the two
  assert.equal(DD.placedModelAt(s.state, d, { x: a!.x + rad * 2 + 40 + rad * 0.5, y: a!.y }), 1);
  assert.equal(DD.placedModelAt(s.state, d, { x: a!.x + rad + 20, y: a!.y }), -1);
  // nudging model 2 by 10 px: its own old spot is not in its way
  const nudge = DD.liftStep(d, 1, { x: a!.x + rad * 2 + 50, y: a!.y }, 0.5);
  assert.ok(DD.judgeStep(judge(s), s.state, d, nudge).valid, 'a nudge over its own old spot is legal');
  // onto model 1: refused (overlap)
  const onto = DD.judgeStep(judge(s), s.state, d, DD.liftStep(d, 1, a!, 0));
  assert.equal(onto.valid, false);
  assert.match(onto.reason, /overlap/i);
  const r = DD.repositionModel(d, 1, nudge.positions[0], 0.5);
  assert.deepEqual(r.positions[1], nudge.positions[0]);
  assert.equal(r.rotations[1], 0.5);
  assert.equal(r.lastRotation, 0.5, 'the dropped facing carries over to the next model');
  assert.equal(DD.placedCount(r), 2);
  assert.deepEqual(r.order, d.order, 'a move is not a new placement (undo order unchanged)');
  // the svg: the lifted token faded, its circle gone while lifted, the helper measured to the other model
  const svg = DD.deployDraftSvg(s.state, d, '#2e6bd6', nudge, null, 1);
  assert.match(svg, /class="draft-model lifted" data-index="1" opacity="0.3"/);
  assert.doesNotMatch(svg, /class="coherency-circle" data-index="1"/);
  assert.match(svg, /class="coherency-circle" data-index="0"/);
  assert.match(svg, /class="coherency-distance"/);
});

test('combined: a bodyguard + its attached leader are one set-up (picker, char validated as its own unit, COMPOSITE_DEPLOY)', async () => {
  const { readFileSync } = await import('node:fs');
  const { loadSave } = await import('@w40k/engine/state');
  const { nodeGzipCodec } = await import('@w40k/engine/state/node');
  const { liveSessionFromRecipe } = await import('../src/setup.ts');
  const { engineTables } = await import('./support/cf-g01.ts');
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/bw_load_deploy_pretrigger.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  // TEST SETUP: P2 to deploy (the save is at P1's turn; the board e2e reaches P2 by deploying P1's unit)
  r.state.meta.active_player = 2;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'reenter' } as never);
  const U = 'U_LOOTAS_A';
  const C = 'U_BIG_MEK_B';
  assert.deepEqual(s.state.units[U].attachment_data.attached_characters, [C]);
  const n = s.state.units[U].models.length;
  let d = DD.newDeployDraft(s.state, U);
  assert.equal(d.slots.length, n + 1, 'the leader joins the set-up');
  assert.deepEqual(d.slots[n], { unitId: C, modelIdx: 0, type: `char_${C}` });
  assert.ok(d.picker, 'two model types: the picker');
  assert.equal(d.modelIdx, n + 1, 'placement waits for a pick (the sentinel past the last slot)');
  assert.deepEqual(DD.nextStep(s.state, d, { x: 500, y: 500 }).indices, []);
  assert.deepEqual(DD.draftTypes(s.state, d).map((t) => [t.type, t.total]), [[`bg_${U}`, n], [`char_${C}`, 1]]);
  // the leader first (the picker), in P2's zone, judged as the Big Mek's own unit
  d = DD.pickType(d, `char_${C}`);
  assert.equal(d.modelIdx, n);
  const zone = (s.state.board.deployment_zones as Dict[]).find((z) => z.player === 2)!.poly as Dict[];
  const xs = zone.map((p) => p.x * 40), ys = zone.map((p) => p.y * 40);
  const step = (Number(s.state.units[U].models[0].base_mm) / 25.4) * 40 + 40;
  let row: Array<{ x: number; y: number }> | null = null;
  for (let y = Math.min(...ys) + 80; y < Math.max(...ys) - 80 && !row; y += 40) for (let x = Math.min(...xs) + 80; x < Math.max(...xs) - 80 && !row; x += 40) {
    // rows of 5, bases 1" apart (an 11-model line would break the 9" envelope)
    const spots = Array.from({ length: n + 1 }, (_v, i) => ({ x: x + (i % 5) * step, y: y + Math.floor(i / 5) * step }));
    const probe = DD.newDeployDraft(s.state, U);
    if (spots.every((p, i) => DD.judgeStep(judge(s), s.state, probe, { indices: [i === 0 ? n : i - 1], positions: [p], rotations: [0] }).valid)) row = spots;
  }
  assert.ok(row, 'a legal row for the leader + bodyguard');
  d = DD.placeStep(d, DD.nextStep(s.state, d, row![0]));
  assert.equal(d.pickedType, `bg_${U}`, 'the leader down: the one type left is picked (_advance_model_type_placement)');
  assert.equal(d.modelIdx, 0);
  for (let i = 1; i <= n; i++) d = DD.placeStep(d, DD.nextStep(s.state, d, row![i]));
  assert.equal(DD.placedCount(d), n + 1);
  assert.deepEqual(DD.coherencyStatus(s.state, d).incoherent, [], 'the Attached unit is coherent as one');
  const a = DD.draftAction(d);
  assert.equal(a.type, 'COMPOSITE_DEPLOY');
  assert.equal(a.model_positions.length, n);
  assert.deepEqual(a.combined_char_data, { [C]: [{ x: row![0].x, y: row![0].y, rotation: d.rotations[n], model_idx: 0 }] });
  const v = s.trial([a]);
  assert.ok(v.valid, v.reason);
  assert.ok(s.dispatch(a).success);
  assert.equal(s.state.units[C].status, 2);
  assert.equal(s.state.units[U].status, 2);
  assert.deepEqual([Math.round(s.state.units[C].models[0].position.x), Math.round(s.state.units[C].models[0].position.y)], [Math.round(row![0].x), Math.round(row![0].y)], 'the leader stands where it was placed');
  // undo picks the undone model's type again
  const u = DD.undoLast(d)!;
  assert.equal(u.pickedType, `bg_${U}`);
});

async function savedSession(name: string, edit: (st: Dict) => void, prologue: 'start' | 'reenter' = 'start'): Promise<LiveSession> {
  const { readFileSync } = await import('node:fs');
  const { loadSave } = await import('@w40k/engine/state');
  const { nodeGzipCodec } = await import('@w40k/engine/state/node');
  const { liveSessionFromRecipe } = await import('../src/setup.ts');
  const { engineTables } = await import('./support/cf-g01.ts');
  const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${name}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  edit(r.state);
  return liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue } as never);
}

test('reserves arrival model by model: judged by MovementPhase one model at a time, Confirm -> ONE PLACE_REINFORCEMENT', async () => {
  // TEST SETUP: cus11e_c5_active at MOVEMENT (round 2), the Custodian Wardens put in Strategic Reserves
  const U = 'U_CUSTODIAN_WARDENS_A';
  const s = await savedSession('cus11e_c5_active', (st) => {
    st.meta.phase = 7;
    st.units[U].status = 7;
    st.units[U].reserve_type = 'strategic_reserves';
    for (const m of st.units[U].models) m.position = null;
  });
  const n = s.state.units[U].models.length;
  let d = DD.newArrivalDraft(s.state, U);
  assert.ok(d.arrival);
  assert.equal(d.slots.length, n);
  assert.equal(d.picker, false);
  assert.equal(d.modelIdx, 0, 'placement live at once');
  // mid-board: refused by the Strategic Reserves rules (wholly within 6" of a battlefield edge)
  const mid = DD.judgeStep(judge(s), s.state, d, DD.nextStep(s.state, d, { x: 880, y: 1200 }));
  assert.equal(mid.valid, false);
  assert.ok(mid.reason.length > 5, mid.reason);
  // along the left edge, 1" apart
  const step = (Number(s.state.units[U].models[0].base_mm) / 25.4) * 40 + 40;
  let spots: Array<{ x: number; y: number }> | null = null;
  for (let y = 100; y < 2200 && !spots; y += 20) {
    const c = Array.from({ length: n }, (_v, i) => ({ x: 60, y: y + i * step }));
    if (c.every((p, i) => DD.judgeStep(judge(s), s.state, d, { indices: [i], positions: [p], rotations: [0] }).valid)) spots = c;
  }
  assert.ok(spots, 'legal edge spots');
  for (const p of spots!) d = DD.placeStep(d, DD.nextStep(s.state, d, p));
  assert.equal(DD.placedCount(d), n);
  const a = DD.draftAction(d, s.state);
  assert.equal(a.type, 'PLACE_REINFORCEMENT');
  assert.equal(a.player, s.state.meta.active_player);
  assert.equal(a.character_model_positions, undefined);
  assert.ok(s.trial([a]).valid, s.trial([a]).reason);
  assert.ok(s.dispatch(a).success);
  assert.equal(s.state.units[U].status, 2);
  assert.deepEqual(s.state.units[U].models.map((m: Dict) => [Math.round(m.position.x), Math.round(m.position.y)]), spots!.map((p) => [Math.round(p.x), Math.round(p.y)]));
});

test('reserves arrival with a leader in reserves: one session, the picker preselected, character_model_positions', async () => {
  // TEST SETUP: bw_load_deploy_pretrigger's Lootas Gamma (in reserves) + its Big Mek Alpha put in reserves too, P2's MOVEMENT, round 2
  const U = 'U_LOOTAS_C';
  const C = 'U_BIG_MEK_A';
  const s = await savedSession('bw_load_deploy_pretrigger', (st) => {
    st.meta.phase = 7;
    st.meta.battle_round = 2;
    st.meta.active_player = 2;
    for (const id of Object.keys(st.units)) if (st.units[id].status === 0 && id !== C) st.units[id].status = 2;
    // the Big Mek (UNDEPLOYED in the save) in reserves with its Lootas, as PLACE_IN_RESERVES puts an attached leader
    st.units[C].status = 7;
    st.units[C].reserve_type = 'strategic_reserves';
    for (const m of st.units[C].models) m.position = null;
  }, 'reenter');
  assert.equal(s.state.units[U].status, 7);
  assert.equal(s.state.units[C].status, 7);
  const d = DD.newArrivalDraft(s.state, U, 'deep_strike');
  const n = s.state.units[U].models.length;
  assert.equal(d.slots.length, n + 1);
  assert.ok(d.picker);
  assert.equal(d.pickedType, `bg_${U}`, 'preselect_first_model_type');
  assert.equal(d.modelIdx, 0);
  const one = DD.arrivalAction(s.state, d, d.slots.map((_s, i) => (i === n ? { x: 1, y: 2 } : null)), d.slots.map(() => 0));
  assert.deepEqual(one.character_model_positions, { [C]: [{ x: 1, y: 2 }] });
  assert.equal(one.placement_type, 'deep_strike');
  assert.ok(one.model_positions.every((p: unknown) => p === null));
});

test('MA-15: a unit with several model profiles opens the picker (no leader), waits for a pick, then advances by type', async () => {
  const U = 'U_STORMBOYZ_A';
  const s = await savedSession('mirror_orks_2000_predeploy', () => undefined, 'reenter');
  assert.equal(s.state.meta.phase, 1);
  assert.equal(s.state.units[U].owner, s.state.meta.active_player);
  let d = DD.newDeployDraft(s.state, U);
  assert.ok(d.picker, 'model_profiles boss_nob / stormboy');
  assert.equal(d.modelIdx, d.positions.length, 'placement waits for a pick');
  assert.deepEqual(DD.draftTypes(s.state, d).map((t) => `${t.label} ${t.placed}/${t.total}`), ['Boss Nob 0/1', 'Stormboy 0/4']);
  // a unit with one profile: no picker (MA-15 needs more than one)
  const plain = Object.keys(s.state.units).find((id) => s.state.units[id].status === 0 && Object.keys(s.state.units[id].meta?.model_profiles ?? {}).length <= 1 && s.state.units[id].models.length > 1)!;
  assert.equal(DD.newDeployDraft(s.state, plain).picker, false, `${plain}: no picker`);
  d = DD.pickType(d, 'stormboy');
  assert.equal(d.modelIdx, 1, 'the first Stormboy');
  const poly = (s.state.board.deployment_zones as Dict[]).find((z) => z.player === 1)!.poly as Dict[];
  const xs = poly.map((p) => p.x * 40), ys = poly.map((p) => p.y * 40);
  const step = (32 / 25.4) * 40 + 40;
  let spots: Array<{ x: number; y: number }> | null = null;
  for (let y = Math.min(...ys) + 60; y < Math.max(...ys) - 60 && !spots; y += 40) for (let x = Math.min(...xs) + 60; x < Math.max(...xs) - 400 && !spots; x += 40) {
    const c = Array.from({ length: 5 }, (_v, i) => ({ x: x + i * step, y }));
    const probe = DD.newDeployDraft(s.state, U);
    if (c.every((p, i) => DD.judgeStep(judge(s), s.state, probe, { indices: [i], positions: [p], rotations: [0] }).valid)) spots = c;
  }
  assert.ok(spots, 'legal spots');
  for (let i = 1; i <= 4; i++) d = DD.placeStep(d, DD.nextStep(s.state, d, spots![i]));
  assert.equal(d.pickedType, 'boss_nob', 'the Stormboyz down: the one type left (the Boss Nob) is picked');
  assert.equal(d.modelIdx, 0);
  d = DD.placeStep(d, DD.nextStep(s.state, d, spots![0]));
  assert.equal(DD.placedCount(d), 5);
  const a = DD.draftAction(d, s.state);
  assert.equal(a.type, 'DEPLOY_UNIT');
  assert.ok(s.trial([a]).valid, s.trial([a]).reason);
});

test('exclusion clamp (PlacementClamp / _clamped_placement_position): escape, side steps, the formation shift, the tether', () => {
  const b = [{ center: { x: 0, y: 0 }, radius_px: 100 }];
  assert.equal(DD.penetration({ x: 50, y: 0 }, b), 50);
  assert.equal(DD.penetration({ x: 150, y: 0 }, b), 0);
  const e = DD.escape({ x: 50, y: 0 }, b, 2);
  assert.deepEqual([r2(e.x), r2(e.y)], [102, 0], 'pushed radially to the ring + margin');
  assert.deepEqual(DD.escape({ x: 0, y: 0 }, b), { x: 0, y: -100 }, 'from the centre: Vector2.UP');
  // already clear, or nothing legal: the aim itself
  assert.deepEqual(DD.clampedPosition({ x: 150, y: 0 }, b, 50, () => true), { x: 150, y: 0 });
  assert.deepEqual(DD.clampedPosition({ x: 50, y: 0 }, b, 50, () => false), { x: 50, y: 0 });
  // straight out blocked (a model of the unit there): the nearest side step along the ring
  const held = DD.clampedPosition({ x: 50, y: 0 }, b, 50, (p) => !(Math.abs(p.x - 102) < 1 && Math.abs(p.y) < 1));
  // pushed + the ring's tangent × 1.05 bases (outside the disc already, so not re-escaped): +along first (sorted by distance, ties stable)
  assert.deepEqual([r2(held.x), r2(held.y)], [102, 52.5], 'a side step along the tangent');
  // a formation: shifted until every model clears, all-or-nothing
  const sh = DD.clampedShift([{ x: 50, y: 0 }, { x: 200, y: 0 }], () => b, () => true);
  assert.deepEqual([r2(sh.x), r2(sh.y)], [r2(DD.CLAMP_MARGIN_PX + 50), 0]);
  assert.deepEqual(DD.clampedShift([{ x: 50, y: 0 }], () => b, () => false), { x: 0, y: 0 });
  const t = DD.clampTetherSvg({ x: 0, y: 0 }, { x: 30, y: 40 }, 'held at 8"');
  assert.match(t, /class="clamp-tether" data-label="held at 8&quot;"/);
  assert.match(t, /stroke="rgb\(255,166,51\)" stroke-opacity="0.85" stroke-width="1.5" stroke-dasharray="7 5"/);
  assert.match(t, /<circle cx="30" cy="40" r="5"/);
  assert.equal(DD.clampTetherSvg({ x: 0, y: 0 }, { x: 1, y: 0 }, 'x'), '');
});

test('exclusion clamp on a real arrival: a spot inside an enemy bubble is held at the nearest legal spot outside it', async () => {
  const { reinforcementExclusionBubbles } = await import('@w40k/engine/preview/movement');
  const U = 'U_CUSTODIAN_WARDENS_A';
  const s = await savedSession('cus11e_c5_active', (st) => {
    st.meta.phase = 7;
    st.units[U].status = 7;
    st.units[U].reserve_type = 'deep_strike';
    for (const m of st.units[U].models) m.position = null;
  });
  const d = DD.newArrivalDraft(s.state, U, 'deep_strike');
  const m0 = s.state.units[U].models[0];
  const bubbles = reinforcementExclusionBubbles(s.state as never, U, Number(m0.base_mm)).map((b) => ({ center: { x: b.center.x, y: b.center.y }, radius_px: b.radius_px }));
  assert.ok(bubbles.length > 0);
  const legal = (p: { x: number; y: number }) => DD.judgeStep(judge(s), s.state, d, { indices: [0], positions: [p], rotations: [0] }).valid;
  // aim 1" inside each enemy bubble (towards the board centre) until one holds
  let done = false;
  for (const b of bubbles) {
    const dir = { x: 880 - b.center.x, y: 1200 - b.center.y };
    const l = Math.hypot(dir.x, dir.y) || 1;
    const aim = { x: b.center.x + (dir.x / l) * (b.radius_px - 40), y: b.center.y + (dir.y / l) * (b.radius_px - 40) };
    if (aim.x < 60 || aim.y < 60 || aim.x > 1700 || aim.y > 2340 || legal(aim)) continue;
    const held = DD.clampedPosition(aim, bubbles, DD.extentPx(m0), legal);
    if (held.x === aim.x && held.y === aim.y) continue;
    assert.ok(legal(held), 'held at a legal spot');
    assert.equal(DD.penetration(held, bubbles), 0, 'outside every bubble');
    assert.ok(Math.hypot(held.x - aim.x, held.y - aim.y) < 4 * 40 + DD.extentPx(m0) * 1.05 * 4, 'near the aim');
    done = true;
    break;
  }
  assert.ok(done, 'an aim inside a bubble that the clamp holds');
});

test('deployment progress (Main._update_deployment_progress): live Godot on audit_367_warlord reads "Player 1 (Defender): 0/9" / "Player 2 (Attacker): 0/17"; reserves count as deployed; roles from meta', async () => {
  const { readFileSync } = await import('node:fs');
  const { loadSave } = await import('@w40k/engine/state');
  const { nodeGzipCodec } = await import('@w40k/engine/state/node');
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/audit_367_warlord.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  const st = r.state as Dict;
  // the roll-off Godot played in the live check (P1 wins, deploys first): P1 Defender, P2 Attacker
  st.meta.defender = 1;
  st.meta.attacker = 2;
  assert.equal(DD.deploymentProgressLabel(st, 1), 'Player 1 (Defender): 0/9 units deployed');
  assert.equal(DD.deploymentProgressLabel(st, 2), 'Player 2 (Attacker): 0/17 units deployed');
  // one P1 unit deployed, one in reserves, one attached (not counted), one embarked (not counted)
  const p1 = Object.entries(st.units as Dict).filter(([, u]) => Number((u as Dict).owner) === 1 && (u as Dict).attached_to == null && (u as Dict).embarked_in == null).map(([id]) => id);
  st.units[p1[0]].status = 2;
  st.units[p1[1]].status = 7;
  st.units[p1[2]].attached_to = p1[3];
  st.units[p1[4]].embarked_in = p1[5];
  assert.deepEqual(DD.deploymentProgress(st, 1), { deployed: 2, total: 7, inReserves: 1 });
  assert.equal(DD.deploymentProgressLabel(st, 1), 'Player 1 (Defender): 2/7 units deployed (1 in reserves)');
  // the roles follow meta (the header's role), not Godot's hard-coded "Player 1 (Defender)"
  st.meta.defender = 2;
  st.meta.attacker = 1;
  assert.match(DD.deploymentProgressLabel(st, 1), /^Player 1 \(Attacker\): /);
  // no roll-off roles: Godot's header rule (asym_2000_predeploy: first_turn_player 1 -> "P1 ... (Attacker)" in live Godot)
  delete st.meta.defender;
  delete st.meta.attacker;
  st.meta.first_turn_player = 1;
  assert.match(DD.deploymentProgressLabel(st, 1), /^Player 1 \(Attacker\): /);
  assert.match(DD.deploymentProgressLabel(st, 2), /^Player 2 \(Defender\): /);
  st.meta.first_turn_player = 0;
  assert.match(DD.deploymentProgressLabel(st, 1), /^Player 1 \(Defender\): /);
  const html = DD.deploymentProgressHtml(st);
  assert.match(html, /id="deploy-progress"/);
  assert.match(html, /data-player="1" data-deployed="2" data-total="7" data-reserves="1"/);
  assert.match(html, /aria-valuenow="2"/);
});

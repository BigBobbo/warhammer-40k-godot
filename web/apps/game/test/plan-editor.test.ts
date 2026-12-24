// plans/editor-model.ts: the Plan Editor sandbox (Main.gd PM-4..6, IntentPainter.gd, PlanSaveDialog.gd)
// without a DOM. The recorder behind Save as Plan is checked against Godot's PlanRecorder goldens.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Phase } from '@w40k/engine/state';
import { aiDataFrom } from '@w40k/ai/data';
import { memoryPlanFiles, parsePlanText } from '@w40k/ai/plans/store';
import { IntentModel, earmarkLabel, editorAutoAction, isPlanEditor, objectiveAt, paintingReady, prepareEditorState, recordAndSave, recordPlan, unitCentroid } from '../src/plans/editor-model.ts';
import { intentBadgesLayer, intentBadgesSvg, playerZoneHalf } from '../src/plans/editor.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Obj = { [k: string]: any };
const DATA = aiDataFrom(JSON.parse(readFileSync(new URL('../../../packages/ai/src/data/generated/ai-data.json', import.meta.url), 'utf8')));
const GOLDEN = JSON.parse(gunzipSync(readFileSync(new URL('../../../packages/ai/test/fixtures/godot-plan-recorder.json.gz', import.meta.url))).toString()) as Obj;
/** Godot's JSON.stringify writes 14 significant digits (as plan-record-goldens.test.ts). */
const g14 = (v: unknown): unknown => (typeof v === 'number' ? (Number.isInteger(v) ? v : Number(v.toPrecision(14))) : Array.isArray(v) ? v.map(g14) : v !== null && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, g14(x)])) : v);

function board(): Obj {
  return {
    meta: { phase: Phase.DEPLOYMENT, game_config: { player1_army: 'recon_stomps' } },
    board: {
      objectives: [{ id: 'obj_home_1', position: { x: 880, y: 2000 }, radius_mm: 40 }, { id: 'obj_center', position: { x: 880, y: 1200 }, radius_mm: 40, designation: 'central' }],
      deployment_zones: [{ player: 1, poly: [{ x: 0, y: 0 }, { x: 44, y: 0 }, { x: 44, y: 12 }, { x: 0, y: 12 }] }, { player: 2, poly: [{ x: 0, y: 48 }, { x: 44, y: 48 }, { x: 44, y: 60 }, { x: 0, y: 60 }] }],
    },
    units: {
      U_A: { owner: 1, status: 2, meta: { name: 'Boyz', display_name: 'Boyz Alpha' }, models: [{ position: { x: 100, y: 200 } }, { position: { x: 140, y: 240 } }] },
      U_B: { owner: 1, status: 7, meta: { name: 'Deffkoptas' }, models: [{ position: null }] },
      U_C: { owner: 1, status: 2, attached_to: 'U_A', meta: { name: 'Warboss' }, models: [{ position: { x: 120, y: 220 } }] },
      U_D: { owner: 1, status: 2, meta: { name: 'Gretchin' }, models: [{ position: { x: 800, y: 300 } }] },
      U_X: { owner: 2, status: 0, meta: { name: 'Enemy' }, models: [] },
    },
  };
}

test('prepareEditorState: Player 2 removed, plan_editor set, both seats HUMAN', () => {
  const st = board();
  assert.equal(prepareEditorState(st), 1);
  assert.deepEqual(Object.keys(st.units).sort(), ['U_A', 'U_B', 'U_C', 'U_D']);
  assert.equal(isPlanEditor(st), true);
  assert.equal(st.meta.game_config.player1_army, 'recon_stomps');
  assert.equal(st.meta.game_config.player2_type, 'HUMAN');
  assert.equal(isPlanEditor({ meta: {} }), false);
});

test('editorAutoAction: the absent Player 2\'s Formations confirm; the roll-off with Player 1 deploying first', () => {
  assert.deepEqual(editorAutoAction(Phase.FORMATIONS, [{ type: 'CONFIRM_FORMATIONS', player: 1 }]), null, "Player 1's own confirm is the player's");
  assert.deepEqual(editorAutoAction(Phase.FORMATIONS, [{ type: 'DECLARE_LEADER_ATTACHMENT', player: 1 }, { type: 'CONFIRM_FORMATIONS', player: 2 }])?.action, { type: 'CONFIRM_FORMATIONS', player: 2 });
  assert.deepEqual(editorAutoAction(Phase.ROLL_OFF, [{ type: 'ROLL_OFF_DEPLOYMENT', player: 1 }]), { seat: 1, action: { type: 'ROLL_OFF_DEPLOYMENT', player: 1 }, why: 'rolling off for deployment' });
  assert.deepEqual(editorAutoAction(Phase.ROLL_OFF, [{ type: 'CHOOSE_DEPLOYMENT', player: 1 }])?.action, { type: 'CHOOSE_DEPLOYMENT', choice: 'first', player: 1 });
  assert.deepEqual(editorAutoAction(Phase.ROLL_OFF, [{ type: 'CHOOSE_DEPLOYMENT', player: 2 }])?.action, { type: 'CHOOSE_DEPLOYMENT', choice: 'second', player: 2 }, 'a Player 2 win picks second: Player 1 still deploys first');
  assert.equal(editorAutoAction(Phase.DEPLOYMENT, [{ type: 'END_DEPLOYMENT', player: 1 }]), null);
});

test('paintingReady: every Player 1 unit DEPLOYED or IN_RESERVES', () => {
  const st = board();
  assert.equal(paintingReady(st), true, "Player 2's undeployed unit does not count");
  prepareEditorState(st);
  assert.equal(paintingReady(st), true);
  st.units.U_D.status = 0;
  assert.equal(paintingReady(st), false);
  assert.equal(paintingReady({ units: {} }), false);
});

test('IntentModel: rows (attached characters left out), verbs, HOLD bound by clicking an objective, Clear, statuses', () => {
  const st = board();
  prepareEditorState(st);
  const writes: Obj[][] = [];
  const m = new IntentModel([], (e) => writes.push(e));
  assert.deepEqual(m.rows(st).map((r) => r.label), ['Boyz Alpha', 'Deffkoptas', 'Gretchin']);
  assert.equal(m.setEarmark(st, { verb: 'SCREEN' }), false);
  assert.equal(m.status, 'Pick a unit first.');
  m.select(st, 'U_A');
  assert.equal(m.status, 'Boyz Alpha has no intent yet.');
  assert.equal(m.beginHold(st), true);
  assert.equal(m.status, 'Click the objective Boyz Alpha should hold.');
  assert.equal(m.clickBoard(st, 10, 10), true);
  assert.equal(m.status, 'That is not an objective — click one of the markers, or pick a different intent.');
  assert.equal(m.awaitingObjectiveFor, 'U_A', 'a miss keeps waiting');
  assert.equal(m.clickBoard(st, 900, 1990), true);
  assert.equal(m.status, 'Boyz Alpha: HOLD_OBJECTIVE on obj_home_1');
  assert.deepEqual(m.earmarks, [{ unit: 'U_A', verb: 'HOLD_OBJECTIVE', target: 'obj_home_1' }]);
  assert.equal(m.clickBoard(st, 900, 1990), false, 'not waiting any more');
  m.select(st, 'U_D');
  m.setEarmark(st, { verb: 'PUSH_CENTER' });
  m.select(st, 'U_B');
  m.setEarmark(st, { verb: 'RESERVE_UNTIL', round: 2 });
  assert.equal(m.status, 'Deffkoptas: RESERVE_UNTIL (round 2) — it will be recorded as a reserve, not at its board position');
  m.setEarmark(st, { verb: 'RESERVE_UNTIL', round: 3 });
  assert.equal(m.earmarks.filter((e) => e.unit === 'U_B').length, 1, 'one intent per unit: the new one replaces it');
  assert.deepEqual(m.rows(st).map((r) => r.label), ['Boyz Alpha  —  HOLD obj_home_1', 'Deffkoptas  —  RES R3', 'Gretchin  —  PUSH']);
  m.select(st, 'U_D');
  assert.equal(m.status, 'Gretchin: PUSH');
  m.clear(st);
  assert.equal(m.status, "Gretchin: no intent — back to the AI's own judgement.");
  assert.equal(m.earmarkFor('U_D'), null);
  m.beginHold(st);
  m.cancelHold(st);
  assert.equal(m.awaitingObjectiveFor, '');
  assert.equal(writes.length, 5, 'every change is written (the view persists it)');
});

test('badges: centroid, HOLD linked to its objective, PUSH to the central one, none for a unit off the board; the board layer', () => {
  const st = board();
  prepareEditorState(st);
  const m = new IntentModel([{ unit: 'U_A', verb: 'HOLD_OBJECTIVE', target: 'obj_home_1' }, { unit: 'U_D', verb: 'PUSH_CENTER' }, { unit: 'U_B', verb: 'RESERVE_UNTIL', round: 2 }, { unit: 'U_GONE', verb: 'SCREEN' }]);
  const b = m.badges(st);
  assert.deepEqual(b, [
    { unit: 'U_A', text: 'HOLD obj_home_1', at: { x: 120, y: 220 }, linkTo: { x: 880, y: 2000 } },
    { unit: 'U_D', text: 'PUSH', at: { x: 800, y: 300 }, linkTo: { x: 880, y: 1200 } },
  ]);
  assert.equal(unitCentroid(st, 'U_B'), null);
  const layer = intentBadgesLayer(b);
  assert.equal(layer.units, 'px');
  assert.equal(layer.slot, 'over-units');
  assert.equal(typeof layer.svg, 'function', 'a function of the BoardView (Z2: no hard-coded board size)');
  const svg = (layer.svg as (v: { widthPx: number; heightPx: number }) => string)({ widthPx: 1760, heightPx: 2400 });
  const small = intentBadgesSvg([{ unit: 'U', text: 'HOLD obj_far', at: { x: 990, y: 20 } }], 1000, 800);
  const rx = Number(/<rect x="([\d.]+)"/.exec(small)?.[1]);
  const rw = Number(/width="([\d.]+)"/.exec(small)?.[1]);
  const ry = Number(/<rect x="[\d.]+" y="([\d.]+)"/.exec(small)?.[1]);
  assert.ok(rx + rw <= 996 && ry >= 4, `a badge stays on a 1000 x 800 board (x ${rx} + w ${rw}, y ${ry})`);
  assert.equal((svg.match(/data-intent-badge=/g) ?? []).length, 2);
  assert.equal((svg.match(/<line /g) ?? []).length, 2);
  assert.ok(svg.includes('>HOLD obj_home_1</text>'));
  assert.equal(earmarkLabel({ verb: 'HUNT_CHARACTERS' }), 'HUNT');
  assert.equal(earmarkLabel({ verb: 'SCREEN' }), 'SCREEN');
  assert.equal(objectiveAt(st, 880 + 84, 2000), '', 'outside 40 mm (63 px) + 20 px');
  assert.equal(objectiveAt(st, 880 + 82, 2000), 'obj_home_1');
  assert.equal(playerZoneHalf(st, 1), 'top');
  assert.equal(playerZoneHalf(st, 2), 'bottom');
});

test('Save as Plan records the board with the editor\'s intents exactly as Godot\'s PlanRecorder records meta.plan_earmarks', () => {
  let n = 0;
  for (const c of (GOLDEN.cases as Obj[]).filter((x) => x.variant === 'painted' && x.player === 1)) {
    const st = structuredClone(c.input);
    const earmarks = (st.meta.plan_earmarks ?? []) as Obj[];
    delete st.meta.plan_earmarks;
    st.board.terrain_features = c.terrain;
    const plan = recordPlan(DATA, st, earmarks, { name: String(c.plan.name) });
    assert.deepEqual(g14(plan.deployment), c.plan.deployment, `${c.save}: deployment`);
    assert.deepEqual(g14(plan.earmarks), c.plan.earmarks, `${c.save}: earmarks`);
    assert.equal(st.meta.plan_earmarks, undefined, 'the board state is not written');
    n++;
  }
  assert.ok(n >= 6, `${n} painted cases`);
});

test('recordAndSave: a name is required; a valid board is written to user://ai_plans/<slug>.json, an invalid one refused', () => {
  const c = (GOLDEN.cases as Obj[]).find((x) => x.save === 'asym_2000_postdeploy' && x.variant === 'config' && x.player === 1) as Obj;
  const files = memoryPlanFiles();
  const st = structuredClone(c.input);
  st.board.terrain_features = c.terrain;
  const none = recordAndSave(DATA, files, st, [], { name: '   ' });
  assert.equal(none.success, false);
  assert.deepEqual(none.errors, ['A plan needs a name — it is also the filename.']);
  const unit = Object.keys(st.units).find((id) => st.units[id].owner === 1 && !st.units[id].attached_to) as string;
  const ok = recordAndSave(DATA, files, st, [{ unit, verb: 'SCREEN' }], { name: 'My Web Plan', description: ' d ', author: ' me ' });
  assert.equal(ok.success, true, ok.errors.join('; '));
  assert.equal(ok.path, 'user://ai_plans/my_web_plan.json');
  const saved = parsePlanText(files.read('my_web_plan.json')) as Obj;
  assert.equal(saved.name, 'My Web Plan');
  assert.equal(saved.description, 'd');
  assert.equal(saved.author, 'me');
  assert.deepEqual(saved.earmarks, [{ unit, verb: 'SCREEN' }]);
  const bad = structuredClone(st);
  bad.meta.game_config.deployment = 'no_such_zone';
  bad.meta.deployment_type = 'no_such_zone';
  const refused = recordAndSave(DATA, files, bad, [], { name: 'Broken' });
  assert.equal(refused.success, false);
  assert.ok(refused.errors.length > 0, 'the validator says why');
  assert.equal(files.read('broken.json'), null, 'nothing written');
});

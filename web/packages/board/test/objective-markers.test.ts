// Board parity #8: Godot's ObjectiveVisual labels, badges and control-change flash (objective-markers.ts), on a real
// Orks v Custodes state (asym_orks_vs_custodes_postdeploy) whose mission state is then set the way the engine sets it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import type { Dict } from '../src/flows.ts';
import { boardView } from '../src/view.ts';
import { renderBoardSvg } from '../src/svg.ts';
import { areaBadgesSvg, controlLabel, flashColor, objectiveControlOf, objectiveDisplayId, objectiveFlashes, objectiveFlashSvg, objectiveLabelsSvg, playerBorderColor, FLASH_TOTAL_MS } from '../src/objective-markers.ts';

function state(): Dict {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/asym_orks_vs_custodes_postdeploy.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.mission_manager = r.state.mission_manager ?? { objective_control_state: {}, objective_contested_state: {} };
  return r.state;
}

const labelsOf = (svg: string, id: string): string => {
  const m = svg.match(new RegExp(`<g class="objective-labels" data-objective="${id}"[^]*?</g>`));
  assert.ok(m, `labels for ${id}`);
  return m[0];
};

test('id label: "obj_" dropped, upper case, underscores as spaces (ObjectiveVisual:199-201)', () => {
  assert.equal(objectiveDisplayId('obj_home_1'), 'HOME 1');
  assert.equal(objectiveDisplayId('obj_center'), 'CENTER');
  assert.equal(objectiveDisplayId('nomansland_2'), 'NOMANSLAND 2');
});

test('control label: army name in its border colour, CONTESTED, Uncontrolled (update_control :269-297)', () => {
  // font_color (1, 0.95, 0.7) * modulate get_player_border_color (custodes 0.85, 0.7, 0.2; orks 0.2, 0.5, 0.15)
  assert.deepEqual(playerBorderColor(1, 'Adeptus Custodes'), [0.85, 0.7, 0.2]);
  assert.deepEqual(playerBorderColor(2, 'Orks'), [0.2, 0.5, 0.15]);
  assert.deepEqual(playerBorderColor(1, 'Player 1'), [0.83, 0.59, 0.38]);
  assert.deepEqual(playerBorderColor(2, 'Player 2'), [0.85, 0.8, 0.65]);
  assert.deepEqual(controlLabel({ controller: 1, contested: false, controllerName: 'Adeptus Custodes' }), { text: 'Adeptus Custodes', color: 'rgb(217,170,36)' });
  assert.deepEqual(controlLabel({ controller: 2, contested: false, controllerName: 'Orks' }), { text: 'Orks', color: 'rgb(51,121,27)' });
  assert.deepEqual(controlLabel({ controller: 0, contested: true, controllerName: '' }), { text: 'CONTESTED', color: 'rgb(255,242,89)' });
  // controller 0 with nobody in range is NOT contested (the mek-contested-status bug)
  assert.deepEqual(controlLabel({ controller: 0, contested: false, controllerName: '' }), { text: 'Uncontrolled', color: 'rgb(255,242,179)' });
});

test('board: every objective gets its id + control label; the state drives controller, contested and the army name', () => {
  const s = state();
  const objs = (s.board.objectives as Dict[]).map((o) => String(o.id));
  assert.ok(objs.length >= 3, 'objectives on the board');
  const [a, b, c] = objs as [string, string, string];
  s.mission_manager.objective_control_state = { ...s.mission_manager.objective_control_state, [a]: 1, [b]: 0, [c]: 0 };
  s.mission_manager.objective_contested_state = { ...(s.mission_manager.objective_contested_state ?? {}), [b]: true, [c]: false };
  const v = boardView(s);
  const oa = v.objectives.find((o) => o.id === a)!;
  assert.equal(oa.controller, 1);
  assert.equal(oa.controllerName, String(s.factions['1'].name));
  assert.equal(v.objectives.find((o) => o.id === b)!.contested, true);
  assert.equal(v.objectives.find((o) => o.id === c)!.contested, false);
  const svg = renderBoardSvg(s);
  assert.equal(svg.match(/<g class="objective-labels"/g)?.length, objs.length);
  assert.match(labelsOf(svg, a), new RegExp(`data-control-text="${String(s.factions['1'].name)}"`));
  assert.match(labelsOf(svg, b), /data-control-text="CONTESTED"/);
  assert.match(labelsOf(svg, c), /data-control-text="Uncontrolled"/);
  assert.match(labelsOf(svg, a), new RegExp(`>${objectiveDisplayId(a)}</text>`));
  // labels sit with the objectives, under the tokens (Godot: objective Label z 2 < token z 10)
  assert.ok(svg.indexOf('class="objective-labels"') < svg.indexOf('<g class="units">'));
  // and can be turned off
  assert.doesNotMatch(renderBoardSvg(s, { objectiveLabels: false }), /objective-labels/);
});

test('badges: Tempting Target (active card), LOOT OBJECTIVE (board.loot_objective), 11e card-action line', () => {
  const s = state();
  const [a, b] = (s.board.objectives as Dict[]).map((o) => String(o.id)) as [string, string];
  s.secondary_missions = s.secondary_missions ?? {};
  s.secondary_missions.player_state = s.secondary_missions.player_state ?? {};
  s.secondary_missions.player_state['2'] = { ...(s.secondary_missions.player_state['2'] ?? {}), active: [{ id: 'a_tempting_target', mission_data: { tempting_target_id: a } }] };
  s.board.loot_objective = { '1': '', '2': a };
  const v = boardView(s).objectives.find((o) => o.id === a)!;
  assert.equal(v.temptingTarget, 2);
  assert.equal(v.lootObjective, 2);
  const g = objectiveLabelsSvg({ ...v, cardBadges: ['TRIANGULATED (P1)', 'INTEL (P2)'] });
  assert.match(g, /data-tempting-target="2"/);
  assert.match(g, />TEMPTING TARGET \(P2\)<\/text>/);
  assert.match(g, />LOOT OBJECTIVE \(P2\)<\/text>/);
  assert.match(g, />TRIANGULATED \(P1\) · INTEL \(P2\)<\/text>/);
  // the loot label drops 20 px under a showing Tempting Target label (:422-424)
  const y = (cls: string): number => Number(g.match(new RegExp(`class="${cls}" x="[^"]+" y="([^"]+)"`))![1]);
  assert.equal(Math.round(y('objective-loot') - y('objective-tempting')), 20);
  const other = boardView(s).objectives.find((o) => o.id === b)!;
  assert.equal(other.temptingTarget, 0);
  assert.equal(other.lootObjective, 0);
  assert.deepEqual(other.cardBadges, []);
  assert.doesNotMatch(objectiveLabelsSvg(other), /TEMPTING|LOOT/);
});

test('flash: only when the controller changed between renders, never on the first one; Godot colours (:326-339)', () => {
  const s = state();
  const [a, b] = (s.board.objectives as Dict[]).map((o) => String(o.id)) as [string, string];
  s.mission_manager.objective_control_state = { ...s.mission_manager.objective_control_state, [a]: 0, [b]: 0 };
  const before = objectiveControlOf(s);
  assert.deepEqual(objectiveFlashes(null, before), [], 'a freshly loaded board does not flash');
  const prev = new Map(before.map((o) => [o.id, o.controller]));
  s.mission_manager.objective_control_state = { ...s.mission_manager.objective_control_state, [a]: 2 };
  s.mission_manager.objective_contested_state = { [b]: true }; // contested flip, controller still 0: no flash
  const fl = objectiveFlashes(prev, objectiveControlOf(s));
  assert.deepEqual(fl.map((f) => [f.id, f.oldController, f.newController]), [[a, 0, 2]]);
  assert.equal(flashColor(2, 0), 'rgb(26,255,51)'); // AI capture: green
  assert.equal(flashColor(1, 2), 'rgb(255,38,13)'); // AI loss: red
  assert.equal(flashColor(0, 1), 'rgb(255,255,51)'); // now nobody: yellow
  assert.equal(flashColor(1, 0), 'rgb(255,38,13)'); // P1 capture: red (from the AI's side)
  const svg = objectiveFlashSvg(fl, 1.5);
  assert.match(svg, /<g class="objective-flashes" data-count="1"/);
  assert.match(svg, /stroke="rgb\(26,255,51\)" stroke-opacity="0.8" stroke-width="8"/);
  // 3 pulses out to 1.4x and back over 0.8 s, then a 0.2 s fade, from the given begin time
  assert.match(svg, /type="scale" values="1;1.4;1;1.4;1;1.4;1;1"/);
  assert.match(svg, /begin="1.5s" dur="1s"/);
  assert.equal(FLASH_TOTAL_MS, 1000);
  assert.equal(objectiveFlashSvg([]), '');
});

test('area badges: an operation marker shows on its terrain area; a board without any draws nothing for them', () => {
  const view = { areaBadges: [{ id: 'area-1', x: 100, y: 200, text: 'MARKER C' }] };
  const g = areaBadgesSvg(view);
  assert.match(g, /<g class="area-badge" data-terrain="area-1"[^>]*><text [^>]*x="100" y="200"[^>]*>MARKER C<\/text><\/g>/);
  assert.equal(areaBadgesSvg({}), '');
  assert.doesNotMatch(renderBoardSvg(state(), {}), /area-badge/);
});

// The Missions tab's live progress (Godot SecondaryMissionPanel._build_mission_card from
// SecondaryMissionManager.evaluate_mission_progress; Z2 sweep rows 94 / 110), on cf_g01's recorded states:
// "+N VP" and a green border when VP is available now, a "+"/"-" row per condition with Godot's
// _humanize_condition text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Window } from 'happy-dom';
import { evaluateMissionProgress } from '@w40k/engine/missions/secondary';
import { humanizeCheck, humanizeCondition, missionProgressByMission } from '../src/mission-progress.ts';
import { mountSecondaries, secondariesView } from '../src/secondaries.ts';
import type { State } from '../src/model.ts';
import { recordedPoints } from './fixture.ts';

test('humanizeCondition: Godot\'s texts with the params; unknown checks capitalised as String.capitalize', () => {
  assert.equal(humanizeCondition('presence_in_table_quarters', { count: 3 }), 'Presence in 3+ table quarters');
  assert.equal(humanizeCondition('units_within_center_no_enemies_within', { friendly_range: 6, enemy_range: 3 }), 'Unit within 6" of center, no enemies within 3"');
  assert.equal(humanizeCondition('enemy_character_models_destroyed_this_turn', {}), 'Per enemy CHARACTER model destroyed');
  assert.equal(humanizeCondition('enemy_character_models_destroyed_this_turn', { min_wounds: 5 }), 'Per enemy CHARACTER (W5+) destroyed');
  assert.equal(humanizeCondition('units_near_board_edges', { opposite_edges: true }), 'Units near opposite battlefield edges');
  assert.equal(humanizeCondition('action_completed_this_turn', { action_name: 'Cleanse' }), 'Cleanse action completed this turn');
  assert.equal(humanizeCondition('some_new_check'), 'Some New Check');
  assert.equal(humanizeCheck('control_objectives'), 'Control Objectives');
});

test('Missions tab on cf_g01: every active card carries the engine\'s progress; a card with VP available now gets the badge, the border and its met rows', () => {
  const { points } = recordedPoints();
  let shown = 0;
  let withVp = 0;
  for (const pt of points) {
    const s = pt.state as State;
    for (const p of [1, 2]) {
      const rows = evaluateMissionProgress(s, p);
      if (rows.length === 0) continue;
      const byId = missionProgressByMission(s, p);
      for (const r of rows) {
        const v = byId.get(String(r.mission_id))!;
        assert.ok(v, `progress for ${String(r.mission_id)}`);
        assert.equal(v.best, r.best_vp_available);
        assert.deepEqual(v.conditions.map((c) => [c.met, c.vp]), r.conditions.map((c) => [c.met, Number(c.vp)]));
        assert.ok(v.conditions.every((c) => c.text.length > 0));
      }
      shown++;
      const best = rows.find((r) => r.best_vp_available > 0);
      if (best === undefined || withVp > 0) continue;
      withVp++;
      // The panel as a player sees it.
      const win = new Window({ width: 1200, height: 900 });
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const panel = mountSecondaries(host as unknown as HTMLElement, { ctx: undefined as never, state: s, viewer: p, log: [], selectedUnitId: null });
      const li = panel.el.querySelector(`[data-uk-mission="${String(best.mission_id)}"]`)!;
      assert.ok(li.classList.contains('uk-vp-now'), 'green border');
      assert.equal(li.querySelector('.uk-vp-badge')?.textContent, `+${best.best_vp_available}VP`);
      const met = [...li.querySelectorAll('.uk-mission-conds li')].map((x) => [x.getAttribute('data-uk-met'), x.textContent]);
      assert.equal(met.length, best.conditions.length);
      assert.ok(met.some(([m, t]) => m === 'true' && String(t).startsWith('+')), JSON.stringify(met));
      const view = secondariesView({ ctx: undefined as never, state: s, viewer: p, log: [], selectedUnitId: null });
      assert.ok(view.players.find((x) => x.player === p)!.active.some((m) => (m.progress?.best ?? 0) > 0));
      panel.destroy();
    }
  }
  assert.ok(shown > 0, 'cf_g01 has active missions');
  assert.equal(withVp, 1, 'a state with VP available now was rendered');
});

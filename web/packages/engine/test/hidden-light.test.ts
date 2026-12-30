// HIDDEN-LIGHT (.llm/defect-fix-plan.md): 13.09 hides INFANTRY/BEASTS/SWARM in a terrain area with light or dense terrain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTargetingMemo, isModelHidden } from '../src/rules/visibility.ts';
import { rulesProfileChange } from '../src/engine/defects.ts';

type Dict = Record<string, unknown>;
const env = { ctx: { codex: { any: () => false } }, state: {} };
const model = { alive: true, position: { x: 800, y: 960 }, base_mm: 32 };
const unit = (keywords: string[], flags: Dict = {}): Dict => ({ meta: { keywords }, flags, models: [model] });
const board = (category: string | null, fixed: boolean): Dict => ({
  meta: { battle_round: 2, active_player: 1, ...(fixed ? { rules_profile: rulesProfileChange()[0]!.value } : {}) },
  units: {},
  board: { terrain_features: category === null ? [] : [{ id: 'area', type: 'ruins', piece_class: 'area', category, polygon: [{ x: 640, y: 900 }, { x: 960, y: 900 }, { x: 960, y: 1020 }, { x: 640, y: 1020 }], walls: [] }] },
});
const hides = (b: Dict, u: Dict): boolean => isModelHidden(model, u, b, { memo: createTargetingMemo(), env } as never);

test('GODOT DEFECT HIDDEN-LIGHT (faithful): only dense terrain hides', () => {
  assert.equal(hides(board('dense', false), unit(['INFANTRY'])), true);
  assert.equal(hides(board('light', false), unit(['INFANTRY'])), false);
});

test('HIDDEN-LIGHT fixed (new games): light terrain hides too, exposed terrain and open ground do not', () => {
  for (const k of ['INFANTRY', 'BEASTS', 'SWARM']) for (const c of ['dense', 'light']) assert.equal(hides(board(c, true), unit([k])), true, `${k} in ${c} terrain`);
  assert.equal(hides(board('exposed', true), unit(['INFANTRY'])), false);
  assert.equal(hides(board(null, true), unit(['INFANTRY'])), false);
  assert.equal(hides(board('light', true), unit(['VEHICLE'])), false);
});

test('HIDDEN-LIGHT fixed: a unit that shot this turn or the turn before is not hidden', () => {
  assert.equal(hides(board('light', true), unit(['INFANTRY'], { last_shot_idx: 4 })), false);
  assert.equal(hides(board('light', true), unit(['INFANTRY'], { last_shot_idx: 3 })), false);
  assert.equal(hides(board('light', true), unit(['INFANTRY'], { last_shot_idx: 2 })), true);
});

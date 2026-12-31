// MIXED-MOVE (.llm/defect-fix-plan.md). 03.01.01: "if different models in the moving unit have different M characteristics,
// the maximum distance for that move will be different for those models".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateStageModelMove } from '../src/phases/movement/moves.ts';
import { effectiveMoveCap } from '../src/preview/movement.ts';
import { moveBonusInches } from '../src/codex/space_wolves/detachments.ts';
import { godotDefectsWithout, rulesProfileChange } from '../src/engine/defects.ts';
import { createContext } from '../src/core/registry.ts';

type Obj = { [k: string]: any };
const man = (id: string, x: number): Obj => ({ id, alive: true, current_wounds: 1, wounds: 1, base_mm: 32, position: { x, y: 1000 } });
const table = (leaderMove: number, extra: Obj = {}): any => ({
  meta: { active_player: 1, battle_round: 1, phase: 7 },
  board: { size: { width: 44, height: 60 }, terrain_features: [] },
  phase_state: { movement: { active_moves: { SQUAD: { mode: 'NORMAL', move_cap_inches: 6, staged_moves: [], model_moves: [], model_distances: {}, original_positions: {}, ...extra } } } },
  units: {
    SQUAD: { id: 'SQUAD', owner: 1, attached_to: null, embarked_in: null, flags: {}, attachment_data: { attached_characters: ['LEADER'] }, meta: { keywords: ['INFANTRY'], stats: { move: 6 } }, models: [man('m1', 600), man('m2', 660)] },
    LEADER: { id: 'LEADER', owner: 1, attached_to: 'SQUAD', embarked_in: null, flags: {}, meta: { keywords: ['INFANTRY', 'CHARACTER'], stats: { move: leaderMove } }, models: [man('m1', 720)] },
  },
});
const context = (fixed: boolean): any => {
  const ctx = createContext({} as never) as any;
  if (fixed) ctx.settings = { ...ctx.settings, godotDefects: godotDefectsWithout('MIXED-MOVE') };
  return ctx;
};
const goes = (fixed: boolean, leaderMove: number, who: string, inches: number, extra: Obj = {}): boolean => {
  const at = who === 'LEADER' ? 720 : 600;
  const r = validateStageModelMove({ ctx: context(fixed), state: table(leaderMove, extra), tx: {} } as never, { type: 'STAGE_MODEL_MOVE', actor_unit_id: 'SQUAD', payload: { model_id: 'm1', model_source_unit_id: who, dest: [at, 1000 - inches * 40] } } as never);
  return r.valid === true;
};

test('GODOT DEFECT MIXED-MOVE (faithful): a leader goes as far as its unit', () => {
  assert.equal(goes(false, 5, 'LEADER', 6), true);
  assert.equal(goes(false, 8, 'LEADER', 7), false);
});

test('MIXED-MOVE fixed (new games): each model has its own M', () => {
  assert.equal(goes(true, 5, 'LEADER', 6), false);
  assert.equal(goes(true, 5, 'LEADER', 5), true);
  assert.equal(goes(true, 5, 'SQUAD', 6), true, 'the rest of the unit is not slowed down');
  assert.equal(goes(true, 8, 'LEADER', 8), true);
  assert.equal(goes(true, 5, 'LEADER', 6, { is_reactive_move: true }), true, 'a move of a set distance is the same for everyone');
  assert.equal(effectiveMoveCap(table(5), 'SQUAD', { ctx: context(true), sourceUnitId: 'LEADER' }), 5);
  assert.equal(effectiveMoveCap(table(5), 'SQUAD', { ctx: context(false), sourceUnitId: 'LEADER' }), 6);
});

test('Wolf-Touched: +2" M for the bearer alone', () => {
  const s = table(6);
  s.factions = { 1: { name: 'Space Wolves', detachment: 'Saga of the Beastslayer' } };
  s.units.LEADER.meta.enhancements = ['Wolf-Touched'];
  assert.deepEqual([moveBonusInches(s, s.units.SQUAD), moveBonusInches(s, s.units.LEADER)], [2, 2], 'faithful: the whole unit');
  s.meta.rules_profile = rulesProfileChange()[0]!.value;
  assert.deepEqual([moveBonusInches(s, s.units.SQUAD), moveBonusInches(s, s.units.LEADER)], [0, 2]);
});

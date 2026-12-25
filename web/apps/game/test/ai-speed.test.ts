// The AI speed presets and their hotkeys (core/ai-speed.ts: AIPlayer T7-36, Main._input).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_SPEED_NAMES, aiSpeedDelayMs, aiSpeedLabel, clampPreset, nextAiSpeed } from '../src/core/ai-speed.ts';

test('Godot\'s four presets: names, top-bar labels and delays (max(AI_SPEED_DELAYS, MIN_ACTION_DELAY))', () => {
  assert.deepEqual(AI_SPEED_NAMES, ['Fast', 'Normal', 'Slow', 'Step-by-step']);
  assert.deepEqual([0, 1, 2, 3].map(aiSpeedLabel), ['AI: Fast', 'AI: Normal', 'AI: Slow', 'AI: Step-by-step']);
  assert.deepEqual([0, 1, 2, 3].map(aiSpeedDelayMs), [50, 200, 500, 50]);
  assert.equal(clampPreset(9), 3);
  assert.equal(clampPreset(-1), 0);
  assert.equal(clampPreset(Number.NaN), 1, 'game_config.ai_speed default: Normal');
});

test('hotkeys: , = preset - 1 (stops at Fast), . = preset + 1 (stops at Step-by-step), / cycles', () => {
  assert.equal(nextAiSpeed(1, 'ai_speed_decrease'), 0);
  assert.equal(nextAiSpeed(0, 'ai_speed_decrease'), null);
  assert.equal(nextAiSpeed(2, 'ai_speed_increase'), 3);
  assert.equal(nextAiSpeed(3, 'ai_speed_increase'), null);
  assert.deepEqual([0, 1, 2, 3].map((p) => nextAiSpeed(p, 'ai_speed_cycle')), [1, 2, 3, 0]);
  assert.equal(nextAiSpeed(1, 'other'), null);
});

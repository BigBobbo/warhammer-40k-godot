// Ports: test_ai_ability_awareness.gd test_melee_damage_reduced_by_target_fnp, and
// 40k/tests/test_iss014_shared_ai_math.gd (the AI's dice math is the engine's
// AttackSequence port — damage.ts imports it and keeps no wound chart of its own).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hitProbability, woundProbability, saveProbability } from '@w40k/engine/attack';
import * as D from '../src/eval/damage.ts';
import { createAiMemory } from '../src/memory.ts';

const here = dirname(fileURLToPath(import.meta.url));
const FX = JSON.parse(readFileSync(join(here, '..', '..', 'engine', 'src', 'data', 'generated', 'abilities-tables.json'), 'utf8')).ABILITY_EFFECTS;
const eq = (a: number, b: number) => Math.abs(a - b) < 0.0001;

test('ISS-014 A: hand-computed dice probabilities', () => {
  assert.ok(eq(hitProbability(4), 0.5)); assert.ok(eq(hitProbability(2), 5 / 6));
  assert.ok(eq(hitProbability(1), 5 / 6)); assert.ok(eq(hitProbability(7), 1 / 6));
  assert.ok(eq(woundProbability(8, 4), 5 / 6)); assert.ok(eq(woundProbability(5, 4), 4 / 6));
  assert.ok(eq(woundProbability(4, 4), 0.5)); assert.ok(eq(woundProbability(4, 5), 2 / 6)); assert.ok(eq(woundProbability(3, 6), 1 / 6));
  assert.ok(eq(saveProbability(3, -1), 0.5)); assert.ok(eq(saveProbability(2, 0), 5 / 6));
  assert.ok(eq(saveProbability(4, -4), 0.0)); assert.ok(eq(saveProbability(3, -3, 4), 0.5));
});

test('ISS-014 B/C: damage.ts uses the engine AttackSequence port, no local wound chart', () => {
  const src = readFileSync(join(here, '..', 'src', 'eval', 'damage.ts'), 'utf8');
  assert.match(src, /import \{ hitProbability, woundProbability, saveProbability \} from '@w40k\/engine\/attack'/);
  assert.ok(!src.includes('5.0 / 6.0'), 'no local probability table');
});

test('melee damage lower against FNP 5+ (AI-GAP-4)', () => {
  const ctx = { mem: createAiMemory(), abilityEffects: FX };
  const fist = { name: 'Power fist', type: 'Melee', weapon_skill: '3', strength: '8', ap: '-3', damage: '2', attacks: '3', range: 'Melee', special_rules: '' };
  const mk = (id: string, weapons: unknown[], fnp?: number) => ({
    id, owner: 1, meta: { name: id, stats: { move: 6, toughness: 4, save: 3, wounds: 2, leadership: 6, objective_control: 2, ...(fnp ? { fnp } : {}) }, keywords: ['INFANTRY'], weapons, abilities: [] },
    models: [{ id: 'm1', alive: true, base_mm: 32, base_type: 'circular', base_dimensions: {}, position: { x: 0, y: 0 }, wounds: 2, current_wounds: 2 }], flags: {},
  });
  const a = mk('attacker', [fist]);
  const noFnp = D.estimateMeleeDamage(ctx, a, mk('d1', []));
  const withFnp = D.estimateMeleeDamage(ctx, a, mk('d2', [], 5));
  assert.ok(withFnp < noFnp, `no_fnp=${noFnp}, with_fnp=${withFnp}`);
});

// The unit card's active-effect tags (Godot ShootingController._refresh_shooter_status ability tags, Z2 sweep row 11):
// on cf_g01's recorded states, every unit with an effect flag shows "▸ <tags>" in Godot's words and order.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vocabulary } from '@w40k/engine/effects';
const { FLAG_LETHAL_HITS, FLAG_PLUS_ONE_HIT, FLAG_PLUS_ONE_WOUND, FLAG_REROLL_HITS, FLAG_REROLL_WOUNDS, FLAG_SUSTAINED_HITS } = vocabulary;
import { effectTags, unitCardView } from '../src/unit-card.ts';
import type { State } from '../src/model.ts';
import { recordedPoints } from './fixture.ts';
import { applyStateChanges, cloneValue } from '@w40k/engine/core';
import { applyEffects } from '@w40k/engine/effects';
const { PLUS_ONE_HIT, REROLL_HITS } = vocabulary;

test('effectTags: Godot\'s words and order', () => {
  assert.deepEqual(effectTags({ [FLAG_REROLL_HITS]: 'ones', [FLAG_REROLL_WOUNDS]: 'all', [FLAG_PLUS_ONE_HIT]: true, [FLAG_PLUS_ONE_WOUND]: true, [FLAG_LETHAL_HITS]: true, [FLAG_SUSTAINED_HITS]: true }), ['Re-roll all wounds', 'Re-roll hit 1s', '+1 to Hit', '+1 to Wound', 'Lethal Hits', 'Sustained Hits']);
  assert.deepEqual(effectTags({ [FLAG_REROLL_HITS]: 'failed' }), ['Re-roll failed hits']);
  // Codex: Orks ARMED TO DA TEEF's riled-up variant (codex/orks/stratagems/fight.ts REROLL_SCOPE_NON_CRIT)
  assert.deepEqual(effectTags({ [FLAG_REROLL_HITS]: 'non_crit' }), ['Re-roll non-critical hits']);
  // Godot's readout keys (never set by EffectPrimitives) are not read
  assert.deepEqual(effectTags({ effect_plus_one_to_hit: true }), []);
  assert.deepEqual(effectTags({ effect_reroll_hits: '' }), []);
});

test('unit card on a cf_g01 state: the flags the engine\'s EffectPrimitives set (as a stratagem does) show as the "▸" chip in Godot\'s words; a unit without any has none', () => {
  const { points } = recordedPoints();
  const s = cloneValue(points[Math.floor(points.length / 2)].state) as State;
  const [id, other] = Object.keys(s.units as object).filter((k) => (s.units[k].models ?? []).some((m: State) => m.alive !== false));
  const view = (uid: string) => unitCardView({ ctx: undefined as never, state: s, viewer: 1, log: [], selectedUnitId: uid }, uid);
  for (const k of Object.keys(s.units[id].flags ?? {})) if (k.startsWith('effect_')) delete s.units[id].flags[k];
  assert.equal(view(id).chips.find((c) => c.key === 'effects'), undefined, 'no effect flags: no chip');
  // The engine's own effect application (EffectPrimitives._apply_single_effect): +1 to hit, re-roll hit 1s, LETHAL HITS.
  const diffs = applyEffects([{ type: PLUS_ONE_HIT }, { type: REROLL_HITS, scope: 'ones' }, { type: 'grant_keyword', keyword: 'LETHAL HITS' }], id);
  applyStateChanges(s as never, diffs);
  const flags = s.units[id].flags as State;
  assert.ok(Object.keys(flags).some((k) => k.startsWith('effect_')), `the engine set effect flags (${JSON.stringify(diffs)})`);
  const chip = view(id).chips.find((c) => c.key === 'effects');
  assert.ok(chip, 'the chip');
  assert.match(chip.label, /^▸ /);
  assert.match(chip.label, /\+1 to Hit/);
  assert.equal(chip.label, `▸ ${effectTags(flags).join(', ')}`);
  assert.equal(view(other).chips.find((c) => c.key === 'effects'), undefined);
});

test('GODOT DEFECT Y5-UI-1, both profiles: Godot-faithful shows Godot\'s readout (no "+1 to Hit", no "failed" / "non_crit" scopes); fixed shows the engine\'s effects', async () => {
  const { engineContextFor } = await import('@w40k/engine/replay');
  const { FIXED_DEFECT_IDS, GODOT_DEFECT_IDS, withGodotDefectsFixed } = await import('@w40k/engine/engine');
  assert.ok((GODOT_DEFECT_IDS as readonly string[]).includes('Y5-UI-1') && (FIXED_DEFECT_IDS as readonly string[]).includes('Y5-UI-1'));
  const { points, source } = recordedPoints();
  const s = cloneValue(points[Math.floor(points.length / 2)].state) as State;
  const id = Object.keys(s.units as object).find((k) => (s.units[k].models ?? []).some((m: State) => m.alive !== false))!;
  for (const k of Object.keys(s.units[id].flags ?? {})) if (k.startsWith('effect_')) delete s.units[id].flags[k];
  applyStateChanges(s as never, applyEffects([{ type: PLUS_ONE_HIT }, { type: REROLL_HITS, scope: 'ones' }, { type: 'grant_keyword', keyword: 'LETHAL HITS' }], id));
  const faithfulCtx = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  const fixedCtx = withGodotDefectsFixed(engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } }), 'Y5-UI-1');
  const chip = (ctx: typeof faithfulCtx) => unitCardView({ ctx, state: s, viewer: 1, log: [], selectedUnitId: id }, id).chips.find((c) => c.key === 'effects')?.label;
  // Godot shows re-roll hit 1s and Lethal Hits, never "+1 to Hit" (it reads effect_plus_one_to_hit)
  assert.equal(chip(faithfulCtx), '▸ Re-roll hit 1s, Lethal Hits');
  assert.equal(chip(fixedCtx), '▸ Re-roll hit 1s, +1 to Hit, Lethal Hits');
  // the 'non_crit' scope (ARMED TO DA TEEF riled up): nothing in Godot, named when fixed
  s.units[id].flags = { [FLAG_REROLL_HITS]: 'non_crit' };
  assert.equal(chip(faithfulCtx), undefined);
  assert.equal(chip(fixedCtx), '▸ Re-roll non-critical hits');
  assert.deepEqual(effectTags({ [FLAG_REROLL_HITS]: 'failed', [FLAG_PLUS_ONE_WOUND]: true }, true), []);
  assert.deepEqual(effectTags({ effect_plus_one_to_hit: true }, true), ['+1 to Hit'], "Godot's own key, faithful");
});

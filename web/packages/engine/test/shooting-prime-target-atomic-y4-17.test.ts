// GODOT DEFECT Y4-17 (copied; fixed behind the switch). PRIME TARGET (codex Custodes: "Your unit's ranged
// attacks can: Re-roll one hit roll. Re-roll one wound roll. Re-roll one damage roll"; ruling
// .llm/codex_11e_wahapedia/RULINGS.md:54, the auto / AI pick re-rolls the first failed roll). Godot's AI
// SHOOT resolves through resolve_shoot_until_wounds, the staged copy, which skips the auto single re-roll
// (the human dock picks it by hand), so the AI's PRIME TARGET hit / wound re-rolls are never used.
// Fixed: the atomic SHOOT (and the non-staged RESOLVE_SHOOTING) apply the auto pick.
// State: the Custodes save cus11e_c7_shoot, U_GUARD_A (guardian spear) at U_BOYZ_B with the PRIME TARGET
// grant flag set as the stratagem sets it (Trajann removed so his re-roll-1s aura does not take the miss first),
// then the AI's SHOOT dispatched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '../src/replay/context.ts';
import { dispatch, startPhase } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { FLAG_PRIME_TARGET } from '../src/codex/custodes/stratagems/shooting.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');
const U = 'U_GUARD_A';

function shoot(fixed: boolean, seed: number): { r: Obj; state: Obj; hit: Obj; wound: Obj | undefined } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const l = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(l.ok, l.error);
  const state: Obj = l.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: seed, counter: 0 }), seats: { isAi: () => true, networked: false } });
  ctx.windowDecider = { decide: () => ({ use: false }) }; // the AI declines every window
  if (fixed) withGodotDefectsFixed(ctx, 'Y4-17');
  assert.ok(startPhase(ctx, state as never).success);
  state.units[U].flags[FLAG_PRIME_TARGET] = { hit: true, wound: true, damage: true };
  // Trajann out of the game: no Captain-General re-roll of 1s, so a 1 stays a miss PRIME TARGET can re-roll.
  for (const m of state.units.U_TRAJANN_A.models as Obj[]) m.alive = false;
  const r = dispatch(ctx, state as never, { type: 'SHOOT', actor_unit_id: U, player: 1, payload: { assignments: [{ weapon_id: 'guardian_spear___ranged_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }] } } as never) as Obj;
  assert.ok(r.success, r.error);
  const dice = (r.result?.dice ?? []) as Obj[];
  const hit = dice.find((d) => d.context === 'to_hit');
  assert.ok(hit, JSON.stringify(dice.map((d) => d.context)));
  return { r, state, hit, wound: dice.find((d) => d.context === 'to_wound') };
}

/** A seed whose faithful hit roll has a miss to re-roll (deterministic: the first in 1..50). */
function seedWithMiss(): number {
  for (let s = 1; s <= 50; s++) {
    const { hit } = shoot(false, s);
    if (Number(hit.successes) < (hit.rolls_raw as number[]).length) return s;
  }
  throw new Error('no seed with a missed hit in 1..50');
}

test('GODOT DEFECT Y4-17 (faithful): the AI\'s SHOOT leaves PRIME TARGET\'s hit re-roll unused (a missed hit stands)', () => {
  const s = seedWithMiss();
  const { state, hit } = shoot(false, s);
  assert.ok(Number(hit.successes) < (hit.rolls_raw as number[]).length, 'a hit was missed');
  assert.deepEqual(hit.rerolls ?? [], []);
  assert.equal(state.units[U].flags[FLAG_PRIME_TARGET].hit, true, 'the free hit re-roll is still there');
});

test('Y4-17 fixed: the AI\'s SHOOT spends PRIME TARGET\'s hit re-roll on the first missed hit', () => {
  const s = seedWithMiss();
  const { state, hit } = shoot(true, s);
  assert.equal((hit.rerolls ?? []).length, 1, JSON.stringify(hit));
  assert.equal(state.units[U].flags[FLAG_PRIME_TARGET].hit, false, 'the free hit re-roll is spent');
});

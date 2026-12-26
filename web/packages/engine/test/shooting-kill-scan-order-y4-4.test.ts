// GODOT DEFECT Y4-4 (copied; fixed behind the switch). ShootingPhase.execute_action runs the kill scan after
// BasePhase.execute_action returned, i.e. after the completion check: when the phase's last shot destroys a unit,
// the phase has already moved to CHARGE, so the destruction is reported (unit_destroyed, its VP, its windows) in
// CHARGE. Fixed: the pipeline runs the shooting kill scan before the completion check (24.08: a destroyed model's
// effects happen at once, in the phase it was destroyed in).
// State: the Custodes save cus11e_c7_shoot, every other P1 unit marked shot, Boyz down to the one model nearest
// U_GUARD_A; the AI's SHOOT (windows declined) kills it and completes the phase.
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
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

function lastShotKills(fixed: boolean): { state: Obj; batches: string[]; events: string[] } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 7, counter: 0 }), seats: { isAi: () => true, networked: false } });
  ctx.windowDecider = { decide: () => ({ use: false }) }; // the AI declines every window
  if (fixed) withGodotDefectsFixed(ctx, 'Y4-4');
  assert.ok(startPhase(ctx, state as never).success);
  const boyz = state.units.U_BOYZ_B.models as Obj[];
  const gp = (state.units.U_GUARD_A.models as Obj[])[0].position;
  const d = (m: Obj): number => Math.hypot(m.position.x - gp.x, m.position.y - gp.y);
  const nearest = boyz.reduce((b, m) => (d(m) < d(b) ? m : b), boyz[0]);
  for (const m of boyz) if (m !== nearest) m.alive = false;
  for (const [id, u] of Object.entries(state.units as Obj)) if (u.owner === 1 && id !== 'U_GUARD_A') u.flags.has_shot = true;
  const res = dispatch(ctx, state as never, { type: 'SHOOT', actor_unit_id: 'U_GUARD_A', player: 1, payload: { assignments: [{ weapon_id: 'guardian_spear___ranged_ranged', target_unit_id: 'U_BOYZ_B', model_ids: ['m1', 'm2', 'm3'] }] } } as never) as Obj;
  assert.ok(res.success, res.error);
  assert.equal(boyz.filter((m) => m.alive !== false).length, 0, 'the last Boy is destroyed');
  assert.equal(state.meta.phase, 9, 'the shot completed the phase (CHARGE)');
  return {
    state,
    batches: (res.batches as Obj[]).map((b) => `${b.source}@${b.phase}`),
    events: (res.events as Obj[]).map((e) => String(e.type) + (e.name ? `:${e.name}` : '')),
  };
}

test('GODOT DEFECT Y4-4 (faithful): the last shot\'s kill is scanned after the phase completed (reported in CHARGE)', () => {
  const { batches, events } = lastShotKills(false);
  assert.ok(batches.includes('kill_scan@9'), batches.join(' '));
  assert.ok(events.indexOf('phase_signal:unit_destroyed') > events.indexOf('phase_changed'), events.join(' '));
});

test('Y4-4 fixed: the last shot\'s kill is scanned in SHOOTING, before the phase completes', () => {
  const { batches, events } = lastShotKills(true);
  assert.ok(batches.includes('kill_scan@8'), batches.join(' '));
  assert.ok(!batches.includes('kill_scan@9'), batches.join(' '));
  assert.ok(events.indexOf('phase_signal:unit_destroyed') < events.indexOf('phase_completed'), events.join(' '));
});

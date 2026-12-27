// GODOT DEFECT Y4-5 (copied; fixed behind the switch). ShootingPhase._auto_roll_saves_11e (the AI defender's
// saves on the atomic SHOOT path) resolves each save batch on a working board, then asks
// CharacterAttachmentManager.check_bodyguard_destroyed about the LIVE state, where the batch is not applied
// yet: a bodyguard wiped by the batch still has living models there, so its attached character is never
// detached. Fixed: the check reads the working board (19.01 an attached unit is one unit until the bodyguard
// is gone; Godot's detach model then makes the character its own unit).
// State: the Custodes save cus11e_c7_shoot plus an attached pair (Seraphim + Celestine, the unit shapes of
// test/damage-allocate-saves.test.ts), the batch fed straight to autoRollSaves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GENERATED_DIR } from '../src/data/build.ts';
import { ENGINE_DATA_FILES, createEngineContext, engineDataFromJson } from '../src/replay/context.ts';
import { startPhase } from '../src/core/pipeline.ts';
import { SeedSource } from '../src/rng/index.ts';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { shootingFor } from '../src/phases/shooting/phase.ts';
import { Tx } from '../src/core/tx.ts';
import { applyChanges, cloneValue } from '../src/core/diff.ts';
import { withGodotDefectsFixed } from '../src/engine/defects.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped Godot-shaped JSON
type Obj = { [k: string]: any };
const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

function run(fixed: boolean): { state: Obj; changes: Obj[] } {
  const files: Obj = {};
  for (const f of ENGINE_DATA_FILES) files[f] = JSON.parse(readFileSync(GENERATED_DIR + f, 'utf8'));
  const r = loadSave(readFileSync(join(REPO, '40k/tests/saves/cus11e_c7_shoot.w40ksave')), { codec: nodeGzipCodec }) as Obj;
  assert.ok(r.ok, r.error);
  const state: Obj = r.state;
  state.meta.phase = 8;
  state.units.U_SERAPHIM = { id: 'U_SERAPHIM', owner: 2, flags: {}, attachment_data: { attached_characters: ['U_CELESTINE'] },
    meta: { name: 'Seraphim', keywords: ['INFANTRY'], stats: { toughness: 3, save: 3, wounds: 1 } },
    models: [0, 1, 2, 3].map((i) => ({ id: `s${i}`, alive: true, wounds: 1, current_wounds: 1, base_mm: 32, base_type: 'circular', position: { x: 1700, y: 100 + i * 35 } })) };
  state.units.U_CELESTINE = { id: 'U_CELESTINE', owner: 2, attached_to: 'U_SERAPHIM', flags: {},
    meta: { name: 'Celestine', keywords: ['INFANTRY', 'CHARACTER'], stats: { toughness: 3, save: 2, wounds: 6, invuln: 4 } },
    models: [{ id: 'c0', alive: true, wounds: 6, current_wounds: 6, invuln: 4, save: 2, base_mm: 32, base_type: 'circular', position: { x: 1700, y: 250 } }] };
  const ctx = createEngineContext(engineDataFromJson(files as never), { initialState: state }, { seeds: new SeedSource({ testModeSeed: 3, counter: 0 }), seats: { isAi: (p: number) => p === 2, networked: false } });
  if (fixed) withGodotDefectsFixed(ctx, 'Y4-5');
  assert.ok(startPhase(ctx, state as never).success);
  const sp = shootingFor(ctx, state as never, new Tx(state as never));
  sp.L.active_shooter_id = 'U_GUARD_A';
  const sd = { target_unit_id: 'U_SERAPHIM', target_unit_name: 'Seraphim', shooter_unit_id: 'U_GUARD_A', weapon_name: 'Test Cannon',
    wounds_to_save: 30, total_wounds: 30, ap: -5, damage: 1, damage_raw: '1', base_save: 3, is_psychic: false, has_devastating_wounds: false, devastating_wounds: 0, melta_bonus: 0 };
  const out = sp.autoRollSaves([sd]);
  return { state, changes: out.changes as Obj[] };
}

const seraphimAlive = (s: Obj): number => (s.units.U_SERAPHIM.models as Obj[]).filter((m) => m.alive !== false).length;

test('GODOT DEFECT Y4-5 (faithful): AI auto-saves wipe the bodyguard but leave the character attached (the check read the live state)', () => {
  const { state, changes } = run(false);
  const post = cloneValue(state);
  applyChanges(post, changes);
  assert.equal(seraphimAlive(post), 0, '30 wounds at AP-5 wipe the Seraphim');
  assert.equal(post.units.U_CELESTINE.attached_to, 'U_SERAPHIM');
  assert.deepEqual(post.units.U_SERAPHIM.attachment_data.attached_characters, ['U_CELESTINE']);
});

test('Y4-5 fixed: AI auto-saves that wipe the bodyguard detach its character (the check reads the working board)', () => {
  const { state, changes } = run(true);
  const post = cloneValue(state);
  applyChanges(post, changes);
  assert.equal(seraphimAlive(post), 0, '30 wounds at AP-5 wipe the Seraphim');
  assert.equal(post.units.U_CELESTINE.attached_to ?? null, null);
  assert.deepEqual(post.units.U_SERAPHIM.attachment_data.attached_characters, []);
});

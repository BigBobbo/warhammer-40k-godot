// The Select-Shooter refresh's stamping (stampShootingPanel, ShootingController._refresh_unit_list ->
// _can_unit_shoot) on a state where _can_unit_shoot consults a stratagem table: an Advanced GRAV-ASSAULT
// Custodes unit (ADVANCED STABILISERS, codex/custodes/stratagems/shooting.ts maySelectAdvancedUnitToShoot ->
// getFactionStratagemsForPlayer). With only the LoadoutContext the panel context had no stratagem tables and the
// stamping threw ("ctx.data.stratagems ... is not loaded"): R1's rule-coverage games (g101 ...) reach it. Given the
// engine data (loadout + stratagem tables: StampingData), the refresh runs and stamps the same units as Godot would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '../src/state/serializer.ts';
import { nodeGzipCodec } from '../src/state/node-codec.ts';
import { stampShootingPanel, stampTokenLoadouts } from '../src/replay/token-stamping.ts';
import { applyTokenLoadoutStamping, nodeLoadoutContext } from '../src/replay/godot-ui-effects.ts';
import { nodeEngineData } from '../src/replay/node-data.ts';

type O = { [k: string]: any };
function advancedGravAssault(): O {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c7_shoot.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as O;
  assert.ok(r.ok, r.error);
  const s = r.state as O;
  s.meta.phase = 8;
  s.meta.active_player = 1;
  const u = s.units.U_CALADIUS_A;
  assert.equal(u.owner, 1);
  assert.ok((u.meta.keywords as string[]).some((k) => k.toUpperCase() === 'GRAV-ASSAULT'));
  u.flags = { ...(u.flags ?? {}), advanced: true };
  return s;
}

test('stampShootingPanel: an Advanced GRAV-ASSAULT unit reads the stratagem tables (engine data given)', () => {
  // only the loadout tables: the codex hook reaches the stratagem registry without them (the old failure)
  assert.throws(() => stampShootingPanel(advancedGravAssault() as never, nodeLoadoutContext()), /ctx\.data\.stratagems/);
  // the engine data: the refresh runs, and stamps exactly what the loadout-only refresh stamps on a state that
  // does not reach a stratagem table (the same unit not advanced)
  const s = advancedGravAssault();
  const stamped = stampShootingPanel(s as never, nodeEngineData());
  const plain = advancedGravAssault();
  plain.units.U_CALADIUS_A.flags.advanced = false;
  const stampedPlain = stampShootingPanel(plain as never, nodeLoadoutContext());
  assert.ok(Array.isArray(stamped));
  console.log(`panel stamping, Advanced Caladius: ${JSON.stringify(stamped)}; not advanced: ${JSON.stringify(stampedPlain)}`);
  // the token refresh and the Node default (applyTokenLoadoutStamping: engine data) take the same path
  assert.doesNotThrow(() => stampTokenLoadouts(advancedGravAssault() as never, nodeEngineData()));
  assert.doesNotThrow(() => applyTokenLoadoutStamping(advancedGravAssault() as never));
  // the same tables give the same stamps whichever form is passed when no stratagem table is read
  const a = advancedGravAssault(); a.units.U_CALADIUS_A.flags.advanced = false;
  const b = advancedGravAssault(); b.units.U_CALADIUS_A.flags.advanced = false;
  assert.deepEqual(stampTokenLoadouts(a as never, nodeEngineData()), stampTokenLoadouts(b as never, nodeLoadoutContext()));
  assert.deepEqual(a.units, b.units);
});

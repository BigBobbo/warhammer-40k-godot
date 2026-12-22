// AIPlayer's SHOOT failure branch (AIPlayer.gd:2596-2619) as the SHOOTING
// plug-in's failure handler: SKIP_UNIT for the shooter, deduplicated engine
// errors in the description, the phase action counter bumped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAiMemory } from '../src/memory.ts';
import { shootFailed, shootingPlugin } from '../src/phases/shooting.ts';
import type { DriverHandle } from '../src/driver/interfaces.ts';
import { Phase } from '@w40k/engine/state';

function handle(submitted: unknown[]): DriverHandle {
  const mem = createAiMemory();
  return {
    c: { mem, log: () => {} } as unknown as DriverHandle['c'],
    engine: {} as DriverHandle['engine'],
    state: { units: { U_A: { meta: { name: 'Boyz' } } } },
    submit: (a) => { submitted.push(a); return { success: true }; },
    snapshot: () => ({}),
    available: () => [],
    requestEvaluation: () => {},
  };
}

test('a rejected SHOOT is followed by SKIP_UNIT naming the deduplicated errors', () => {
  const sent: unknown[] = [];
  const drv = handle(sent);
  shootFailed(drv, 2, { type: 'SHOOT', actor_unit_id: 'U_A' }, { success: false, errors: ['no LoS', 'no LoS', 'out of range'] });
  assert.deepEqual(sent, [{ type: 'SKIP_UNIT', actor_unit_id: 'U_A', player: 2, _ai_description: 'Skipped Boyz — no LoS; out of range' }]);
  assert.equal(drv.c.mem.driver.currentPhaseActions, 1);
  shootFailed(drv, 2, { type: 'SHOOT', actor_unit_id: 'U_B' }, { success: false, error: 'bad' });
  assert.equal((sent[1] as { _ai_description: string })._ai_description, 'Skipped U_B — bad');
  shootFailed(drv, 2, { type: 'SHOOT' }, { success: false });
  assert.equal(sent.length, 2);
});

test('the SHOOTING plug-in is registered for AI1 with the SHOOT failure handler', () => {
  assert.equal(shootingPlugin.phase, Phase.SHOOTING);
  assert.equal(shootingPlugin.owner, 'AI1');
  assert.equal(shootingPlugin.failures?.SHOOT, shootFailed);
});

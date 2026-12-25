// Scatter! (Grot Tanks, OA-42) for an AI seat: Godot's AIPlayer has no handler — MovementController._on_scatter_opportunity
// skips the dialog for an AI player and sends DECLINE_SCATTER (MovementController.gd:5982-5986). The web AI driver's
// 'scatter' decision handler does the same; a human seat's offer is left to the human.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reactiveHandlerFor, type ReactiveDriver } from '../src/driver/reactive.ts';
import { Phase } from '@w40k/engine/state';

type Obj = { [k: string]: any }; // eslint-disable-line @typescript-eslint/no-explicit-any -- decision payloads

function fakeDriver(aiSeats: number[]): { drv: ReactiveDriver; submitted: Array<[number, Obj]> } {
  const submitted: Array<[number, Obj]> = [];
  const drv = {
    c: {} as never,
    isAi: (p: number) => aiSeats.includes(p),
    snapshot: () => ({}),
    unitName: (u: string) => u,
    submitReactive: (p: number, d: Obj) => void submitted.push([p, d]),
    defer: (fn: () => void) => fn(),
    submit: () => ({ success: true }),
    bumpActions: () => {},
    gameOver: () => false,
  } as ReactiveDriver;
  return { drv, submitted };
}

test("AI seat: the 'scatter' decision is declined (DECLINE_SCATTER), as Godot's MovementController does for an AI player", () => {
  const h = reactiveHandlerFor('scatter', Phase.MOVEMENT);
  assert.ok(h, 'a handler for scatter');
  const { drv, submitted } = fakeDriver([2]);
  h!(drv, 2, { eligible_units: [{ unit_id: 'U_GROT_TANKS', unit_name: 'Grot Tanks' }], trigger_unit_id: 'U_GUARD' });
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0][0], 2);
  assert.equal(submitted[0][1].type, 'DECLINE_SCATTER');
});

test('human seat: the AI driver leaves the Scatter! offer alone', () => {
  const { drv, submitted } = fakeDriver([1]);
  reactiveHandlerFor('scatter', Phase.MOVEMENT)!(drv, 2, { eligible_units: [] });
  assert.equal(submitted.length, 0);
});

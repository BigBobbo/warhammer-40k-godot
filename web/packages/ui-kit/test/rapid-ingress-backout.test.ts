// The Rapid Ingress set-up card's way back out (GODOT DEFECT Y3-5 fixed). Y1's cf_g01 seq 253 dump
// (engine/test/fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz) has P2's U_WARBIKERS_C picked with no legal set-up
// anywhere. Godot-faithful: the card offers only the set-up (Godot has no exit after USE). Fixed: the card also
// offers "Cancel Rapid Ingress", which sends DECLINE_RAPID_INGRESS, and the engine takes the use back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { cloneValue, dispatch } from '@w40k/engine/core';
import type { Action, EngineContext } from '@w40k/engine/core';
import { engineContextFor } from '@w40k/engine/replay';
import { withGodotDefectsFixed } from '@w40k/engine/engine';
import { UnitStatus } from '@w40k/engine/state';
import { rapidIngressPlacementRequest } from '../src/forms.ts';
import type { State } from '../src/model.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the dump and state are untyped JSON
type Dict = { [k: string]: any };
const DUMP = JSON.parse(gunzipSync(readFileSync(new URL('../../engine/test/fixtures/y1-ri-deadlock-cf_g01-seq253.json.gz', import.meta.url))).toString('utf8')) as Dict;

function session(fixed: boolean): { ctx: EngineContext; st: State } {
  const st = cloneValue(DUMP.before.state) as State;
  const ctx = engineContextFor({ initialState: st as never }, { seats: { isAi: () => false, networked: false } });
  return { ctx: fixed ? withGodotDefectsFixed(ctx, 'Y3-5') : ctx, st };
}

test('faithful: the Rapid Ingress set-up card has no way out (Godot)', () => {
  const { ctx, st } = session(false);
  const req = rapidIngressPlacementRequest(ctx, st);
  assert.ok(req !== null, 'the set-up card');
  assert.equal(req!.player, 2);
  assert.equal(req!.decline, undefined);
});

test('Y3-5 fixed: the card offers Cancel Rapid Ingress; it sends DECLINE_RAPID_INGRESS and the CP comes back', () => {
  const { ctx, st } = session(true);
  const req = rapidIngressPlacementRequest(ctx, st);
  assert.ok(req?.decline, 'a decline option');
  assert.match(req!.decline!.label, /Cancel Rapid Ingress/);
  assert.deepEqual(req!.decline!.action, { type: 'DECLINE_RAPID_INGRESS', player: 2, actor_unit_id: '' }); // MovementController._on_rapid_ingress_declined's shape
  const cp0 = Number((st.players as Dict)['2'].cp);
  const r = dispatch(ctx, st as never, req!.decline!.action as Action);
  assert.ok(r.success, `DECLINE: ${r.error}`);
  assert.equal(Number((st.units as Dict).U_WARBIKERS_C.status), UnitStatus.IN_RESERVES);
  assert.equal(Number((st.players as Dict)['2'].cp), cp0 + 1);
  assert.equal(rapidIngressPlacementRequest(ctx, st), null, 'no set-up card any more');
});

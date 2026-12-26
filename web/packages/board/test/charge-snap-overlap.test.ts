// The charge / Heroic Intervention drag's magnetic snap must not lock onto a contact spot that overlaps another model
// (ChargeController._calculate_snap_to_base_contact skips such a candidate: _check_position_would_overlap -> continue).
// Wave-13 human game (cf_g01, --human 2 --active --profile fixed, seq 535, Y2's 5f8402b0c): the Mek's Heroic Intervention
// (5", into Blade Champion Beta). Dragged toward the AI's (engine-legal) end, the board snapped the Mek into contact with
// Blade Champion Beta at a spot overlapping Warbikers Beta m3, kept that snap for the rest of the drag, and every drop
// was refused ("Model m1 would overlap with U_WARBIKERS_B/m3"). The board's ghost stood at (-116.35, -91.16) from the
// Mek (live capture), the AI's end at (-108.37, -100.01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { engineContextFor } from '@w40k/engine/replay';
import { snapSpotOverlaps, snapToBaseContact } from '../src/charge-aids.ts';
import type { Dict } from '../src/flows.ts';

const D = JSON.parse(gunzipSync(readFileSync(new URL('fixtures/cf_g01-hi-move-seq535.json.gz', import.meta.url))).toString()) as Dict;
const st = D.before.state as Dict;
const ctx = engineContextFor({ initialState: structuredClone(st) as never });
const mek = st.units.U_MEK_A.models[0] as Dict;
const start = { x: Number(mek.position.x), y: Number(mek.position.y) };
const aiEnd = (D.aiAction.payload.per_model_paths.m1 as number[][])[1];
const validate = (end: { x: number; y: number }): Dict =>
  ctx.registry.get(Number(st.meta.phase))!.validate(ctx, st as never, { ...D.aiAction, payload: { per_model_paths: { m1: [[start.x, start.y], [end.x, end.y]] } } } as never) as Dict;

test('the locked snap spot (live capture) overlaps Warbikers Beta: the engine refuses it and the snap filter rejects it', () => {
  const locked = { x: start.x - 116.34672736262814, y: start.y - 91.1559761587589 };
  const v = validate(locked);
  assert.equal(v.valid, false);
  assert.match(String((v.errors ?? []).join(' ')), /overlap with U_WARBIKERS_B\/m3/);
  assert.equal(snapSpotOverlaps(ctx, st, 'U_MEK_A', mek, locked, new Map()), true);
});

test('a spot the filter lets through is one the engine accepts (the AI\'s end; its snap into Blade Champion Beta)', () => {
  const end = { x: aiEnd[0], y: aiEnd[1] };
  assert.equal(validate(end).valid, true);
  assert.equal(snapSpotOverlaps(ctx, st, 'U_MEK_A', mek, end, new Map()), false);
  const q = snapToBaseContact(mek, end, st.units.U_BLADE_CHAMPION_B.models[0]);
  assert.equal(snapSpotOverlaps(ctx, st, 'U_MEK_A', mek, q, new Map()), false);
  assert.equal(validate(q).valid, true);
});

test('along the drag the snap filter agrees with the engine\'s overlap verdict at every contact spot it offers', () => {
  const bc = st.units.U_BLADE_CHAMPION_B.models[0] as Dict;
  let offered = 0;
  for (let f = 0.3; f <= 1.0001; f += 0.02) {
    const p = { x: start.x + (aiEnd[0] - start.x) * f, y: start.y + (aiEnd[1] - start.y) * f };
    const q = snapToBaseContact(mek, p, bc);
    const filtered = snapSpotOverlaps(ctx, st, 'U_MEK_A', mek, q, new Map());
    const v = validate(q);
    const overlapRefused = !v.valid && /overlap/.test(String((v.errors ?? []).join(' ')));
    assert.equal(filtered, overlapRefused, `f=${f.toFixed(2)} q=${JSON.stringify(q)} errors=${JSON.stringify(v.errors)}`);
    if (!filtered) offered++;
  }
  assert.ok(offered > 0, 'some contact spot along the way is offered');
});

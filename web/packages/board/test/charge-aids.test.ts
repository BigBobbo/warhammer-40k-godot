// Board parity #7 (charge aids, charge-aids.ts) on cf_g01's live CHARGE (human seats; the board e2e's charger
// U_CUSTODIAN_GUARD_C and its targets): the 12" envelope is the union outline of the models' 12" reach
// (ChargeController._show_charge_range_overlay), the trajectories / min roll follow _update_charge_trajectory_preview,
// the arrows ChargeArrowVisual (centroid to centroid, the roll's verdict), the direction ChargeDirectionVisual.
// The real clicks / drags are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveSessionFromBundle, resolveAnchor } from '../src/index.ts';
import { chargeUnitModels } from '@w40k/engine/rules/charge';
import { chargeRequirement } from '@w40k/engine/preview/charge';
import { modelDistancePxState } from '@w40k/engine/rules/state-geometry';
import { CHARGE_COLORS, chargeArrows, chargeArrowsSvg, chargeDirection, chargeDirectionSvg, chargeEnvelope, chargeEnvelopeSvg, chargeTrajectories, chargeTrajectoriesSvg, lastChargeRoll, threatPolygon, unionOutlines, unitCentroid } from '../src/charge-aids.ts';
import { B, engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

type Live = { ctx: never; state: Dict; validate(a: Dict): { valid: boolean }; dispatch(a: Dict): { success: boolean } };
const CU = 'U_CUSTODIAN_GUARD_C';
const TGT = ['U_WAZDAKKA_GUTSMEK_A', 'U_STORMBOYZ_C'];
const live = (): Live => liveSessionFromBundle(B, engineTables(), resolveAnchor(B, 'charge'), { seats: 'human' }) as unknown as Live;
const alivePos = (u: Dict): Dict[] => (u.models ?? []).filter((m: Dict) => m.alive !== false && m.position);

test('union outline: two overlapping discs -> one loop on their outer arcs; apart -> two loops', () => {
  const disc = (x: number, r: number) => Array.from({ length: 48 }, (_, i) => ({ x: x + Math.cos((2 * Math.PI * i) / 48) * r, y: Math.sin((2 * Math.PI * i) / 48) * r }));
  const one = unionOutlines([disc(0, 100), disc(120, 100)]);
  assert.equal(one.length, 1);
  for (const v of one[0]) {
    const d0 = Math.hypot(v.x, v.y), d1 = Math.hypot(v.x - 120, v.y);
    assert.ok(Math.min(Math.abs(d0 - 100), Math.abs(d1 - 100)) < 0.3, 'on a disc edge');
    assert.ok(d0 > 99.7 && d1 > 99.7, 'not inside either disc');
  }
  const xs = one[0].map((v) => v.x);
  assert.ok(Math.min(...xs) < -99 && Math.max(...xs) > 219, 'spans both discs');
  assert.equal(unionOutlines([disc(0, 100), disc(500, 100)]).length, 2);
  assert.equal(unionOutlines([disc(0, 100), disc(10, 50)]).length, 1, 'a contained disc adds nothing');
});

test("12\" envelope: the boundary 12\" from the nearest base edge of the unit's models; dashed 70/30, label", () => {
  const s = live();
  const env = chargeEnvelope(s.state, CU)!;
  assert.ok(env && env.loops.length >= 1);
  const models = (chargeUnitModels(CU, s.state) as Dict[]).filter((m) => m.alive !== false && m.position);
  for (const loop of env.loops) for (const v of loop.filter((_, i) => i % 7 === 0)) {
    const edge = Math.min(...models.map((m) => Math.hypot(v.x - m.position.x, v.y - m.position.y) - ((Math.trunc(Number(m.base_mm ?? 32)) / 25.4) * 40) / 2));
    assert.ok(Math.abs(edge - 480) < 1.5, `boundary point ${edge.toFixed(2)} px from the nearest base edge (480)`);
  }
  assert.equal(threatPolygon(models[0], 480).length, 48);
  const svg = chargeEnvelopeSvg(env);
  assert.ok(svg.includes(`stroke="${CHARGE_COLORS.envelope}" stroke-opacity="0.55" stroke-width="12" stroke-linecap="round"`));
  const m = /data-dashes="(\d+)"[^>]*stroke-dasharray="([\d.]+) ([\d.]+)"/.exec(svg)!;
  assert.ok(Number(m[1]) >= 8 && Number(m[1]) <= 64);
  assert.ok(Math.abs(Number(m[2]) / (Number(m[2]) + Number(m[3])) - 0.7) < 0.01);
  assert.match(svg, />12&quot; charge<\/text>/);
});

test('trajectories: one per model of the unit to its closest target model; min roll >= the raw distance (11.04), Godot text', () => {
  const s = live();
  const t = chargeTrajectories(s.state, CU, TGT)!;
  const models = (chargeUnitModels(CU, s.state) as Dict[]).filter((m) => m.alive !== false && m.position);
  assert.equal(t.lines.length, models.length);
  const raw = chargeRequirement(s.state as never, CU, TGT);
  assert.ok(t.minInches >= raw - 1e-9, `${t.minInches} >= ${raw}`);
  for (const [i, l] of t.lines.entries()) {
    const d = Math.min(...TGT.flatMap((u) => alivePos(s.state.units[u]).map((tm) => modelDistancePxState(models[i], tm) / 40)));
    assert.ok(l.inches >= d - 1e-9);
  }
  assert.equal(t.minRoll, t.minInches <= 1 ? 2 : Math.ceil(t.minInches - 0.02));
  const svg = chargeTrajectoriesSvg(t);
  assert.equal((svg.match(/<g class="trajectory"/g) ?? []).length, t.lines.length);
  assert.match(svg, /stroke-dasharray="8 5"><animate attributeName="stroke-dashoffset" from="0" to="-13" dur="0.52s"/);
  assert.match(svg, new RegExp(`>Min roll: ${t.minRoll}  \\(${t.minInches.toFixed(1)}&quot;\\)</text>`));
});

test('arrows: centroid to centroid, orange when declared; the roll turns them green with "Charge: N\\" - SUCCESS" (red when it fails)', () => {
  const s = live();
  const decl = chargeArrows(s.state, CU, TGT);
  assert.equal(decl.length, 2);
  assert.deepEqual(decl[0].from, unitCentroid(s.state, CU));
  assert.deepEqual(decl[1].to, unitCentroid(s.state, TGT[1]));
  const fx = { key: 'k', unitId: CU, arrows: decl, animate: false, start: 0, holdFrom: 0 };
  assert.match(chargeArrowsSvg(fx, 100), /data-state="declared"/);
  assert.equal(chargeArrowsSvg(fx, 5001), '', 'gone after the 4 s hold + 1 s fade');
  assert.ok(s.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: CU, payload: { target_unit_ids: TGT } }).success);
  assert.ok(s.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: CU }).success);
  // the Command Re-roll offer (awaiting_reroll): declined, the roll stands
  if (!lastChargeRoll(s.state, CU)) assert.ok(s.dispatch({ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: CU }).success);
  const roll = lastChargeRoll(s.state, CU)!;
  assert.ok(roll && Number(roll.total) >= 2);
  const after = chargeArrows(s.state, CU, TGT, roll);
  const want = roll.charge_failed === true ? 'failed' : 'success';
  const svg = chargeArrowsSvg({ ...fx, arrows: after }, 100);
  assert.ok(after.some((a) => (a.success ? 'success' : 'failed') === want));
  assert.match(svg, new RegExp(`>Charge: ${roll.total}&quot; - ${want === 'success' ? 'SUCCESS' : 'FAILED'}</text>`));
  // a declared target the roll left behind (not in the roll's targets) fails (_mark_beyond_roll_targets)
  const partial = chargeArrows(s.state, CU, TGT, { ...roll, charge_failed: false, targets: [TGT[0]] });
  assert.deepEqual(partial.map((a) => a.success), [true, false]);
});

test('direction: closer -> green "Closer (x.x\\")", away -> red "Farther (+x.x\\")", the arrow capped at 120 px', () => {
  const s = live();
  const m = alivePos(s.state.units[CU])[0];
  const o = { x: Number(m.position.x), y: Number(m.position.y) };
  const t = alivePos(s.state.units[TGT[0]])[0];
  const d = Math.hypot(t.position.x - o.x, t.position.y - o.y);
  const u = { x: (t.position.x - o.x) / d, y: (t.position.y - o.y) / d };
  const toward = chargeDirection(s.state, String(m.id), o, { x: o.x + u.x * 40, y: o.y + u.y * 40 }, [TGT[0]]);
  assert.equal(toward.closer, true);
  assert.match(chargeDirectionSvg(toward), /data-closer="true".*>Closer \(1\.0&quot;\)<\/text>/s);
  const away = chargeDirection(s.state, String(m.id), o, { x: o.x - u.x * 40, y: o.y - u.y * 40 }, [TGT[0]]);
  assert.equal(away.closer, false);
  assert.match(chargeDirectionSvg(away), />Farther \(\+1\.0&quot;\)<\/text>/);
  const line = /<line x1="([\d.-]+)" y1="([\d.-]+)" x2="([\d.-]+)" y2="([\d.-]+)"/.exec(chargeDirectionSvg(away))!.slice(1).map(Number);
  assert.ok(Math.hypot(line[2] - line[0], line[3] - line[1]) <= 120.01);
});

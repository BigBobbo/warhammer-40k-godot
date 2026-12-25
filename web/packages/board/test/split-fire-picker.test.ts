// ShootingController._open_split_fire_picker / _open_move_fire_picker (Z2 sweep rows 23/24): a weapon picked in the
// weapon tree and aimed at a second target asks how many bearers to send ("Send: N of M", default all) when some are
// already aimed elsewhere, or how many to move ("Move: N of M", default 1) when every bearer that can reach it is
// aimed elsewhere; the closest N go (_pick_closest_n). flows.weaponAssign().picker / splitPickerActions.
// cus11e_c5_active: the Prosecutors' boltguns, the Deff Dread and the Gretchin both in range.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { liveSessionFromRecipe } from '../src/setup.ts';
import * as F from '../src/flows.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';

const U = 'U_PROSECUTORS_A';
const W = 'boltgun_ranged';
const A = 'U_DEFF_DREAD_A';
const B = 'U_GRETCHIN_C';
const names = (t: string) => ({ weapon: 'Boltgun', target: t === A ? 'Deff Dread' : 'Gretchin' });

function prosecutors() {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c5_active.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 8;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const decl = (): void => { for (let i = 0; i < 4; i++) { const w = F.pendingWindow(s.state); if (!w) break; s.dispatch(F.declineWindowAction(w)); } };
  decl();
  assert.ok(s.dispatch({ type: 'SELECT_SHOOTER', actor_unit_id: U }).success);
  decl();
  return s;
}
const slices = (s: ReturnType<typeof prosecutors>): { [t: string]: string[] } => {
  const out: { [t: string]: string[] } = {};
  for (const p of s.state.phase_state.shooting.pending_assignments as Dict[]) if (p.weapon_id === W) out[String(p.target_unit_id)] = [...((p.model_ids as string[]) ?? [])].sort();
  return out;
};

test('the first assignment of a weapon commits every bearer that can fire, no picker (B4)', () => {
  const s = prosecutors();
  const o = F.weaponAssign(s.ctx, s.state, U, W, A, names(A));
  assert.equal(o.picker, undefined);
  const ids = (o.action!.payload as Dict).model_ids as string[];
  assert.ok(ids.length >= 3, `bearers: ${ids.length}`);
});

test('Send picker: some bearers aimed elsewhere -> "Send: N of M" (default all remaining); OK sends the closest N', () => {
  const s = prosecutors();
  const all = (F.weaponAssign(s.ctx, s.state, U, W, A, names(A)).action!.payload as Dict).model_ids as string[];
  // two bearers already aimed at the Deff Dread
  assert.ok(s.dispatch({ type: 'ASSIGN_TARGET', actor_unit_id: U, payload: { weapon_id: W, target_unit_id: A, model_ids: all.slice(0, 2) } }).success);
  const o = F.weaponAssign(s.ctx, s.state, U, W, B, names(B));
  assert.equal(o.action, null);
  const p = o.picker!;
  assert.equal(p.kind, 'split');
  assert.equal(p.title, 'Split Fire: Boltgun → Gretchin');
  assert.equal(p.spinLabel, 'Send:');
  assert.equal(p.okLabel, 'OK');
  assert.equal(p.max, p.ids.length);
  assert.ok(p.max >= 2);
  assert.equal(p.defaultN, p.max);
  assert.match(p.info, /^\d+ of \d+ Boltgun bearer\(s\) can fire at Gretchin\.\n(.*\n)?2 bearer\(s\) already assigned to other targets\.$/);
  // clamped 1..max, closest first
  assert.equal(((F.splitPickerActions(p, 0)[0].payload as Dict).model_ids as string[]).length, 1);
  assert.equal(((F.splitPickerActions(p, 99)[0].payload as Dict).model_ids as string[]).length, p.max);
  const acts = F.splitPickerActions(p, 1);
  assert.equal(acts.length, 1);
  const sent = (acts[0].payload as Dict).model_ids as string[];
  const closest = [...p.ids].sort((a, b) => p.distances[a] - p.distances[b] || (a < b ? -1 : 1))[0];
  assert.deepEqual(sent, [closest]);
  assert.ok(s.dispatchAll(acts).valid);
  assert.deepEqual(slices(s), { [A]: all.slice(0, 2).sort(), [B]: [closest] });
});

test('Move picker: every bearer aimed elsewhere -> "Move: N of M" (default 1); Move clears the old slice, re-assigns the keepers, aims the moved ones', () => {
  const s = prosecutors();
  const first = F.weaponAssign(s.ctx, s.state, U, W, A, names(A)).action!;
  const all = [...((first.payload as Dict).model_ids as string[])].sort();
  assert.ok(s.dispatch(first).success);
  const o = F.weaponAssign(s.ctx, s.state, U, W, B, names(B));
  assert.equal(o.action, null);
  const p = o.picker!;
  assert.equal(p.kind, 'move');
  assert.equal(p.spinLabel, 'Move:');
  assert.equal(p.okLabel, 'Move');
  assert.equal(p.defaultN, 1);
  assert.equal(p.info, `All ${p.max} eligible Boltgun bearer(s) are currently aimed at other targets.\nMove how many to Gretchin?`);
  const acts = F.splitPickerActions(p, 2);
  assert.deepEqual(acts.map((a) => a.type), ['CLEAR_ASSIGNMENT', 'ASSIGN_TARGET', 'ASSIGN_TARGET']);
  assert.deepEqual(acts[0].payload, { weapon_id: W, target_unit_id: A });
  const moved = [...((acts[2].payload as Dict).model_ids as string[])].sort();
  assert.equal(moved.length, 2);
  assert.ok(s.dispatchAll(acts).valid);
  assert.deepEqual(slices(s), { [A]: all.filter((m) => !moved.includes(m)), [B]: moved });
});

test('Move picker: moving every bearer leaves no keeper slice behind', () => {
  const s = prosecutors();
  assert.ok(s.dispatch(F.weaponAssign(s.ctx, s.state, U, W, A, names(A)).action!).success);
  const p = F.weaponAssign(s.ctx, s.state, U, W, B, names(B)).picker!;
  const acts = F.splitPickerActions(p, p.max);
  assert.deepEqual(acts.map((a) => a.type), ['CLEAR_ASSIGNMENT', 'ASSIGN_TARGET']);
  assert.ok(s.dispatchAll(acts).valid);
  assert.deepEqual(Object.keys(slices(s)), [B]);
});

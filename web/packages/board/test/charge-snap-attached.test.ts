// Snap to Contact for a charging unit with an attached CHARACTER (Godot save audit_372_charge_modifier: 14 Boyz led by
// a Warboss, P2 active in the Charge phase, declared on the Shield Captain): every successful roll ends in a charge
// move the phase accepts, through the per-model snap or the AI formation (G5) with the character placed beside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import { attachedCharacterIds } from '@w40k/engine/rules';
import { checkUnitCoherency } from '@w40k/engine/rules/coherency';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { availableActionsFor } from '../src/actions.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { aiChargeMoveActions, compactChargeMoveActions } from '../src/charge-fallback.ts';
import { engineTables } from './support/cf-g01.ts';

const UNIT = 'U_BOYZ_E';
const TARGET = 'U_SHIELD_CAPTAIN_A';

function rolled(seed: number) {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/audit_372_charge_modifier.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  assert.ok(r.ok, r.error);
  r.state.meta.phase = 9;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: seed, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
  const decl = (): void => { for (let i = 0; i < 6; i++) { const w = F.pendingWindow(s.state); if (!w) return; assert.ok(s.dispatch(F.declineWindowAction(w)).success); } };
  decl();
  assert.ok(s.dispatch({ type: 'DECLARE_CHARGE', actor_unit_id: UNIT, payload: { target_unit_ids: [TARGET] } }).success);
  decl();
  assert.ok(s.dispatch({ type: 'CHARGE_ROLL', actor_unit_id: UNIT }).success);
  const dec = (availableActionsFor(s.ctx, s.state).actions as Dict[]).find((a) => a.type === 'DECLINE_COMMAND_REROLL');
  if (dec) assert.ok(s.dispatch(dec).success);
  return s;
}

test('the charger has an attached character', () => {
  const s = rolled(1);
  assert.ok(attachedCharacterIds(UNIT, s.state as never).length > 0);
});

test('every rolled charge ends in a formation the phase accepts (snap, AI formation, or the compact block)', () => {
  let viaCompact = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const s = rolled(seed);
    if (!(Number(s.state.phase_state?.charge?.pending_charges?.[UNIT]?.distance ?? 0) > 0)) continue;
    const refusal = (a: Dict): string | null => {
      const v = s.trial([a]);
      return v.valid ? null : String(v.reason);
    };
    const snap = (F.snapToContact(s.ctx, s.state, UNIT).actions ?? []).filter((x) => x.type !== 'COMPLETE_UNIT_CHARGE');
    let move: Dict[] | null = snap.length && s.trial(snap).valid ? snap : null;
    if (!move) {
      const ai = aiChargeMoveActions(s.ctx, s.state, UNIT, (a) => refusal(a) === null);
      move = ai && s.trial([ai[0]]).valid ? [ai[0]] : null;
    }
    if (!move) {
      const cc = compactChargeMoveActions(s.ctx, s.state, UNIT, refusal);
      assert.ok(cc, `seed ${seed}: a compact formation`);
      assert.equal(refusal(cc[0]), null, `seed ${seed}: the compact formation is accepted`);
      move = [cc[0]];
      viaCompact++;
    }
    const r = s.dispatch(move[0]);
    assert.ok(r.success, `seed ${seed}: ${JSON.stringify(r.error ?? r.errors)}`);
    assert.ok(s.dispatch({ type: 'COMPLETE_UNIT_CHARGE', actor_unit_id: UNIT }).success, `seed ${seed}: COMPLETE_UNIT_CHARGE`);
    assert.equal(s.state.units[UNIT].flags?.charged_this_turn, true, `seed ${seed}: charged`);
    const group = [UNIT, ...attachedCharacterIds(UNIT, s.state as never).map(String)];
    const models = group.flatMap((u) => (s.state.units[u].models as Dict[]).filter((m) => m.alive !== false));
    assert.ok(checkUnitCoherency({ models }).coherent, `seed ${seed}: the attached unit is coherent`);
  }
  assert.ok(viaCompact > 0, 'the compact block is exercised (the snap and the AI formation are refused here)');
});

// Sweeping Advance (SweepingAdvanceDialog) on the board: the Godot save cus11e_c7_fight played to the end of the Fight
// phase (driver: setup, not under test) offers SWEEPING_ADVANCE for the Shield-Captain on Dawneagle Jetbike; the action
// the board's Confirm sends (BoardUI #escapeAction: {type, unit_id, player, movements: {model index: {x, y}}}) is
// validated and moves exactly the drafted model; too far is refused. The panel / drag / Confirm are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { engineTables } from './support/cf-g01.ts';
import type { Dict } from '../src/flows.ts';
test('SWEEPING_ADVANCE {movements} as the board sends it: moves the drafted model, spends the offer; beyond 12" refused', () => {
  const r = loadSave(readFileSync(new URL('../../../../40k/tests/saves/cus11e_c7_fight.w40ksave', import.meta.url)), { codec: nodeGzipCodec }) as Dict;
  r.state.meta.phase = 10;
  const s = liveSessionFromRecipe(engineTables() as never, { entry: r.state, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human', prologue: 'start' });
  const trace: string[] = [];
  for (let i = 0; i < 80; i++) {
    const w = F.pendingWindow(s.state);
    if (w) { s.dispatch(F.declineWindowAction(w)); trace.push('declW'); continue; }
    const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
    const sw = av.find((a) => a.type === 'SWEEPING_ADVANCE' || a.type === 'ACROBATIC_ESCAPE');
    if (sw) {
      assert.equal(sw.type, 'SWEEPING_ADVANCE');
      assert.equal(sw.unit_id, 'U_SC_JETBIKE_A');
      assert.equal(sw.move_distance, 12);
      const p = { ...s.state.units.U_SC_JETBIKE_A.models[0].position };
      const far = { type: 'SWEEPING_ADVANCE', unit_id: 'U_SC_JETBIKE_A', player: 1, movements: { 0: { x: p.x + 13 * 40, y: p.y } } };
      assert.equal(s.validate(far).valid, false, 'beyond 12" refused');
      const a = { type: 'SWEEPING_ADVANCE', unit_id: 'U_SC_JETBIKE_A', player: 1, movements: { 0: { x: p.x + 120, y: p.y } } };
      const r = s.dispatch(a);
      assert.ok(r.success, r.error);
      // Godot stores Vector2(float(x), float(y)): a float32 position (FightPhase._process_sweeping_advance;
      // Godot-run oracle: engine test/fight-godot-goldens.test.ts sweeping_advance, fight parity audit E-3).
      assert.deepEqual({ ...s.state.units.U_SC_JETBIKE_A.models[0].position }, { x: Math.fround(p.x + 120), y: Math.fround(p.y) });
      assert.ok(!(availableActionsFor(s.ctx, s.state).actions as Dict[]).some((x) => x.type === 'SWEEPING_ADVANCE'), 'the offer is spent');
      return;
    }
    const pick = (t: string, pred: (a: Dict) => boolean = () => true) => av.find((a) => a.type === t && pred(a));
    const a = pick('SELECT_FIGHTER', (x) => /JETBIKE/.test(String(x.unit_id ?? x.actor_unit_id))) ?? ['DECLINE_EPIC_CHALLENGE', 'DECLINE_COUNTER_OFFENSIVE', 'END_PILE_IN', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ASSIGN_ATTACKS_UI', 'SELECT_FIGHTER', 'END_CONSOLIDATION', 'END_FIGHT'].map((t) => pick(t)).find(Boolean);
    assert.ok(a, `stuck: ${av.map((x) => x.type).join(',')}`);
    if (a.type === 'ASSIGN_ATTACKS_UI') {
      const f = F.fightAttackTargets(s.ctx, s.state, av)!;
      if (f.targets.length === 0) {
        const pi = av.find((x) => x.type === 'PILE_IN');
        const d = pi ? s.dispatch({ type: 'PILE_IN', unit_id: f.fighter, actor_unit_id: f.fighter, movements: {} }) : null;
        trace.push(`pile0(${f.fighter}):${d?.success}${d?.error ?? ''}`);
        if (d?.success) continue;
      }
      const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
      const ok = f.targets.some((t) => ws.some((x) => s.dispatch({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id }).success));
      trace.push(`assign(${f.fighter}):${ok}`);
      assert.ok(ok, `assign ${f.fighter}`);
      continue;
    }
    if (a.type === 'APPLY_MELEE_SAVES') { const pv = F.savesPreview(s.ctx, s.state, 1)!; const d = s.dispatch(F.manualSavesAction(pv, pv.batches.map(() => null))); trace.push('saves:' + d.success); continue; }
    const d = s.dispatch(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a));
    trace.push(`${a.type}${a.unit_id ? '(' + a.unit_id + ')' : ''}:${d.success}${d.success ? '' : d.error}`);
  }
  assert.fail(`no SWEEPING_ADVANCE offer: ${trace.join(' ')}`);
});

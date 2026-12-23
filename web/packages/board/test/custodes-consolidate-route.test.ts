// EMPEROR'S DOMAIN (Honoured Companions) through the consolidation route (FightController._cus11e_route_step_unit,
// FightController.gd:2974): the Godot save cus11e_c5_active, its fight driven to the 11e Consolidate step (driver: setup,
// not under test); Custodian Guard Alpha (TRUSTED SENTINEL, 1.3" from an objective) — CUS11E_SELECT_CONSOLIDATION_UNIT
// opens the Unit Selected To Consolidate window with EMPEROR'S DOMAIN. TEST SETUP: P1's list gains Honoured Companions
// (flows.addDetachments). The board clicks are in scripts/e2e.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadSave } from '@w40k/engine/state';
import { nodeGzipCodec } from '@w40k/engine/state/node';
import * as F from '../src/flows.ts';
import type { Dict } from '../src/flows.ts';
import { liveSessionFromRecipe } from '../src/setup.ts';
import { availableActionsFor } from '../src/actions.ts';
import { custodesStepRoute, windowRequest } from '@w40k/ui-kit';
import { engineTables } from './support/cf-g01.ts';
const save = 'cus11e_c5_active';
test("consolidation route: CUS11E_SELECT_CONSOLIDATION_UNIT opens EMPEROR'S DOMAIN for the TRUSTED SENTINEL unit near an objective; used, it still consolidates", () => {
  const raw = (): Dict => { const r = loadSave(readFileSync(new URL(`../../../../40k/tests/saves/${save}.w40ksave`, import.meta.url)), { codec: nodeGzipCodec }) as Dict; r.state.meta.phase = 10; return r.state; };
  const rc = (e: Dict) => ({ entry: e, testModeSeed: 1, rngCounter: 0, windowCursor: 0, seats: 'human' as const, prologue: 'start' as const });
  const t0 = liveSessionFromRecipe(engineTables() as never, rc(raw()));
  const cus = [1, 2].find((p) => /Custodes/.test(String(t0.state.factions[String(p)]?.name)))!;
  const s = liveSessionFromRecipe(engineTables() as never, rc(F.addDetachments(t0.ctx, raw(), cus, ['Honoured Companions'])));
  const trace: string[] = [];
  for (let i = 0; i < 150; i++) {
    const w = F.pendingWindow(s.state);
    if (w) { s.dispatch(F.declineWindowAction(w)); continue; }
    const av = availableActionsFor(s.ctx, s.state).actions as Dict[];
    const cons = av.filter((a) => a.type === 'CONSOLIDATE');
    if (cons.length) {
      assert.ok(cons.some((c) => (c.unit_id ?? c.actor_unit_id) === 'U_CUSTODIAN_GUARD_A'), 'Custodian Guard Alpha consolidates');
      const route = custodesStepRoute(s.ctx as never, s.state as never, 'consolidate', 'U_CUSTODIAN_GUARD_A') as Dict;
      assert.deepEqual(route, { type: 'CUS11E_SELECT_CONSOLIDATION_UNIT', unit_id: 'U_CUSTODIAN_GUARD_A', player: cus });
      const r = s.dispatch(route);
      assert.ok(r.success, r.error);
      const w = windowRequest(s.state as never)!;
      assert.ok(w && /Unit Selected To Consolidate/.test(w.title), w?.title);
      const ed = w.options.find((o) => /emperors_domain/.test(String(o.action.stratagem_id)));
      assert.ok(ed, w.options.map((o) => o.action.stratagem_id).join(','));
      const cp0 = Number(s.state.players[String(cus)].cp);
      const u = s.dispatch(ed!.action as Dict);
      assert.ok(u.success, u.error);
      assert.ok(Number(s.state.players[String(cus)].cp) < cp0, 'paid');
      assert.equal(s.state.units.U_CUSTODIAN_GUARD_A.flags?.cus11e_emperors_domain, true);
      assert.ok((availableActionsFor(s.ctx, s.state).actions as Dict[]).some((a) => a.type === 'CONSOLIDATE' && a.unit_id === 'U_CUSTODIAN_GUARD_A'), 'it can now consolidate');
      return;
    }
    const pick = (t: string, pr: (a: Dict) => boolean = () => true) => av.find((a) => a.type === t && pr(a));
    const a = ['DECLINE_EPIC_CHALLENGE', 'DECLINE_COUNTER_OFFENSIVE', 'END_PILE_IN', 'ROLL_DICE', 'CONFIRM_AND_RESOLVE_ATTACKS', 'CONTINUE_TO_WOUNDS', 'CONTINUE_TO_SAVES', 'APPLY_MELEE_SAVES', 'ASSIGN_ATTACKS_UI', 'SELECT_FIGHTER', 'END_FIGHT'].map((t) => pick(t)).find(Boolean);
    assert.ok(a, `stuck: ${av.map((x) => x.type).join(',')}`);
    if (a.type === 'ASSIGN_ATTACKS_UI') {
      const f = F.fightAttackTargets(s.ctx, s.state, av)!;
      if (f.targets.length === 0) { s.dispatch({ type: 'PILE_IN', unit_id: f.fighter, actor_unit_id: f.fighter, movements: {} }); continue; }
      const ws = F.meleeWeaponIds(s.ctx, s.state, f.fighter);
      f.targets.some((t) => ws.some((x) => s.dispatch({ type: 'ASSIGN_ATTACKS', unit_id: f.fighter, target_id: t, weapon_id: x.id }).success)); trace.push('assign'); continue;
    }
    if (a.type === 'APPLY_MELEE_SAVES') { const pv = F.savesPreview(s.ctx, s.state, 1)!; s.dispatch(F.manualSavesAction(pv, pv.batches.map(() => null))); continue; }
    const d = s.dispatch(a.type === 'ROLL_DICE' ? a : (F.asDispatchable(a) ?? a)); trace.push(`${a.type}:${d.success}`);
  }
  assert.fail(`no CONSOLIDATE: ${trace.slice(-8).join(' ')}`);
});

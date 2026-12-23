// The AI driver reads FightPhase.get_available_actions as Godot builds it: the engine's
// EPIC CHALLENGE / COUNTER-OFFENSIVE offer stand-ins (Y6, for the UI prompts) are not in
// AIPlayer's list. Godot answers those offers through their signals (driver/reactive.ts);
// when that answer is refused, its main loop goes on with the next selection and never
// sends a DECLINE of its own (Godot benchmark g25 #786: COUNTER-OFFENSIVE refused on a unit
// ARMOUR OF CONTEMPT targeted this phase, 15.01; the Wulfen are then selected to fight).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Phase } from '@w40k/engine/state';
import type { EngineContext, State } from '@w40k/engine/core';
import { ScenarioRun } from '@w40k/engine/testing/scenarios';
import type { Scenario } from '@w40k/engine/testing/scenarios';
import { availableActions } from '../src/driver/available.ts';

type Dict = { [k: string]: unknown };

const SP = fileURLToPath(new URL('../../../../40k/tests/scenarios/sp/', import.meta.url));

/**
 * The COUNTER-OFFENSIVE offer open for Player 1, built by real engine actions as the engine's
 * test/support/fight-offers.ts counterOffensiveOfferState() builds it (Godot scenario
 * counter_offensive_attached_char_11e: its setup steps 0-8, then the Warboss fights the Guard).
 */
function counterOffensiveOfferState(): { ctx: EngineContext; state: State } {
  const sc = JSON.parse(readFileSync(SP + 'counter_offensive_attached_char_11e.json', 'utf8')) as Scenario & { steps: Dict[] };
  const run = new ScenarioRun({ ...sc, steps: [] }, null);
  for (const s of sc.steps.slice(0, 9)) {
    const o = run.step(s as never);
    if (o.status !== 'pass') throw new Error(`setup step: ${JSON.stringify(o)}`);
  }
  const act = (a: Dict): void => {
    const r = run.execute(a);
    if (!r.success) throw new Error(`${String(a.type)} refused: ${String(r.error)}`);
  };
  act({ type: 'END_PILE_IN', player: 2 });
  act({ type: 'END_PILE_IN', player: 1 });
  act({ type: 'SELECT_FIGHTER', unit_id: 'U_WARBOSS_B', player: 2 });
  act({ type: 'ASSIGN_ATTACKS', unit_id: 'U_WARBOSS_B', target_id: 'U_CUSTODIAN_GUARD_B', weapon_id: 'big_choppa_melee', player: 2 });
  act({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 });
  act({ type: 'ROLL_DICE', player: 2 });
  const engineList = (): Dict[] => (run.ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: EngineContext, s: State): Dict[] }).availableActions(run.ctx, run.state);
  for (let guard = 0; guard < 20; guard++) {
    if (((run.state.phase_state as Dict).fight as Dict).awaiting_counter_offensive === true) return { ctx: run.ctx, state: run.state };
    const next = engineList().find((a) => a.type === 'CONTINUE_TO_WOUNDS' || a.type === 'CONTINUE_TO_SAVES');
    if (next === undefined) break;
    act({ ...next, player: 2 });
  }
  throw new Error('the COUNTER-OFFENSIVE offer did not open');
}

test('FIGHT with a COUNTER-OFFENSIVE offer open: the engine lists the offer answers, the AI driver sees Godot\'s list (the next selection)', () => {
  const { ctx, state } = counterOffensiveOfferState();
  assert.equal(((state.phase_state as Dict).fight as Dict).awaiting_counter_offensive, true);
  const engineList = (ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: typeof ctx, s: typeof state): Dict[] }).availableActions(ctx, state);
  assert.deepEqual([...new Set(engineList.map((a) => a.type))], ['USE_COUNTER_OFFENSIVE', 'DECLINE_COUNTER_OFFENSIVE'], 'the engine handler keeps the offer stand-in');
  const ai = availableActions(ctx, state);
  assert.equal(ai.some((a) => String(a.type).endsWith('_COUNTER_OFFENSIVE')), false, JSON.stringify(ai.map((a) => a.type)));
  assert.ok(ai.length > 0 && ai.every((a) => a.type === 'SELECT_FIGHTER'), JSON.stringify(ai.map((a) => [a.type, a.unit_id, a.player])));
});

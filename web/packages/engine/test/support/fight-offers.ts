// Engine-built FIGHT states with an open stratagem offer (for prompt tests:
// ui-kit, AI). Built by playing real engine actions on a Godot scenario's
// fixture, never by editing phase members.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { EngineContext, State } from '../../src/core/registry.ts';
import { Phase } from '../../src/state/schema.ts';
import { ScenarioRun } from './scenarios/harness.ts';
import type { Scenario } from './scenarios/harness.ts';

type Dict = { [k: string]: unknown };
const SP = fileURLToPath(new URL('../../../../../40k/tests/scenarios/sp/', import.meta.url));

/**
 * COUNTER-OFFENSIVE (15.12) offered to Player 1, from Godot's
 * counter_offensive_attached_char_11e (fixture counter_offensive_attached_11e,
 * seed 42, transition to FIGHT, human seats): its setup steps 0-8 (P2's CP 0,
 * P1's CP 4, auto wound allocation, wounds inflated so nobody dies), then the
 * engine actions behind its UI clicks — END_PILE_IN for both halves,
 * SELECT_FIGHTER U_WARBOSS_B, ASSIGN_ATTACKS (Big choppa -> U_CUSTODIAN_GUARD_B),
 * CONFIRM_AND_RESOLVE_ATTACKS, ROLL_DICE, then CONTINUE_TO_WOUNDS /
 * CONTINUE_TO_SAVES until the Warboss has fought. The offer lists the Attached
 * unit once (U_CUSTODIAN_GUARD_B, "Custodian Guard + Blade Champion") and the
 * Telemon Heavy Dreadnought.
 */
export function counterOffensiveOfferState(): { ctx: EngineContext; state: State; actions: Dict[] } {
  const sc = JSON.parse(readFileSync(SP + 'counter_offensive_attached_char_11e.json', 'utf8')) as Scenario & { steps: Dict[] };
  const run = new ScenarioRun({ ...sc, steps: [] }, null);
  for (const s of sc.steps.slice(0, 9)) {
    const o = run.step(s as never);
    if (o.status !== 'pass') throw new Error(`setup step: ${JSON.stringify(o)}`);
  }
  const avail = (): Dict[] => (run.ctx.registry.get(Phase.FIGHT) as unknown as { availableActions(c: EngineContext, s: State): Dict[] }).availableActions(run.ctx, run.state);
  const actions: Dict[] = [];
  const act = (a: Dict): void => {
    const r = run.execute(a);
    if (!r.success) throw new Error(`${String(a.type)} refused: ${String(r.error)}`);
    actions.push(a);
  };
  act({ type: 'END_PILE_IN', player: 2 });
  act({ type: 'END_PILE_IN', player: 1 });
  act({ type: 'SELECT_FIGHTER', unit_id: 'U_WARBOSS_B', player: 2 });
  act({ type: 'ASSIGN_ATTACKS', unit_id: 'U_WARBOSS_B', target_id: 'U_CUSTODIAN_GUARD_B', weapon_id: 'big_choppa_melee', player: 2 });
  act({ type: 'CONFIRM_AND_RESOLVE_ATTACKS', player: 2 });
  act({ type: 'ROLL_DICE', player: 2 });
  for (let guard = 0; guard < 20; guard++) {
    const fp = (run.state.phase_state as Dict).fight as Dict;
    if (fp.awaiting_counter_offensive === true) return { ctx: run.ctx, state: run.state, actions };
    const next = avail().find((a) => a.type === 'CONTINUE_TO_WOUNDS' || a.type === 'CONTINUE_TO_SAVES');
    if (next === undefined) break;
    act({ ...next, player: 2 });
  }
  throw new Error('the COUNTER-OFFENSIVE offer did not open');
}

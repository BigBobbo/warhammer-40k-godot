// The AI4 driver as a sim scenario. Until AI4 is merged the scenario factory
// must reject with AiDriverMissingError (no half-working scenario); once it is,
// the driver must play the cf_g01 setup reproducibly through the sim.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { KeyedSeedSource, runPlayout } from '../src/index.ts';
import { AiDriverMissingError, createAiGameScenario } from '../src/ai-game.ts';
import { bundleInitialState } from './support/ai-setup-policy.ts';

test('AI4 driver scenario: rejects clearly without AI4; with AI4, plays reproducibly by seed', async () => {
  let sc;
  try {
    sc = await createAiGameScenario();
  } catch (e) {
    assert.ok(e instanceof AiDriverMissingError, String(e));
    assert.match((e as Error).message, /AI4 not merged/);
    return;
  }
  const root = bundleInitialState('cf_g01_cvo_disruption_vs_disruption_1_4001.json.gz');
  const a = runPlayout(sc, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true, maxActions: 400 });
  assert.ok(a.trace!.some((t) => t.action.type === 'CONFIRM_FIRST_TURN'), 'reached the battle');
  assert.deepEqual(runPlayout(sc, root, null, 4001, 0, undefined, { startPhase: true, trace: true, hash: true, maxActions: 400 }), a);
  // installAi on every context the scenario creates: a what-if option's own actions (dispatched
  // before the driver exists) are answered by the AI (windows, in-action decisions, secondary cards).
  const ctx = sc.createContext(new KeyedSeedSource(4001), root);
  assert.ok(ctx.windowDecider, 'window decider installed');
  assert.ok(ctx.decider, 'in-action decider installed');
  assert.ok(ctx.services.SecondaryInteractionResponder, 'Command-phase secondary responder installed');
  // ... except while the run applies an option's actions (holdAi): the seats are human then, as in the
  // builder that checked them, so the option answers its own windows and decisions.
  assert.equal(ctx.seats.isAi(1) && ctx.seats.isAi(2), true);
  sc.holdAi!(ctx, true);
  assert.equal(ctx.seats.isAi(1) || ctx.seats.isAi(2), false, 'held: human seats');
  sc.holdAi!(ctx, false);
  assert.equal(ctx.seats.isAi(1) && ctx.seats.isAi(2), true, 'released: AI seats');
});

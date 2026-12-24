// gapId: the app e2e's GAP texts (from real runs of scripts/app-turn.ts) map to stable ids.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gapId, pageErrorId, refusedOfferId } from '../src/gaps.ts';

const g = (phase: string, waiting_on: string, player = 1, viewport = 'desktop'): string => gapId({ phase, waiting_on, player, viewport });

test('gapId: the GAP list ids', () => {
  assert.equal(g('SCORING', 'coherency_removal (03.03)'), 'G1-coherency-removal-prompt');
  assert.equal(g('MOVEMENT', 'window movement_phase_end (P1)', 2), 'G3-hotseat-opponent-window');
  assert.equal(g('MOVEMENT', 'window movement_phase_end (P2)', 2), 'GX-window-no-prompt-movement_phase_end');
  assert.equal(g('CHARGE', 'charge U_BOYZ_F: the roll succeeded but the UI has no post-roll target choice (11e); Snap / drag send no target_unit_ids'), 'G4-charge-post-roll-targets');
  assert.equal(g('CHARGE', 'charge move refused for U_X (No charge targets selected (11e: select targets after the roll)) and no control gives the charge up'), 'G4-charge-post-roll-targets');
  assert.equal(g('CHARGE', 'Snap to Contact refused: Model m4 would overlap with U_BOYZ_E/m19'), 'G5-snap-to-contact-invalid');
  assert.equal(g('CHARGE', 'the phase cannot end: no END_* offered (offers USE_HEROIC_INTERVENTION::2 DECLINE_HEROIC_INTERVENTION::2; flags {"charge.awaiting_heroic_intervention":true})'), 'G6-heroic-intervention-prompt');
  assert.equal(g('FIGHT', 'decision saves (P2)'), 'G8-melee-saves-prompt');
  assert.equal(g('FIGHT', '"Confirm" pressed 6 times, the same prompt stays'), 'G9-attack-prompt-stays');
  assert.equal(g('FIGHT', 'the phase cannot end: no END_* offered (offers ASSIGN_ATTACKS_UI:U_BOYZ_E: ROLL_DICE::; flags {}); covered: END_PILE_IN', 2, 'phone'), 'G10-phone-roll-dice-covered');
  assert.equal(g('FIGHT', 'fighter U_BOYZ_F: the Pile in prompt needs a drag (Confirm move disabled, no "no pile-in"), though ASSIGN_ATTACKS_UI is offered'), 'G11-overrun-pile-in-drag');
  assert.equal(g('SHOOTING', '"Next weapon (1 left)" pressed without effect'), 'G12-next-weapon-no-effect');
  assert.equal(g('SHOOTING', '"CONTINUE_SEQUENCE: Continue to next weapon" pressed without effect'), 'G12-next-weapon-no-effect');
  assert.equal(g('CHARGE', 'no End button in the phase bar'), 'HELD-charge');
  assert.equal(g('COMMAND', 'something new about U_X_A 12 times'), 'GX-something-new-about-u-x-a-n-times'.replace('u-x-a', 'u'));
  assert.equal(g('CHARGE', 'END_CHARGE refused: Error: SeedSource: no seed available — pass a payload.rng_seed'), 'G7-seed-heroic-intervention');
  assert.equal(g('SHOOTING', 'page hang: the main thread busy > 90 s after handoff: "I\'m Player 1"'), 'G13-page-hang');
  assert.equal(pageErrorId('Error: SeedSource: no seed available — pass a payload.rng_seed'), 'G7-seed-heroic-intervention');
  assert.equal(refusedOfferId({ action: 'BEGIN_NORMAL_MOVE', error: 'AIRCRAFT can only make ingress moves' }), 'G2-aircraft-normal-move');
});

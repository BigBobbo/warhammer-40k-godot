// Port of 40k/tests/test_secondary_swap_draw_11e.gd (Godot: 12 passed,
// 0 failed, 2026-12-22): 1-for-1 swaps (1CP replace, New Orders) never deal
// a full 11e turn draw. All 12 checks, same setup and asserted values. Godot's
// deck is unseeded here; the TS deck runs on a fixed test seed, and the
// deck/discard checks compare deltas exactly as the GDScript does.
import { test } from 'node:test';
import {
  drawMissionsToHand,
  getActiveMissions,
  getDeckSize,
  initializeForGame,
  replaceDrawnMission,
  setupTacticalDeck,
  useNewOrders,
} from '../src/missions/secondary/index.ts';
import { autoloads, Checks, liveView } from './support/smm-harness.ts';

for (const seed of [1001, 4001, 4024]) {
  test(`test_secondary_swap_draw_11e (12 of 12 checks, deck seed ${seed})`, () => {
    const { gs, w } = autoloads(seed);
    const C = new Checks();
    const check = C.check.bind(C);
    const active = () => getActiveMissions(liveView(gs, w), 1);
    const deckSize = () => getDeckSize(liveView(gs, w), 1);

    initializeForGame(w);
    setupTacticalDeck(w, 1);
    const drawn = drawMissionsToHand(w, 1);
    check('turn draw deals exactly 2 cards at 11e', drawn.length === 2, drawn.length);
    check('hand is 2 after the turn draw', active().length === 2, active().length);

    const st = w.d.player_state['1'];

    // replace_drawn_mission is net-neutral
    let deckBefore = deckSize();
    let discardBefore = st.discard.length;
    const res = replaceDrawnMission(w, 1, 0);
    check('replace succeeds', res.success ?? false, res);
    check('replace draws exactly ONE card (hand stays 2)', active().length === 2, active().length);
    const whenDrawnDiscards = st.discard.length - discardBefore;
    check(
      'deck unchanged after replace (one out, one back in; when-drawn discards aside)',
      deckSize() === deckBefore - whenDrawnDiscards,
      `${deckBefore} -> ${deckSize()}, ${whenDrawnDiscards} when-drawn discard(s)`,
    );
    check('the replaced card went back into the deck, not the discard pile', st.deck.includes(res.replaced_id ?? '') && !st.discard.includes(res.replaced_id ?? ''), res);
    check('replacement differs from the replaced card', (res.drawn ?? '') !== (res.replaced ?? ''), res);

    // use_new_orders is net-neutral
    deckBefore = deckSize();
    discardBefore = st.discard.length;
    const handBefore = active().map((m) => m.id ?? '');
    const res2 = useNewOrders(w, 1, 0);
    check('New Orders succeeds', res2.success ?? false, res2);
    check('New Orders draws exactly ONE card (hand stays 2)', active().length === 2, active().length);
    const discardDelta = st.discard.length - discardBefore;
    check(
      'deck shrinks by one after New Orders (discarded card does not return; when-drawn discards aside)',
      discardDelta >= 1 && deckSize() === deckBefore - discardDelta,
      `${deckBefore} -> ${deckSize()}, discard pile +${discardDelta}`,
    );
    check('the New Orders card is in the discard pile, not the deck', handBefore.length > 0 && st.discard.includes(handBefore[0]) && !st.deck.includes(handBefore[0]), { handBefore, discard: st.discard });

    // exact-count draw helper
    const one = drawMissionsToHand(w, 1, 1);
    check('draw_missions_to_hand(player, 1) deals exactly one card', one.length === 1 && active().length === 3, `drawn=${one.length} active=${active().length}`);

    if (C.passed !== 12) throw new Error(`expected 12 checks, ran ${C.passed}`);
  });
}

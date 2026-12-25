// The phase bar's End button online (Y6 / Z3: P2's screen showed "Finish Pile Ins" during P1's half and sent P1's
// END_PILE_IN; the room refused "Player ID mismatch"). Godot (FightController.gd:2741-2746): networked, the pile-in /
// consolidation half's End is on the piling player's client only; the other client waits. Hot-seat is unchanged.
// cf_g01's Fight phase, a state where the engine offers the NON-active player's END_PILE_IN / END_CONSOLIDATION.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneValue } from '@w40k/engine/core';
import { engineContextFor, replaySegments } from '@w40k/engine/replay';
import { Phase } from '@w40k/engine/state';
import { phaseActions, phaseBarHtml, phaseBarView } from '../src/phase-bar.ts';
import type { Action } from '@w40k/engine/core';
import type { State } from '../src/model.ts';
import { loadSource } from './fixture.ts';

test('online: the step End shows on the piling player\'s seat only (also outside their turn); hot-seat keeps the active seat', () => {
  const source = loadSource();
  const net = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: true } });
  const hot = engineContextFor(source, { windowDecider: null, seats: { isAi: () => false, networked: false } });
  // the first Fight state where the engine offers the NON-active player's END_PILE_IN / END_CONSOLIDATION (the other
  // player's half of a step; cf_g01 records no END_* — Godot's AI ended its halves itself)
  let found: { s: State; end: Action } | null = null;
  replaySegments(source, Phase.FIGHT, {
    assistUnportedEntry: true,
    atHashPoint: (st) => {
      if (found !== null) return;
      const end = phaseActions(net, st as State).find((a) => /^END_(PILE_IN|CONSOLIDATION)$/.test(String(a.type)) && Number(a.player) !== Number(st.meta.active_player));
      if (end !== undefined) found = { s: cloneValue(st) as State, end: end as Action };
    },
  });
  assert.ok(found !== null, 'a Fight state with the other player\'s END_PILE_IN / END_CONSOLIDATION');
  const { s, end: rec } = found as { s: State; end: Action };
  const stepPlayer = Number(rec.player);
  const active = Number(s.meta.active_player);
  const bar = (ctx: typeof net, viewer: number) => phaseBarView({ ctx, state: s, viewer, log: [], selectedUnitId: null });
  // the END_* offered is the step player's
  const offered = bar(net, stepPlayer).endAction!;
  assert.equal(offered.type, rec.type);
  assert.equal(Number(offered.player), stepPlayer);
  // online: the step player's seat has it (outside its turn), the active seat does not
  assert.equal(bar(net, stepPlayer).endMine, true);
  assert.match(phaseBarHtml(bar(net, stepPlayer)).html, /class="uk-btn uk-primary uk-end"/);
  assert.equal(bar(net, active).endMine, false);
  assert.doesNotMatch(phaseBarHtml(bar(net, active)).html, /uk-end/);
  // hot-seat: unchanged (the active seat's screen, as before)
  assert.equal(bar(hot, active).endMine, true);
  assert.equal(bar(hot, stepPlayer).endMine, false);
});

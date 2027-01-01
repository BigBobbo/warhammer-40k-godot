// The general judge (.llm/new-ai-general-inputs.md): one network for any army and list. It reads the cards of every unit, objective
// and terrain area (src/cards) and says how likely a seat is to win. Trained by training/general.py on games between random lists.
import { cardsOf } from '../cards/build.ts';
import { createPanel } from '../cards/lanes.ts';
import { readCards, sameCards } from '../cards/net.ts';
import type { CardWeights } from '../cards/net.ts';
import type { World } from '../facts/world.ts';
import type { Seat } from '../position.ts';
import type { Judge } from './index.ts';

/** `plain`: one network after the other, as where the browser can't work on several numbers at once. */
export function createGeneralJudge(k: CardWeights, plain = false): Judge {
  sameCards(k);
  const panel = plain ? null : createPanel(k);
  const nets = panel ? [] : readCards(k);
  /** The last position asked about: both seats ask, and so does a blend. */
  let last: World | null = null;
  let odds = 0;
  return {
    name: `general, learned from ${k.games} games`,
    winChance(w: World, seat: Seat, extra = 0): number {
      if (w !== last) {
        const c = cardsOf(w);
        if (panel) {
          const [one, two] = [panel(c[1], c[2]), panel(c[2], c[1])];
          odds = one.reduce((a, x, i) => a + x - two[i], 0) / one.length;
        } else odds = nets.reduce((a, n) => a + n.side(c[1], c[2]) - n.side(c[2], c[1]), 0) / nets.length;
        last = w;
      }
      // points the cards do not show: worth more the closer the end
      return 1 / (1 + Math.exp(-((seat === 1 ? odds : -odds) + extra / (5 + 2.4 * Math.sqrt((5.5 - w.round) * 4)))));
    },
  };
}

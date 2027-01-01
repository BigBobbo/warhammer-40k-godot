// Plays the rest of a turn in the AI's head (design section 2: "imagine the rest of the turn for each option, with
// dice"): a copy of the game, both seats played by the experts, dice of its own. It never touches the real game.
import type { State } from '@w40k/engine/core';
import type { EngineData } from '@w40k/engine/engine';
import { Phase } from '@w40k/engine/state';
import { createEngineContext } from '@w40k/engine/engine-context';
import { Room } from '@w40k/net';
import type { Decision } from '@w40k/net';
import { createBrain } from './brain.ts';
import type { BrainOptions, Step } from './brain.ts';
import { copyState } from './position.ts';
import type { Dict, Seat } from './position.ts';
import { NewAiSeat } from './seat.ts';
import { SameDice } from './same-dice.ts';
import type { Host } from './seat.ts';

export interface ImagineOptions {
  readonly data: EngineData;
  /** The dice of this imagined turn: the same number gives the same turn. */
  readonly dice: number;
  /** A unit rolls the same dice whomever it attacks (SameDice). */
  readonly byUnit?: boolean;
  /** Draws both players' mission cards by chance. Without it they come in the order of the alphabet: that is how the decks are kept secret (redact). */
  readonly shuffle?: boolean;
  /** Questions the game has open. */
  readonly questions?: readonly Decision[];
  /** The parts to play with. */
  readonly brain?: (seat: Seat) => Partial<BrainOptions>;
  /** What one seat does first: the step it is thinking about. */
  readonly first?: { readonly seat: Seat; readonly step: Step };
  /** Watches, or times, what goes between a seat and the game. */
  readonly host?: (host: Host, seat: Seat) => Host;
  /** How many turns to play: 1 to the end of this one (the default), 2 with the enemy's reply. */
  readonly turns?: number;
  /** Told whenever a turn has ended (the state must not be kept). */
  readonly onTurnEnd?: (state: State) => void;
  readonly limit?: number;
  /** A room that also makes the checksums and change lists other players need: slower, the same game (tests, measurements). */
  readonly followed?: boolean;
}

export interface Imagined {
  readonly state: State;
  /** False: it stopped before the turn was over. */
  readonly ended: boolean;
  readonly actions: number;
}

/** The same number, the same order. */
function shuffleDecks(state: Dict, seed: number): void {
  for (const p of ['1', '2']) {
    const own = state.secondary_missions?.player_state?.[p] as Dict | undefined;
    const deck = own?.deck as unknown[] | undefined;
    if (!deck) continue;
    const chance = new SameDice(seed);
    chance.about(`deck ${p}`, { type: 'SHUFFLE', unit_id: p });
    const rng = chance.newRng();
    for (let i = deck.length - 1; i > 0; i--) { const j = Number(rng.randiRange(0, i)); [deck[i], deck[j]] = [deck[j], deck[i]]; }
  }
}

/** Plays `from` (what the AI may know: see redact) to the end of the turn it is in, or of a later one. `from` itself is not changed. */
export function imagineTurn(from: State, o: ImagineOptions): Imagined {
  const state = copyState(from as Dict) as State;
  const dice = new SameDice(o.dice, o.byUnit);
  if (o.shuffle) shuffleDecks(state as Dict, o.dice);
  const ctx = createEngineContext(o.data, { initialState: state as never }, { seeds: dice, seats: { isAi: () => false, networked: false, apart: true } });
  const room = Room.create({ room: 'imagined', ctx, state, tokens: {}, rngSeeds: 'none', keepResults: 1, alone: !o.followed, roomState: { decisions: o.questions ?? [] } as never });
  const seats = ([1, 2] as const).map((seat) => {
    const host: Host = {
      state: () => room.state,
      waitingOn: () => room.waitingOn(),
      questions: () => room.openDecisions().filter((d) => d.player === seat),
      send: (a) => { dice.about(turn(), a); return room.submit(seat, a); },
      answer: (q, a) => { dice.about(turn(), a); return room.decide(seat, q.id, a); },
    };
    const brain = createBrain({ data: o.data, seat, seed: o.dice * 10 + seat, inHead: true, ...o.brain?.(seat) });
    let given = o.first?.seat === seat ? o.first.step : null;
    if (given) { const next = brain.next.bind(brain); brain.next = (...a) => { const s = given; given = null; return s ?? next(...a); }; }
    return { ai: new NewAiSeat(brain), host: o.host?.(host, seat) ?? host };
  });
  // before the battle there are no turns yet: getting ready belongs to the first one
  const battle = (): boolean => { const p = Number(room.state.meta.phase); return p >= Phase.COMMAND && p !== Phase.FIRST_TURN_ROLLOFF; };
  const turn = (): string => `${room.state.meta.battle_round}-${room.state.meta.active_player}`;
  let last = battle() ? turn() : '';
  let left = o.turns ?? 1;
  const over = (): boolean => {
    if (battle() && turn() !== last) { if (last !== '') { left--; o.onTurnEnd?.(room.state); } last = turn(); }
    return left <= 0 || Boolean(room.state.meta.game_ended);
  };
  let actions = 0;
  while (!over() && actions < (o.limit ?? 400 * (o.turns ?? 1)) && seats.some((s) => s.ai.act(s.host))) actions++;
  return { state: room.state, ended: over(), actions };
}

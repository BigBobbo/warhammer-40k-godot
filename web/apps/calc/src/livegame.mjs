// The calc's ▶ live game (one board, S6; lazy): an engine game on @w40k/board's BoardUI over a LiveSession, from a
// state the what-if hands over ("Play this branch") or a calc table. Both seats play on this device (hot-seat): every
// move, shot and phase end is the engine's, with undo. The dice are this session's own (one seed per game).
import { BoardUI } from '@w40k/board/interact';
import { LiveSession } from '@w40k/board/session';
import { createEngineContext } from '@w40k/engine/engine-context';
import { loadEngineTables } from './enginedata.mjs';

const randomSeed = () => (globalThis.crypto?.getRandomValues ? globalThis.crypto.getRandomValues(new Uint32Array(1))[0] : Math.floor(Math.random() * 2 ** 32)) % 2_000_000_000;

/**
 * Open the live game in `board` / `panel` (elements) on engine `state`. `caption`: the board's caption; `seed`: the
 * dice seed (default random). Returns { ui, session, seed }.
 */
export async function openLiveGame({ board, panel, state, caption = 'Live game', seed = randomSeed(), onChange, theme }) {
  const data = await loadEngineTables();
  const entry = structuredClone(state);
  const make = () => createEngineContext(data, { initialState: entry, rng: { testModeSeed: seed, counter: 0 } });
  const session = new LiveSession(entry, make);
  const ui = new BoardUI({ board, panel, session, caption: () => caption, onChange, surface: 'flat', scatter: false, ...(theme ? { theme } : {}) });
  console.log(`[livegame] started: round ${entry.meta?.battle_round}, player ${entry.meta?.active_player}, phase ${entry.meta?.phase}, seed ${seed}`);
  return { ui, session, seed };
}

// What the AI is allowed to know (design section 2: "The AI never sees hidden information").
// Everything the AI reads comes from redact(): a private copy of the game with the secrets taken
// out. The brain never holds the live state, the room, or the room's dice.
import type { State } from '@w40k/engine/core';
import { Phase } from '@w40k/engine/state';

export type Seat = 1 | 2;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- game states are plain JSON dictionaries
export type Dict = Record<string, any>;

export const other = (seat: number): Seat => (seat === 1 ? 2 : 1);

/** Shown in place of anything secret, so a leak is easy to spot in a test. */
export const HIDDEN = 'hidden';

/** Card lists are unordered to the AI: it may know what is left, never what comes next. */
const unordered = (cards: unknown): unknown[] => [...((cards as unknown[]) ?? [])].map(String).sort();

/**
 * A private, writable copy of `state` with everything `seat` may not know removed:
 * the order of both secondary decks and the deck dice, every dice seed, and what the opponent has
 * declared in the secret Declare Battle Formations step.
 */
export function redact(state: State, seat: Seat): State {
  const { phase_log: _log, history: _history, ...rest } = state as Dict;
  const s = copyState(rest);
  s.phase_log = [];
  s.history = [];
  const sm = s.secondary_missions as Dict | undefined;
  if (sm) {
    for (const k of Object.keys(sm)) if (/rng|seed/i.test(k)) delete sm[k];
    for (const p of ['1', '2']) {
      const ps = (sm.player_state ?? {})[p] as Dict | undefined;
      if (ps) ps.deck = unordered(ps.deck);
    }
  }
  hideDice(s.phase_state);
  for (const k of Object.keys(s.meta ?? {})) if (/rng|seed/i.test(k)) delete s.meta[k];
  if (Number(s.meta?.phase) === Phase.FORMATIONS) hideFormations(s, other(seat));
  return s as State;
}

const terrains = new WeakMap<object, unknown>();
/** A copy of a game's state to play on. The terrain, which never changes and is a third of it, is copied once and shared. */
export function copyState(state: Dict): Dict {
  const board = (state.board ?? {}) as Dict;
  const fixed: Dict = {};
  const rest: Dict = {};
  for (const [k, v] of Object.entries(board)) {
    if ((k !== 'terrain' && k !== 'terrain_features') || v === null || typeof v !== 'object') { rest[k] = v; continue; }
    rest[k] = null; // keeps the order of the keys
    let c = terrains.get(v as object);
    if (c === undefined) { c = structuredClone(v); terrains.set(v as object, c); terrains.set(c as object, c); }
    fixed[k] = c;
  }
  const s = structuredClone({ ...state, board: rest }) as Dict;
  if (state.board === undefined) delete s.board;
  else Object.assign(s.board, fixed);
  return s;
}

/** Who is alive: a different answer means the dice took models away. */
export function living(state: State): string {
  const out: string[] = [];
  for (const [id, u] of Object.entries((state.units ?? {}) as Dict)) out.push(`${id}:${((u as Dict).models ?? []).map((m: Dict) => (m.alive === false ? 0 : 1)).join('')}`);
  return out.join(' ');
}

/** Saved dice streams ({seed, state, inc}) become a fixed one of our own: they would tell the next rolls. */
function hideDice(v: unknown): void {
  if (v === null || typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v as Dict)) {
    if (x === null || typeof x !== 'object') continue;
    if ('seed' in x && 'state' in x && 'inc' in x) (v as Dict)[k] = { seed: '1', state: '1', inc: x.inc }; // inc is the same for every stream
    else hideDice(x);
  }
}

/** The opponent's leaders, passengers and reserves are secret until both players have declared. */
function hideFormations(s: Dict, opp: Seat): void {
  const f = s.phase_state?.formations as Dict | undefined;
  const theirs = f?.player_formations?.[String(opp)] as Dict | undefined;
  if (theirs) for (const k of Object.keys(theirs)) theirs[k] = Array.isArray(theirs[k]) ? [] : theirs[k] !== null && typeof theirs[k] === 'object' ? {} : typeof theirs[k] === 'string' ? '' : theirs[k];
  for (const u of Object.values(s.units ?? {}) as Dict[]) {
    if (Number(u.owner) !== opp) continue;
    if (u.attached_to) u.attached_to = null;
    if (u.embarked_in) u.embarked_in = null;
    if (u.attachment_data) u.attachment_data.attached_characters = [];
    if (u.transport_data) u.transport_data.embarked_units = [];
    if ('reserve_type' in u) delete u.reserve_type;
    if (u.meta) delete u.meta.is_warlord;
  }
}

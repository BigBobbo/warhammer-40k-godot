// The what-if's "Play this branch" handoff (agreed with Y1): the what-if (@w40k/whatif handoff.ts, mounted in
// the Combat Calc) writes a one-time record to localStorage under `w40k_whatif_handoff_<key>` and opens
// `/game/#whatif=<key>`. The game reads it once (and deletes it), clears the hash so a reload does not take it
// again, and offers to start a game from that state (PlayScreen.startNew(state, host, { midGame: true }): the
// Room takes the state as it is, with no START_GAME).
//
// Record format v1 (the writer is web/packages/whatif/src/handoff.ts; keep the two in step):
//   { v: 1, state: <engine state after the option>, label: string, stateHash: string (computeStateHash), createdAt: ms,
//     steps?: string[] (the option's actions as the what-if showed them) }

export const HANDOFF_PREFIX = 'w40k_whatif_handoff_';
const KEY_RE = /^[A-Za-z0-9_-]{4,64}$/;

type Dict = { [k: string]: unknown };
type Meta = { phase?: unknown; battle_round?: unknown; active_player?: unknown; game_config?: Dict };

export interface WhatIfHandoff {
  v: 1;
  state: Dict;
  label: string;
  stateHash: string;
  createdAt: number;
  /** The option's actions as the what-if showed them ("End Command Phase", "Battlewagon: normal move 4.0\""). */
  steps: string[];
}

export interface HandoffStorage {
  getItem(k: string): string | null;
  removeItem(k: string): void;
}

/** `#whatif=<key>` -> key (null: another hash, or a malformed key). */
export function parseWhatIfHash(hash: string): string | null {
  const m = /^#?whatif=([^&]+)$/.exec(hash.trim());
  if (!m) return null;
  const key = decodeURIComponent(m[1]);
  return KEY_RE.test(key) ? key : null;
}

/** Read the record and delete it (one use). Errors are for the player: what went wrong, in a line. */
export function takeHandoff(storage: HandoffStorage, key: string): { ok: true; rec: WhatIfHandoff } | { ok: false; error: string } {
  const k = HANDOFF_PREFIX + key;
  const text = storage.getItem(k);
  storage.removeItem(k);
  if (text === null) return { ok: false, error: 'This branch is no longer here: it was opened already, or was handed over in another browser.' };
  let rec: unknown;
  try {
    rec = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The branch could not be read (not JSON).' };
  }
  const r = rec as Partial<WhatIfHandoff>;
  if (r?.v !== 1) return { ok: false, error: `The branch was written by another version of the what-if (format ${String(r?.v)}).` };
  const st = r.state as Dict | undefined;
  if (!st || typeof st !== 'object' || !st.meta || !st.units) return { ok: false, error: 'The branch has no game state.' };
  const steps = Array.isArray(r.steps) ? r.steps.map(String) : [];
  return { ok: true, rec: { v: 1, state: st, label: String(r.label ?? 'What-if branch'), stateHash: String(r.stateHash ?? ''), createdAt: Number(r.createdAt) || 0, steps } };
}

/** "Round 2 · Player 1 · Movement" for the start screen (phase names: the engine's PHASE_NAMES, passed in). */
export function branchWhere(state: Dict, phaseNames: { readonly [n: number]: string }): string {
  const m = (state.meta ?? {}) as Meta;
  const raw = phaseNames[Number(m.phase)] ?? `phase ${String(m.phase)}`;
  const phase = raw.charAt(0) + raw.slice(1).toLowerCase().replace(/_/g, ' ');
  return `Round ${Number(m.battle_round ?? 1)} · Player ${Number(m.active_player ?? 1)} · ${phase}`;
}

/**
 * The branch's state with the game's seats typed in meta.game_config (as buildNewGame's playerTypes: the engine's
 * seat source, and the AI seat attaches by it): `aiPlayer` AI and the other HUMAN, or both HUMAN (hot-seat). A
 * what-if state may say AI for both (the calc's tables are played out by the AI). A copy: the record's state and its
 * stateHash are left as they are; game_config is hashed, so the game's hash is the one of this copy.
 */
export function withSeats(state: Dict, aiPlayer: 1 | 2 | null): Dict {
  const out = structuredClone(state) as Dict;
  const meta = (out.meta ??= {}) as Meta;
  meta.game_config = { ...(meta.game_config ?? {}), player1_type: aiPlayer === 1 ? 'AI' : 'HUMAN', player2_type: aiPlayer === 2 ? 'AI' : 'HUMAN' };
  return out;
}

/** The player to move when the branch starts (meta.active_player; 1 if absent): the default human side vs the AI. */
export function branchMover(state: Dict): 1 | 2 {
  return Number(((state.meta ?? {}) as Meta).active_player) === 2 ? 2 : 1;
}

/** The game log's first line for a game started from a branch (GameConfig.origin, mount.ts pins it). */
export function originNote(rec: WhatIfHandoff): string {
  return `Started from what-if: ${rec.label}${rec.steps.length ? ` — ${rec.steps.join(' → ')}` : ''}`;
}

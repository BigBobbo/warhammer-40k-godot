// "Play this branch" -> the game app (agreed with Y1): a one-time record in localStorage under
// `w40k_whatif_handoff_<key>`, then `/game/#whatif=<key>` opens. The game reads the record once and deletes it,
// then starts a game from the state as it is (web/apps/game/src/core/handoff.ts is the reader; keep the two in
// step). The calc and the game are served by the same relay (/calc/, /game/): one origin, one localStorage.
//
// Record v1: { v: 1, state, label, stateHash (computeStateHash of state), createdAt (ms), steps? (the option's lines) }
import type { State } from '@w40k/engine/core';
import { computeStateHash } from '@w40k/engine/state';

export const HANDOFF_PREFIX = 'w40k_whatif_handoff_';
/** The game app's path on this origin. */
export const GAME_PATH = '/game/';

export interface HandoffStorage {
  setItem(k: string, v: string): void;
}

export interface WhatIfHandoff {
  v: 1;
  state: State;
  label: string;
  stateHash: string;
  createdAt: number;
  /** The option's actions as the player read them (describeActions): the game's log says where the game came from. */
  steps?: string[];
}

const KEY_CHARS = 'abcdefghijkmnpqrstuvwxyz23456789';

/** A fresh key (crypto random, 12 characters). */
export function handoffKey(): string {
  const b = new Uint8Array(12);
  globalThis.crypto.getRandomValues(b);
  return [...b].map((x) => KEY_CHARS[x % KEY_CHARS.length]).join('');
}

/** Write the record; returns its key, the game URL to open and the state's hash. Throws when storage is full. */
export function writeHandoff(storage: HandoffStorage, state: State, label: string, o: { key?: string; now?: number; gamePath?: string; steps?: string[] } = {}): { key: string; url: string; stateHash: string } {
  const key = o.key ?? handoffKey();
  const stateHash = String(computeStateHash(state));
  const rec: WhatIfHandoff = { v: 1, state, label, stateHash, createdAt: o.now ?? Date.now(), ...(o.steps?.length ? { steps: o.steps } : {}) };
  storage.setItem(HANDOFF_PREFIX + key, JSON.stringify(rec));
  return { key, url: `${o.gamePath ?? GAME_PATH}#whatif=${key}`, stateHash };
}

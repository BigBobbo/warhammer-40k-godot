// ShootingPhase.gd's Node members as a working copy of phase_state.shooting.
//
// Godot mutates its members in place across one action (and across the
// re-entrant calls an action makes: window resumes, the atomic SHOOT's inner
// select, a held action re-dispatched). The port does the same on a working
// copy that every call in one dispatch (one Tx) shares, and writes it back as
// ONE diff when the dispatch's phase code is done (flush). phase_state is not
// part of Godot's state hash, so where in the dispatch it is written does not
// matter for parity; that it is written through a diff keeps undo exact.

import type { Tx } from '../../core/tx.ts';
import type { State } from '../../core/registry.ts';
import { SHOOTING_DEFAULT } from '../state.generated.ts';
import type { ShootingLocal } from '../state.generated.ts';
import { cloneForState, cloneStructured } from '../../core/structured-clone.ts';
import { owned } from '../../core/diff.ts';

export const SECTION = 'shooting';

/** The members plus port-only bookkeeping (save broadcast counter). */
export type Locals = ShootingLocal & { [key: string]: any };

const working = new WeakMap<Tx, Locals>();

/** A fresh Node's members (field initializers; _rng is set by the caller). */
export function defaultLocals(): Locals {
  return cloneStructured(SHOOTING_DEFAULT) as Locals;
}

/** The working copy for this dispatch (created from state on first use). */
export function localsFor(state: State, tx: Tx): Locals {
  let l = working.get(tx);
  if (l === undefined) {
    const cur = state.phase_state?.[SECTION];
    // A section written by an older build (or a hand-made state) lacks newer members: defaults first.
    l = (cur && typeof cur === 'object' ? { ...defaultLocals(), ...cloneStructured(cur) } : defaultLocals()) as Locals;
    working.set(tx, l);
  }
  return l;
}

/** Replace the working copy (phase entry: a new Node). */
export function resetLocals(tx: Tx, l: Locals): void {
  working.set(tx, l);
}

/** Write the working copy back (one diff, only when it changed). */
export function flushLocals(state: State, tx: Tx): void {
  const l = working.get(tx);
  if (l === undefined) return;
  const cur = state.phase_state?.[SECTION];
  if (cur !== undefined && JSON.stringify(cur) === JSON.stringify(l)) return;
  tx.apply('phase_local', [{ op: 'set', path: `phase_state.${SECTION}`, value: owned(cloneForState(l)) }]);
}

/** Forget the working copy (phase exit: the Node is freed). */
export function dropLocals(tx: Tx): void {
  working.delete(tx);
}

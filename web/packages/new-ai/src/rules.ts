// The AI's own copy of the rules engine, used to check and to rehearse. It works on a redacted copy of
// the game with the AI's own dice, so nothing tried here can touch, or foresee, the real game.
import { createEngineContext } from '@w40k/engine/engine-context';
import type { EngineData, EngineSettings } from '@w40k/engine/engine';
import { SeedSource } from '@w40k/engine/rng';
import { bumpStateEpoch, dispatch, undo } from '@w40k/engine/core';
import type { Action, DispatchResult, EngineContext, State } from '@w40k/engine/core';
import { living } from './position.ts';
import type { Dict } from './position.ts';

export interface Rehearsal { readonly ok: boolean; /** How many actions ran before the game asked a question or models died (all of them if it did not). */ readonly played: number; /** Index of the refused action. */ readonly failed?: number; readonly error?: string }

/** Wounds, who is alive, and the flags of every unit. */
type Health = Map<string, { readonly flags: string | undefined; readonly models: readonly (readonly [unknown, unknown])[] }>;
const health = (state: State): Health => new Map(Object.entries((state.units ?? {}) as Dict).map(([id, u]: [string, Dict]) => [id, {
  flags: u.flags === undefined ? undefined : JSON.stringify(u.flags), models: ((u.models ?? []) as Dict[]).map((m) => [m.current_wounds, m.alive] as const) }]));

/**
 * The rest of taking a rehearsal back. Some of the engine's damage is written into the state before its change is recorded, so
 * the recorded way back leads to the hurt model (Tank Shock, Grenades, some shots, a spent [ONE SHOT] weapon).
 */
function heal(state: State, was: Health): void {
  const set = (o: Dict, k: string, v: unknown): boolean => { if (o[k] === v) return false; if (v === undefined) delete o[k]; else o[k] = v; return true; };
  let changed = false;
  for (const [id, h] of was) {
    const u = (state.units as Dict)[id] as Dict | undefined;
    if (!u) continue;
    if ((u.flags === undefined ? undefined : JSON.stringify(u.flags)) !== h.flags) changed = set(u, 'flags', h.flags === undefined ? undefined : JSON.parse(h.flags)) || changed;
    ((u.models ?? []) as Dict[]).forEach((m, i) => { const o = h.models[i]; if (o) changed = [set(m, 'current_wounds', o[0]), set(m, 'alive', o[1])].some(Boolean) || changed; });
  }
  if (changed) bumpStateEpoch(state as never);
}

export class Rules {
  readonly ctx: EngineContext;
  state: State;

  /** `isAi`: the seats the game itself counts as AI (the current AI's); a few rules of who presses what depend on it. */
  constructor(data: EngineData, state: State, settings: Partial<EngineSettings> = {}, isAi: (seat: number) => boolean = () => false) {
    this.ctx = createEngineContext(data, { initialState: state as never }, { seeds: new SeedSource({ testModeSeed: 40000n, counter: 0 }), seats: { isAi, networked: false }, settings, windowDecider: { decide: () => ({ use: false }) } });
    // what the current AI answers when a card is drawn is its own business: here the question just stays open
    this.ctx.services.SecondaryInteractionResponder = () => {};
    this.state = state;
  }

  /** The current phase's own check, or null when it accepts the action. */
  refusal(action: Dict): string | null {
    const h = this.ctx.registry.get(Number(this.state.meta.phase));
    if (!h) return 'no phase';
    const v = h.validate(this.ctx, this.state, action as Action);
    return v.valid ? null : String(v.errors?.[0] ?? (v as Dict).reason ?? 'refused');
  }

  /** Plays the actions on the private copy, lets `look` read the result, then takes them all back. */
  rehearse(actions: readonly Dict[], look?: (state: State, last: DispatchResult) => void, through = false): Rehearsal {
    const done: DispatchResult[] = [];
    const hurt = health(this.state);
    const before = actions.length > 1 ? living(this.state) : '';
    let out: Rehearsal = { ok: true, played: actions.length };
    for (let i = 0; i < actions.length; i++) {
      const r = dispatch(this.ctx, this.state, structuredClone(actions[i]) as Action);
      done.push(r);
      if (!r.success) { out = { ok: false, played: i, failed: i, error: r.error ?? r.failure }; break; }
      if (!through && (r.events.some((e) => e.type === 'decision_required') || (i + 1 < actions.length && living(this.state) !== before))) { out = { ok: true, played: i + 1 }; break; }
    }
    if (out.ok && look && done.length > 0) look(this.state, done[done.length - 1]);
    for (let i = done.length - 1; i >= 0; i--) undo(this.state, done[i]);
    heal(this.state, hurt);
    return out;
  }
}

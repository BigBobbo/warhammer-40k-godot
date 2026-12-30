// The AI's own copy of the rules engine, used to check and to rehearse. It works on a redacted copy of
// the game with the AI's own dice, so nothing tried here can touch, or foresee, the real game.
import { createEngineContext } from '@w40k/engine/engine-context';
import { SeedSource } from '@w40k/engine/rng';
import { dispatch, undo } from '@w40k/engine/core';
import { living } from './position.ts';
export class Rules {
    ctx;
    state;
    /** `isAi`: the seats the game itself counts as AI (the current AI's); a few rules of who presses what depend on it. */
    constructor(data, state, settings = {}, isAi = () => false) {
        this.ctx = createEngineContext(data, { initialState: state }, { seeds: new SeedSource({ testModeSeed: 40000n, counter: 0 }), seats: { isAi, networked: false }, settings, windowDecider: { decide: () => ({ use: false }) } });
        // what the current AI answers when a card is drawn is its own business: here the question just stays open
        this.ctx.services.SecondaryInteractionResponder = () => { };
        this.state = state;
    }
    /** The current phase's own check, or null when it accepts the action. */
    refusal(action) {
        const h = this.ctx.registry.get(Number(this.state.meta.phase));
        if (!h)
            return 'no phase';
        const v = h.validate(this.ctx, this.state, action);
        return v.valid ? null : String(v.errors?.[0] ?? v.reason ?? 'refused');
    }
    /** Plays the actions on the private copy, lets `look` read the result, then takes them all back. */
    rehearse(actions, look) {
        const done = [];
        const before = actions.length > 1 ? living(this.state) : '';
        let out = { ok: true, played: actions.length };
        for (let i = 0; i < actions.length; i++) {
            const r = dispatch(this.ctx, this.state, structuredClone(actions[i]));
            done.push(r);
            if (!r.success) {
                out = { ok: false, played: i, failed: i, error: r.error ?? r.failure };
                break;
            }
            if (r.events.some((e) => e.type === 'decision_required') || (i + 1 < actions.length && living(this.state) !== before)) {
                out = { ok: true, played: i + 1 };
                break;
            }
        }
        if (out.ok && look && done.length > 0)
            look(this.state, done[done.length - 1]);
        for (let i = done.length - 1; i >= 0; i--)
            undo(this.state, done[i]);
        return out;
    }
}

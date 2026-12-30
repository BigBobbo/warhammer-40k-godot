import { living } from './position.ts';
export class NewAiSeat {
    stats = { steps: 0, actions: 0, fallbacks: 0, refused: [], last: '' };
    plan = [];
    /** Who was alive when the plan was made. */
    alive = '';
    /** What the game has refused since the last action it took. */
    avoid = new Set();
    brain;
    onStep;
    constructor(brain, onStep) { this.brain = brain; this.onStep = onStep; }
    /** Sends at most one action. False: nothing to do now. */
    act(host) {
        if (host.state().meta.game_ended)
            return false;
        const asked = host.questions().filter((q) => q.player === this.brain.seat);
        // a stratagem window can open in the middle of another question (a unit lost to the first of two sets of saves): the game waits on it first
        const mine = asked.find((q) => q.kind === 'stratagem_window') ?? asked[0] ?? null;
        if (!mine && host.waitingOn() !== this.brain.seat) {
            this.plan = [];
            return false;
        }
        if (this.plan.length > 0 && living(host.state()) !== this.alive)
            this.plan = []; // the dice took models away: think again
        if (mine || this.plan.length === 0) {
            const step = this.brain.next(host.state(), mine, this.avoid);
            if (!step)
                return false;
            this.stats.steps++;
            if (step.fallback)
                this.stats.fallbacks++;
            this.onStep?.(step);
            this.plan = [...step.actions];
            if (this.plan.length > 1)
                this.alive = living(host.state());
        }
        const action = this.plan.shift();
        this.stats.actions++;
        this.stats.last = JSON.stringify(action);
        const r = mine && mine.responses.length > 0 ? host.answer(mine, action) : host.send(action);
        if (r)
            this.heard(r);
        return true;
    }
    /** The game's reply to the last action sent. */
    heard(r) {
        if (r.ok) {
            this.avoid.clear();
            return;
        }
        this.avoid.add(this.stats.last);
        this.stats.refused.push(`${String(JSON.parse(this.stats.last).type)}: ${r.reason ?? ''}`);
        this.plan = [];
    }
}

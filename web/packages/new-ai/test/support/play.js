import { createBrain, NewAiSeat } from '../../src/index.ts';
import { newRoom } from './game.ts';
export function roomHost(room, seat, onSend) {
    const sent = (action, run) => {
        const before = onSend ? structuredClone(room.state) : {};
        const r = run();
        const out = { ok: Boolean(r.ok), reason: String(r.reason ?? r.error ?? '') };
        onSend?.(action, before, out.ok, out.reason);
        return out;
    };
    return {
        state: () => room.state,
        waitingOn: () => room.waitingOn(),
        questions: () => room.openDecisions().filter((d) => d.player === seat),
        send: (action) => sent(action, () => room.submit(seat, action)),
        answer: (q, action) => sent(action, () => room.decide(seat, q.id, action)),
    };
}
export function playGame(setup, o = {}) {
    const t0 = performance.now();
    const room = newRoom(setup);
    room.start();
    const turnedDown = [];
    const make = (seat) => ({
        ai: new NewAiSeat(createBrain({ data: room.ctx.data, seat, seed: setup.seed * 10 + seat, onRefused: (x, why) => turnedDown.push(`${x.by} ${x.label} – ${why}`), ...o.brain?.(seat) }), (s) => o.onStep?.(seat, s, room)),
        host: roomHost(room, seat, o.onSend && ((a, b, ok, why) => o.onSend(seat, a, b, room, ok, why))),
    });
    let seats = { 1: make(1), 2: make(2) };
    const total = { 1: { ...seats[1].ai.stats }, 2: { ...seats[2].ai.stats } };
    const swap = () => {
        for (const p of [1, 2]) {
            const [t, n] = [total[p], seats[p].ai.stats];
            total[p] = { steps: t.steps + n.steps, actions: t.actions + n.actions, fallbacks: t.fallbacks + n.fallbacks, refused: [...t.refused, ...n.refused], last: n.last };
        }
        seats = { 1: make(1), 2: make(2) };
    };
    let actions = 0;
    let last = '';
    let same = 0;
    while (!room.state.meta.game_ended && actions < (o.limit ?? 6000)) {
        const a = seats[1].ai.act(seats[1].host);
        const b = !a && seats[2].ai.act(seats[2].host);
        if (!a && !b)
            break;
        if (seats[1].ai.stats.refused.length + seats[2].ai.stats.refused.length > 60)
            break; // going round in circles
        actions++;
        const now = `${JSON.stringify(room.state.meta)}|${seats[1].ai.stats.last}|${seats[2].ai.stats.last}`;
        same = now === last ? same + 1 : 0;
        last = now;
        if (same > 20)
            break; // the same answer again and again: the game is not moving
        if (o.swapEvery && actions % o.swapEvery === 0)
            swap();
    }
    swap();
    const s = room.state;
    return {
        room, ended: Boolean(s.meta.game_ended), actions, round: Number(s.meta.battle_round),
        vp: { 1: Number(s.players['1'].vp), 2: Number(s.players['2'].vp) }, stats: total, turnedDown, seconds: (performance.now() - t0) / 1000,
    };
}

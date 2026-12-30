// The seat: one action at a time, and a new think as soon as the game does something the plan did not expect.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBrain, NewAiSeat } from '../src/index.ts';
import { playGame } from './support/play.ts';
function table() {
    const models = [{ alive: true }, { alive: true }];
    const sent = [];
    let thoughts = 0;
    let refuse = false;
    const brain = { seat: 1, next: () => { thoughts++; return { actions: ['a', 'b', 'c'].map((type) => ({ type })), by: 'test', label: 'plan', chance: 0.5, fallback: false }; } };
    const host = {
        state: () => ({ meta: {}, units: { U: { models } } }), waitingOn: () => 1, questions: () => [],
        send: (a) => { sent.push(String(a.type)); return refuse ? { ok: false, reason: 'no' } : { ok: true }; }, answer: () => null,
    };
    return { host, seat: new NewAiSeat(brain), sent, thoughts: () => thoughts, models, refuse: (on) => { refuse = on; } };
}
test('a plan is played through when nothing unexpected happens', () => {
    const t = table();
    for (let i = 0; i < 4; i++)
        t.seat.act(t.host);
    assert.deepEqual(t.sent, ['a', 'b', 'c', 'a']);
    assert.equal(t.thoughts(), 2);
});
test('models lost half way through a plan (09.07: a desperate escape) make it think again', () => {
    const t = table();
    t.seat.act(t.host);
    t.models[1].alive = false;
    t.seat.act(t.host);
    assert.deepEqual(t.sent, ['a', 'a']);
    assert.equal(t.thoughts(), 2);
});
test('a refusal makes it think again', () => {
    const t = table();
    t.refuse(true);
    t.seat.act(t.host);
    t.seat.act(t.host);
    assert.equal(t.thoughts(), 2);
    assert.equal(t.seat.stats.refused.length, 2);
});
test('a stratagem window that opens in the middle of the saves is answered first', () => {
    const t = table();
    const seen = [];
    const brain = { seat: 1, next: (_s, q) => { seen.push(q.kind); return { actions: [{ type: 'x' }], by: 'test', label: 'answer', chance: 0.5, fallback: false }; } };
    const q = (id, kind) => ({ id, kind, player: 1, responses: ['x'], data: {} });
    new NewAiSeat(brain).act({ ...t.host, questions: () => [q('d1', 'saves'), q('d2', 'stratagem_window')], answer: () => ({ ok: true }) });
    assert.deepEqual(seen, ['stratagem_window']);
});
test('a crowded deployment zone still takes the whole army', () => {
    const r = playGame({ board: 'B', first: 'custodes', seed: 4242 }, { limit: 80, brain: (seat) => ({ seed: seat === 1 ? 12162 : 4243 }) });
    assert.ok(r.actions >= 80, `stopped after ${r.actions} actions in round ${r.round}`);
    assert.equal(r.stats[1].fallbacks + r.stats[2].fallbacks, 0);
});
test('a unit destroyed by its own desperate escape does not hold up the phase', () => {
    let s = null;
    const r = playGame({ board: 'A', first: 'orks', seed: 1 }, { limit: 200, onSend: (_seat, a, before) => { if (!s && a.type === 'BEGIN_NORMAL_MOVE' && before.units[a.actor_unit_id].owner === 2)
            s = before; } });
    const state = s;
    const boyz = state.units.U_STORMBOYZ_A;
    for (const m of boyz.models)
        m.alive = false;
    for (const u of Object.values(state.units))
        if (u.id !== boyz.id)
            u.flags = { ...u.flags, moved: true };
    boyz.flags = { ...boyz.flags, fell_back: true, movement_active: true };
    state.phase_state.movement.active_moves = { [boyz.id]: { mode: 'FALL_BACK', completed: false, move_cap_inches: 12, staged_moves: [], model_moves: [] } };
    const step = createBrain({ data: r.room.ctx.data, seat: 2, seed: 1 }).next(state, null, new Set());
    assert.deepEqual([step?.fallback, step?.actions.map((a) => a.type)], [false, ['CONFIRM_UNIT_MOVE']]);
});

// The referee has to catch what it is there for: each case plants one broken rule and one legal twin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newRoom } from './support/game.ts';
import { Referee } from './support/referee.ts';
const fresh = { ...structuredClone(newRoom({ board: 'A', first: 'custodes', seed: 1 }).state), phase_state: {} };
const PROSECUTORS = 'U_PROSECUTOR_SQUAD_A';
const BOYZ = 'U_STORMBOYZ_A';
const WAGON = 'U_GUNWAGON_A';
/** Positions in inches; every other unit is off the table. */
function table(units) {
    const s = structuredClone(fresh);
    for (const u of Object.values(s.units)) {
        const at = units[u.id];
        u.status = at ? 2 : 0;
        u.attached_to = null;
        u.models.forEach((m, i) => { m.alive = Boolean(at?.[i]); m.position = at?.[i] ? { x: at[i][0] * 40, y: at[i][1] * 40 } : null; m.rotation = 0; });
    }
    return s;
}
const row = (x, y, n, step = 1.6) => Array.from({ length: n }, (_, i) => [x + i * step, y]);
/** Moves the unit's models by (dx, dy) the way a seat does and returns the state after. */
function walk(r, s, id, begin, to, active = {}) {
    r.saw({ type: begin, actor_unit_id: id }, s);
    const after = structuredClone(s);
    to.forEach(([x, y], i) => {
        r.saw({ type: 'STAGE_MODEL_MOVE', actor_unit_id: id, payload: { model_id: s.units[id].models[i].id, model_source_unit_id: id, dest: [x * 40, y * 40], rotation: 0 } }, s);
        after.units[id].models[i].position = { x: x * 40, y: y * 40 };
    });
    after.phase_state.movement = { active_moves: { [id]: active } };
    r.saw({ type: 'CONFIRM_UNIT_MOVE', actor_unit_id: id }, after);
    return after;
}
const catches = (name, rule, run) => {
    test(`the referee catches ${name}`, () => {
        assert.deepEqual(run(false), [], 'the legal twin');
        const found = run(true);
        assert.ok(found.some((b) => rule.test(b)), `found only: ${found.join(' | ') || 'nothing'}`);
    });
};
// an open strip of board A (no dense terrain) for the plain cases
const dense = fresh.board.terrain_features.filter((f) => f.piece_class === 'feature' && f.category === 'dense').map((f) => (f.polygon?.data ?? f.polygon));
const box = (p) => ({ x0: Math.min(...p.map((q) => q.x)) / 40, x1: Math.max(...p.map((q) => q.x)) / 40, y0: Math.min(...p.map((q) => q.y)) / 40, y1: Math.max(...p.map((q) => q.y)) / 40 });
function open(w, h) {
    for (let y = 1; y < 60 - h; y++)
        for (let x = 1; x < 44 - w; x++)
            if (dense.map(box).every((b) => b.x1 < x || b.x0 > x + w || b.y1 < y || b.y0 > y + h))
                return [x, y];
    throw new Error('no open ground');
}
const [X, Y] = open(12, 10);
catches('a move that is too long', /normal distance/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 4) });
    const r = new Referee(s);
    walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + (bad ? 9 : 6), 4));
    return r.breaches;
});
catches('a unit split in two', /coherency/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 4) });
    const r = new Referee(s);
    const to = row(X + 1, Y + 2, 4);
    walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', bad ? [to[0], to[1], [to[2][0] + 2.5, to[2][1]], [to[3][0] + 2.5, to[3][1]]] : to);
    return r.breaches;
});
catches('a move ending in engagement range', /ends unengaged/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 9, 2) });
    const r = new Referee(s);
    walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + (bad ? 6.5 : 4), 2));
    return r.breaches;
});
catches('a move through an enemy', /not through enemies/, (bad) => {
    const s = table({ [PROSECUTORS]: [[X + 3, Y + 1]], [BOYZ]: [[bad ? X + 3 : X + 7, Y + 3.7]] });
    s.units[PROSECUTORS].meta.stats.move = 9;
    const r = new Referee(s);
    walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', [[X + 3, Y + 7.6]]);
    return r.breaches.filter((b) => !/moves when unengaged/.test(b));
});
catches('a vehicle driving through a wall', /not through walls/, (bad) => {
    const b = dense.map(box).find((q) => q.x0 > 7 && q.x1 < 37 && q.y0 > 9 && q.y1 < 51);
    const s = table({ [WAGON]: [[b.x0 - 4, bad ? (b.y0 + b.y1) / 2 : 1.5]] });
    s.units[WAGON].meta.stats.move = 40;
    const r = new Referee(s);
    walk(r, s, WAGON, 'BEGIN_NORMAL_MOVE', [[b.x1 + 4, bad ? (b.y0 + b.y1) / 2 : 1.5]]);
    return r.breaches.filter((x) => bad ? /through/.test(x) : /through/.test(x) && b.y0 > 4);
});
catches('a model left standing in a wall', /not in a wall/, (bad) => {
    const b = box(dense.find((p) => p.length === 4));
    const s = table({ [PROSECUTORS]: [[X + 2, Y + 2]] });
    const r = new Referee(s);
    const after = structuredClone(s);
    const [x, y] = bad ? [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2] : [X + 4, Y + 4];
    after.units[PROSECUTORS].models[0].position = { x: x * 40, y: y * 40 };
    r.saw({ type: 'CONSOLIDATE', actor_unit_id: PROSECUTORS }, after);
    return r.breaches;
});
catches('models standing on each other', /not on another model/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2) });
    const r = new Referee(s);
    walk(r, s, PROSECUTORS, 'BEGIN_NORMAL_MOVE', row(X + 1, Y + 2, 2, bad ? 0.5 : 1.6));
    return r.breaches;
});
catches('deployment outside the zone', /own zone/, (bad) => {
    const zone = fresh.board.deployment_zones.find((z) => z.player === 1).poly;
    const mid = { x: zone.reduce((a, p) => a + p.x, 0) / zone.length, y: zone.reduce((a, p) => a + p.y, 0) / zone.length };
    const s = table({});
    const r = new Referee(s);
    const [cx, cy] = bad ? [mid.x, 30] : [mid.x, mid.y];
    r.saw({ type: 'DEPLOY_UNIT', unit_id: PROSECUTORS }, table({ [PROSECUTORS]: row(cx, cy, 2) }));
    return r.breaches.filter((b) => !/in a wall/.test(b));
});
const gun = (s) => s.units[PROSECUTORS].meta.weapons.find((w) => /ranged/i.test(w.type));
const shoot = (s) => ({ type: 'SHOOT', actor_unit_id: PROSECUTORS, payload: { assignments: [{ weapon_id: `${String(gun(s).name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}_ranged`, target_unit_id: BOYZ, model_ids: [s.units[PROSECUTORS].models[0].id] }] } });
catches('a shot out of range', /in range/, (bad) => {
    const s = table({ [PROSECUTORS]: [[2, 2]], [BOYZ]: [[2, 2 + Number(gun(fresh).range) + (bad ? 4 : -2)]] });
    const r = new Referee(s);
    r.saw(shoot(s), s);
    return r.breaches;
});
catches('a unit shooting twice', /one shooting a phase/, (bad) => {
    const s = table({ [PROSECUTORS]: [[2, 2]], [BOYZ]: [[2, 12]] });
    const r = new Referee(s);
    r.saw(shoot(s), s);
    if (bad)
        r.saw(shoot(s), s);
    return r.breaches;
});
catches('a charge after advancing', /no charge after advancing/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 2), [BOYZ]: row(X + 1, Y + 9, 2) });
    const r = new Referee(s);
    const after = walk(r, s, PROSECUTORS, bad ? 'BEGIN_ADVANCE' : 'BEGIN_NORMAL_MOVE', row(X + 1, Y + 2, 2), { advance_roll: 3 });
    r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: PROSECUTORS }, after);
    return r.breaches;
});
// Kult of Speed's Adrenaline Junkies lets SPEED FREEKS charge after falling back; nobody else in the army may
catches('a charge after falling back', /no charge after falling back/, (bad) => {
    const id = bad ? WAGON : 'U_RUKKATRUKK_SQUIGBUGGIES_A';
    const s = table({ [id]: [[X + 5, Y + 2]], [PROSECUTORS]: row(X + 1, Y + 9, 2) });
    const r = new Referee(s);
    const after = walk(r, s, id, 'BEGIN_FALL_BACK', [[X + 5, Y + 2.5]]);
    r.saw({ type: 'DECLARE_CHARGE', actor_unit_id: id }, after);
    return r.breaches.filter((b) => /DECLARE_CHARGE/.test(b));
});
catches('a charge longer than its roll', /11\.04/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 1, 1), [BOYZ]: row(X + 1, Y + 8, 1) });
    s.phase_state.charge = { pending_charges: { [PROSECUTORS]: { dice_rolls: bad ? [1, 2] : [4, 3] } } };
    const r = new Referee(s);
    const after = structuredClone(s);
    after.units[PROSECUTORS].models[0].position = { x: (X + 1) * 40, y: (Y + 6.5) * 40 };
    r.saw({ type: 'APPLY_CHARGE_MOVE', actor_unit_id: PROSECUTORS, payload: { target_unit_ids: [BOYZ], per_model_paths: { [s.units[PROSECUTORS].models[0].id]: [[(X + 1) * 40, (Y + 1) * 40], [(X + 1) * 40, (Y + 6.5) * 40]] } } }, after);
    return r.breaches;
});
catches('a pile-in away from the enemy', /closer/, (bad) => {
    const s = table({ [PROSECUTORS]: row(X + 1, Y + 3, 1), [BOYZ]: row(X + 1, Y + 5.5, 1) });
    const r = new Referee(s);
    const after = structuredClone(s);
    after.units[PROSECUTORS].models[0].position = { x: (X + 1) * 40, y: (Y + (bad ? 2.8 : 3.6)) * 40 };
    r.saw({ type: 'PILE_IN', actor_unit_id: PROSECUTORS, movements: { 0: [0, 0] } }, after);
    return r.breaches;
});
catches('an objective consolidation that should have gone for the enemy instead', /objective consolidation only with no enemy/, (bad) => {
    const o = fresh.board.objectives.find((x) => x.designation === 'central');
    const [x, y] = [o.position.x / 40, o.position.y / 40];
    const s = table({ [PROSECUTORS]: [[x, y]], [BOYZ]: [[x, y + (bad ? 4 : 9)]] });
    const r = new Referee(s);
    const after = structuredClone(s);
    after.units[PROSECUTORS].models[0].position = { x: x * 40, y: y * 40 - 10 };
    r.saw({ type: 'CONSOLIDATE', unit_id: PROSECUTORS, movements: { 0: { x: x * 40, y: y * 40 - 10 } }, chosen_mode: 'objective', chosen_objective: o.id }, after);
    return r.breaches;
});

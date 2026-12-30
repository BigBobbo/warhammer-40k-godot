// A light picture of the battle the experts and the judge share: who is where, what they have left and
// what they can do. Bodies and worlds are never changed; an imagined move makes a new one, so the
// judge can compare "after this" with "after that" quickly.
import { getUnitMeleeWeapons, getUnitWeapons, getWeaponProfile } from '@w40k/engine/weapons';
import { killsThisTurn } from '@w40k/engine/missions/primary';
import { UnitStatus } from '@w40k/engine/state';
import { weaponFrom } from './attack.ts';
import { baseOf } from './geometry.ts';
const n = (v, d = 0) => { const x = Number(v); return Number.isFinite(x) ? x : d; };
const abilityText = (u) => (u.meta?.abilities ?? []).map((a) => (typeof a === 'string' ? a : String(a?.name ?? ''))).join('; ');
function carried(ctx, state, id) {
    const loadout = ctx.data.loadout;
    const u = state.units[id];
    const models = (u.models ?? []);
    const gather = (raw, melee) => {
        const by = new Map();
        for (const [key, ids] of Object.entries(raw)) {
            const at = /^m(\d+)$/.exec(key);
            // melee keys are the model's index ("m0"), ranged keys its id
            const mid = melee && at ? String(models[Number(at[1])]?.id ?? key) : key;
            for (const w of ids)
                by.set(String(w), [...(by.get(String(w)) ?? []), mid]);
        }
        return [...by].map(([w, ms]) => ({ weapon: weaponFrom(w, getWeaponProfile(w, state, ctx.data, id)), unit: id, models: ms }));
    };
    return { ranged: gather(getUnitWeapons(id, state, loadout), false), melee: gather(getUnitMeleeWeapons(id, state, loadout), true) };
}
export function groupOf(state, id) {
    const u = state.units[id];
    return [id, ...(u.attachment_data?.attached_characters ?? []).map(String).filter((c) => state.units[c] !== undefined)];
}
function whereIs(u) {
    if (u.embarked_in)
        return 'embarked';
    if (n(u.status) === UnitStatus.IN_RESERVES)
        return 'reserves';
    return (u.models ?? []).some((m) => m.alive !== false && m.position) ? 'table' : 'undeployed';
}
export function readBody(ctx, state, id) {
    const units = state.units;
    const parts = groupOf(state, id);
    const head = units[id];
    const models = [];
    const ranged = [];
    const melee = [];
    let points = 0;
    let startWounds = 0;
    let startModels = 0;
    for (const p of parts) {
        const u = units[p];
        points += n(u.meta?.points);
        const list = (u.models ?? []);
        const alive = list.filter((m) => m.alive !== false);
        startModels += list.length;
        for (const m of list)
            startWounds += n(m.wounds, 1);
        list.forEach((m, index) => {
            if (m.alive === false)
                return;
            models.push({ unit: p, id: String(m.id), index, base: baseOf(m), wounds: n(m.current_wounds, n(m.wounds, 1)), max: n(m.wounds, 1), oc: n(u.meta?.stats?.objective_control, 0) });
        });
        if (alive.length > 0) {
            const c = carried(ctx, state, p);
            ranged.push(...c.ranged);
            melee.push(...c.melee);
        }
    }
    if (models.length === 0)
        return null;
    // The bodyguard's profile protects the whole Attached unit while it lives (19.02).
    const shield = parts.map((p) => units[p]).find((u) => (u.models ?? []).some((m) => m.alive !== false)) ?? head;
    const st = shield.meta?.stats ?? {};
    const abilities = parts.map((p) => abilityText(units[p])).join('; ');
    const fl = (head.flags ?? {});
    const fnp = /feel no pain (\d)/i.exec(abilityText(shield));
    const invuln = Math.min(...[n(st.invuln), n(fl.effect_invuln)].filter((v) => v > 0), 7);
    const shocked = parts.some((p) => Boolean(units[p].flags?.battle_shocked));
    return {
        id,
        name: String(head.meta?.display_name ?? head.meta?.name ?? id),
        owner: n(head.owner),
        parts,
        where: whereIs(head),
        inside: head.embarked_in ? String(head.embarked_in) : null,
        models,
        core: models,
        stats: {
            toughness: n(st.toughness, 4), save: n(st.save, 7), invuln: invuln >= 7 ? 0 : invuln, fnp: fnp ? Number(fnp[1]) : 0,
            move: Math.min(...parts.map((p) => n(units[p].meta?.stats?.move, 6))),
            keywords: new Set(parts.flatMap((p) => (units[p].meta?.keywords ?? []).map((k) => String(k).toUpperCase()))),
            abilities, points, startWounds, startModels, ranged, melee,
        },
        wounds: models.reduce((a, m) => a + m.wounds, 0),
        oc: shocked ? 0 : models.reduce((a, m) => a + m.oc, 0),
        flags: fl,
        shocked,
    };
}
/** Everything readBody looks at that a game can change. */
function signature(state, id) {
    return groupOf(state, id).map((p) => {
        const u = state.units[p];
        return `${p}${u.status}${u.embarked_in}${JSON.stringify(u.flags ?? 0)}${(u.models ?? []).map((m) => (m.alive === false ? 'x' : `${m.position?.x},${m.position?.y},${m.rotation},${m.current_wounds}`)).join('|')}`;
    }).join('/');
}
const signatures = new WeakMap();
/** `before`: an earlier reading of the same game; units that have not changed since are reused. */
export function readWorld(ctx, state, table, before) {
    const bodies = new Map();
    for (const [id, u] of Object.entries(state.units)) {
        if (u.attached_to)
            continue;
        const sign = signature(state, id);
        const old = before?.bodies.get(id);
        const b = old && signatures.get(old) === sign ? old : readBody(ctx, state, id);
        if (!b)
            continue;
        signatures.set(b, sign);
        bodies.set(id, b);
    }
    const p = state.players;
    const mm = state.mission_manager ?? {};
    const sm = state.secondary_missions ?? {};
    const both = (f) => ({ 1: f(1), 2: f(2) });
    const active = n(state.meta.active_player, 1);
    return {
        table,
        round: Math.max(1, n(state.meta.battle_round, 1)),
        turn: active,
        phase: n(state.meta.phase),
        first: n(state.meta.first_turn_player ?? state.meta.first_player, 1),
        bodies,
        vp: both((s) => n(p[String(s)]?.vp)),
        cp: both((s) => n(p[String(s)]?.cp)),
        kills: both((s) => killsThisTurn(state, s)),
        primary: both((s) => (mm.player_primary_missions?.[String(s)]?.rules ?? [])),
        cards: both((s) => (sm.player_state?.[String(s)]?.active ?? [])),
        heldAtStart: both((s) => (mm.control_at_turn_start?.[String(s)] ?? []).map(String)),
        progress: both((s) => (mm.primary_state_11e?.[String(s)] ?? {})),
        markers: (mm.relic_markers_11e ?? []).map(String),
    };
}
export const has = (b, k) => b.stats.keywords.has(k);
export const isBig = (b) => has(b, 'MONSTER') || has(b, 'VEHICLE');
export const isAircraft = (b) => has(b, 'AIRCRAFT');
export const onTable = (b) => b.where === 'table';
const centres = new WeakMap();
export function centre(b) {
    let c = centres.get(b);
    if (!c)
        centres.set(b, (c = { x: b.models.reduce((a, m) => a + m.base.x, 0) / b.models.length, y: b.models.reduce((a, m) => a + m.base.y, 0) / b.models.length }));
    return c;
}
const targets = new WeakMap();
/** The unit as a target; the front rank (fewest wounds left) goes first (05.04 allocation). */
export function asTarget(b) {
    let t = targets.get(b.core);
    if (!t) {
        const s = b.stats;
        t = { toughness: s.toughness, save: s.save, invuln: s.invuln, fnp: s.fnp, keywords: s.keywords, wounds: b.models.map((m) => m.wounds) };
        targets.set(b.core, t);
    }
    return t;
}
/** The same unit with its models somewhere else (positions in the order of `models`). */
export function placed(b, at, flags = {}) {
    return { ...b, where: 'table', inside: null, models: b.models.map((m, i) => ({ ...m, base: { ...m.base, x: at[i].x, y: at[i].y, rot: at[i].rot ?? m.base.rot } })), flags: { ...b.flags, ...flags } };
}
/** The whole unit shifted so that its middle is at `to`. */
export function shifted(b, to, flags = {}) {
    const c = centre(b);
    return placed(b, b.models.map((m) => ({ x: m.base.x + to.x - c.x, y: m.base.y + to.y - c.y, rot: m.base.rot })), flags);
}
/** The unit after losing `wounds` wounds; null when it is destroyed. */
export function hurt(b, wounds) {
    if (wounds >= b.wounds)
        return null;
    if (wounds <= 0)
        return b;
    let left = wounds;
    // the unit's owner removes the least useful models: attached characters go last (19.04)
    const order = [...b.models].sort((x, y) => (x.unit === y.unit ? x.wounds - y.wounds : x.unit === b.id ? -1 : 1));
    const keep = new Map();
    for (const m of order) {
        const lost = Math.min(left, m.wounds);
        left -= lost;
        if (m.wounds - lost > 0.01)
            keep.set(m, m.wounds - lost);
    }
    const models = b.models.filter((m) => keep.has(m)).map((m) => ({ ...m, wounds: keep.get(m) }));
    if (models.length === 0)
        return null;
    return { ...b, models, core: models, wounds: models.reduce((a, m) => a + m.wounds, 0), oc: b.shocked ? 0 : models.reduce((a, m) => a + m.oc, 0) };
}
/** The world with some units replaced (null: destroyed). */
export function withBodies(w, changes, more = {}) {
    const bodies = new Map(w.bodies);
    const kills = { ...w.kills };
    for (const [id, b] of changes) {
        const old = bodies.get(id);
        if (b)
            bodies.set(id, b);
        else if (old) {
            bodies.delete(id);
            kills[old.owner === 1 ? 2 : 1] += 1;
            for (const p of bodies.values())
                if (p.inside === id)
                    bodies.set(p.id, { ...p, inside: null, where: 'table', models: old.models.length ? p.models.map((m) => ({ ...m, base: { ...m.base, x: old.models[0].base.x, y: old.models[0].base.y } })) : p.models });
        }
    }
    return { ...w, kills, ...more, bodies };
}
export const side = (w, seat) => [...w.bodies.values()].filter((b) => b.owner === seat);

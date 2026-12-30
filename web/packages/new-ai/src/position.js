import { Phase } from '@w40k/engine/state';
export const other = (seat) => (seat === 1 ? 2 : 1);
/** Shown in place of anything secret, so a leak is easy to spot in a test. */
export const HIDDEN = 'hidden';
/** Card lists are unordered to the AI: it may know what is left, never what comes next. */
const unordered = (cards) => [...(cards ?? [])].map(String).sort();
/**
 * A private, writable copy of `state` with everything `seat` may not know removed:
 * the order of both secondary decks and the deck dice, every dice seed, and what the opponent has
 * declared in the secret Declare Battle Formations step.
 */
export function redact(state, seat) {
    const { phase_log: _log, history: _history, ...rest } = state;
    const s = structuredClone(rest);
    s.phase_log = [];
    s.history = [];
    const sm = s.secondary_missions;
    if (sm) {
        for (const k of Object.keys(sm))
            if (/rng|seed/i.test(k))
                delete sm[k];
        for (const p of ['1', '2']) {
            const ps = (sm.player_state ?? {})[p];
            if (ps)
                ps.deck = unordered(ps.deck);
        }
    }
    hideDice(s.phase_state);
    for (const k of Object.keys(s.meta ?? {}))
        if (/rng|seed/i.test(k))
            delete s.meta[k];
    if (Number(s.meta?.phase) === Phase.FORMATIONS)
        hideFormations(s, other(seat));
    return s;
}
/** Who is alive: a different answer means the dice took models away. */
export function living(state) {
    const out = [];
    for (const [id, u] of Object.entries((state.units ?? {})))
        out.push(`${id}:${(u.models ?? []).map((m) => (m.alive === false ? 0 : 1)).join('')}`);
    return out.join(' ');
}
/** Saved dice streams ({seed, state, inc}) become a fixed one of our own: they would tell the next rolls. */
function hideDice(v) {
    if (v === null || typeof v !== 'object')
        return;
    for (const [k, x] of Object.entries(v)) {
        if (x === null || typeof x !== 'object')
            continue;
        if ('seed' in x && 'state' in x && 'inc' in x)
            v[k] = { seed: '1', state: '1', inc: x.inc }; // inc is the same for every stream
        else
            hideDice(x);
    }
}
/** The opponent's leaders, passengers and reserves are secret until both players have declared. */
function hideFormations(s, opp) {
    const f = s.phase_state?.formations;
    const theirs = f?.player_formations?.[String(opp)];
    if (theirs)
        for (const k of Object.keys(theirs))
            theirs[k] = Array.isArray(theirs[k]) ? [] : theirs[k] !== null && typeof theirs[k] === 'object' ? {} : typeof theirs[k] === 'string' ? '' : theirs[k];
    for (const u of Object.values(s.units ?? {})) {
        if (Number(u.owner) !== opp)
            continue;
        if (u.attached_to)
            u.attached_to = null;
        if (u.embarked_in)
            u.embarked_in = null;
        if (u.attachment_data)
            u.attachment_data.attached_characters = [];
        if (u.transport_data)
            u.transport_data.embarked_units = [];
        if ('reserve_type' in u)
            delete u.reserve_type;
        if (u.meta)
            delete u.meta.is_warlord;
    }
}

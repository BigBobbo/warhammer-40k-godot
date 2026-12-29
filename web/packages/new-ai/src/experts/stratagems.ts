// Stratagem and ability windows (15.xx). Each phase expert weighs its own windows, "with" against
// "without", using this shared estimate of what the card's text does. A shared tool, not an expert.
import type { Decision } from '@w40k/net';
import { getPendingStratagemWindow } from '@w40k/engine/engine/windows';
import { addDamage, chanceToLose, NO_DAMAGE } from '../facts/attack.ts';
import { PX } from '../facts/geometry.ts';
import { bestVolley, bodyGap, brawl, hidden, volley } from '../facts/threat.ts';
import { onTable, side } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import { other } from '../position.ts';
import type { Dict } from '../position.ts';
import { Prices, step } from './shared.ts';
import type { Look, Option } from './types.ts';

const GUARD = /(subtract 1 from the (wound|hit|damage)|worsen|feel no pain|invulnerable|benefit of cover|halve|toughness|reduce)/i;
const STRIKE = /(re-?roll|add 1 to the (hit|wound|strength|attacks)|lethal hits|sustained hits|devastating|improve|\+1|critical hit|extra attack)/i;

const bodyOf = (look: Look, id: string): Body | undefined => look.world.bodies.get(id) ?? [...look.world.bodies.values()].find((b) => b.parts.includes(id));

/** The value of one use, before its cost. */
function useValue(look: Look, prices: Prices, b: Body | undefined, text: string, fighting: boolean, planned: ReadonlySet<string> = new Set()): number {
  if (!b || !onTable(b)) return 0;
  const foes = side(look.world, other(look.seat)).filter(onTable);
  const strongest = (f: (e: Body) => number): number => Math.max(0, ...foes.map(f));
  const between = (a: Body, d: Body): { mean: number; variance: number } => {
    const g = bodyGap(a, d) / PX;
    if (fighting) return g <= 2.5 ? brawl(a, d) : { mean: 0, variance: 0 };
    return volley(a, d, g, hidden(d, look.world.table));
  };
  let v = 0;
  if (GUARD.test(text)) v += 0.28 * strongest((e) => (e.flags.has_fought && fighting ? 0 : -prices.hit(b, between(e, b))));
  if (STRIKE.test(text)) v += 0.25 * strongest((e) => {
    if (planned.size > 0 && !e.parts.some((p) => planned.has(p))) return 0;
    const d = between(b, e);
    const k = chanceToLose(d, e.wounds);
    return prices.hit(e, d) * (k > 0.95 ? 0.2 : 1);
  });
  return v;
}

/** 15.08 Fire Overwatch offered as a window: only unmodified 6s hit. */
function overwatchValue(look: Look, prices: Prices, b: Body | undefined, e: Body, name: string): number {
  if (!b || !/overwatch/i.test(name) || !onTable(b) || !onTable(e) || e.owner === look.seat) return 0;
  const g = bodyGap(b, e) / PX;
  return g > 24 ? 0 : prices.hit(e, bestVolley(b, e, g, { sixes: true }).reduce((s, x) => addDamage(s, x.damage), NO_DAMAGE));
}

export function windowOptions(look: Look, d: Decision, by: string, fighting = false): Option[] {
  const prices = new Prices(look);
  if (d.kind === 'stratagem_window') {
    // the question can stay open while its offers change, so read them from the game itself
    const open = (getPendingStratagemWindow(look.rules.state) ?? d.data) as Dict;
    const id = String(open.window_id ?? '');
    const planned = new Set(((open.ctx?.planned_target_unit_ids ?? []) as unknown[]).map(String));
    const out = [step(look, by, 'no stratagem', [{ type: 'DECLINE_WINDOW_STRATAGEM', window_id: id, player: d.actingPlayer }])];
    const offered = new Set<string>();
    for (const o of (open.offers ?? []) as Dict[]) {
      // the game takes the answers to a card offered several times in the order it offers them
      if (offered.has(String(o.stratagem_id))) continue;
      offered.add(String(o.stratagem_id));
      const cost = Number(o.cp_cost ?? 1);
      for (const t of (o.targets ?? []) as Dict[]) {
        const uid = String(t.unit_id ?? '');
        const variants = ((t.variants ?? []) as Dict[]).length > 0 ? (t.variants as Dict[]) : [null];
        const others = ((t.secondary?.options ?? []) as Dict[]).slice(0, 6);
        for (const v of variants) for (const second of others.length > 0 ? others : [null]) {
          const text = `${String(o.effect_text ?? '')} ${v ? `${String(v.label ?? '')} ${String(v.effect_text ?? v.description ?? '')}` : ''}`;
          const price = v?.cp_cost !== undefined ? Number(v.cp_cost) : cost;
          const gain = useValue(look, prices, bodyOf(look, uid), text, fighting, planned) + (second && bodyOf(look, String(second.id)) ? overwatchValue(look, prices, bodyOf(look, uid), bodyOf(look, String(second.id))!, String(o.name)) : 0);
          const context: Dict = { ...(v ? { variant_id: String(v.id) } : {}), ...(second ? { secondary_id: String(second.id) } : {}) };
          // free abilities are used whenever they are offered; a ka'tah spends the unit's readiness, so it has to earn it
          const worth = price > 0 ? gain - price * prices.command() : o.kind === 'katah' ? gain - 0.0015 : 0.0004 + gain;
          out.push(step(look, by, `${String(o.name)}: ${bodyOf(look, uid)?.name ?? uid}`, [{ type: 'USE_WINDOW_STRATAGEM', window_id: id, stratagem_id: String(o.stratagem_id), target_unit_id: uid, context, player: d.actingPlayer }], look.world, worth));
        }
      }
    }
    return out;
  }
  if (d.kind === 'reactive_stratagem') {
    const out = [step(look, by, 'no stratagem', [{ type: 'DECLINE_REACTIVE_STRATAGEM', player: d.actingPlayer }])];
    const hit = ((d.data.target_unit_ids ?? []) as unknown[]).map(String);
    for (const o of (d.data.available_stratagems ?? []) as Dict[]) {
      const s = (o.stratagem ?? o) as Dict;
      const ids = ((o.eligible_units ?? hit) as (Dict | string)[]).map((u) => (typeof u === 'string' ? u : String(u.unit_id)));
      for (const uid of ids) {
        const text = String(s.effect_text ?? s.description ?? '');
        out.push(step(look, by, `${String(s.name ?? s.id)}: ${bodyOf(look, uid)?.name ?? uid}`, [{ type: 'USE_REACTIVE_STRATAGEM', stratagem_id: String(s.id ?? s.stratagem_id), target_unit_id: uid, player: d.actingPlayer }], look.world, useValue(look, prices, bodyOf(look, uid), text, false) - Number(s.cp_cost ?? 1) * prices.command()));
      }
    }
    return out;
  }
  // 05.04: the engine allocates in the order the rules ask for; there is nothing to choose that it does not
  if (d.kind === 'saves') return [step(look, by, 'roll the saves', [{ type: 'ALLOCATE_SAVES', payload: {}, player: d.actingPlayer }])];
  if (d.kind === 'command_reroll') return [step(look, by, 'keep the roll', [{ type: 'DECLINE_COMMAND_REROLL', actor_unit_id: String(d.data.unit_id ?? ''), unit_id: String(d.data.unit_id ?? ''), player: d.actingPlayer }])];
  if (d.kind === 'ability_reroll') {
    // free re-roll of a charge roll: take it when the roll reaches nobody
    const id = String(d.data.unit_id ?? '');
    const b = bodyOf(look, id);
    const rolled = Number((d.data.roll_context as Dict)?.total ?? (d.data.roll_context as Dict)?.roll_total ?? 7);
    const near = b ? Math.min(...side(look.world, other(look.seat)).filter(onTable).map((e) => bodyGap(b, e) / PX)) : 0;
    const short = near - 1 > rolled;
    return [
      step(look, by, 'keep the roll', [{ type: 'DECLINE_ABILITY_REROLL', actor_unit_id: id, player: d.actingPlayer }], look.world, short ? 0 : 0.001),
      step(look, by, 're-roll (free)', [{ type: 'USE_ABILITY_REROLL', actor_unit_id: id, player: d.actingPlayer }], look.world, short ? 0.001 : 0),
    ];
  }
  return [];
}

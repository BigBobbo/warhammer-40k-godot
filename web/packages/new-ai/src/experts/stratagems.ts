// Stratagem and ability windows (15.xx). Each phase expert weighs its own windows, "with" against
// "without", using this shared estimate of what the card's text does. A shared tool, not an expert.
import type { Decision } from '@w40k/net';
import { chanceToLose } from '../facts/attack.ts';
import { PX } from '../facts/geometry.ts';
import { bodyGap, brawl, hidden, volley } from '../facts/threat.ts';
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
function useValue(look: Look, prices: Prices, b: Body | undefined, text: string, fighting: boolean): number {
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
    const d = between(b, e);
    const k = chanceToLose(d, e.wounds);
    return prices.hit(e, d) * (k > 0.95 ? 0.2 : 1);
  });
  return v;
}

export function windowOptions(look: Look, d: Decision, by: string, fighting = false): Option[] {
  const prices = new Prices(look);
  if (d.kind === 'stratagem_window') {
    const id = String(d.data.window_id ?? '');
    const out = [step(look, by, 'no stratagem', [{ type: 'DECLINE_WINDOW_STRATAGEM', window_id: id, player: d.actingPlayer }])];
    for (const o of (d.data.offers ?? []) as Dict[]) {
      const cost = Number(o.cp_cost ?? 1);
      for (const t of (o.targets ?? []) as Dict[]) {
        const uid = String(t.unit_id ?? '');
        const variants = ((t.variants ?? []) as Dict[]).length > 0 ? (t.variants as Dict[]) : [null];
        for (const v of variants) {
          const text = `${String(o.effect_text ?? '')} ${v ? `${String(v.label ?? '')} ${String(v.effect_text ?? v.description ?? '')}` : ''}`;
          const price = v?.cp_cost !== undefined ? Number(v.cp_cost) : cost;
          const gain = useValue(look, prices, bodyOf(look, uid), text, fighting);
          const context: Dict = v ? { variant_id: String(v.variant_id ?? v.id ?? '') } : {};
          // free abilities are used whenever they are offered
          const worth = price === 0 ? 0.0004 + gain : gain - price * prices.command();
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

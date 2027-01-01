// The command expert (assumption A1: a small one): battle-shock, the Waaagh!, command points and
// mission cards, in the Command phase and at the end of the turn.
import type { Decision } from '@w40k/net';
import { Phase } from '@w40k/engine/state';
import { twoD6 } from '../facts/dice.ts';
import { dist, PX } from '../facts/geometry.ts';
import { bodyGap } from '../facts/threat.ts';
import { centre, has, isAircraft, onTable, side, withBodies } from '../facts/world.ts';
import type { Body } from '../facts/world.ts';
import { controller } from '../judge/index.ts';
import { cardValue } from '../judge/cards.ts';
import { other } from '../position.ts';
import type { Dict, Seat } from '../position.ts';
import { enemies, mine, Prices, step } from './shared.ts';
import { windowOptions } from './stratagems.ts';
import type { Expert, Look, Option } from './types.ts';

const NAME = 'command';
/** What a fresh card is worth on average, in VP. */
const FRESH = 2.3;

export const commandExpert: Expert = {
  name: NAME,
  suggest(look) { return look.world.phase === Phase.SCORING ? endOfTurn(look) : start(look); },
  answer(look, d) {
    switch (d.kind) {
      case 'command_reroll': return shockReroll(look, d);
      case 'secondary_interaction': return interaction(look, d);
      case 'card_action': return cardAction(look, d);
      case 'coherency_removal': return stragglers(look, d);
      case 'end_turn_redeploy': return withdraw(look, d);
      default: return windowOptions(look, d, NAME);
    }
  },
};

const chance = (look: Look, vp: number): number => look.judge.winChance(look.world, look.seat, vp) - look.judge.winChance(look.world, look.seat);
const say = (look: Look, a: Dict): Dict => { const { description: _d, ...rest } = a; return { ...rest, player: rest.player ?? look.seat }; };

function start(look: Look): Option[] {
  const prices = new Prices(look);
  const out: Option[] = [];
  const swaps: Option[] = [];
  const cards = look.world.cards[look.seat];
  for (const a of look.offers) {
    const b = look.world.bodies.get(String(a.unit_id ?? a.target_unit_id ?? ''));
    switch (a.type) {
      case 'BATTLE_SHOCK_TEST': out.push(step(look, NAME, `battle-shock test: ${b?.name}`, [say(look, a)], look.world, 0.0002)); break;
      case 'USE_STRATAGEM': if (b) out.push(step(look, NAME, `Insane Bravery: ${b.name}`, [say(look, a)], look.world, failing(look, b) * shockCost(look, prices, b) - prices.command())); break;
      case 'REPLACE_SECONDARY_MISSION':
      case 'USE_NEW_ORDERS': {
        const hope = cardHope(look, cards[Number(a.mission_index)]);
        swaps.push(step(look, NAME, 'swap a hopeless card', [say(look, a)], look.world, chance(look, FRESH - hope) - prices.command() - 0.002));
        break;
      }
      case 'CALL_WAAAGH': out.push(step(look, NAME, 'Waaagh!', [say(look, a)], look.world, waaagh(look))); break;
      case 'PLANT_WAAAGH_BANNER': out.push(step(look, NAME, 'plant the banner', [say(look, a)], look.world, 0.0005)); break;
      case 'END_COMMAND': out.push(step(look, NAME, 'command phase done', [say(look, a)])); break;
      default: out.push(plain(look, prices, a)); break;
    }
  }
  // the swap is the end of the Command phase ("At the end of your Command phase, you can spend 1CP ..."): nothing else can follow it
  const waits = out.some((o) => o.actions[0]!.type !== 'END_COMMAND' && (o.outcomes[0]!.bonus ?? 0) >= 0);
  return waits ? out : [...out, ...swaps];
}

/**
 * An offer nobody here has thought about: nothing on the table changes, and its command points are spent. So a free one (a
 * Combat Doctrine, which only ever allows a unit more) is taken before the phase ends, and one that costs points is not.
 */
function plain(look: Look, prices: Prices, a: Dict): Option {
  const cost = Number(/\((\d+) CP\b/.exec(String(a.description))?.[1] ?? 0);
  return step(look, NAME, String(a.description ?? a.type), [say(look, a)], look.world, -cost * prices.command());
}

const leadership = (look: Look, b: Body): number => Number(((look.rules.state.units as Dict)[b.id] as Dict).meta?.stats?.leadership ?? 7);
const failing = (look: Look, b: Body): number => 1 - twoD6(leadership(look, b));
/** 01.09: a battle-shocked unit controls nothing. */
function shockCost(look: Look, prices: Prices, b: Body): number {
  return prices.now - look.judge.winChance(withBodies(look.world, [[b.id, { ...b, shocked: true, oc: 0 }]]), look.seat);
}

function shockReroll(look: Look, d: Decision): Option[] {
  const prices = new Prices(look);
  const id = String(d.data.unit_id ?? '');
  const b = look.world.bodies.get(id);
  const v = b ? (1 - failing(look, b)) * shockCost(look, prices, b) - prices.command() : -1;
  const act = (type: string): Dict => ({ type, unit_id: id, actor_unit_id: id, player: d.actingPlayer });
  return [step(look, NAME, 'accept the roll', [act('DECLINE_COMMAND_REROLL')]), step(look, NAME, 'Command Re-roll', [act('USE_COMMAND_REROLL')], look.world, v)];
}

/** Call the Waaagh! in the turn when most of the army can charge because of it. */
function waaagh(look: Look): number {
  const foes = enemies(look).filter((e) => !isAircraft(e));
  let ready = 0;
  let all = 0;
  for (const b of mine(look)) {
    if (isAircraft(b) || b.stats.melee.length === 0 || b.where === 'reserves') continue;
    const at = b.where === 'embarked' && b.inside ? look.world.bodies.get(b.inside) : b;
    if (!at || !onTable(at)) continue;
    all += b.stats.points;
    const g = Math.min(...foes.map((e) => bodyGap(at, e))) / PX;
    ready += b.stats.points * twoD6(g - b.stats.move - 3.5 - 1);
  }
  const share = all > 0 ? ready / all : 0;
  const need = look.world.round <= 1 ? 0.55 : look.world.round === 2 ? 0.35 : 0.2;
  return share >= need ? 0.03 : look.world.round >= 4 ? 0.01 : -0.01;
}

// ── mission cards ───────────────────────────────────────────────────────

/** How many points a card is likely to bring from here. */
export function cardHope(look: Look, card: Dict | undefined): number {
  if (!card) return FRESH;
  const { world, seat } = look;
  const now = world.table.objectives.map((o) => controller(world, o));
  const already = cardValue(card, { ...world, turn: seat }, seat, now);
  if (already > 0) return already;
  const foes = side(world, other(seat));
  switch (String(card.id)) {
    case 'assassination': return foes.some((e) => has(e, 'CHARACTER')) ? 1.8 : 0;
    case 'bring_it_down': return foes.some((e) => has(e, 'MONSTER') || has(e, 'VEHICLE')) ? 2.2 : 0;
    case 'behind_enemy_lines': return mine(look).some((b) => onTable(b) && world.table.toEnemyZone(centre(b), seat) < 14 * PX) ? 2 : 0.9;
    case 'defend_stronghold': return 2.5;
    default: return 1.9;
  }
}

function endOfTurn(look: Look): Option[] {
  const prices = new Prices(look);
  const out: Option[] = [];
  const cards = look.world.cards[look.seat];
  for (const a of look.offers) {
    if (a.type === 'END_SCORING') out.push(step(look, NAME, 'end the turn', [say(look, a)]));
    // a card held on purpose stays held: taking it back would undo the command model's choice in its play-outs (this expert itself never holds)
    else if (a.type === 'HOLD_SECONDARY' && a.hold !== false) {
      // the card keeps its points back this turn; that it may bring more later is not foreseen here, so it is seen but not chosen
      const card = cards.find((c) => c.id === a.mission_id);
      const vp = Number(card?.pending_score_vp ?? 0);
      out.push(step(look, NAME, `hold ${String(card?.name)}`, [say(look, a)], look.world, chance(look, -vp) - 0.001));
    }
    else if (a.type === 'DISCARD_SECONDARY') {
      const card = cards[Number(a.mission_index)];
      const now = look.world.table.objectives.map((o) => controller(look.world, o));
      // it scores as the turn ends: by our own count, or its points are already waiting to be booked (throwing it away loses them)
      if (!card || Number(card.pending_score_vp ?? 0) > 0 || cardValue(card, look.world, look.seat, now) > 0) continue;
      const cp = String(a.description).includes('gain 1 CP') ? prices.command() : 0;
      out.push(step(look, NAME, `discard ${String(card.name)}`, [say(look, a)], look.world, cp + chance(look, 0.4 * (FRESH - cardHope(look, card))) - 0.002));
    }
  }
  return out;
}

function interaction(look: Look, d: Decision): Option[] {
  const { world, seat } = look;
  const { table } = world;
  switch (String(d.data.interaction_type)) {
    case 'opponent_selects_objective': // we pick for them: the one they are least able to take
      return table.objectives.filter((o) => o.noMansLand).map((o) => {
        const away = Math.min(...enemies(look).map((e) => dist(centre(e), o.at)), 60 * PX) - Math.min(...mine(look).filter(onTable).map((b) => dist(centre(b), o.at)), 60 * PX);
        return step(look, NAME, `they must take ${o.id}`, [{ type: 'RESOLVE_TEMPTING_TARGET', objective_id: o.id, player: d.actingPlayer }], world, away / (PX * 10000));
      });
    case 'opponent_selects_units': { // name our hardest units to kill
      const tough = mine(look).filter(onTable).sort((a, b) => b.wounds * b.stats.toughness - a.wounds * a.stats.toughness);
      return [step(look, NAME, 'mark our toughest units', [{ type: 'RESOLVE_MARKED_FOR_DEATH', alpha_targets: tough.slice(0, 3).map((b) => b.id), gamma_target: tough[3]?.id ?? '', player: d.actingPlayer }])];
    }
    case 'drawer_selects_unit':
      return mine(look).filter(onTable).map((b) => step(look, NAME, `beacon: ${b.name}`, [{ type: 'RESOLVE_BEACON_UNIT', unit_id: b.id, player: d.actingPlayer }], world, -table.toEnemyZone(centre(b), seat as Seat) / (PX * 10000)));
    default: return [];
  }
}

function cardAction(look: Look, d: Decision): Option[] {
  const ids = ((d.data.targets ?? []) as Dict[]).map((t) => String(t.id));
  // what the card itself would pick comes first: as many objectives as its units can consecrate, the marker to lose first
  const best = ((d.data.default_selected ?? []) as unknown[]).map(String);
  const targets = [...best, ...ids.filter((id) => !best.includes(id))];
  const max = d.data.mode === 'multi' ? Number(d.data.max_picks ?? best.length) || 1 : 1;
  const act = (type: string, more: Dict = {}): Dict => ({ type, player: d.actingPlayer, ...more });
  const out = [step(look, NAME, 'no card action', [act('SKIP_CARD_ACTION')], look.world, -0.001)];
  if (targets.length > 0) for (const n of new Set([Math.min(max, targets.length), 1])) out.push(step(look, NAME, 'card action', [act('RESOLVE_CARD_ACTION', { targets: targets.slice(0, n) })], look.world, n * 0.001));
  return out;
}

/** 03.03: remove the model that is worth least and out of coherency. */
function stragglers(look: Look, d: Decision): Option[] {
  const out: Option[] = [];
  // the question lists who was out of coherency when it was asked; after each model removed the game counts again
  const now = ((look.rules.state.phase_state as Dict)?.scoring?._coherency_removal_pending ?? d.data.pending ?? []) as Dict[];
  for (const p of now.filter((x) => Number(x.player ?? d.actingPlayer) === d.actingPlayer)) for (const m of (p.offenders ?? []) as unknown[]) out.push(step(look, NAME, 'remove a straggler (03.03)', [{ type: 'REMOVE_MODEL_FOR_COHERENCY', unit_id: p.unit_id, model_id: String(m), player: d.actingPlayer }], look.world, 0));
  return out;
}

/** A unit that may leave the table at the end of the turn, to come back later. */
function withdraw(look: Look, d: Decision): Option[] {
  const id = String(d.data.unit_id ?? '');
  const b = look.world.bodies.get(id);
  const act = (type: string): Dict => ({ type, unit_id: id, player: d.actingPlayer });
  const out = [step(look, NAME, 'stay on the table', [act('DECLINE_END_TURN_REDEPLOY')])];
  if (b) out.push(step(look, NAME, `${b.name} leaves the table`, [act('END_TURN_REDEPLOY')], withBodies(look.world, [[id, { ...b, where: 'reserves' }]]), -0.004));
  return out;
}

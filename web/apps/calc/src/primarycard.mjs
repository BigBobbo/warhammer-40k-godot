// A primary mission card in words: when each part scores (End of your Command phase, End of your turn, End of the
// battle; which battle rounds) and what for. Built from the card's structured awards (primary-cards-data.mjs, from
// 40kdc-data), so the timing comes from the card itself, not from a summary.
import { PRIMARY_CARDS } from './data/primary-cards-data.mjs';

const BY_NAME = new Map(PRIMARY_CARDS.map(c => [c.name, c]));
const words = (id) => String(id ?? '').replace(/-/g, ' ');
const title = (id) => words(id).replace(/\b\w/g, ch => ch.toUpperCase());
const nOrMore = (n, one, many) => (n > 1 ? `${n} or more ${many}` : `one or more ${many}`);
const range = (p, noun) => (p.count_max != null && p.count_max !== p.count_min ? `${p.count_min ?? 1}–${p.count_max} ${noun}` : p.count_max != null ? `${p.count_min === 1 ? 'exactly one' : `exactly ${p.count_min}`} ${p.count_min === 1 ? noun.replace(/s$/, '') : noun}` : nOrMore(p.count_min ?? 1, noun.replace(/s$/, ''), noun));

/** One condition in words ("you control more objectives than your opponent"). */
export function conditionText(w) {
  if (!w) return '';
  if (w.operator) return w.operands.map(conditionText).join(w.operator === 'or' ? ' or ' : ' and ');
  const p = w.parameters ?? {};
  switch (w.type) {
    case 'controls-objective':
      if (p.objective === 'opponent-home') return "you control your opponent's home objective";
      if (p.objective === 'your-home') return 'you control your home objective';
      if (p.objective_role) return `you control ${p.count_min > 1 ? `${p.count_min} or more ${p.objective_role} objectives` : `a${/^[aeiou]/.test(p.objective_role) ? 'n' : ''} ${p.objective_role} objective`}`;
      if (p.exclude === 'home') return `you control ${nOrMore(p.count_min ?? 1, 'objective', 'objectives')} other than your home objective`;
      return `you control ${nOrMore(p.count_min ?? 1, 'objective', 'objectives')}`;
    case 'objective-majority': return 'you control more objectives than your opponent';
    case 'new-objective-controlled': return 'you control an objective you did not control at the start of the turn';
    case 'action-completed': return `one of your units completed the ${title(p.action_id)} action this turn`;
    case 'units-destroyed': return 'one or more enemy units were destroyed this turn';
    case 'units-destroyed-comparison': return 'more enemy units were destroyed this turn than of your units in your opponent\'s last turn';
    case 'destroyed-while-on-objective':
      if (p.destroyer_on_objective) return 'one of your units on an objective destroyed an enemy unit';
      return `an enemy unit that started the turn on ${p.objective_role ? `a${/^[aeiou]/.test(p.objective_role) ? 'n' : ''} ${p.objective_role}` : 'an'} objective was destroyed`;
    case 'destroyed-in-tagged-terrain': return `an enemy unit that started the turn in a${p.tag ? ` ${p.tag}` : ''} terrain area was destroyed`;
    case 'unit-has-tag':
      if (p.window === 'left-battlefield-this-turn') return `a ${p.tag} enemy unit left the battlefield this turn`;
      return `an enemy unit was ${p.tag} this turn`;
    case 'objective-has-tag':
      if (p.objective === 'opponent-home') return `your opponent's home objective is ${p.tag}`;
      return `${range(p, 'objectives')} ${p.count_min === 1 && p.count_max === 1 ? 'is' : 'are'} ${p.tag}`;
    case 'operation-markers': {
      const whose = p.side === 'opponent' ? "your opponent's" : 'your';
      if (p.count_max === 0) return `none of ${whose} operation markers are on the battlefield`;
      if (p.within_range_of) return `one of ${whose} operation markers is within range of ${words(p.within_range_of).replace('opponent home objective', "your opponent's home objective")}`;
      if (p.friendly_unit_in_same_terrain_area) return `one of ${whose} operation markers is in a terrain area with one of your units and no enemy units`;
      return `${nOrMore(p.count_min ?? 1, 'operation marker', 'operation markers').replace('one or more', `one or more of ${whose}`).replace(/^(\d+) or more/, `$1 or more of ${whose}`)} are on the battlefield`;
    }
    case 'engagement-fronts': return `your units are in ${p.count_min} or more table quarters`;
    case 'territory-control': return `no enemy units are wholly within ${words(p.territory_ref)}`;
    default: return `${words(w.type)} ${Object.entries(p).map(([k, v]) => `${words(k)} ${words(v)}`).join(', ')}`.trim();
  }
}

const PER = {
  'controlled-objective': 'objective you control',
  'controlled-non-home-objective': 'objective you control other than your home objective',
  'controlled-objective-in-enemy-territory': 'objective you control in enemy territory',
  'objective-newly-controlled-this-turn': 'objective you took control of this turn',
  'enemy-unit-destroyed-this-turn': 'enemy unit destroyed this turn',
  'extract-intelligence-action-completed-this-turn': 'Extract Intelligence action completed this turn',
  'operation-marker-within-range-of-a-controlled-central-objective': 'operation marker within range of a central objective you control',
};

/** When an award scores: "End of your Command phase", "End of your turn", "End of either player's turn", "End of the battle". */
export function whenText(t) {
  if (t.timing === 'end-of-battle') return 'End of the battle';
  const who = t.player_turn === 'either' ? "either player's" : t.player_turn === 'opponent-turn' ? "your opponent's" : 'your';
  if (t.timing === 'end-of-phase') return `End of ${who} ${title(t.phase)} phase`;
  if (t.timing === 'start-of-turn') return `Start of ${who} turn`;
  return `End of ${who} turn`;
}
/** Which battle rounds: "" (every round), "battle round 1", "battle rounds 1–2", "from battle round 2". */
export function roundsText(br) {
  if (!br || (br.min == null && br.max == null)) return '';
  const lo = br.min ?? 1, hi = br.max ?? 5;
  if (lo === hi) return `battle round ${lo}`;
  if (hi >= 5) return `from battle round ${lo}`;
  return `battle rounds ${lo}–${hi}`;
}

/**
 * The card: { name, id, groups: [{ when, rounds, lines: [{ text, vp, alt, extra }] }], r5, text } in the order the card
 * scores (Command phase, end of turn, end of the battle), or null for a name that is no primary card.
 * r5: the card scores in the Command phase, which in battle round 5 is done at the end of the turn.
 */
export function primaryCard(name) {
  const c = BY_NAME.get(name);
  if (!c) return null;
  const ORDER = { 'end-of-phase': 0, 'end-of-turn': 1, 'end-of-battle': 2 };
  const groups = [];
  for (const a of c.awards) {
    const t = a.trigger ?? {}, when = whenText(t), rounds = roundsText(t.battle_round);
    let g = groups.find(x => x.when === when && x.rounds === rounds);
    if (!g) groups.push(g = { when, rounds, order: (ORDER[t.timing] ?? 1) * 10 + (t.battle_round?.min ?? 1), lines: [] });
    const cond = conditionText(a.when);
    const vp = a.vp_per != null ? `${a.vp_per} VP per ${PER[a.per] ?? words(a.per)}` : `${a.vp} VP`;
    // "per marker within range of a central objective you control" already says "if you control a central objective"
    const said = cond && vp.includes(cond.replace(/^you control (an? )?(.*)$/, '$2 you control'));
    const text = a.vp_per != null ? `${vp}${cond && !said ? ` if ${cond}` : ''}` : `${vp} if ${cond}`;
    g.lines.push({ text, vp: a.vp ?? a.vp_per, alt: a.exclusive_group ?? null, extra: !!a.cumulative });
  }
  groups.sort((a, b) => a.order - b.order);
  for (const g of groups) delete g.order;
  return { id: c.id, name: c.name, groups, r5: c.awards.some(a => a.trigger?.phase === 'command'), text: c.text };
}

/** The card as HTML (esc: the app's escaper). */
export function primaryCardHtml(name, esc, { id = '' } = {}) {
  const card = primaryCard(name);
  if (!card) return '';
  const groups = card.groups.map(g => {
    // an exclusive group scores one of its lines (the best): "or" before the others; a cumulative line adds on top: "and"
    const seen = new Set();
    const lines = g.lines.map(l => { const or = l.alt && seen.has(l.alt); if (l.alt) seen.add(l.alt); return `<li>${or ? '<span class="muted">or </span>' : l.extra ? '<span class="muted">and </span>' : ''}${esc(l.text)}</li>`; }).join('');
    return `<div class="pc-when" data-when="${esc(g.when)}"><b>${esc(g.when)}</b>${g.rounds ? ` <span class="muted">· ${esc(g.rounds)}</span>` : ''}<ul class="pc-lines">${lines}</ul></div>`;
  }).join('');
  return `<div class="pc-card"${id ? ` id="${id}"` : ''} data-card="${esc(card.id)}">
    ${groups}
    ${card.r5 ? '<div class="tiny muted">Battle round 5: what scores at the end of your Command phase is scored at the end of your turn instead.</div>' : ''}
    <details class="more"><summary class="tiny muted">How the card works</summary><div class="tiny">${esc(card.text)}</div></details>
  </div>`;
}

/**
 * (1.223.0) Each award of the card on its own, for the Score tab's checklist: [{ i, when, rounds, text, vp, per, alt,
 * extra, timing, phase, turn, min, max }] in the card's order (i: the award's index on the card). per: VP for each one
 * of something (tapped once for each), vp: what one tap adds.
 */
export function primaryAwards(name) {
  const c = BY_NAME.get(name);
  if (!c) return [];
  const card = primaryCard(name);
  const ORDER = { 'end-of-phase': 0, 'end-of-turn': 1, 'end-of-battle': 2 };
  return c.awards.map((a, i) => {
    const t = a.trigger ?? {};
    const cond = conditionText(a.when);
    const vp = a.vp_per ?? a.vp ?? 0;
    const said = a.vp_per != null && cond && `${a.vp_per} VP per ${PER[a.per] ?? words(a.per)}`.includes(cond.replace(/^you control (an? )?(.*)$/, '$2 you control'));
    const text = a.vp_per != null ? `${a.vp_per} VP per ${PER[a.per] ?? words(a.per)}${cond && !said ? ` if ${cond}` : ''}` : `${a.vp} VP if ${cond}`;
    return { i, when: whenText(t), rounds: roundsText(t.battle_round), text, vp, per: a.vp_per != null, alt: a.exclusive_group ?? null, extra: !!a.cumulative,
      timing: t.timing ?? 'end-of-turn', phase: t.phase ?? null, turn: t.player_turn ?? 'your-turn', min: t.battle_round?.min ?? 1, max: t.battle_round?.max ?? 5,
      order: (ORDER[t.timing] ?? 1) * 10 + i, r5: !!card?.r5 };
  }).sort((a, b) => a.order - b.order);
}

/**
 * (1.223.0) The awards that can score in this turn for a player: battle round `round`, `mine` = it is that player's turn.
 * End-of-battle awards are offered in the last battle round. -> primaryAwards() entries
 */
export function awardsNow(name, round, mine, rounds = 5) {
  return primaryAwards(name).filter((a) => {
    if (a.timing === 'end-of-battle') return round >= rounds;
    if (round < a.min || round > a.max) return false;
    return a.turn === 'either' || (a.turn === 'opponent-turn' ? !mine : mine);
  });
}

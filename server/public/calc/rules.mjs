// Rules-text parsing for the combat calculator: turns 11th edition ability /
// stratagem wording into engine modifier patches plus the conditions under
// which they apply. Pure module (no dataset) so it is unit-tested on real
// codex texts (tests/calc-rules.test.mjs).
//
// The 11e codex wording is regular:
//   "This unit's melee attacks have +1 to hit rolls."
//   "If this unit made a charge move this turn, this unit's melee attacks have: • +1 S. • +1 D."
//   "Your unit's melee attacks have [Lethal Hits]."
//   "This unit's attacks have [Lethal Hits: non-MONSTER/VEHICLE]."
//   "Attacks that target this unit have -1 to wound rolls."
//   "Attacks made by friendly Blood Claws/Thunderwolf Cavalry/Wulfen units have [Lethal Hits: Character/Monster/Vehicle]."
//   "Friendly Adeptus Astartes Dreadnought units can re-roll hit rolls of 1."      (detachment rules)
// Anything the parser cannot recognise is still listed (text only) so the
// player can set it with the manual modifiers.

const AP = /['’]/; // apostrophes come in both shapes
const norm = (t) => String(t ?? '').replace(/\s+/g, ' ').replace(/[‘’]/g, '’').replace(/[‐‑]/g, '-').replace(/\b((?:Hit|Wound|Damage) rolls? of) l\b/gi, '$1 1').trim();   // ("of l": a misprint of "of 1")   // (U+2010 / U+2011 hyphens: "‐1 to hit rolls")

// "• X. • Or: Y" — a choice; the calculator models the first option.
function firstOption(t) {
  const i = t.search(/•\s*Or:|\bOr:\s/);
  return i >= 0 ? t.slice(0, i) : t;
}

function phasesOf(t) {
  const melee = /\bmelee (?:[A-Z][\w’-]* )?(attacks?|weapons?)\b/i.test(t) || /\b(?:in|during|of|or) (?:the|your|any) fight phase\b/i.test(t) || /\bselected to (?:shoot or )?fight\b|\bhas fought\b/i.test(t);
  const ranged = /\branged (?:[A-Z][\w’-]* )?(attacks?|weapons?)\b/i.test(t) || /\b(?:in|during|of|or) (?:the|your|any) shooting phase\b/i.test(t) || /\bselected to shoot\b|\bhas shot\b/i.test(t);
  if (melee && !ranged) return ['fight'];
  if (ranged && !melee) return ['shooting'];
  return ['shooting', 'fight'];
}

function kwList(phrase) {
  return String(phrase ?? '').replace(/\bMONSTER of VEHICLE\b/i, 'MONSTER or VEHICLE')      // a misprint in the source
    .split(/\/|,|\s+or\s+|\s+and\s+|\s+and\/or\s+/i).map(s => s.trim().toUpperCase()).filter(Boolean);
}
// "MONSTERS and VEHICLES" names the keywords MONSTER and VEHICLE
const hasKw = (set, k) => set.has(k) || (k.endsWith('S') && set.has(k.slice(0, -1)));

// A rule that is USED rather than always there: once a text says so, all that follows in it is part of the use.
// ("In your Shooting phase, when this unit is selected to shoot, you can use this ability. If you do, ...", "select one
// enemy unit ...", a list to choose from, a roll to make.)
// A list to choose from ("select one of the following ...", "... listed below"): every entry after it, to the end of
// the text, is one to switch on. Any other use ("you can use this ability. If you do, ...", "roll one D6") reaches as
// far as its paragraph: the next paragraph of a detachment rule is a rule of its own.
export const MENU = /\b(?:select|choose)\b[^.]*\b(?:of the following|from the list|below)\b|\bone of the following\b|\b(?:listed|list|see|shown|described) below\b|\bto activate\b|\bthe relevant rule/i;
export const ACTIVATION = /\byou can use this ability\b|\bif you do\b|\byou can (?:select|spend|choose|make|pledge)\b|\b(?:select|choose) (?:one|two|either|which|up to|any|a number)\b|\bmust (?:select|first take|pledge)\b|\bone of the following\b|\b(?:listed|list|see|shown|described) below\b|\bto activate\b|\bthe relevant rule|\bmake a leadership roll\b|\btakes? a (?:leadership|battle-shock) test\b|\broll (?:one|a|an|two|three|\d+)? ?(?:D6|D3|dice)\b|\bis active\b|\bduring the (?:first|second|third|fourth|fifth)\b|\bonce per (?:battle|turn|battle round|phase)\b/i;

// ---------------------------------------------------------------------------
// Conditions

const KNOWN_CONDITIONS = [
  [/if (this|your|that) (unit|model) made a charge move this turn,?|if it made a charge move this turn,?|that made a charge move this turn|if (this|your) (unit|model) charged this turn,?|in a turn (in which )?(this|your) (unit|model) made a charge move,?:?/gi, (c) => { c.charged = true; }],
  [/if (this|your) (unit|model) remained stationary this turn,?|that remained stationary this turn|in a turn (in which )?(this|your) (unit|model) remained stationary,?:?/gi, (c) => { c.stationary = true; }],
  [/within half range/gi, (c) => { c.halfRange = true; }],
  [/while this model is (leading a unit|attached to a unit),?/gi, (c) => { c.leading = true; }],
];

// what is left of a clause once the understood conditions are taken out must not still read as a condition
const UNKNOWN_CONDITION = /\b(if|while|whilst|when|each time|you can|select(?:ed)?|within \d|within range|once per|at the start|at the end|in your|in the (shooting|fight|command|movement|charge) phase|in a turn|this turn|this phase|below half|at or below|starting strength|visible|quarry|terrain|ingress|set up|doctrine|objective|battle-shocked|psychic roll|roll one d\d|roll one dice|first time|unless|instead|already|after|until|engaged|engagement range|closest|destroyed|greater than|or more|or less|more than \d|toughness|characteristic of \d|spend|on a critical|scores? a critical (?:hit|wound),|for each|does not have|did not|has not|is not|are not|during|that (?:is|are|has|have|was|were|does|did)|that targets? (?:that|those|the selected|the same|its|their|your|one of)|your army’s|containing \d)\b/i;

/**
 * Pull the recognised conditions out of `t`; flags `unknown` when other
 * situational wording remains (those rules start switched off).
 */
export function parseConditions(text) {
  let t = norm(text).replace(/\(Duration:[^)]*\)/gi, '');
  const c = { targetKw: [], targetNotKw: [], selfKw: [], selfAny: [], unknown: false };
  // the stock duration of a stratagem's or rule's effect is not a situation
  t = t.replace(/,?\s*\buntil the end of the (?:phase|turn),?\s*/gi, ' ');
  // "When a friendly ADEPTUS CUSTODES unit is selected to attack, that unit's attacks can ...": a rule for those units
  t = t.replace(/\b[Ww]hen a friendly ([A-Z][A-Za-z’' /-]*?) unit(?: \(excluding ([^)]+?) units?\))? is selected to (?:attack|shoot|fight|shoot or fight),?/, (_, a, ex) => {
    c.selfAny.push(...String(a).split('/').map(x => x.trim().toUpperCase()).filter(Boolean));
    if (ex) (c.selfNotKw ??= []).push(...kwList(ex));
    return ' ';
  });
  t = t.replace(/\b[Ee]ach time such (?:a |an )?(?:unit|model) is selected to (?:attack|shoot|fight|shoot or fight),?/, ' ');
  // "If your unit is a Kâhl, Einhyr Hearthguard or Ûthar the Destined unit, ...": for those units
  // (a narrower "for": it takes the place of the units the sentence opened with)
  let narrow = null;
  t = t.replace(/\b[Ii]f (?:your|this|that) unit is an? ([A-ZÀ-Ý][^.]*?) unit,/, (_, a) => { narrow = String(a).split(/\/|,\s*|\s+or\s+/i).map(x => x.trim().toUpperCase()).filter(Boolean); return ' '; });
  // "While a NECRONS CHARACTER model is leading this unit, ...": while such a leader is attached
  t = t.replace(/\b[Ww]hile (?:an? |one or more )?([A-Za-z’' -]+?)(?: models?| units?)? (?:is|are) leading (?:this|that|your) unit,?/, (_, a) => { c.ledBy = a.trim().toUpperCase(); return ' '; });
  // "Attacks made by friendly Blood Claws/Thunderwolf Cavalry/Wulfen units have ..." and
  // "Friendly Adeptus Astartes Dreadnought units can ..." - a rule for the units named: any one of the
  // "/" alternatives, each of which may be several keywords (see phraseInKeywords)
  t = t.replace(/\battacks made by (?:friendly )?([A-Za-z’' /-]+?) units?\b|^\s*friendly ([A-Za-z’' /-]+?) units(?=’? (?:can|have|gain|melee|ranged|attacks)\b)/i, (_, a, b) => {
    c.selfAny.push(...String(a ?? b).split('/').map(s => s.trim().toUpperCase()).filter(Boolean));
    return ' attacks ';
  });
  // "Friendly ADEPTUS ASTARTES VEHICLE units' (excluding WALKER units) ranged attacks can: ..."
  t = t.replace(/^\s*friendly ([A-Za-z’' /-]+?) units’? \(excluding ([^)]+?) units?\)(?= (?:can|have|gain|melee|ranged|attacks)\b)/i, (_, a, ex) => {
    c.selfAny.push(...String(a).split('/').map(s => s.trim().toUpperCase()).filter(Boolean));
    (c.selfNotKw ??= []).push(...kwList(ex));
    return ' attacks ';
  });
  // "If a friendly ORKS INFANTRY unit made a charge move this turn, that unit's melee attacks have ..."
  t = t.replace(/\b[Ii]f a friendly ([A-Z][A-Za-z’' /-]*?) unit made a charge move this turn,?/, (_, a) => { c.selfAny.push(...String(a).split('/').map(s => s.trim().toUpperCase()).filter(Boolean)); c.charged = true; return ' '; });
  // "weapons equipped by friendly NECRONS models (excluding DESTROYER CULT, Monster and Titanic models)"
  t = t.replace(/\b((?:melee |ranged )?weapons) equipped by friendly ([A-Z][A-Za-z’' ,/-]*?) (?:models|units)(?: \(excluding ([^)]+?) (?:units?|models?)\))?(?= |$|,|\.)/, (_, w, a, ex) => {
    c.selfAny.push(...String(a).split(/\/|,\s*|\s+(?:and|or)\s+/i).map(x => x.trim().toUpperCase()).filter(Boolean));
    if (ex) (c.selfNotKw ??= []).push(...kwList(ex));
    return ` ${w} `;
  });
  // "Each time a NECRONS model (excluding MONSTER models) from your army makes an attack ...", "Each time a model in a
  // Regiment unit from your army makes ...", "Weapons equipped by Harlequins Mounted and Harlequins Vehicle models from
  // your army have ...": a rule for the models named
  const named = (list) => String(list).split(/\/|,\s*|\s+(?:and|or)\s+/i).map(x => x.trim().toUpperCase()).filter(Boolean);
  t = t.replace(/\b[Ee]ach time an? (?:model in an? )?([A-Z][A-Za-z’' ,/-]*?) (?:model|unit)(?: \(excluding ([^)]+?) (?:units?|models?)\))? from your army makes an? (melee |ranged )?attack,?/, (_, a, ex, kind) => {
    c.selfAny.push(...named(a));
    if (ex) (c.selfNotKw ??= []).push(...kwList(ex));
    return ` ${kind ?? ''}attacks `;
  });
  t = t.replace(/\b((?:melee |ranged )?weapons) equipped by ([A-Z][A-Za-z’' ,/-]*?) (?:models|units)(?: \(excluding ([^)]+?) (?:units?|models?)\))? from your army\b/i, (_, w, a, ex) => {
    c.selfAny.push(...named(a));
    if (ex) (c.selfNotKw ??= []).push(...kwList(ex));
    return ` ${w} `;
  });
  // an aura: "While a friendly X unit is within 6" of this model, each time a model in that unit makes an attack, ..."
  // - for the units named, this one too when it has the keywords (22.01: always within range of its own aura)
  t = t.replace(/\bwhile a friendly ([A-Za-z’' /-]+?) (?:unit|model)(?: \(excluding ([^)]+?) (?:units?|models?)\))? is (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer),?(?: each time a model in that unit makes an? (melee |ranged )?attack,?)?|\bfriendly ([A-Za-z’' /-]+?) (?:units|models)(?: \(excluding ([^)]+?) (?:units?|models?)\))? (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer)\b/i, (_, a, ex1, kind, b, ex2) => {
    c.selfAny.push(...String(a ?? b).split(/\/|\s+or\s+/i).map(s => s.trim().toUpperCase()).filter(Boolean));
    const ex = ex1 ?? ex2;
    if (ex) (c.selfNotKw ??= []).push(...kwList(ex));
    c.aura = true;
    return ` ${kind ?? ''}attacks `;
  });
  // "If the unit has the ORKS keyword, ..." — the attacker's own keywords
  t = t.replace(/if (?:the|this|your) unit has the ([A-Za-z’' -]+?) keyword,?/gi, (_, k) => { c.selfKw.push(k.trim().toUpperCase()); return ' '; });
  t = t.replace(/for the rest of the battle,?/gi, ' ');
  // situation the player can tick (chips on the attacker card)
  const take = (re, fn) => { t = t.replace(re, (...a) => { fn(...a); return ' '; }); };
  take(/(?:if|while) (?:this|your) unit is within range of (?:an|one or more) objectives?(?: markers?)?,?|(?:if|while) (?:this|your) unit (?:controls|is on) an objective(?: marker)?,?/gi, () => { c.onObjective = true; });
  take(/if the (\w+) doctrine is active for (?:this|your) unit,?/gi, (_, d) => { c.doctrine = d.toLowerCase(); });
  take(/that targets? an? (?:enemy )?unit (?:that is )?not below half-strength/gi, () => { c.targetNotBelowHalf = true; });
  // the target's Toughness: "a unit that has no models with a T of 7+", "a unit with a T greater than this unit's T"
  take(/that targets? an? (?:enemy )?unit that has no models with a T(?:oughness)?(?: characteristic)? of (\d+)\+/gi, (_, n) => { c.targetTBelow = Number(n); });
  take(/that targets? an? (?:enemy )?unit with a T(?:oughness)?(?: characteristic)? (?:that is )?greater than (?:this|your) (?:unit|model)’s(?: T(?:oughness)?(?: characteristic)?)?/gi, () => { c.targetTGreater = true; });
  take(/that targets? an? (?:enemy )?unit (?:that is )?(?:at or )?below (?:its )?half-strength|if (?:that enemy unit|the target) is (?:at or )?below half-strength,?/gi, () => { c.targetBelowHalf = true; });
  take(/that targets? an? (?:enemy )?unit that is battle-shocked|that targets? an? (?:enemy )?battle-shocked unit|if (?:that enemy unit|the target) is battle-shocked,?/gi, () => { c.targetShocked = true; });
  take(/that targets? an? (?:enemy )?unit within (\d+)"(?: of (?:this|your) (?:unit|model))?/gi, (_, n) => { c.within = Number(n); });
  // "If the target of those attacks does not have IMPERIUM/CHAOS, ...", "if that attack targets a FORTIFICATION, ..."
  take(/\b[Ii]f the target(?: of (?:those|that) attacks?)? does not have (?:the )?([A-Z][A-Z’' /-]*[A-Z])(?: keywords?)?,?/g, (_, k) => { c.targetNotKw.push(...kwList(k)); });
  take(/\b[Ii]f (?:that attack targets|the target(?: of that attack)? is|that target is) an? ((?:[A-Z]{2,}[A-Z’'-]*)(?:(?: or | and |\/)(?:[A-Z]{2,}[A-Z’'-]*))*)(?: units?| models?)?,?/g, (_, k) => { c.targetKw.push(...kwList(k)); });
  // "attacks that target this unit's slayer's oath / its prey": a target named in play
  if (/that targets? (?:this|your) (?:unit|model)’s [a-z]/.test(t)) c.unknown = true;
  // "that targets a unit that can FLY" / "that cannot FLY"
  take(/(?:that targets?|against) an? (?:enemy )?(?:unit|model) that can FLY/gi, () => { c.targetKw.push('FLY'); });
  take(/(?:that targets?|against) an? (?:enemy )?(?:unit|model) that cannot FLY/gi, () => { c.targetNotKw.push('FLY'); });
  // "(excluding attacks that target MONSTERS and VEHICLES)", "(excluding units that can FLY)"
  take(/\(excluding attacks that target ([^)]+?)(?: units?)?\)/gi, (_, k) => { c.targetNotKw.push(...kwList(k)); });
  take(/\(excluding units that can FLY\)/gi, () => { c.targetNotKw.push('FLY'); });
  t = t.replace(/,? instead of only (?:on )?a 6\b/gi, ' ');
  // the attacking unit's own strength (1.212.0). "While a friendly ADEPTUS CUSTODES DREADNOUGHT unit is below starting
  // strength, that unit's attacks can ...": for those units, on their own strength (Might of the Moritoi)
  take(/while a friendly ([A-Za-z’' /-]+?) unit is (?:at or )?below (?:its )?half-strength,? that unit’s/gi, (_, k) => { c.selfAny.push(k.trim().toUpperCase()); c.selfBelowHalf = true; });
  take(/while a friendly ([A-Za-z’' /-]+?) unit is below (?:its )?starting strength,? that unit’s/gi, (_, k) => { c.selfAny.push(k.trim().toUpperCase()); c.selfBelowStart = true; });
  take(/while (?:this|your) unit is below (?:its )?starting strength,?/gi, () => { c.selfBelowStart = true; });
  take(/while (?:this|your) unit is (?:at or )?below half-strength,?/gi, () => { c.selfBelowHalf = true; });
  take(/if (?:this|your|that) unit made an ingress move this turn,?|in a turn (?:in which )?(?:this|your) (?:unit|model) was set up on the battlefield,?:?|if (?:this|your) (?:unit|model) was set up on the battlefield this turn,?/gi, () => { c.ingress = true; });
  take(/if (?:this|your) unit is not battle-shocked,?/gi, () => {}); // assumed (the usual case)
  // "In the Fight phase, ..." is a phase restriction (phasesOf handles it), not a situation
  take(/\b(?:in|during) (?:the|your) (fight|shooting) phase,?/gi, () => {});
  t = t.replace(/\bvisible\b/gi, ' '); // attacks need visibility anyway
  for (const [re, set] of KNOWN_CONDITIONS) {
    if (re.test(t)) { set(c); t = t.replace(re, ' '); }
    re.lastIndex = 0;
  }
  // "...attacks that target a MONSTER/VEHICLE unit..." / "...a unit (excluding MONSTER/VEHICLE units)..."
  let m;
  t = t.replace(/\s+/g, ' ');
  // (each word ends at its space, so the phrase cannot be cut in more than one way: no backtracking blow-up)
  const tgt = /(?:that targets?|against) an? (?:enemy )?((?:[A-Za-z’'\/-]+,? ){0,8}?)unit(?:s)?\b(\s*\(excluding ([^)]+?)(?: units?)?\))?/gi;
  while ((m = tgt.exec(t))) {
    const phrase = (m[1] ?? '').trim();
    // "a non-FLY unit": every target without the keyword
    if (/^non-/i.test(phrase)) c.targetNotKw.push(...kwList(phrase.replace(/^non-\s*/i, '')));
    else if (phrase && !/^(enemy|visible)$/i.test(phrase)) c.targetKw.push(...kwList(phrase));
    if (m[3]) c.targetNotKw.push(...kwList(m[3]));
  }
  t = t.replace(tgt, ' ');
  // "... that targets a MONSTER or VEHICLE, add 1 to the Hit roll": the keywords without the word "unit"
  const tgt2 = /(?:that targets?|against) an? ((?:[A-Z]{2,}[A-Z’'-]*)(?:(?: or | and |\/)(?:[A-Z]{2,}[A-Z’'-]*))*)(?: models?)?(?=[,.]|\s)/g;
  while ((m = tgt2.exec(t))) c.targetKw.push(...kwList(m[1]));
  t = t.replace(tgt2, ' ');
  // the subject itself ("This unit's melee attacks have") is not a condition
  t = t.replace(/\b(this|your) (unit|model)’?s?\b/gi, ' ');
  // "you can re-roll the Hit roll", "you can ignore any or all modifiers": a benefit one takes, not a condition
  t = t.replace(/\byou can (?:also )?(?=re-roll|ignore|add|improve)/gi, ' ');
  // "each time a model in this unit makes an attack" / "each time the bearer makes a melee attack": the subject again
  t = t.replace(/\beach time (?:a model in |an attack is made by |an? )?(?:the bearer(?:’s unit)?|unit|model|a model in the bearer’s unit|friendly model)?\s*(?:makes|shoots|fights)?(?: an?)?(?: melee| ranged)?(?: attack)?(?: that targets? an? (?:enemy )?unit)?,?/i, ' ');
  if (UNKNOWN_CONDITION.test(t)) c.unknown = true;
  if (narrow) c.selfAny = narrow;
  return c;
}

/** Are the parsed conditions met right now? (null = cannot tell → treat as no) */
// What the app assumes for a rule's situation (the "Assume" setting, 1.215.0), ctx.assume: 'abilities' - where the
// situation is not known (ctx.assumeSit: a default matchup - grid, threats, the Board's plan odds), every situation a
// rule asks for holds (charged, stood still, on an objective, the target battle-shocked or below half, this unit below
// strength, arrived from reserves); a range ("within 12\"") holds wherever no distance is known; 'max' - also the
// rules a player uses or names in play (once per battle, a target named in play, a choice made in play), set up by
// hand or not. Where the player set the situation (the Attack tab's and the Board's chips) the chips decide. The
// unit's and target's keywords, its leader and the Toughness are facts, never assumed; nor is a rule the calculator
// cannot give to the right weapons (c.unread).
export const ASSUME_LEVELS = ['always', 'abilities', 'max'];
export function conditionsMet(c, ctx) {
  if (!c) return true;
  const lv = ctx.assume === 'abilities' || ctx.assume === 'max', all = ctx.assume === 'max';
  const any = lv && !!ctx.assumeSit;
  if (c.unknown && !(all && !c.unread)) return false;
  if (c.charged && !ctx.charged && !any) return false;
  if (c.stationary && !ctx.stationary && !any) return false;
  if (c.halfRange && !ctx.halfRange && !any) return false;
  if (c.leading && !ctx.leading) return false;
  if (c.onObjective && !ctx.onObjective && !any) return false;
  if (c.doctrine && ctx.doctrine !== c.doctrine) return false;
  if (c.targetBelowHalf && !ctx.targetBelowHalf && !any) return false;
  if (c.targetNotBelowHalf && ctx.targetBelowHalf) return false;
  if (c.targetShocked && !ctx.targetShocked && !any) return false;
  // (a unit one fights is within engagement range, 2": a rule for targets "within 6\"" holds in the Fight phase)
  if (c.within && !(lv && ctx.distance == null) && !any && !((ctx.phase === 'fight' && c.within >= 2) || (ctx.distance != null && ctx.distance <= c.within))) return false;
  if (c.selfBelowHalf && !ctx.selfBelowHalf && !any) return false;
  if (c.selfBelowStart && !(ctx.selfBelowStart || ctx.selfBelowHalf) && !any) return false;
  if (c.ingress && !ctx.ingress && !any) return false;
  // the target's Toughness, when the rule asks for it (not known = cannot tell = no)
  if (c.targetTBelow && !(ctx.targetTMax != null && ctx.targetTMax < c.targetTBelow)) return false;
  if (c.targetTGreater && !(ctx.targetT != null && ctx.attackerT != null && ctx.targetT > ctx.attackerT)) return false;
  const own = new Set((ctx.attackerKeywords ?? []).map(k => k.toUpperCase()));
  if (c.selfNotKw?.length && c.selfNotKw.some(k => own.has(k))) return false;
  // "while a NECRONS CHARACTER model is leading this unit": a leader of that kind attached (ctx.leaders: the keyword
  // lists of the unit's leaders; not known = no)
  if (c.ledBy && !(ctx.leaders ?? []).some(kws => /^CHARACTERS?$/.test(c.ledBy) || unitPhraseFits(c.ledBy, null, kws))) return false;
  if (c.selfKw?.length && !c.selfKw.every(k => own.has(k))) return false;
  if (c.selfAny?.length && !c.selfAny.some(ph => phraseInKeywords(ph, own))) return false;
  const kws = new Set((ctx.targetKeywords ?? []).map(k => k.toUpperCase()));
  if (c.targetKw.length && !c.targetKw.some(k => hasKw(kws, k))) return false;
  if (c.targetNotKw.length && c.targetNotKw.some(k => hasKw(kws, k))) return false;
  return true;
}

/**
 * Does a unit with keyword set `own` (upper case) match the phrase? The phrase is one or more
 * keywords in a row ("ADEPTUS ASTARTES DREADNOUGHT" = ADEPTUS ASTARTES + DREADNOUGHT;
 * "THUNDERWOLF CAVALRY" = one keyword): it matches when it can be cut into keywords the unit has.
 */
export function phraseInKeywords(phrase, own) {
  const words = String(phrase ?? '').toUpperCase().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  const ok = new Array(words.length + 1).fill(false);
  ok[0] = true;
  for (let i = 0; i < words.length; i++) {
    if (!ok[i]) continue;
    for (let j = i + 1; j <= words.length; j++) if (own.has(words.slice(i, j).join(' '))) ok[j] = true;
  }
  return ok[words.length];
}

export function describeConditions(c) {
  if (!c) return '';
  const out = [];   // (c.selfAny - the units a rule is for - is not listed: the rule is only shown on those units)
  if (c.charged) out.push('charged');
  if (c.stationary) out.push('stationary');
  if (c.halfRange) out.push('half range');
  if (c.leading) out.push('while leading');
  if (c.onObjective) out.push('on objective');
  if (c.doctrine) out.push(`${c.doctrine} doctrine`);
  if (c.targetBelowHalf) out.push('target below half');
  if (c.targetNotBelowHalf) out.push('target not below half');
  if (c.targetShocked) out.push('target battle-shocked');
  if (c.within) out.push(`within ${c.within}"`);
  if (c.selfBelowHalf) out.push('this unit below half');
  if (c.selfBelowStart) out.push('this unit below starting strength');
  if (c.ingress) out.push('arrived this turn');
  if (c.targetTBelow) out.push(`target T below ${c.targetTBelow}`);
  if (c.targetTGreater) out.push('target T above this unit’s');
  if (c.ledBy) out.push(`led by ${c.ledBy.toLowerCase()}`);
  if (c.targetKw.length) out.push(`vs ${c.targetKw.join('/')}`);
  if (c.targetNotKw.length) out.push(`not vs ${c.targetNotKw.join('/')}`);
  if (c.unknown) out.push('situational');
  return out.join(', ');
}

// ---------------------------------------------------------------------------
// Offensive effects

const OFFENSIVE_SUBJECT = new RegExp([
  `(this|your|that) (unit|model)${AP.source}?s? (melee |ranged )?(attacks|weapons)`,
  `attacks made by (friendly )?[^.,:]*?units? (have|can|gain)`,
  `^\\s*friendly [^.,:]*? units${AP.source}? ((melee |ranged )?attacks (have|can|gain)|can re-roll|have \\[)`,
  `weapons equipped by`,
  `units?${AP.source}? (melee |ranged )?attacks (have|can|gain)`,
  `(melee|ranged) attacks (have|can|gain)`,
  `models in (this|your|that) unit (have|gain)`,
  // older (10e-style) wording, still used by the index-card factions
  `each time an? (friendly [^,.]*?|[A-Z][^,.]*? )?(model|unit)[^,.]*? makes an? (melee |ranged )?attack`,
  `\\bits (melee |ranged )?(attacks|weapons) (have|can|gain)`,
  `each time (this|your) unit (shoots|fights)`,
  `each time (this|your|that) (unit|model) makes an? (melee |ranged )?attack`,
  `each time the bearer(${AP.source}s unit)? makes an? (melee |ranged )?attack`,
  `the bearer${AP.source}?s (unit${AP.source}s )?(melee |ranged )?(attacks|weapons)`,
].join('|'), 'i');

const KW_GRANTS = [
  [/^lethal hits$/i, () => ({ lethal: true }), 'Lethal Hits'],
  [/^sustained hits (\d)$/i, (m) => ({ sustained: Number(m[1]) }), (m) => `Sustained Hits ${m[1]}`],
  [/^devastating wounds$/i, () => ({ dev: true }), 'Devastating Wounds'],
  [/^lance$/i, () => ({ lance: true }), 'Lance'],
  [/^cleave (\d)$/i, (m) => ({ cleave: Number(m[1]) }), (m) => `Cleave ${m[1]}`],
  [/^ignores cover$/i, () => ({ ignoresCover: true }), 'Ignores Cover'],
  [/^precision$/i, () => ({ precision: true }), 'Precision'],
  [/^twin-linked$/i, () => ({ twin: true }), 'Twin-linked'],
  [/^rapid fire (\d)$/i, (m) => ({ rapidFire: Number(m[1]) }), (m) => `Rapid Fire ${m[1]}`],
];

/**
 * Offensive effects in an ability / stratagem effect text.
 * Returns { effects: [{label, apply}], phases, scope: 'unit'|'model', conds, partial, alternatives, more }
 * or null when the text grants nothing the engine can model.
 *
 * The text is read a clause at a time (clausesOf: a sentence, or a bullet with its lead-in). Each clause has its own
 * subject (this unit, this model alone, other units - not ours), its own phase (ranged / melee) and its own
 * conditions. Clauses that share them make one rule ("This unit's melee attacks have: • +1 A. • +1 S."); a clause
 * with other conditions is a rule of its own (`more`); "Or:" clauses are the alternatives of the rule before them.
 */
export function parseOffensive(text) {
  const full = norm(text);
  const choice = parseAbilityChoice(full);
  if (choice) return choice;
  const rules = [];          // in order; an alternative hangs under the rule before it
  let prevConditional = false;
  let activated = false;     // the text has said the rule is one to use: all that follows is part of it
  let any = 0;
  let antiNotRead = false;
  let prev = null;           // the clause before, when it was about this unit's attacks
  let menu = false;          // a list to choose from was opened: everything after it is chosen in play
  let para = -1;
  let paraPhases = null;     // "In your Shooting phase, ... you can spend 1YP. If you do, ...": the paragraph's phase
  let named = null;          // the units the text last named ("ABERRANTS, BIOPHAGUS and ... units from your army")
  let pick = null;           // "select one of the following abilities: • A • B": the rule the bullets are options of
  let pickPending = false;   // ... said in the sentence before the lead-in of the bullets
  let grant = null;          // "... units have the following ability:" - whose it is and on what condition
  for (const cl of clausesOf(text)) {
    if (cl.para !== para) { para = cl.para; activated = false; paraPhases = null; pick = null; pickPending = false; }
    if (cl.leadOnly) {
      if (MENU.test(cl.text)) menu = true;
      if (ACTIVATION.test(cl.text)) activated = true;
      const ph = phasesOf(norm(cl.text)); if (ph.length === 1) paraPhases = ph;
      // "... select one of the following abilities ...:" - the bullets under it are a choice of one
      pick = /\b(?:select|choose) (?:one|either)\b/i.test(cl.text) ? { rule: null } : null;
      const nm0 = cl.text.match(NAMED_UNITS); if (nm0) named = nm0[1];
      if (/\b(?:has|have) the following abilit(?:y|ies)\b/i.test(cl.text)) {
        const gc = parseConditions(cl.text.replace(/\b(?:has|have) the following abilit(?:y|ies):?/i, 'attacks have'));
        const gm = cl.text.match(/\bfriendly ([A-Z][A-Za-z’' /-]*?) (?:units|models)(?: \(excluding ([^)]+?) (?:units?|models?)\))? (?:has|have) the following/i);
        grant = { cond: gc.unknown || /\bwhile\b|\bif\b/i.test(cl.text), forUnits: gm ? gm[1].split('/').map(x => x.trim().toUpperCase()).filter(Boolean) : gc.selfAny, notUnits: gm?.[2] ? kwList(gm[2]) : (gc.selfNotKw ?? []) };
      }
      // "... select one of the abilities below. ... melee weapons ... have that ability: • [A] • [B]"
      if (!pick && pickPending) pick = { rule: null };
      continue;
    }
    let c = cl.text;
    if (cl.lead && !OFFENSIVE_SUBJECT.test(c)) c = `${cl.lead} ${c}`;
    const nm = c.match(NAMED_UNITS);
    if (/\b(?:select|choose) (?:one|either) of the (?:following )?(?:abilities|rules)\b/i.test(c)) pickPending = true;
    // "... If your unit has the Cryptek keyword, you can also ignore any or all modifiers to the Wound roll.": a
    // sentence that goes on about the attacks of the sentence before it
    const hasSubject = OFFENSIVE_SUBJECT.test(norm(c));
    const carried = !hasSubject && prev && /\b(?:also|as well|in addition|instead)\b|\beach time an attack (?:is )?made with such a weapon\b|^if (?:the|that) (?:target|attack)\b/i.test(c);
    // "... you can re-roll the Hit roll instead": it replaces what the sentence before gives - an alternative of that rule
    const replaces = carried && /\binstead\b/i.test(c);
    if (replaces) c = c.replace(/,? instead\b/gi, '');
    if (carried) c = `${prev.scope === 'model' ? 'this model’s' : 'this unit’s'} ${prev.phases.length === 1 ? (prev.phases[0] === 'fight' ? 'melee ' : 'ranged ') : ''}attacks: ${c}`;
    const p = parseOffensiveOne(c, full);
    if (p && carried && prev.selfAny?.length) p.conds.selfAny.push(...prev.selfAny);
    // "While this model is leading a unit, A. In addition, each time a model in that unit makes an attack, B.": B too is
    // for the unit it leads
    if (p && prev?.leading && !p.conds.leading && /\bthat unit\b/i.test(c)) p.conds.leading = true;
    if (hasSubject) { const sc = offensiveScope(norm(c)); const pc = parseConditions(c); prev = sc ? { scope: sc, weapon: p?.weapon ?? null, phases: phasesOf(norm(c)), selfAny: pc.selfAny, leading: !!pc.leading || (!!prev?.leading && /\bthat unit\b/i.test(c)) } : null; }
    else if (!carried) prev = null;
    const wasActivated = activated;
    if (MENU.test(c)) menu = true;
    if (ACTIVATION.test(c) || (cl.lead && ACTIVATION.test(cl.lead))) activated = true;
    if (p && (wasActivated || activated || menu)) p.conds.unknown = true;
    // the phase of the paragraph's opening ("In your Shooting phase, when ... is selected to shoot, you can ...")
    { const ph = phasesOf(norm(c)); if (ph.length === 1 && !paraPhases) paraPhases = ph; }
    // (an effect that lasts beyond the phase - "until the end of the turn" - is not held to the phase it starts in)
    if (p && p.phases.length === 2 && paraPhases && !/\buntil the (?:end of the (?:turn|battle|battle round)|start of your next)\b/i.test(c)) p.phases = paraPhases;
    // "Friendly X units have the following ability: Name: ..." / "While ..., that unit has the following ability: ..."
    if (p && grant) {
      if (grant.cond) p.conds.unknown = true;
      if (grant.forUnits.length && !p.conds.selfAny.length) p.conds.selfAny.push(...grant.forUnits);
      if (grant.notUnits.length) p.conds.selfNotKw = [...new Set([...(p.conds.selfNotKw ?? []), ...grant.notUnits])];
    }
    // "each time such an attack ...": the weapon the sentence before named
    if (p && carried && prev.weapon && !p.weapon && p.scope !== 'weapon') { p.weapon = prev.weapon; p.scope = 'weapon'; }
    // "each time such a unit is selected to fight, ...": the units named before
    if (p && named && /\bsuch (?:a |an )?(?:units?|models?|weapons?)\b/i.test(c) && !p.conds.selfAny.length) p.conds.selfAny.push(...String(named).split(/\/|,\s*|\s+(?:and|or)\s+/i).map(x => x.trim().toUpperCase()).filter(Boolean));
    if (nm) named = nm[1];
    // "you can spend 3YP. If you do, until the end of the phase ...": what follows an activation is part of it
    const cond = !!p?.conds.unknown || (!p && UNKNOWN_CONDITION.test(norm(c)));
    // (a sentence that opens with a condition of its own - "While a friendly X unit is below starting strength, that
    // unit's attacks ..." - stands on its own, whatever the sentence before it was)
    const follows = prevConditional && /\b(?:if you do|that (?:unit|model|attack)|those (?:attacks|weapons|models)|until)\b/i.test(c) && !/\b(?:this (?:unit|model)’s|the bearer’s)\b/i.test(c)
      && !/^\W*while a friendly [A-Za-z’' /-]+? unit is (?:at or )?below (?:its )?(?:starting strength|half-strength)\b/i.test(c);
    prevConditional = cond || follows;
    // an [ANTI-X N+] the text grants to this unit's attacks and the calculator cannot apply: the rule is read in part
    if (!p && hasSubject && offensiveScope(norm(c)) && /(?:have|has|gain)s?\b[^.]*\[anti-[^\]]+\]/i.test(c)) antiNotRead = true;
    if (!p) continue;
    any++;
    if (follows) p.conds.unknown = true;
    // a bullet that is a sentence of its own under a lead-in ("In a turn this unit was set up on the battlefield: • This
    // unit's attacks have +1 AP."): the lead-in's conditions are its conditions too
    if (cl.lead) {
      const lc = parseConditions(cl.lead);
      for (const [k, v] of Object.entries(lc)) {
        if (Array.isArray(v)) { if (v.length) p.conds[k] = [...new Set([...(p.conds[k] ?? []), ...v])]; }
        else if (v) p.conds[k] = p.conds[k] || v;
      }
    }
    if (cl.only) p.only = cl.only;
    const last = rules[rules.length - 1];
    // an option of "select one of the following": the first is the rule, the others its alternatives
    if (pick && cl.bullet) {
      if (pick.rule) { const { split: _s, ...alt } = p; pick.rule.alternatives.push({ ...alt, text: norm(cl.raw ?? cl.text) }); continue; }
      const rule = { ...p, key: `pick:${cl.grp}:${rules.length}`, alternatives: [] };
      delete rule.split;
      rules.push(rule); pick.rule = rule;
      continue;
    }
    if ((cl.or || replaces) && last) { const { split: _s, ...alt } = p; last.alternatives.push({ ...alt, text: norm(cl.raw ?? cl.text) }); continue; }
    // rules that each depend on something the app cannot tell are one rule only when they stand together (one sentence, or
    // the bullets of one list): "re-roll a Hit roll of 1. If ... , you can re-roll the Hit roll instead." is two
    const key = JSON.stringify([p.conds, p.phases, p.scope, p.weapon ?? null, p.only ?? null, p.conds.unknown ? cl.grp : 0]);
    const same = rules.find(r => r.key === key);
    const { split, ...main } = p;
    if (same) { for (const e of p.effects) if (!same.effects.some(x => x.label === e.label)) same.effects.push(e); if (p.partial) same.partial = true; }
    else rules.push({ ...main, key, alternatives: [] });
    // an ability with a keyword limit of its own, beside other effects
    for (const sp of split ?? []) {
      if (follows || activated) sp.conds.unknown = true;
      const k2 = JSON.stringify([sp.conds, sp.phases, sp.scope, sp.weapon ?? null, p.only ?? null, sp.conds.unknown ? cl.grp : 0]);
      const s2 = rules.find(r => r.key === k2);
      if (s2) { for (const e of sp.effects) if (!s2.effects.some(x => x.label === e.label)) s2.effects.push(e); }
      else rules.push({ ...sp, ...(p.only ? { only: p.only } : {}), key: k2, alternatives: [] });
    }
  }
  // mortal-wound sources: a rule of their own, always one to switch on (they are activated, conditional or both)
  const mortal = parseMortal(full);
  if (mortal) {
    const conds = parseConditions(full);
    conds.unknown = true;
    // mortal wounds dealt when a charge ends are part of the charge and the fight that follows, not of the shooting
    const mph = /\bends? a charge move\b|\bafter (?:this|your) unit (?:has )?(?:made|ends) a charge\b/i.test(full) ? ['fight'] : phasesOf(full);
    rules.push({ effects: [{ label: mortal.label, apply: { mortals: [{ ...mortal.source, label: mortal.label }] } }], phases: mortal.phases ?? mph, scope: 'unit', conds, partial: false, alternatives: [], mortal: true });
  }
  if (!rules.length) return null;
  const [first, ...more] = rules.map(({ key, ...r }) => r);
  const partial = first.alternatives.length > 0 || any > rules.length || antiNotRead;
  return { ...first, partial: first.partial || partial, more };
}

// "Select either the [LETHAL HITS] or [SUSTAINED HITS 1] ability. Until the end of the phase, weapons equipped by models
// in your unit have the selected ability.": one of them at a time - the first, with the others as its alternatives.
// Always a rule to switch on (it is chosen when the unit is selected to shoot or fight).
function parseAbilityChoice(full) {
  const m = full.match(/\bselect (?:either )?(?:one of the following (?:weapon )?abilities:? ?)?(?:the )?((?:\[[^\]]+\](?:,|;|:| or| and)?\s*){2,})/i);
  if (!m || !/\b(?:have|has|gain) (?:that|the selected|that selected|the chosen) ability\b/i.test(full)) return null;
  const after = full.slice(m.index + m[0].length);
  const scope = offensiveScope(after) ?? 'unit';
  const opts = [];
  for (const x of m[1].matchAll(/\[([^\]]+)\]/g)) {
    for (const [re, apply, label] of KW_GRANTS) { const mm = x[1].trim().match(re); if (mm) opts.push({ label: typeof label === 'function' ? label(mm) : label, apply: apply(mm) }); }
  }
  if (!opts.length) return null;
  const conds = { targetKw: [], targetNotKw: [], selfKw: [], selfAny: [], unknown: true };
  const phases = phasesOf(full);
  const mk = (o) => ({ effects: [o], phases, scope, conds: { ...conds }, partial: false });
  return { ...mk(opts[0]), partial: true, alternatives: opts.slice(1).map(o => ({ ...mk(o), text: `[${o.label}]` })), more: [] };
}

// "ABERRANTS, BIOPHAGUS and PURESTRAIN GENESTEALERS units from your army": a run of keywords (each word capitalised)
const NAMED_UNITS = /((?:[A-ZÀ-Ý][A-Za-zÀ-ÿ’'-]*)(?:(?:, | and | or |\/| )(?:[A-ZÀ-Ý][A-Za-zÀ-ÿ’'-]*))*) (?:units|models) from your army\b/;

// one clause -> who it is about: null = not this unit's attacks
function offensiveScope(t) {
  // other units' attacks: a debuff of an enemy, a buff of one OTHER friendly model, of the models another rule names
  if (/\b(?:that|the|an|each) (?:enemy|suppressed) (?:unit|model)’?s? (?:melee |ranged )?(?:attacks|weapons)\b|\beach time (?:a model in )?(?:that|an) enemy (?:unit|model) makes\b/i.test(t)) return null;
  if (/\bselect one other\b|\bthat selected (?:model|unit)\b|\bweapons equipped by those\b|\bmodels in that enemy unit\b/i.test(t)) return null;
  // "after this unit has shot, select one enemy unit ... each time a friendly X unit makes an attack that targets it":
  // this unit's own attacks are over - a rule for the others
  if (/\bafter this (?:unit|model) has shot\b/i.test(t) && /\beach time a(?:nother)? friendly\b/i.test(t)) return null;
  if (/\beach time a friendly model that disembarked\b/i.test(t)) return null;
  const single = /\b(?:this model|that model|the bearer)’s (?:melee |ranged )?(?:[A-Z][\w’ -]*? )?(?:attacks|weapons?)\b|\bweapons equipped by (?:this model|the bearer)(?!’s unit)\b|\beach time (?:this model|the bearer) makes\b|\b(?:this model|the bearer)(?: can|’s attacks can) re-roll\b/i.test(t);
  const unit = /\b(?:this|your|that) unit’?s? (?:melee |ranged )?(?:attacks|weapons)\b|\bmodels in (?:this|your|that|the bearer’s) unit\b|\bthe bearer’s unit\b|\bthis model’s unit\b|\beach time (?:this|your) unit\b|\beach time a model in (?:this|your|that) unit\b/i.test(t);
  return single && !unit ? 'model' : 'unit';
}

function parseOffensiveOne(t0, full) {
  const t = norm(t0);
  if (!OFFENSIVE_SUBJECT.test(t)) return null;
  const scope = offensiveScope(t);
  if (!scope) return null;
  // a debuff on enemies ("that enemy unit's attacks have -1 to hit") is not ours
  if (/(enemy|suppressed) unit/i.test(t) && /-\d to hit/i.test(t)) return null;
  const effects = [];
  // one value for each characteristic in a clause: "add 2 to the Strength ...; if ..., add 3 instead" is not +5 (the first
  // stands; the alternative is another clause's business)
  const ONE_VALUE = new Set(['strengthMod', 'attacksMod', 'apMod', 'damageMod', 'hitMod', 'woundMod', 'bsMod']);
  const add = (label, apply) => {
    if (effects.some(e => e.label === label)) return;
    const k = Object.keys(apply)[0];
    if (ONE_VALUE.has(k) && effects.some(e => k in e.apply)) return;
    effects.push({ label, apply });
  };
  let m;
  const scanAll = (re, fn) => { re.lastIndex = 0; let x; while ((x = re.exec(t))) fn(x); };

  if ((m = t.match(/\+(\d) to hit rolls? and (?:to )?wound rolls?/i))) { add(`+${m[1]} to hit`, { hitMod: Number(m[1]) }); add(`+${m[1]} to wound`, { woundMod: Number(m[1]) }); }
  if ((m = t.match(/\+(\d) to hit rolls?/i) || t.match(/add (\d) to the hit roll/i))) add(`+${m[1]} to hit`, { hitMod: Number(m[1]) });
  if ((m = t.match(/\+(\d) to wound rolls?/i) || t.match(/add (\d) to the wound roll/i))) add(`+${m[1]} to wound`, { woundMod: Number(m[1]) });
  if (/re-roll one hit roll/i.test(t)) add('Re-roll one hit', { rerollOneHit: true });
  if (/re-roll one wound roll/i.test(t)) add('Re-roll one wound', { rerollOneWound: true });
  if (/re-roll one damage roll/i.test(t)) add('Re-roll one damage roll', { rerollOneDamage: true });
  else if (/re-roll (?:a |the )?damage rolls? of 1\b/i.test(t)) add('Re-roll damage 1s', { rerollDamage: 'ones' });
  else if (/re-roll (the |their |a )?damage rolls?\b/i.test(t)) add('Re-roll damage', { rerollDamage: true });
  if (/ignore (any or all )?modifiers to[^.]*(Ballistic Skill|Weapon Skill|hit roll)/i.test(t)) add('Ignore hit modifiers', { ignoreHitMods: true });
  if (/ignore (any or all )?modifiers to[^.]*wound roll/i.test(t)) add('Ignore wound modifiers', { ignoreWoundMods: true });
  if (/re-roll (?:a |the )?hit rolls? of 1/i.test(t)) add('Re-roll hit 1s', { rerollHits: 'ones' });
  else if (/re-roll (the |their |a )?hit rolls?\b/i.test(t) && !/re-roll one hit roll/i.test(t)) add('Re-roll hits', { rerollHits: 'fail' });
  if (/re-roll (?:a |the )?wound rolls? of 1/i.test(t)) add('Re-roll wound 1s', { rerollWounds: 'ones' });
  else if (/re-roll (the |their |a )?wound rolls?\b/i.test(t) && !/re-roll one wound roll/i.test(t)) add('Re-roll wounds', { rerollWounds: 'fail' });
  // older wording: "improve the Armour Penetration characteristic of that attack by 1", "add 1 to the Strength
  // characteristic", "improve the Strength and Damage characteristics of those weapons by 1"
  const STAT = { strength: ['S', 'strengthMod'], attacks: ['A', 'attacksMod'], damage: ['D', 'damageMod'], 'armour penetration': ['AP', 'apMod'] };
  const stats = (list, v) => { for (const name of list.toLowerCase().split(/\s*(?:,|and)\s*/)) { const st = STAT[name.trim()]; if (st) add(`+${v} ${st[0]}`, { [st[1]]: v }); } };
  scanAll(/improve the ((?:Strength|Attacks|Damage|Armour Penetration)(?:(?:,| and|, and) (?:Strength|Attacks|Damage|Armour Penetration))*) characteristics? of [^.;•]*? by (\d)/gi, (x) => stats(x[1], Number(x[2])));
  scanAll(/add (\d) to the ((?:Strength|Attacks|Damage)(?:(?:,| and|, and) (?:Strength|Attacks|Damage))*) characteristics?/gi, (x) => stats(x[2], Number(x[1])));
  scanAll(/add (\d) to the (Strength|Attacks|Damage)(?= and add \d to the (?:Strength|Attacks|Damage) characteristics?)/gi, (x) => stats(x[2], Number(x[1])));
  // "+1 S", "+1 S and AP", "+2 S, AP and D", bullets "• +1 D."
  scanAll(/\+(\d)\s+((?:S|A|AP|D)(?:\s*(?:,|and)\s*(?:S|A|AP|D))*)\b(?!\w)/g, (x) => {
    const v = Number(x[1]);
    for (const stat of x[2].split(/\s*(?:,|and)\s*/)) {
      if (stat === 'S') add(`+${v} S`, { strengthMod: v });
      if (stat === 'A') add(`+${v} A`, { attacksMod: v });
      if (stat === 'AP') add(`+${v} AP`, { apMod: v });
      if (stat === 'D') add(`+${v} D`, { damageMod: v });
    }
  });
  // the skill itself: "+1 BS and WS", "improve the Ballistic Skill characteristic of ranged weapons equipped by ... by 1"
  // (a characteristic, so outside the +1 / -1 limit of hit rolls: 02.02.01; the engine keeps it at 2+ at best)
  let skill = null;
  if ((m = t.match(/\+(\d) (BS|WS)(?: and (BS|WS))?\b/)) || (m = t.match(/improve the (?:(Ballistic|Weapon) Skill)(?: and (?:(Ballistic|Weapon) Skill))? characteristics? of [^.;•]*? by (\d)/i))) {
    const n = Number(/^\d$/.test(m[1]) ? m[1] : m[3]);
    const kinds = [m[1], m[2], m[3]].filter(x => x && !/^\d$/.test(x)).map(x => (/^(BS|Ballistic)$/i.test(x) ? 'BS' : 'WS'));
    skill = new Set(kinds);
    add(`+${n} ${[...skill].join(' / ')}`, { bsMod: -n });
  }
  // critical thresholds
  // ("an unmodified Hit roll of 5+ is required to score a hit" is the roll needed to hit, not a critical hit)
  if ((m = t.match(/(?:critical hits? on (?:a |an )?(?:unmodified )?(?:hit roll of )?|unmodified hit rolls? of )(\d)\+(?! is required)/i))) add(`Crit hits ${m[1]}+`, { critHit: Number(m[1]) });
  if ((m = t.match(/(?:critical wounds? on (?:a |an )?(?:unmodified )?(?:wound roll of )?|unmodified wound rolls? of )(\d)\+/i))) add(`Crit wounds ${m[1]}+`, { critWound: Number(m[1]) });
  // [KEYWORDS] incl. target-restricted "[Lethal Hits: non-MONSTER/VEHICLE]"
  // An ability is granted where the text gives it ("have [LETHAL HITS]"), not where it only names it: "(excluding
  // [DEVASTATING WOUNDS] attacks)", "weapons that already have [PISTOL]". A keyword limit ("[Lethal Hits: VEHICLE]")
  // belongs to that ability alone: with other effects beside it, it becomes a rule of its own (`split`).
  const limited = [];        // [{ effect, targetKw, targetNotKw }]
  let notRead = false;       // an ability the engine cannot be given this way ([ANTI-X N+] on the unit's attacks)
  scanAll(/\[([^\]]+)\]/g, (x) => {
    const before = t.slice(Math.max(0, x.index - 60), x.index);
    if (/(?:excluding|except|without|not have|already (?:has|have)|weapons? with|attacks? with)\s+(?:the\s+)?(?:\[[^\]]+\]\s*(?:,|or|and)?\s*)*$/i.test(before)) return;
    const [kwRaw, restrict] = x[1].split(':').map(s => s.trim());
    if (/^anti-/i.test(kwRaw)) { notRead = true; return; }
    for (const [re, apply, label] of KW_GRANTS) {
      const mm = kwRaw.match(re);
      if (!mm) continue;
      const ef = { label: typeof label === 'function' ? label(mm) : label, apply: apply(mm) };
      if (!restrict) { add(ef.label, ef.apply); continue; }
      const non = /^non-/i.test(restrict);
      limited.push({ effect: ef, targetKw: non ? [] : kwList(restrict), targetNotKw: non ? kwList(restrict.replace(/^non-/i, '')) : [] });
    }
  });
  const kwConds = { targetKw: [], targetNotKw: [] };
  let split = [];
  if (limited.length && !effects.length && limited.every(l => JSON.stringify([l.targetKw, l.targetNotKw]) === JSON.stringify([limited[0].targetKw, limited[0].targetNotKw]))) {
    for (const l of limited) add(l.effect.label, l.effect.apply);
    kwConds.targetKw.push(...limited[0].targetKw); kwConds.targetNotKw.push(...limited[0].targetNotKw);
  } else split = limited;
  if (!effects.length && !split.length) return null;
  const conds = parseConditions(t);
  conds.targetKw.push(...kwConds.targetKw);
  conds.targetNotKw.push(...kwConds.targetNotKw);
  // a rule for one named weapon ("This model's Watcher's Axe weapon has +3 A", "this unit's Cerberus Neutron Pulse
  // Array ranged attacks have [LETHAL HITS]", "attacks made with this model's Kustom Krumpa weapon can ..."): it goes
  // to the weapons of that name (weaponNamed)
  let weapon = null;
  const WN = '([A-Z][\\w’\'-]*(?: (?:of|the|[A-Z0-9][\\w’\'-]*))*)';
  if ((m = t.match(new RegExp(`\\b(?:[Tt]his|[Yy]our|[Tt]he) (?:unit|model|bearer)’s ${WN} (?:(?:melee|ranged) )?(?:attacks|weapons?) (?:have|has|can|gain)\\b`)))
    || (m = t.match(new RegExp(`\\b(?:with|of) (?:this model’s|the bearer’s|this unit’s|its) ${WN} weapons?\\b`)))
    // "Each time a model in this unit makes an attack with a gauss destructor that targets ..."
    || (m = t.match(/\bmakes an? (?:melee |ranged )?attack with (?:an?|its) (?!ranged weapon|melee weapon|weapon\b)([A-Za-z][\w’' -]*?)(?= that targets?| against|,)/))) weapon = m[1];
  // a rule for the weapons with one ability ("Rapid Fire weapons", "weapons with the [PSYCHIC] ability") cannot be
  // given to those weapons alone: not read
  if (/\b(?:Rapid Fire|Assault|Heavy|Pistol|Torrent|Blast|Melta|Twin-linked|Hazardous|Psychic) weapons?\b/.test(t)) return null;
  if (weapon && /^(?:Psychic|Melee|Ranged|Other)$/i.test(weapon)) weapon = null;
  // other weapon-specific wording ("Lightning Claws weapons have ...", "ranged Psychic weapons") is not modelled
  // (c.unread: never switched on by the "Assume" setting either - it would reach every weapon of the unit)
  if (!weapon && /\b[A-Z][\w’-]*(?: [A-Z][\w’-]*)* weapons? (have|has|gain)\b/.test(t) && !/(melee|ranged) weapons? (have|has|gain)/i.test(t)) { conds.unknown = true; conds.unread = true; }
  if (/\b(?:melee|ranged) (?!weapons?\b|attacks?\b)[A-Z][\w’-]* weapons\b/.test(t) || /\b(?:excluding )?Psychic weapons\b/i.test(t)) { conds.unknown = true; conds.unread = true; }
  let phases = phasesOf(t);
  // "+1 BS" alone is for ranged attacks, "+1 WS" alone for melee attacks
  if (skill?.size === 1 && effects.length === 1 && phases.length === 2) phases = skill.has('BS') ? ['shooting'] : ['fight'];
  const base = { phases, scope: weapon ? 'weapon' : scope, ...(weapon ? { weapon: weapon.toLowerCase() } : {}), partial: notRead };
  const rules = split.map(l => ({ ...base, effects: [l.effect], conds: { ...conds, targetKw: [...conds.targetKw, ...l.targetKw], targetNotKw: [...conds.targetNotKw, ...l.targetNotKw] } }));
  if (effects.length) return { ...base, effects, conds, ...(rules.length ? { split: rules } : {}) };
  return { ...rules[0], ...(rules.length > 1 ? { split: rules.slice(1) } : {}) };
}

// ---------------------------------------------------------------------------
// Rules for named weapons of a unit:
//   "If this unit made a charge move this turn, this unit's: • Thunder Hammer weapons have +1 to hit
//    rolls and [Sustained Hits 1]. • Other melee weapons have +1 D and [Sustained Hits 1]."
// -> [{ weapon: 'thunder hammer' | null, others: 'melee' | 'ranged' | 'any' | null, effects, conds, phases }]
//    (weapon: the name the rule is for; others: the unit's other weapons of that kind), or null.

export function parseWeaponBullets(text) {
  const t = norm(text);
  const m = t.match(/^(.*?)\b(?:this|your) unit’s:\s*•\s*(.*)$/i);
  if (!m) return null;
  const pre = m[1];
  const out = [];
  for (const b of m[2].split('•').map(s => s.trim()).filter(Boolean)) {
    const x = b.match(/^(?:(Other)(?: (melee|ranged))?|([A-Z][\w’' -]*?)) weapons (?:have|gain) (.+)$/i);
    if (!x) return null;                 // a bullet that is not about weapons: not this kind of rule
    // the rest reads like a unit rule ("this unit's attacks have ..."): the same parser, the same conditions
    const kind = x[1] ? (x[2] ? x[2].toLowerCase() : 'any') : null;
    const p = parseOffensiveOne(`${pre} this unit’s ${kind === 'melee' ? 'melee ' : kind === 'ranged' ? 'ranged ' : ''}attacks have ${x[4]}`, t);
    if (!p) return null;
    out.push({ weapon: x[3] ? x[3].trim().toLowerCase() : null, others: kind, effects: p.effects, conds: p.conds, phases: kind === 'melee' ? ['fight'] : kind === 'ranged' ? ['shooting'] : ['shooting', 'fight'] });
  }
  return out.length ? out : null;
}

/** Does a weapon (its name as on the datasheet, e.g. "Twin Lightning Claws") carry the rule's name ("lightning claws")? */
export function weaponNamed(weaponName, ruleName) {
  const n = (s) => String(s ?? '').toLowerCase().replace(/[’']/g, '').replace(/\s+–.*$/, '').replace(/s\b/g, '').replace(/\s+/g, ' ').trim();
  return n(weaponName).includes(n(ruleName));
}

// ---------------------------------------------------------------------------
// Mortal-wound sources ("Roll six D6: for each 4+, that enemy unit suffers 1
// mortal wound", "Roll one D6: on a 2+, the target suffers D3 mortal wounds",
// Crushing Impact's "number of D6 equal to the T characteristic"). Returns
// {label, source:{dice, threshold, amount, cap, selfOnOne}} or null. `dice`
// may be 'T' (attacker model's Toughness) or 'models' (one per model), which
// the adapter resolves for the attacking unit.

const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12 };
const ENEMY_NAMED = '(?:that enemy unit|the target(?: unit)?|each enemy unit[^,.:]*?|the enemy unit|that enemy model’s unit)';
// "that unit" / "it" is the enemy only where the text has named an enemy unit ("select one enemy unit ...: on a 2+, that
// unit suffers ..."); in "this unit must take a Leadership test: if failed, that unit suffers D3 mortal wounds" it is not
const ENEMY_LOOSE = '(?:that enemy unit|the target(?: unit)?|that unit|each enemy unit[^,.:]*?|the enemy unit|that enemy model’s unit|it)';

export function parseMortal(text) {
  const t = norm(text);
  if (!/mortal wound/i.test(t)) return null;
  const ENEMY = /\benemy (?:unit|model)s?\b/i.test(t) ? ENEMY_LOOSE : ENEMY_NAMED;
  const amt = `(D?\\d+(?:\\+\\d+)?|one|two|three)`;
  const toAmount = (x) => NUM[String(x).toLowerCase()] ?? String(x).toUpperCase();
  const capM = t.match(/to a maximum of (\d+) mortal wounds/i);
  const cap = capM ? Number(capM[1]) : 0;
  const selfOnOne = /for each 1, (?:your|this) unit suffers 1 mortal wound/i.test(t) ? 1 : 0;
  let m;
  // "Roll a number of D6 equal to the T characteristic of that model: ... for each 5+, that enemy unit suffers 1 mortal wound"
  if ((m = t.match(new RegExp(`roll a number of D6 equal to the (?:T|Toughness) characteristic[^:]*:[^.]*?for each (\\d)\\+, ${ENEMY} suffers ${amt} mortal wounds?`, 'i')))) {
    return { label: `${m[1]}+ per T dice: MW`, source: { dice: 'T', threshold: Number(m[1]), amount: toAmount(m[2]), cap, selfOnOne } };
  }
  // "for each model in your unit, roll one D6: on a 4+ ..." / "roll one D6 for each model in your unit"
  // ("For each model in this unit engaged with that enemy unit, roll one D6: • On a 4+, ...": Hammer of Wrath)
  if ((m = t.match(new RegExp(`(?:for each model in (?:this|your) unit[^,:.]*,? roll one D6|roll one D6 for each model in (?:this|your) unit)[^:]*:[^.]*?(?:on a|for each) (\\d)\\+,? ${ENEMY} suffers ${amt} mortal wounds?`, 'i')))) {
    return { label: `D6 per model, ${m[1]}+: ${toAmount(m[2])} MW`, source: { dice: 'models', threshold: Number(m[1]), amount: toAmount(m[2]), cap, selfOnOne } };
  }
  // "Roll six D6: for each 4+, that enemy unit suffers 1 mortal wound"
  if ((m = t.match(new RegExp(`roll (\\w+) D6[^:]*:[^.]*?for each (\\d)\\+, ${ENEMY} suffers ${amt} mortal wounds?`, 'i')))) {
    const n = NUM[m[1].toLowerCase()] ?? Number(m[1]);
    if (n) return { label: `${n}D6, each ${m[2]}+: ${toAmount(m[3])} MW`, source: { dice: n, threshold: Number(m[2]), amount: toAmount(m[3]), cap, selfOnOne } };
  }
  // "Roll one D6: on a 2+, that enemy unit suffers D3 mortal wounds"
  if ((m = t.match(new RegExp(`roll one D6[^:]*:[^.]*?on a (\\d)\\+,? ${ENEMY} suffers ${amt} mortal wounds?`, 'i')))) {
    return { label: `D6 ${m[1]}+: ${toAmount(m[2])} MW`, source: { dice: 1, threshold: Number(m[1]), amount: toAmount(m[2]), cap, selfOnOne } };
  }
  // automatic: "that enemy unit suffers D3 mortal wounds"
  if (!/\broll\b/i.test(t) && (m = t.match(new RegExp(`${ENEMY} suffers ${amt} mortal wounds?`, 'i')))) {
    return { label: `${toAmount(m[1])} MW`, source: { dice: 0, threshold: 0, amount: toAmount(m[1]), cap, selfOnOne } };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Defensive effects (target side)
//
// A text is read a clause at a time: a sentence, or a bullet with its lead-in ("This unit has:" + "• Stealth.").
// For each clause: WHO is protected, WHEN (ranged or melee attacks, other conditions) and WHAT.
//   who 'self'        this unit / this model / the bearer / the bearer's unit
//       'led'         "While this model is leading a unit, models in that unit have ...": the attached unit, while
//                     this model leads one (ledKw: "... leading a Striking Scorpions unit" - only such a unit)
//       'aura'        "While a friendly K unit is within 6" of this model, that unit has ...": friendly units with
//                     the keywords K - this unit too when it has them (22.01: a model is always within range of
//                     its own aura), and no other unit of its own accord
//       'army'        "Friendly K units have ..." (a detachment rule): the units with the keywords K
//       'characters'  the CHARACTER models of the unit only ("While a CHARACTER model is leading this unit, that
//                     CHARACTER model has Feel No Pain 4+"; 19.04: a rule for one model applies to that model)
//   a clause about another unit - one screened by this unit, an enemy unit, the transport of a passenger - is no
//   protection of this unit at all and yields nothing.
//   needsLeader       "While a Farseer model is leading this unit, ...": only while such a leader is attached
//   selfKw            "If this model has the TZEENTCH keyword, ..." / "While this unit contains one or more PSYKER models"
//   only              "SHADOW LEGION TZEENTCH units only." before the clause ({ phrase, except }): for a rule of the
//                     army, the units it is for; for an enhancement, who may carry it (the bearer does)
//   situational       any other condition, activation or limit: the rule starts switched off

const QUOTE = (t) => String(t ?? '').replace(/[‘’]/g, '’').replace(/[‐‑–]/g, '-').replace(/[\u00a0\u2007\u202f]/g, ' ');

/**
 * The clauses of a rules text: [{ text, bullet, only?, lead? }] - a bullet carries its lead-in ("This unit has:"), or
 * has it beside it when the bullet is a sentence of its own ("you can select one of the following: • This model has
 * 3+ InSv."); `only` is the restriction stated before it ("SHADOW LEGION TZEENTCH units only. This unit has Stealth."
 * - { phrase, except }). A lead-in is listed too ({ text, leadOnly }): it says how the rule is used.
 */
export function clausesOf(text) {
  const t = QUOTE(text).replace(/\r/g, '').replace(/[ \t]+/g, ' ')
    // "... by 1 (if that attack targets a FORTIFICATION, improve ... by 2 instead).": the bracket is a sentence of its own
    .replace(/\s*\((if [^()]*?\binstead)\)\.?/gi, (_, x) => `. ${x.charAt(0).toUpperCase()}${x.slice(1)}.`);
  const out = [];
  let lead = '', only = null;
  let grp = 0;               // a sentence and the bullets under it are one group
  let para = 0;              // a line and the bullets under it are one paragraph
  for (const seg of t.split(/\n|(?=•)/)) {
    let s = seg.trim();
    if (!s) continue;
    const bullet = s.startsWith('•');
    if (bullet) s = s.replace(/^•\s*/, '');
    if (!bullet) { lead = ''; only = null; }
    // sentences; "X, and each time the bearer ..." / "X, and enemy units ..." are two statements in one sentence - the
    // condition that opens it ("While this unit contains an Ogryn Pack Master model, A, and each time ... B") holds for both
    const sents = [];
    for (const sent of s.split(/(?<=[.;])\s+(?=[A-Z“"(\[])|\s+(?=Or:\s)/).map(x => x.trim()).filter(Boolean)) {
      const parts = sent.split(/,\s+and\s+(?=(?:enemy units?|each time|this (?:unit|model)|the bearer|models in|friendly)\b)/);
      const open = parts.length > 1 ? parts[0].match(/^(?:While|Whilst|If|When|In a turn|In your|In the|During|At the start|At the end|Once per|Until)\b[^,]*,/i)?.[0] : null;
      parts.forEach((part, k) => sents.push(k && open ? `${open} ${part.trim()}` : part.trim()));
    }
    if (!bullet) para++;
    sents.forEach((x, i) => {
      if (!bullet) grp++;
      const om = x.match(/^(.+?) (?:units?|models?) only(?: \(excluding ([^)]+?)(?: (?:units?|models?))?\))?\.?$/i);
      if (om) { only = { phrase: om[1].trim(), except: om[2]?.trim() ?? null }; return; }
      if (/:$/.test(x)) { lead = `${bullet && lead ? `${lead} ` : ''}${x.slice(0, -1).trim()}`; out.push({ text: x, leadOnly: true, para }); return; }
      // "• Or: ...": an alternative to what stands before it
      const or = /^Or:\s*/i.test(x);
      const raw = x;
      if (or) x = x.replace(/^Or:\s*/i, '');
      const own = /^friendly\b|\b(?:units|models) from your army (?:have|has)\b|^(?:this|the) (?:unit|model|bearer)\b/i.test(x);     // a bullet with a subject of its own
      out.push({ text: bullet && i === 0 && lead && !own ? `${lead} ${x}` : x, bullet, ...(only ? { only } : {}), ...(bullet && lead && own ? { lead } : {}), ...(or ? { or, raw } : {}), grp, para });
    });
  }
  return out;
}

const KW_LIST = (p) => String(p ?? '').split(/\s*,\s*|\s+(?:or|and)\s+/i).map(x => x.trim()).filter(Boolean);
/** Does a unit with these keywords fit a rule's unit phrase ("Heretic Astartes Infantry or Heretic Astartes Mounted", "SKITARII INFANTRY, SKITARII MOUNTED and IRONSTRIDER BALLISTARII")? */
export function unitPhraseFits(phrase, except, unitKeywords) {
  const kws = unitKeywords ?? [];
  if (except && KW_LIST(except).some(a => keywordPhraseMatches(a, kws))) return false;
  const alts = KW_LIST(phrase);
  return !alts.length || alts.some(a => keywordPhraseMatches(a, kws));
}

/** Who a clause protects (see the head of this section). */
function whoOf(c) {
  let m;
  // not this unit's own protection: units it screens, an enemy unit, a transport it rides in, a model it guards
  if (/\bbecause of (?:this|that|a model in this|one or more models in this) (?:[\w’ -]*?)(?:unit|model)\b/i.test(c)) return { who: null };
  if (/as a result of this terrain feature|\bthis unit is embarked within\b|\bwhile a model is affected by this ability\b|\bits targets have\b/i.test(c)) return { who: null };
  // "select one friendly VEHICLE model within 3\" ... that model has ...": another model's protection
  if (/\bselect one (?:other )?friendly\b/i.test(c)) return { who: null };
  // a result that helps the ENEMY ("The target unit has 4+ InSv until your unit has shot")
  if (/\bthe target(?: unit)? has\b/i.test(c)) return { who: null };
  if (/\b(?:that|the|an|each) enemy (?:unit|model)s?\b[^.]*\b(?:has|have|cannot have)\b/i.test(c) && !/\btargets? (?:this|your|the bearer)/i.test(c)) return { who: null };
  // the CHARACTER models of the unit only
  if ((m = c.match(/\bwhile (?:an? |one or more )?(.+?) models? (?:is|are) (?:leading|in the same unit as|attached to) (?:this|that|the bearer’s|this model’s) (?:unit|model)(?:’s unit)?[^,]*, (?:that|those) [^,]*?\b(?:has|have)\b/i))) return { who: 'characters', phrase: m[1] };
  if ((m = c.match(/\bwhile (?:an? )?(.+?) models? is leading a unit that (?:contains|includes) .*?, that [^,]*?\b(?:has|have)\b/i))) return { who: 'characters', phrase: m[1] };
  if ((m = c.match(/\bwhile this (?:unit|model) is in the same unit as an? (.+?) model, that [^,]*?\b(?:has|have)\b/i))) return { who: 'characters', phrase: m[1] };
  if (/\bwhile this (?:unit|model) is in the same unit as [^,]*, [^,]*?\b(?:has|have)\b/i.test(c)) return { who: 'characters' };
  if (/\bother character models (?:in|attached to) (?:this|that) unit have\b/i.test(c)) return { who: 'characters', others: true };
  if (/\bcharacter models in (?:this|that) unit have\b/i.test(c) || /\b[Ww]hile this unit contains [^,]*, [A-Z][\w’-]+ has\b/.test(c)) return { who: 'characters' };
  // an aura: friendly units with the keywords, within range of this model
  if ((m = c.match(/\bwhile a friendly (.+?) (?:unit|model)(?: \(excluding ([^)]+?) (?:units?|models?)\))? is (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer|fortification)\b/i))
    || (m = c.match(/\bfriendly (.+?) (?:units|models)(?: \(excluding ([^)]+?) (?:units?|models?)\))? (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer)\b/i))) return { who: 'aura', phrase: m[1], except: m[2] ?? null };
  // "If that CHARACTER model is a MAGUS, PRIMUS or ACOLYTE ICONWARD, that model has ...": the leader of that kind alone
  if ((m = c.match(/\bif that CHARACTER model is an? ([^,]+?), that model (?:has|have)\b/i))) return { who: 'characters', phrase: m[1] };
  // "While a friendly X unit (excluding Y units) is within range of an objective, attacks that target that unit ..."
  if ((m = c.match(/\bwhile a friendly (.+?) (?:unit|model)(?: \(excluding ([^)]+?) (?:units?|models?)\))? is within range of\b/i))) return { who: 'army', phrase: m[1], except: m[2] ?? null, situational: true };
  // a rule of the army: friendly units with the keywords ("... with this ability": the units that carry the rule)
  if (/\bfriendly [^.]*? (?:units|models) with this ability (?:have|has)\b/i.test(c)) return { who: 'self' };
  // ("Friendly TECH-PRIEST models have ...": the models with the keyword, not the unit they lead - `models`)
  if ((m = c.match(/(?:^|\. )friendly (.+?) (units|models)(?: \(excluding ([^)]+?) (?:units?|models?)\))? (?:have|has)\b/i))) return { who: 'army', phrase: m[1], except: m[3] ?? null, ...(/models/i.test(m[2]) ? { models: true } : {}) };
  if ((m = c.match(/^(.+?) (units|models) from your army (?:have|has)\b/i))) return { who: 'army', phrase: m[1], ...(/models/i.test(m[2]) ? { models: true } : {}) };
  // the unit this model leads
  if ((m = c.match(/\bwhile (?:this model|the bearer|this unit) is (?:leading|attached to) an? (.*?)unit\b([^,:]*)/i))) {
    const kw = m[1].trim(), more = m[2].trim();
    return { who: 'led', ...(kw ? { ledKw: kw } : {}), ...(more ? { situational: true } : {}) };
  }
  if (/\bwhile this model is part of an attached unit\b/i.test(c)) return { who: 'self', attached: true };
  // this unit, while a leader of some kind leads it
  if ((m = c.match(/\bwhile (?:an? )?(.+?)(?: model)? is leading (?:this unit|a unit that includes[^,]*),/i))) return { who: 'self', needsLeader: m[1] };
  return { who: 'self' };
}

// the lead-ins that say who and when, which are not conditions of their own
const DEF_LEADINS = [
  /^[^.]*? (?:model|unit)s? only(?: \([^)]*\))?\.\s*/i,                                                          // an enhancement's "X model only."
  /\bwhile a friendly .+? (?:unit|model)(?: \([^)]*\))? is (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer|fortification),?/i,
  /\b(?:ranged |melee )?attacks that target that unit(?: with a s greater than that unit’s t)?\b/i,
  /\bfriendly .+? (?:units|models)(?: \([^)]*\))? (?:wholly )?within \d+" of (?:this|the) (?:unit|model|bearer)\b/i,
  /\bwhile (?:this model|the bearer|this unit) is (?:leading|attached to) an? (?:[A-Z][\w’ -]*? )?unit,?/i,
  /\bwhile this model is part of an attached unit,?/i,
  /\bwhile (?:an? |one or more )?.+? models? (?:is|are) (?:leading|in the same unit as|attached to) (?:this|that|the bearer’s|this model’s) (?:unit|model)(?:’s unit)?,?/i,
  /\bwhile (?:an? )?.+?(?: model)? is leading (?:this unit|a unit that includes [^,]*),?/i,
  /\bwhile this (?:unit|model) is in the same unit as an? .+? model,?/i,
  /\bif (?:this|that) (?:model|unit) has the [^,]+? keyword,?/i,
  /\b[Ww]hile this unit contains one or more [A-Z][A-Z’' -]+ models,?/,
  /\beach time (?:a model makes )?an? (?:ranged |melee )?attack (?:that )?(?:targets|is allocated to|is made against) (?:a model in )?(?:this|your|that|the bearer’s?) ?(?:unit|model|psyker|[A-Z]+)?(?: \([^)]*\))?,?/i,
  /\bif the strength characteristic of that attack is greater than (?:the toughness characteristic of )?(?:this|your|that) (?:unit|model)(?:’s toughness characteristic)?,?/i,
  /\b(?:ranged |melee )?attacks (?:that target|allocated to) (?:this|your) (?:unit|model)(?: with a s greater than (?:this|your) (?:unit|model)’s t)?\b/i,
];
const DEF_CONDITION = /\b(?:if|while|whilst|when|once|twice|until|unless|instead|you can|select(?:ed)?|roll(?:ing)? (?:one|a|an|two|three|\d)\b|D[36]\b|after|before|during|in (?:your|the|each|that|this) (?:[\w’-]+ )?(?:phase|turn|battle round)|at the (?:start|end)|first time)\b/i;

/**
 * Parse defensive effects from one ability's / detachment rule's / stratagem's text.
 * -> [{ label, apply, phases, who, phrase?, except?, needsLeader?, ledKw?, selfKw?, attached?, others?, situational?, always? }]
 * apply patches the defender mods (unit scope) or the group (InSv / dr / drAtk / fnp / W).
 */
export function parseDefensiveText(text) {
  const out = [];
  let prev = null, prevConditional = false, activated = false, menu = false, para = -1;
  let paraPhases = null;     // "In the Fight phase, ... you can select one of the following: • ...": the paragraph's phase
  for (const cl of clausesOf(text)) {
    if (cl.para !== para) { para = cl.para; activated = false; paraPhases = null; }
    if (cl.leadOnly) {
      if (MENU.test(cl.text)) menu = true;
      if (ACTIVATION.test(cl.text)) activated = true;
      const lp = phasesOf(norm(cl.text)); if (lp.length === 1) paraPhases = lp;
      continue;
    }
    const c = cl.text;
    let w = whoOf(c);
    // "If that unit has the X keyword, models in that unit have ... instead": the unit of the clause before
    if (w.who === 'self' && prev && prev.who !== 'self' && /\bthat (?:unit|model)\b/i.test(c) && !/\b(?:this (?:unit|model)|the bearer)\b/i.test(c)) w = { ...prev };
    if (w.who == null) { prev = w; continue; }
    if (cl.only) w = { ...w, only: cl.only };
    let m;
    // "..., Wraith Construct models in that unit have ...": only such a unit
    if (w.who === 'led' && !w.ledKw && (m = c.match(/, ([A-Z][\w’ -]*?) models in that unit (?:have|has)\b/))) w = { ...w, ledKw: m[1].trim() };
    // one model's rule (19.04: "abilities that affect a single specified model only ever apply to that model") or the unit's
    const single = /\b(?:this model|the bearer|this PSYKER|it) (?:has|gains?)\b|\b(?:allocated to|targets|made against) (?:this model|the bearer|this PSYKER)\b|\bof the bearer\b|\bthe bearer’s (?:Wounds|Toughness|Save)\b|^(?:This model|The bearer):? /i.test(c)
      && !/\b(?:this unit|the bearer’s unit|this model’s unit|models in (?:this|that|the|it)\b|that unit has)\b/i.test(c);
    if (single && (w.who === 'self' || w.who === 'led')) w = { ...w, model: true };
    if ((m = c.match(/\bif (?:this|that) (?:model|unit) has the ([^,]+?) keyword\b/i))) w = /\bthat unit\b/i.test(m[0]) ? { ...w, ledKw: m[1].trim() } : { ...w, selfKw: m[1].trim() };
    else if ((m = c.match(/\b[Ww]hile this unit contains one or more ([A-Z][A-Z’' -]+?) models\b/))) w = { ...w, selfKw: m[1].trim() };
    // what is left of the clause once the who / when lead-ins are taken out: any other condition makes it situational
    let rest = c;
    for (const re of DEF_LEADINS) rest = rest.replace(re, ' ');
    rest = rest.replace(/\(note that[^)]*\)/gi, ' ');                 // a reminder, not a condition
    if (w.ledKw || w.selfKw) rest = rest.replace(/\binstead\b/gi, ' ');  // "If that unit has the X keyword, ... 4+ instead": the keyword is the condition
    const conditional = DEF_CONDITION.test(rest) || (!!cl.lead && DEF_CONDITION.test(cl.lead));
    // "Select one friendly unit. That unit has ...": what follows an activation is part of it
    const follows = prevConditional && /\b(?:that (?:unit|model)|those models|it has|they have)\b/i.test(c) && !/\b(?:this (?:unit|model)|the bearer)\b/i.test(c);
    prevConditional = conditional || follows;
    // a rule that is used ("you can use this ability. If you do, ..."): all that follows in the text is part of the use
    const wasActivated = activated;
    if (MENU.test(c)) menu = true;
    if (ACTIVATION.test(c)) activated = true;
    const situational = !!w.situational || conditional || follows || wasActivated || activated || menu;
    const ranged = /\b(?:each time a ranged attack|ranged attacks? (?:that )?targets?|ranged attacks that target)\b/i.test(c);
    const melee = /\b(?:each time a melee attack|melee attacks? (?:that )?targets?|melee attacks that target)\b/i.test(c);
    const phases = ranged && !melee ? ['shooting'] : melee && !ranged ? ['fight'] : (paraPhases ?? ['shooting', 'fight']);
    const push = (label, apply, extra = {}) => out.push({ label, apply, phases, ...w, ...(situational ? { situational: true } : {}), ...extra });
    const targetsUs = /(?:that )?targets? (?:either )?(?:this|your|that|the bearer’s) (?:\w+ )?(?:unit|model)|allocated to (?:a model in )?(?:this|your|the) (?:unit|model|bearer)|is made against this/i;
    // invulnerable saves: "4+ InSv", "a 4+ invulnerable save against ranged attacks, and a 5+ invulnerable save against melee attacks"
    const invRe = /(\d)\+\s*(?:invulnerable save|InSv)\b(?:\s+against\s+(.+?)(?=,| and (?:a|an|the) |\.|;|$| until| while| if ))?/gi;
    while ((m = invRe.exec(c))) {
      const ag = (m[2] ?? '').toLowerCase();
      const ph = /^ranged (attacks|weapons)$/.test(ag) ? ['shooting'] : /^melee (attacks|weapons)$/.test(ag) ? ['fight'] : phases;
      push(`${m[1]}+ invulnerable save`, { InSv: Number(m[1]) }, { phases: ph, ...(ag && ph === phases ? { situational: true } : {}) });
    }
    // Feel No Pain: "Feel No Pain 5+", "the Feel No Pain 4+ ability against mortal wounds and Psychic Attacks"
    const fnpRe = /Feel No Pain (\d)\+(?: ability)?(?:\s+against\s+(.+?)(?=\.|;|$|,? and (?:a|an|the) | until| instead| while| if |, which))?/gi;
    while ((m = fnpRe.exec(c))) {
      const against = (m[2] ?? '').toLowerCase();
      const v = Number(m[1]);
      const mortal = against.includes('mortal'), psychic = against.includes('psychic');
      if (mortal && psychic) push(`FNP ${v}+ vs psychic & mortal wounds`, { fnpMortal: v, fnpPsychic: v });
      else if (mortal) push(`FNP ${v}+ vs mortal wounds`, { fnpMortal: v });
      else if (psychic) push(`FNP ${v}+ vs psychic attacks`, { fnpPsychic: v });
      else push(`Feel No Pain ${v}+`, { fnp: v }, against ? { situational: true } : {});     // "against that attack": a case of its own
    }
    // a characteristic of the model itself ("This model has +1 W." - Storm Shield): part of its profile, always on
    const stat = (label, apply) => push(label, apply, { phases: ['shooting', 'fight'], ...(situational ? {} : { always: true }) });
    if ((m = c.match(/\b(?:has|have|gains?) \+(\d) W\b/i)) || (m = c.match(/\badd (\d) to (?:the bearer’s|this model’s|the) (?:Toughness and )?Wounds characteristics?\b/i))) stat(`+${m[1]} W`, { W: Number(m[1]) });
    if ((m = c.match(/\b(?:has|have|gains?) \+(\d) T\b/i)) || (m = c.match(/\badd (\d) to (?:the bearer’s|this model’s|the) Toughness(?: and Wounds)? characteristics?\b/i))) stat(`+${m[1]} T`, { T: Number(m[1]) });
    if ((m = c.match(/\b(?:the bearer|this model) has\b[^.]*?\ba Wounds characteristic of (\d+)\b/i))) stat(`${m[1]} W`, { Wset: Number(m[1]) });
    if ((m = c.match(/\ba Save characteristic of (\d)\+/i)) || (m = c.match(/(?:^|[ •])(\d)\+ Sv\b/))) stat(`${m[1]}+ save`, { Sv: Number(m[1]) });
    // Damage modifiers of the target. Two wordings, two timings (04.02.02): "each time an attack is ALLOCATED to this
    // model, subtract 1 from the Damage characteristic of that attack" acts in the Inflict Damage step (dr) - so not on
    // the mortal wounds of a Devastating Wounds critical wound, whose sequence has ended (24.10); "attacks that target
    // this unit have -1 D" changes the attack itself (drAtk) and counts there too.
    const drKind = /\ballocated\b/i.test(c) ? 'dr' : 'drAtk';
    if (/\bhave -1 D\b|-1 Damage\b|subtract 1 from the Damage|subtract 1 from that attack’s Damage/i.test(c)) push('-1 Damage', { [drKind]: 1 });
    if (/halve the D(amage)?\b/i.test(c)) push('Halve Damage', { [drKind]: 'half' });
    if (/(-1 to wound rolls|subtract 1 from the wound roll)/i.test(c) && targetsUs.test(c)) {
      if (/S greater than (this|your|that) (unit|model).s T|Strength .* greater than .* Toughness/i.test(c)) push('-1 to wound if S > T', { woundModIfSGreaterT: -1 });
      else push('-1 to wound', { woundMod: -1 });
    }
    if (/(-1 to hit rolls|subtract 1 from the hit roll)/i.test(c) && targetsUs.test(c)) push('-1 to hit', { hitMod: -1 });
    if (/that target (this|your) (unit|model) have -1 AP/i.test(c) || (/worsen the Armour Penetration characteristic of that attack by 1/i.test(c) && targetsUs.test(c))) push('-1 AP (incoming)', { apReduce: 1 });
    // Stealth (24.33) and the benefit of cover (13.08): for ranged attacks
    if (/\b(?:has|have|gains?)\b[^.]*?\bStealth\b(?! Drone)/i.test(c) && !/cannot have/i.test(c)) push('Stealth (cover vs ranged)', { cover: true }, { phases: ['shooting'] });
    if (/\b(?:has|have) the benefit of cover\b/i.test(c) && !/cannot have|\bif [^,]*\b(?:has|have) the benefit of cover/i.test(c)) push('Benefit of cover', { cover: true }, { phases: ['shooting'] });
    prev = w;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Stratagems

/** 'attack' | 'defend' | null — from the WHEN line. */
export function stratagemRole(s) {
  const w = norm(s.when);
  if (/enemy unit (targets|has selected|selects)[^.]*friendly/i.test(w) || /targets? a friendly/i.test(w)) return 'defend';
  if (/friendly[^.]*is selected to (shoot|fight|attack)/i.test(w) || /selected to (shoot|fight)/i.test(w)) return 'attack';
  // older wording: "Your Shooting phase or the Fight phase." + the effect says who it helps
  const e = norm(s.effect);
  const tg = norm(s.target);
  if (/enemy unit has selected its targets|selected as the target of/i.test(`${w} ${tg}`) || /(an attack|attacks?) (that )?targets? (either )?(this|your) (\w+ )?unit/i.test(e)) return 'defend';
  // what the effect does decides: one that protects its unit and changes none of its attacks is a rule of the target
  // ("models in your unit have the Feel No Pain 5+ ability", "your unit has a 4+ invulnerable save")
  const protects = parseDefensiveText(s.effect ?? '').length > 0;
  const attacks = !!parseOffensive(s.effect ?? '');
  if (protects && !attacks) return 'defend';
  if (attacks || OFFENSIVE_SUBJECT.test(e) || parseMortal(e)) return 'attack';
  return null;
}

/** Calculator phases a stratagem can be used in. */
export function stratagemPhases(s) {
  const p = String(s.phase ?? '').toLowerCase();
  const out = [];
  if (p.includes('shooting') || p.includes('any')) out.push('shooting');
  if (p.includes('fight') || p.includes('any') || (p.includes('charge') && /mortal wound/i.test(s.effect ?? ''))) out.push('fight');
  return out;
}

// Can `phrase` ("ORKS VEHICLE", "ADEPTUS ASTARTES MOUNTED/SPEEDER",
// "Blood Claws/Thunderwolf Cavalry/Wulfen") be read as keywords the unit has?
// "/" is ambiguous in print (between whole keywords, or between single words),
// so either reading is accepted.
function segmentMatches(phrase, kws) {
  const words = phrase.toUpperCase().split(/\s+/).filter(Boolean);
  const memo = new Map();
  const seg = (i) => {
    if (i >= words.length) return true;
    if (memo.has(i)) return memo.get(i);
    let ok = false;
    for (let j = i + 1; j <= words.length && !ok; j++) {
      const chunk = words.slice(i, j);
      const alts = chunk.length === 1 ? chunk[0].split('/') : [chunk.join(' ')];
      if (alts.some(a => kws.has(a)) && seg(j)) ok = true;
    }
    memo.set(i, ok);
    return ok;
  };
  return seg(0);
}

export function keywordPhraseMatches(phrase, unitKeywords) {
  const kws = new Set(unitKeywords.map(k => k.toUpperCase()));
  const p = String(phrase ?? '').trim();
  if (!p) return true;
  if (segmentMatches(p, kws)) return true;
  return p.includes('/') && p.split('/').some(alt => segmentMatches(alt, kws));
}

/**
 * Does the WHEN line's "friendly X unit (excluding Y units)" - or, in the older wording, the TARGET line's "One X, Y
 * or Z unit from your army" - fit this unit? Any one of the alternatives listed, each of them one or more keywords.
 */
export function stratagemEligible(s, unitKeywords) {
  const w = norm(s.when);
  // (each word ends at its space: the phrase cannot be cut in more than one way, so no backtracking blow-up)
  const PH = "((?:[A-Za-z’'\\/-]+,? ){0,10}?)";
  let m = w.match(new RegExp(`friendly (?:attached |unengaged |engaged )*${PH}unit\\b(?:\\s*\\(excluding ([^)]+?) units?\\))?`, 'i'));
  if (!m) {
    // older wording: "TARGET: One NECRONS unit from your army ..." / "One Cryptek Infantry unit from your army"
    m = norm(s.target).match(new RegExp(`^One (?:or more )?(?:friendly )?(?:unengaged |engaged |attached |other )*${PH}(?:unit|model)s?\\b(?: \\(excluding ([^)]+?) (?:units?|models?)\\))?`, 'i'));
    if (!m) return true;
  }
  return unitPhraseFits((m[1] ?? '').trim(), m[2] ?? null, unitKeywords);
}

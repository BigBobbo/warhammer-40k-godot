// 📜 Rules (1.203.0): an army's rules on one crib sheet - the army rule (its choices, such as the Adeptus Custodes
// ka'tah, as cards, the favoured one starred), army-wide abilities, detachment rules, the enhancements in the list,
// every stratagem by phase, and one line per unit with what it can do. The rules' own words, set out small and
// dense: a reference on the screen, as the Intel tab is.
//
// Pure module (no DOM, no dataset): tests/calc-cribsheet.test.mjs.

import { stratagemPhases } from './phasesheet.mjs';

/** The crib sheet's phases, in the order of a turn. */
export const CRIB_PHASES = [
  { id: 'command', name: 'Command' }, { id: 'movement', name: 'Movement' }, { id: 'shooting', name: 'Shooting' },
  { id: 'charge', name: 'Charge' }, { id: 'fight', name: 'Fight' }, { id: 'always', name: 'Any phase' },
];
const TURN_IDS = ['command', 'movement', 'shooting', 'charge', 'fight'];

const clean = (t) => String(t ?? '').replace(/[‘’ʼ`]/g, "'").replace(/[ \t]+/g, ' ').trim();
const isCapsName = (l) => /^[A-Z][A-Z'’ \-]{2,40}$/.test(l) && /[A-Z]{3}/.test(l);

/**
 * A rule's text split into its lead-in and its choices: a heading in capitals, then (optionally) a line saying what it
 * is ("KA'TAH ABILITY"), then WHEN: / TARGET: / EFFECT: (the effect runs on to the next heading).
 * -> { intro: [line], blocks: [{ name, kind, when, target, effect }] }
 */
export function splitBlocks(text) {
  const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(Boolean);
  const intro = [], blocks = [];
  let cur = null, field = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], next = lines[i + 1] ?? '', after = lines[i + 2] ?? '';
    const starts = isCapsName(l) && (/^WHEN:/i.test(next) || (/ABILITY$/i.test(next) && /^WHEN:/i.test(after)));
    if (starts) {
      cur = { name: l, kind: /ABILITY$/i.test(next) ? next : '', when: '', target: '', effect: '' };
      blocks.push(cur);
      if (cur.kind) i++;
      field = null;
      continue;
    }
    const f = l.match(/^(WHEN|TARGET|EFFECT|RESTRICTIONS?):\s*(.*)$/i);
    if (cur && f) { field = f[1].toLowerCase().replace(/s$/, ''); cur[field] = f[2]; continue; }
    if (cur && field) { cur[field] += `\n${l}`; continue; }
    intro.push(l);
  }
  return { intro, blocks };
}

/** "Favoured ka'tah: Dacatarai / Additional Effect: ..." in a detachment rule -> { name, extra } or null. */
export function favouredOf(text) {
  const t = String(text ?? '');
  const m = t.match(/Favoured ka.?tah:\s*([^\n/]+)/i);
  if (!m) return null;
  const x = t.match(/Additional Effect:\s*([\s\S]+)$/i);
  return { name: clean(m[1]), extra: x ? clean(x[1].split(/\n(?=[A-Z][^:\n]{2,40}:)/)[0]) : '' };
}

/** The phase a stratagem is listed under (the first phase its own words name), and whose turn it is used in. */
export function stratSlot(st) {
  const ph = clean(st.phase).toLowerCase();
  const named = TURN_IDS.filter(id => ph.includes(id));
  const turn = clean(st.turn).toLowerCase();
  const who = /either/.test(turn) ? 'both' : /opponent/.test(turn) ? 'opp' : 'you';
  let phase = named[0] ?? 'always';
  // "either player's turn" with only the opponent's phase named in WHEN: still under that phase (stratagemPhases)
  if (!named.length) { const p = stratagemPhases(st).find(id => TURN_IDS.includes(id)); if (p) phase = p; }
  return { phase, who };
}

/**
 * The crib sheet's content from what the adapter gives (armyIntel + abilitiesOf per unit):
 * input: { faction, detachments, armyRules: [{ name, text }], detachmentRules: [{ name, text, detachment }],
 *          stratagems: [{ name, cp, phase, turn, when, target, effect, detachment, missing }],
 *          units: [{ name, models, stats: [{ name, M, T, Sv, InSv, W, Ld, OC }], fnp, abilities: [{ name, type, member, text }],
 *                    weapons: [{ label, range, count, melee, A, skill, S, AP, D, tags }] }] }
 * -> { faction, detachments, army: [{ name, intro, blocks: [{ ..., favoured, extra }] }], armyWide, detachment,
 *      enhancements, strats: [{ phase, name, list }], core: [...], units }
 */
export function cribSheet(input) {
  const fav = (input.detachmentRules ?? []).map(d => favouredOf(d.text)).filter(Boolean);
  const favKey = (n) => clean(n).toLowerCase().replace(/[^a-z]/g, '');
  const army = (input.armyRules ?? []).map(r => {
    const { intro, blocks } = splitBlocks(r.text);
    for (const b of blocks) {
      const f = fav.find(x => favKey(x.name) === favKey(b.name));
      if (f) { b.favoured = true; b.extra = f.extra; }
    }
    // the lead-in up to the favoured-choice explanation (the ★ on its card says that), without the token reminder
    const cut = intro.findIndex(l => /^Favoured\b/i.test(l));
    const lead = (cut < 0 ? intro : intro.slice(0, cut)).filter(l => !/^(Example:|We recommend)/i.test(l));
    return { name: r.name, intro: lead, blocks };
  });
  // abilities that several units share and that come from the faction (Aegis of the Emperor): once, with the units
  const wide = new Map(), enh = [], units = [];
  for (const u of input.units ?? []) {
    const own = [], core = [];
    const seen = new Set();
    for (const a of u.abilities ?? []) {
      const key = `${a.type}|${clean(a.name)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (a.type === 'faction') {
        const w = wide.get(clean(a.name)) ?? { name: clean(a.name), text: a.text, units: [] };
        if (!w.units.includes(u.name)) w.units.push(u.name);
        wide.set(clean(a.name), w);
      } else if (a.type === 'enhancement') enh.push({ name: clean(a.name).replace(/\s*\(enhancement\)$/i, ''), bearer: a.member, unit: u.name, text: a.text });
      else if (a.type === 'core') core.push(clean(a.name).replace(/^The unit has the |\.$/g, ''));
      else own.push({ name: clean(a.name), type: a.type, member: a.member, text: a.text });
    }
    const weapons = (u.weapons ?? []).map(w => ({ label: clean(w.label), range: w.range, count: w.count, melee: !!w.melee,
      A: w.A, skill: w.skill ?? null, S: w.S, AP: w.AP, D: w.D, tags: w.tags ?? [] }));
    const row = { name: u.name, models: u.models, stats: u.stats ?? [], fnp: u.fnp ?? null, core: [...new Set(core)], abilities: own, weapons, count: 1,
      wahapedia: (u.wahapedia ?? []).filter(l => l?.url && /^https:\/\/wahapedia\.ru\//.test(l.url)) };
    // the same datasheet twice with the same rules ("Shield-Captain (1)" and "(2)"): one line, x2
    const base = u.name.replace(/\s*\(\d+\)$/, '');
    const sig = JSON.stringify([base, row.stats.map(x => [x.M, x.T, x.Sv, x.InSv, x.W, x.Ld, x.OC]), row.fnp, row.core, own.map(a => [a.name, a.text]), weapons]);
    const same = units.find(x => x.sig === sig);
    if (same) { same.count++; same.name = base; } else units.push({ ...row, sig });
  }
  for (const u of units) delete u.sig;
  // stratagems: the detachments' by phase, the core ones apart (every army has them)
  const isCore = (st) => !st.detachment || /^core$/i.test(st.detachment);
  const strats = CRIB_PHASES.map(p => ({ phase: p.id, name: p.name, list: [] }));
  const core = [];
  for (const st of input.stratagems ?? []) {
    const slot = stratSlot(st), row = { ...st, ...slot };
    if (isCore(st)) core.push(row);
    else strats.find(p => p.phase === slot.phase).list.push(row);
  }
  return {
    faction: input.faction, detachments: input.detachments ?? [],
    army, armyWide: [...wide.values()],
    detachment: (input.detachmentRules ?? []).map(d => ({ name: clean(d.name), detachment: d.detachment ?? '', text: d.text })),
    enhancements: enh, strats: strats.filter(p => p.list.length), core, units,
  };
}

const WHO = { you: ['Your turn', 'you'], opp: ["Opponent's turn", 'opp'], both: ['Either turn', 'both'] };
const PH_NAME = Object.fromEntries(CRIB_PHASES.map(p => [p.id, p.name]));

/** The sheet as HTML (classes crib-*). c = cribSheet(...), esc = the app's escape. */
export function cribSheetHtml(c, esc) {
  const txt = (t) => esc(String(t ?? '')).replace(/\n/g, '<br>');
  const block = (b) => `<div class="crib-card${b.favoured ? ' fav' : ''}" data-crib-block="${esc(b.name)}">
      <div class="crib-h"><b>${b.favoured ? '★ ' : ''}${esc(b.name)}</b>${b.when ? `<span class="crib-when">${esc(b.when)}</span>` : ''}</div>
      ${b.target ? `<div class="crib-t"><span class="crib-k">Target</span> ${txt(b.target)}</div>` : ''}
      <div class="crib-e">${txt(b.effect)}</div>
      ${b.favoured && b.extra ? `<div class="crib-fav"><span class="crib-k">★ Favoured</span> ${txt(b.extra)}</div>` : ''}</div>`;
  const army = c.army.map(r => `<section class="crib-sec" data-crib="army" id="crib-army">
      <h3>${esc(r.name)} <span class="crib-sub">army rule</span></h3>
      ${r.intro.length ? `<div class="crib-intro">${r.intro.map(l => esc(l)).join(' ')}</div>` : ''}
      ${r.blocks.some(b => b.favoured) ? '<div class="crib-intro">★ Favoured by your detachment: it has the additional effect on its card.</div>' : ''}
      ${r.blocks.length ? `<div class="crib-grid">${r.blocks.map(block).join('')}</div>` : ''}</section>`).join('');
  const rule = (name, text, sub = '') => `<div class="crib-card"><div class="crib-h"><b>${esc(name)}</b>${sub ? `<span class="crib-when">${esc(sub)}</span>` : ''}</div><div class="crib-e">${txt(text)}</div></div>`;
  const wide = c.armyWide.length ? `<section class="crib-sec" data-crib="wide" id="crib-wide"><h3>Army-wide abilities</h3><div class="crib-grid">${c.armyWide.map(w => rule(w.name, w.text, w.units.length > 2 ? `${w.units.length} units` : w.units.join(', '))).join('')}</div></section>` : '';
  const det = c.detachment.length ? `<section class="crib-sec" data-crib="detachment" id="crib-detachment"><h3>Detachment rules</h3><div class="crib-grid">${c.detachment.map(d => rule(d.name, d.text)).join('')}</div></section>` : '';
  const enh = c.enhancements.length ? `<section class="crib-sec" data-crib="enhancements" id="crib-enhancements"><h3>Enhancements</h3><div class="crib-grid">${c.enhancements.map(e => rule(e.name, e.text, e.bearer)).join('')}</div></section>` : '';
  const stratRow = (s) => `<div class="crib-strat" data-crib-strat="${esc(s.name)}">
      <div class="crib-h"><span class="crib-cp">${s.cp}CP</span> <b>${esc(s.name)}</b> <span class="crib-who ${WHO[s.who][1]}">${WHO[s.who][0]}</span>${s.detachment && !/^core$/i.test(s.detachment) && c.detachments.length > 1 ? `<span class="crib-sub">${esc(s.detachment)}</span>` : ''}</div>
      ${s.missing ? '<div class="crib-e muted">No 11e text in the dataset.</div>' : `<div class="crib-t"><span class="crib-k">When</span> ${txt(s.when)}</div>${s.target ? `<div class="crib-t"><span class="crib-k">Target</span> ${txt(s.target)}</div>` : ''}<div class="crib-e">${txt(s.effect)}</div>`}</div>`;
  const strats = c.strats.length ? `<section class="crib-sec" data-crib="strats"><h3>Stratagems</h3>${c.strats.map(p => `<div class="crib-phase" data-crib-phase="${p.phase}" id="crib-ph-${p.phase}"><div class="crib-ph">${esc(p.name)}</div><div class="crib-grid">${p.list.map(stratRow).join('')}</div></div>`).join('')}</section>` : '';
  const core = c.core.length ? `<details class="crib-sec more" data-crib="core" id="crib-core"><summary>Core stratagems (${c.core.length}) <span class="crib-sub">every army</span></summary>
      ${CRIB_PHASES.map(p => { const l = c.core.filter(s => s.phase === p.id); return l.length ? `<div class="crib-phase"><div class="crib-ph">${esc(PH_NAME[p.id])}</div><div class="crib-grid">${l.map(stratRow).join('')}</div></div>` : ''; }).join('')}</details>` : '';
  // the stat line as a datasheet does it: a labelled box per characteristic, one row per model profile
  const statTable = (stats) => {
    const seen = new Set(), rows = stats.filter(s => { const k = [s.M, s.T, s.Sv, s.InSv, s.W, s.Ld, s.OC].join('|'); return !seen.has(k) && seen.add(k); });
    if (!rows.length) return '';
    const named = rows.length > 1, inv = rows.some(s => s.InSv);
    const cols = [['M', s => `${s.M}"`], ['T', s => s.T], ['Sv', s => `${s.Sv}+`], ...(inv ? [['Inv', s => (s.InSv ? `${s.InSv}++` : '–')]] : []),
      ['W', s => s.W], ['Ld', s => (s.Ld == null ? '–' : `${s.Ld}+`)], ['OC', s => s.OC]];
    return `<table class="crib-stat"><thead><tr>${named ? '<th class="nm"></th>' : ''}${cols.map(([h]) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(s => `<tr>${named ? `<td class="nm">${esc(s.name ?? s.member ?? '')}</td>` : ''}${cols.map(([, f]) => `<td>${esc(String(f(s)))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  };
  // ranged then melee in one table, so the columns line up
  const weaponTable = (ws) => {
    if (!ws.length) return '';
    const part = (list, melee) => list.length ? `<tr class="crib-wh"><th class="wn">${melee ? 'Melee' : 'Ranged'} weapons</th><th>Range</th><th>A</th><th>${melee ? 'WS' : 'BS'}</th><th>S</th><th>AP</th><th>D</th></tr>
      ${list.map(w => `<tr data-crib-weapon="${esc(w.label)}"><td class="wn">${w.count > 1 ? `<span class="crib-n">${w.count}×</span> ` : ''}${esc(w.label)}${w.tags.length ? `<div class="crib-kw">[${esc(w.tags.join(', '))}]</div>` : ''}</td>
        <td>${esc(String(w.range ?? ''))}</td><td>${esc(String(w.A ?? ''))}</td><td>${w.skill == null ? 'N/A' : `${esc(String(w.skill))}+`}</td><td>${esc(String(w.S ?? ''))}</td><td>${esc(String(w.AP ?? ''))}</td><td>${esc(String(w.D ?? ''))}</td></tr>`).join('')}` : '';
    return `<table class="crib-wpn">${part(ws.filter(w => !w.melee), false)}${part(ws.filter(w => w.melee), true)}</table>`;
  };
  // the datasheet's Wahapedia page in a new tab, to check the exact wording (one link per datasheet in the unit)
  const wahaLinks = (u) => (u.wahapedia ?? []).length ? `<span class="crib-waha">${u.wahapedia.map(l =>
    `<a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" data-wahapedia="${esc(l.name)}" data-exact="${l.exact === false ? 0 : 1}" title="${esc(l.name)}${l.exact === false ? ': no 11th edition page on Wahapedia, opens the faction’s page' : ' on Wahapedia (11th edition)'}">${u.wahapedia.length > 1 ? esc(l.name) : 'Wahapedia'}${l.exact === false ? ' (faction)' : ''} ↗</a>`).join('')}</span>` : '';
  const unit = (u) => `<div class="crib-unit" data-crib-unit="${esc(u.name)}">
      <div class="crib-h"><b>${esc(u.name)}${u.count > 1 ? ` ×${u.count}` : ''}</b>${u.models ? `<span class="crib-sub">${u.models} model${u.models === 1 ? '' : 's'}</span>` : ''}${wahaLinks(u)}</div>
      ${statTable(u.stats)}
      ${u.core.length || u.fnp ? `<div class="crib-tags">${[...u.core, ...(u.fnp && !u.core.some(x => /feel no pain/i.test(x)) ? [`FNP ${u.fnp}+`] : [])].map(t => `<span class="tag">${esc(t)}</span>`).join('')}</div>` : ''}
      ${weaponTable(u.weapons ?? [])}
      ${u.abilities.map(a => `<div class="crib-ab"><b>${esc(a.name)}</b>${a.type === 'wargear' ? ' <span class="crib-sub">wargear</span>' : ''}: ${txt(a.text)}</div>`).join('')}</div>`;
  const units = c.units.length ? `<section class="crib-sec" data-crib="units" id="crib-units"><h3>Units</h3><div class="crib-grid wide">${c.units.map(unit).join('')}</div></section>` : '';
  // a row of jumps to each part of the sheet
  const parts = [[army, 'army', c.army[0]?.name ?? 'Army rule'], [det, 'detachment', 'Detachment'], [wide, 'wide', 'Army-wide'], [enh, 'enhancements', 'Enhancements'],
    ...c.strats.map(p => [strats, `ph-${p.phase}`, p.name]), [units, 'units', 'Units'], [core, 'core', 'Core strats']].filter(([h]) => h);
  const jump = `<div class="crib-jump" id="crib-jump">${parts.map(([, k, n]) => `<button class="chip" data-action="crib-jump" data-to="crib-${k}">${esc(n)}</button>`).join('')}</div>`;
  return `<div class="crib" id="crib-sheet">${jump}${army}${det}${wide}${enh}${strats}${units}${core}</div>`;
}

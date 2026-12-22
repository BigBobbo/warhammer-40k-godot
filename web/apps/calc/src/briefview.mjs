// Matchup brief: one screen for the minutes after pairings — the missions and
// deployment this pairing gives, the forecast headline, which enemy units hurt
// you most (and from how far), your best answer to each of their big units,
// which secondary cards are dead, the units worth secondary VP, and the
// stratagems they can use in your turn. Everything comes from data the app
// already has (the lists, the calculator's unit-vs-unit results, the mission
// deck); nothing is typed in.
//
// app.js owns the shared state and calls in through initBrief().

import { boardUnit, armyIntel, armyTricks, unitIntel } from './adapter.mjs';
import { PRIMARIES } from './missions-11e.mjs';
import { boardContext } from './boardview.mjs';
import { layoutLetter, dispositionName } from '@w40k/geometry/board';
import { matchupData, registerHost } from './missionview.mjs';
import { roundLabel } from './eventview.mjs';

let ctx = null;            // { state, esc, wide }
const TRICKS = new WeakMap();   // army.units -> armyTricks(army)
// sections fold on a phone (the threats stay open); app.js records the toggles in state.briefOpen
const fold = (key, title, body, dflt) => `<details class="more brief-sec" data-details="brief-${key}" ${(ctx.state.briefOpen?.[key] ?? dflt) ? 'open' : ''}><summary>${title}</summary>${body}</details>`;
const other = (p) => (p === 'A' ? 'B' : 'A');
const pct = (p) => `${Math.round(p * 100)}%`;

export function initBrief(c) {
  ctx = c;
  // re-drawn in place when the unit-vs-unit odds or the forecast arrive
  registerHost('brief-host', () => briefHtml());
  registerHost('opp-host', () => oppSheetHtml());
}

/** How much of target t (of side Y) unit a (of side X) removes, by its better attack. */
function bite(pairs, X, a, Y, t) {
  const pr = pairs?.[`${X}:${a.key}`]?.[`${Y}:${t.key}`];
  if (!pr || !(pr.W > 0)) return null;
  const s = Math.min(1, (pr.sMu ?? 0) / pr.W), f = Math.min(1, (pr.fMu ?? 0) / pr.W);
  return f > s ? { p: f, how: 'in a fight', kill: pr.fight ?? 0 } : { p: s, how: 'shooting', kill: pr.shoot ?? 0 };
}
function reach(cu, army = null) {
  const u = boardUnit(cu, army);
  const maxR = u.ranges.length ? Math.max(...u.ranges) : 0;
  return [`M${u.move}"`, maxR ? `shoots ${maxR}" (reaches ${u.move + maxR}")` : null, u.melee ? `charge ${u.move + 7}" on average, ${u.move + 12}" at most` : null].filter(Boolean).join(' · ');
}

export function briefHtml() {
  const st = ctx.state, esc = ctx.esc;
  if (!st.armies.A || !st.armies.B) return '';
  const d = matchupData();
  const me = d.me, opp = other(me);
  const mine = st.armies[me], theirs = st.armies[opp];
  const bc = boardContext();
  const label = roundLabel();
  const r = d.result;
  const pWin = r ? (me === 'A' ? r.pWinA : r.pWinB) : null;
  const primary = (X) => { const name = bc.missions[X]; return `<b>${esc(name ?? '?')}</b>${PRIMARIES[name] ? ` — <span class="muted">${esc(PRIMARIES[name].text)}</span>` : ''}`; };

  let threats = '', answers = '';
  if (d.pairs) {
    // their units by the points of mine they remove with one attack on their best target
    const rows = theirs.units.map(e => {
      let best = null;
      for (const t of mine.units) {
        const b = bite(d.pairs, opp, e, me, t);
        if (!b) continue;
        const v = b.p * (t.points || 100);
        if (!best || v > best.v) best = { ...b, t, v };
      }
      return best ? { e, ...best } : null;
    }).filter(x => x && x.p >= 0.05).sort((a, b) => b.v - a.v).slice(0, 5);
    threats = rows.length ? `<table class="dist brief" id="brief-threats"><thead><tr><th>Their unit</th><th>hurts most</th><th></th></tr></thead><tbody>${rows.map(x =>
      `<tr><td><b>${esc(x.e.name)}</b><div class="tiny muted">${esc(reach(x.e, theirs))}</div></td><td>${esc(x.t.name)}<div class="tiny muted">${x.how}${x.kill >= 0.05 ? ` · destroys it ${pct(x.kill)}` : ''}</div></td><td><b>${pct(x.p)}</b></td></tr>`).join('')}</tbody></table>`
      : '<p class="muted small">None of their units removes 5% of one of yours in one attack.</p>';
    // their most valuable units and my two best tools against each
    const big = [...theirs.units].sort((a, b) => (b.points || 0) - (a.points || 0)).slice(0, 5);
    answers = `<table class="dist brief" id="brief-answers"><thead><tr><th>Their unit</th><th>your best attack</th><th></th></tr></thead><tbody>${big.map(t => {
      const opts = mine.units.map(a => ({ a, b: bite(d.pairs, me, a, opp, t) })).filter(x => x.b && x.b.p > 0).sort((x, y) => y.b.p - x.b.p).slice(0, 2);
      return `<tr><td><b>${esc(t.name)}</b><div class="tiny muted">${t.points ? `${t.points} pts · ` : ''}${t.models} models</div></td>
        <td>${opts.length ? opts.map(o => `${esc(o.a.name)} <span class="tiny muted">${o.b.how}</span>`).join('<br>') : '<span class="muted">nothing reaches it on paper</span>'}</td>
        <td>${opts.map(o => `<b>${pct(o.b.p)}</b>`).join('<br>')}</td></tr>`;
    }).join('')}</tbody></table>`;
  }
  const dead = { mine: d.dead(me), theirs: d.dead(opp) };
  const wideNow = ctx.wide?.() ?? false;
  // every stratagem they can use in my turn, in full (the effect was cut at 190 characters, the list at 8)
  const watch = armyIntel(theirs).stratagems.filter(s => /opponent/i.test(s.turn ?? '') && !s.missing);
  // what their list has that changes how you deploy and move (cached: the lists do not change while the brief is open)
  const tricks = (TRICKS.get(theirs.units) ?? TRICKS.set(theirs.units, armyTricks(theirs)).get(theirs.units));
  return `<div class="card brief-card" id="brief">
      <div class="row"><div class="title grow">Matchup brief</div>${label ? `<span class="pill good" id="brief-round">${esc(label)}</span>` : `<span class="pill">Layout ${bc.layout ? layoutLetter(bc.layout.variant) : '?'}</span>`}</div>
      <div class="small" style="margin-top:6px"><b style="color:var(--side-${me.toLowerCase()}-ink)">You</b> · ${esc(mine.faction)} · ${esc(dispositionName(me === 'A' ? bc.dispA : bc.dispB))}: ${primary(me)}</div>
      <div class="small" style="margin-top:4px"><b style="color:var(--side-${opp.toLowerCase()}-ink)">They</b> · ${esc(theirs.faction)} · ${esc(dispositionName(opp === 'A' ? bc.dispA : bc.dispB))}: ${primary(opp)}</div>
      <div class="small muted" style="margin-top:4px" id="brief-deploy">${esc(bc.deployment?.name ?? '')} · Layout ${bc.layout ? layoutLetter(bc.layout.variant) : '?'} · first turn is rolled after deployment</div>
      <button class="fc-mini" style="margin-top:8px" data-action="view" data-value="forecast" id="brief-forecast">${r
        ? `<span><b>${pct(pWin)}</b> you win</span><span><b>${Math.round(r[me].mean)}</b> – <b>${Math.round(r[opp].mean)}</b> VP</span><span class="muted">forecast →</span>`
        : `<span class="muted">${d.busy ? 'Working out the forecast…' : 'Forecast →'}</span>`}</button>
      <div class="row" style="gap:6px;margin-top:8px"><button class="btn grow" data-action="view" data-value="board">Plan →</button><button class="btn grow" data-action="brief-grid">📊 Every unit vs every unit</button></div>
    </div>
    <div class="lay2 brief"><div class="col">
      <section class="section">${fold('threats', 'Their biggest threats', `${d.pairs ? threats : '<p class="muted small">Working out unit-vs-unit odds…</p>'}
        <div class="tiny muted">Share of your unit removed by one attack with default rules (no stratagems), each of their units on the target it hurts most.</div>`, true)}</section>
      ${tricks.length ? `<section class="section">${fold('tricks', `Plan around (${tricks.length})`, `<div id="brief-tricks">${tricks.map(t =>
        `<div class="ability" data-trick="${t.id}"><b>${esc(t.name)}</b> <span class="muted tiny">${esc(t.units.join(', '))}</span><div class="muted">${esc(t.note)}</div></div>`).join('')}</div>`, true)}</section>` : ''}
      <section class="section">${fold('answers', 'Your best answers', d.pairs ? answers : '<p class="muted small">Working out unit-vs-unit odds…</p>', wideNow)}</section>
    </div><div class="col">
      <section class="section">${fold('cards', `Secondary cards — ${dead.mine.length ? `${dead.mine.length} dead for you` : 'none dead for you'}`, `
        <div class="small">${dead.mine.length ? `Dead for you (no targets): <b>${esc(dead.mine.join(', '))}</b>.` : 'No dead cards for you.'} ${dead.theirs.length ? `Dead for them: <b>${esc(dead.theirs.join(', '))}</b>.` : 'None dead for them.'}</div>
        <div class="lab tiny muted" style="margin-top:8px">Their units worth secondary VP to you</div>${d.hitList(me)}`, wideNow)}</section>
      ${watch.length ? `<section class="section">${fold('watch', `They can do this in your turn (${watch.length})`, watch.map(s =>
        `<div class="ability" data-watch="${esc(s.name)}"><b>${esc(s.name)}</b> <span class="muted tiny">${s.cp}CP · ${esc(s.phase ?? '')}</span><div class="muted">${s.when ? `<b>When:</b> ${esc(s.when)}` : ''}${s.effect ? `${s.when ? '<br>' : ''}<b>Effect:</b> ${esc(s.effect)}` : ''}${s.restrictions ? `<br><b>Restrictions:</b> ${esc(s.restrictions)}` : ''}</div></div>`).join(''), wideNow)}</section>` : ''}
    </div></div>`;
}

// ---- Intel › Their army (1.203.0): a crib sheet for the opponent's list, like By phase is for yours. Their biggest
// threats and their best units (from the calculator's unit-vs-unit odds, as in the brief), then the gotchas: what
// changes how you deploy and move, what they can do in your turn, defences that change your numbers, and their
// once-per-battle rules. In table mode only the rules part (no calculator numbers).

/** "T10 · Sv2+ 4++ · W16 · FNP 5+" from unitIntel: the toughest model line, the best saves. */
function defenceLine(it) {
  const st = it.stats;
  if (!st.length) return '';
  const T = Math.max(...st.map(x => x.T || 0)), Sv = Math.min(...st.map(x => x.Sv || 7)), inv = st.map(x => x.InSv).filter(Boolean);
  const W = Math.max(...st.map(x => x.W || 0));
  return [`T${T}`, `Sv${Sv < 7 ? `${Sv}+` : '–'}${inv.length ? ` ${Math.min(...inv)}++` : ''}`, `W${W}${it.models > 1 ? ` ×${it.models} models` : ''}`, it.fnp ? `FNP ${it.fnp}+` : ''].filter(Boolean).join(' · ');
}
/** "Scout Squad ×2, Grey Hunters" for a phase-sheet entry. */
function entryUnits(e) {
  if (e.all) return 'all units';
  const n = new Map();
  for (const u of e.units ?? []) { const k = u.name.replace(/ \(\d+\)$/, ''); n.set(k, (n.get(k) ?? 0) + 1); }
  return [...n].map(([k, c]) => (c > 1 ? `${k} ×${c}` : k)).join(', ');
}

export function oppSheetHtml() {
  const st = ctx.state, esc = ctx.esc;
  if (!st.armies.A || !st.armies.B) return '';
  const table = !!ctx.tableMode?.();
  const d = table ? { me: st.mission?.me ?? 'A', pairs: null } : matchupData();
  const me = d.me, opp = other(me), mine = st.armies[me], theirs = st.armies[opp];
  const ai = armyIntel(theirs);
  const intel = new Map(theirs.units.map(cu => [cu.key, unitIntel(cu, theirs)]));
  const pts = theirs.units.reduce((a, u) => a + (u.points || 0), 0);
  const sec = (key, title, body, dflt = true) => fold(`opp-${key}`, title, body, dflt);
  const waiting = '<p class="muted small">Working out unit-vs-unit odds…</p>';

  // what each of their units does to mine: its best target (points of mine removed by one attack)
  const punch = new Map();
  if (d.pairs) for (const e of theirs.units) {
    let best = null;
    for (const t of mine.units) {
      const b = bite(d.pairs, opp, e, me, t);
      if (!b) continue;
      const v = b.p * (t.points || 100);
      if (!best || v > best.v) best = { ...b, t, v };
    }
    if (best) punch.set(e.key, best);
  }
  const hurts = (x) => `Removes <b>${pct(x.p)}</b> of your <b>${esc(x.t.name)}</b> ${x.how}${x.kill >= 0.05 ? ` · destroys it ${pct(x.kill)} of the time` : ''}`;

  // ⚠ their biggest threats: each of their units on the unit of mine it hurts most
  let threats = '';
  if (d.pairs) {
    const rows = theirs.units.map(e => (punch.has(e.key) ? { e, ...punch.get(e.key) } : null)).filter(x => x && x.p >= 0.05).sort((a, b) => b.v - a.v).slice(0, 5);
    threats = rows.length ? `<div id="opp-threats">${rows.map((x, i) => `<div class="ability opp-row" data-unit="${esc(x.e.key)}"><b>${i + 1}. ${esc(x.e.name)}</b> <span class="tiny muted">${x.e.points ? `${x.e.points} pts` : ''}</span>
        <div class="small">${hurts(x)}</div>
        <div class="tiny muted">${esc(reach(x.e, theirs))}</div></div>`).join('')}</div>`
      : '<p class="muted small">None of their units removes 5% of one of yours in one attack.</p>';
  }

  // ⭐ their best units: what they take off you, and how few of your units can take half of them off in one attack
  const HALF = 0.5;
  const bestRows = theirs.units.map(t => {
    const ans = d.pairs ? mine.units.map(a => ({ a, b: bite(d.pairs, me, a, opp, t) })).filter(x => x.b && x.b.p >= HALF).sort((x, y) => y.b.p - x.b.p) : [];
    const tough = d.pairs ? 1 - ans.length / Math.max(1, mine.units.length) : 0;
    const hit = punch.get(t.key) ?? null;
    return { t, ans, tough, hit, score: d.pairs ? (hit?.v ?? 0) + (t.points || 100) * tough : (t.points || 0) };
  }).sort((a, b) => b.score - a.score).slice(0, 5);
  const best = `<div id="opp-best">${bestRows.map(({ t, ans, hit }, i) => {
    const it = intel.get(t.key);
    const def = [...new Set((it?.defensive ?? []).filter(r => r.auto && !(it.fnp && /feel no pain/i.test(r.label))).map(r => r.label))];
    const names = ans.slice(0, 2).map(x => esc(x.a.name.replace(/ \(\d+\)$/, '')));
    return `<div class="ability opp-row" data-unit="${esc(t.key)}" data-answers="${ans.length}"><b>${i + 1}. ${esc(t.name)}</b> <span class="tiny muted">${t.points ? `${t.points} pts · ` : ''}${t.models} model${t.models === 1 ? '' : 's'}</span>
      <div class="small">${esc(defenceLine(it))}${def.length ? ` · <span class="muted">${esc(def.join(', '))}</span>` : ''}</div>
      ${d.pairs ? `${hit && hit.p >= 0.05 ? `<div class="small">${hurts(hit)}</div>` : ''}
      <div class="tiny ${ans.length <= 1 ? '' : 'muted'}">${ans.length ? `${ans.length === 1 ? 'Only 1' : ans.length} of your ${mine.units.length} units take${ans.length === 1 ? 's' : ''} half of it off in one attack: ${names.join(', ')}${ans.length > 2 ? '…' : ''}` : '<b>None of your units takes half of it off in one attack</b>'}</div>` : ''}</div>`;
  }).join('')}</div>`;

  // 🎭 gotchas
  const tricks = (TRICKS.get(theirs.units) ?? TRICKS.set(theirs.units, armyTricks(theirs)).get(theirs.units));
  const inYours = ai.stratagems.filter(s => /opponent/i.test(s.turn ?? '') && !s.missing);
  const watch = inYours.filter(s => s.detachment !== 'Core'), coreWatch = inYours.filter(s => s.detachment === 'Core');
  const sheet = ctx.sheetOf?.(theirs) ?? null;
  const inYourTurn = (sheet?.phases.find(p => p.id === 'enemy')?.entries ?? []).filter(e => e.kind !== 'stratagem');
  const once = sheet?.once ?? [];
  const gotchas = [
    tricks.length ? `<div class="lab tiny muted" style="margin-top:6px">Plan your deployment and moves around</div>${tricks.map(t =>
      `<div class="ability" data-gotcha="trick-${t.id}"><b>${esc(t.name)}</b> <span class="muted tiny">${esc(t.units.join(', '))}</span><div class="muted small">${esc(t.note)}</div></div>`).join('')}` : '',
    watch.length || coreWatch.length ? `<div class="lab tiny muted" style="margin-top:8px">Stratagems they can use in your turn (${watch.length + coreWatch.length})</div>${watch.map(s =>
      `<details class="ability" data-gotcha="strat"><summary><b>${esc(s.name)}</b> <span class="muted tiny">${s.cp}CP · ${esc(s.phase ?? '')}${s.detachment ? ` · ${esc(s.detachment)}` : ''}</span></summary><div class="muted small">${s.when ? `<b>When:</b> ${esc(s.when)}<br>` : ''}${s.effect ? `<b>Effect:</b> ${esc(s.effect)}` : ''}</div></details>`).join('')}
      ${coreWatch.length ? `<div class="small muted" data-gotcha="core" style="margin-top:4px">Core, every army: ${coreWatch.map(s => `${esc(s.name.charAt(0) + s.name.slice(1).toLowerCase())} ${s.cp}CP`).join(' · ')}</div>` : ''}` : '',
    inYourTurn.length ? `<div class="lab tiny muted" style="margin-top:8px">Their rules that work in your turn (${inYourTurn.length})</div>${inYourTurn.map(e =>
      `<details class="ability" data-gotcha="rule"><summary><b>${esc(e.name)}</b> <span class="muted tiny">${esc(entryUnits(e))}</span></summary><div class="muted small ruletext">${esc(e.raw ?? e.text ?? '')}</div></details>`).join('')}` : '',
    once.length ? `<div class="lab tiny muted" style="margin-top:8px">Once per battle: expect each once</div><div class="small" id="opp-once">${once.map(e => `<b>${esc(/[a-z]/.test(e.name) ? e.name : e.name.charAt(0) + e.name.slice(1).toLowerCase())}</b>`).join(' · ')}</div>` : '',
  ].filter(Boolean).join('');

  return `<div class="card" id="opp-sheet">
      <div class="title">${esc(theirs.faction)}: what to watch for</div>
      <div class="muted small">${esc(ai.detachments.join(', ') || 'No detachment found')} · ${theirs.units.length} units${pts ? ` · ${pts} pts` : ''} · against your ${esc(mine.faction)} (army ${me})</div>
      ${ai.armyRules.length ? `<details class="more" id="opp-army-rule"><summary>Army rule${ai.armyRules.length > 1 ? 's' : ''}: ${esc(ai.armyRules.map(r => r.name).join(', '))}</summary>${ai.armyRules.map(r =>
        `<div class="ability"><b>${esc(r.name)}</b><div class="muted ruletext">${esc(r.text)}</div></div>`).join('')}</details>` : ''}
      ${ai.detachmentRules.length ? `<details class="more"><summary>Detachment rule${ai.detachmentRules.length > 1 ? 's' : ''}: ${esc(ai.detachmentRules.map(r => r.name).join(', '))}</summary>${ai.detachmentRules.map(r =>
        `<div class="ability"><b>${esc(r.name)}</b><div class="muted">${esc(r.text)}</div></div>`).join('')}</details>` : ''}
    </div>
    <div class="lay2 brief"><div class="col">
      ${table ? '' : `<section class="section">${sec('threats', '⚠ Their biggest threats', `${d.pairs ? threats : waiting}<div class="tiny muted">Share of your unit one attack removes (default rules, no stratagems), each of their units on the unit of yours it hurts most.</div>`)}</section>`}
      <section class="section">${sec('best', table ? '⭐ Their biggest units' : '⭐ Their best units', `${!table && !d.pairs ? waiting : best}<div class="tiny muted">${table ? 'By points.' : 'Ranked by what each takes off you plus how few of your units can take half of it off in one attack (default rules, no stratagems).'}</div>`)}</section>
    </div><div class="col">
      <section class="section">${sec('gotchas', '🎭 Gotchas', gotchas || '<p class="muted small">Nothing unusual found in their rules.</p>')}</section>
      <section class="section"><button class="btn ghost" data-action="intel-opp-phase" id="opp-to-phase">All their rules, phase by phase →</button></section>
    </div></div>`;
}

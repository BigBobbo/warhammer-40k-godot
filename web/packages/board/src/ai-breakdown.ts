// The K card's breakdown (AISuggestionBreakdownPanel.build_breakdown + AIReasoningGlossary): what the AI would do and
// why — the chosen action, the move-shaping notes, the UNIT-ORDER note, per decision record the pick, a "Mostly because"
// summary, flags (not top-scored, close call), "Why not <runner-up>?" with only the values that differed (▲ favoured the
// pick, ▼ the runner-up), every option as a bar with "% lower", per-option details on demand, the player-relevant context,
// the AI's notes and the developer details. Two parallel outputs, as Godot's _Out: HTML for the card, plain text for
// asserts / Copy (Godot's breakdown_text / full_text). Every sort_custom is Godot's own (godotSortCustom: its introsort,
// including the order it leaves equal-score ties in).
import type { Dict } from './flows.ts';
import { CONTEXT_LABELS, TERMS } from './ai-glossary-data.ts';
import type { GlossaryTerm } from './ai-glossary-data.ts';
import { esc } from './svg.ts';
import { gdFormat, godotSortCustom } from '@w40k/engine/compat';

const BAR_CELLS = 12;
const MAX_WHY_ROWS = 4;
const MAX_SUMMARY_FACTS = 4;
const CLOSE_CALL_REL = 0.05;
const MIN_REL_DIFF = 0.05;
const HEX_GOLD = '#d49761';
const HEX_CYAN = '#9fe8ff';
const HEX_DIM = '#a8a294';
const HEX_FAINT = '#7d786c';
const HEX_GOOD = '#8fd18f';
const HEX_BAD = '#e98a7a';
const HEX_WARN = '#ffc070';
const HEX_LINK = '#7fc8e8';
const CMP_EPSILON = 0.00001;

const TERM_MAP = new Map<string, GlossaryTerm>(TERMS);
const MULT_WORDS: Array<[number, string]> = [[0.5, 'very poor'], [0.8, 'poor'], [1.2, 'neutral'], [1.4, 'good'], [Infinity, 'great']];

// ------------------------------------------------------------------ glossary (AIReasoningGlossary)

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const roundi = (x: number): number => Math.sign(x) * Math.round(Math.abs(x));
const isEqualApprox = (a: number, b: number): boolean => a === b || Math.abs(a - b) < Math.max(CMP_EPSILON * Math.abs(a), CMP_EPSILON);
const isZeroApprox = (a: number): boolean => Math.abs(a) < CMP_EPSILON;
/** GDScript `fmt % x` (Godot's String formatting: its rounding of exact halves too). */
const gf = (fmt: string, ...args: unknown[]): string => gdFormat(fmt, args);
const signed = (f: number, dp: number): string => gf(`%+.${dp}f`, f);

/** String.capitalize: snake_case / spaced words -> "Title Case". */
function capitalize(s: string): string {
  return s.replace(/_/g, ' ').split(' ').filter((w) => w !== '').map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
}

export function glossaryLabel(key: string): string {
  return TERM_MAP.get(key)?.label ?? capitalize(key);
}

export function glossaryHelp(key: string): string {
  return TERM_MAP.get(key)?.help ?? `No description yet (internal value '${key}').`;
}

/** Part of an additive ledger: printed as score points, or flagged `sum`; unlabelled keys count too. */
export function isAddend(key: string): boolean {
  const e = TERM_MAP.get(key) ?? {};
  return (e.fmt ?? 'pts') === 'pts' || e.sum === true;
}

const isHidden = (key: string): boolean => TERM_MAP.get(key)?.hidden === true;
const goodDirection = (key: string): string => TERM_MAP.get(key)?.good ?? '';

function multWord(f: number): string {
  for (const [lim, w] of MULT_WORDS) if (f < lim) return w;
  return 'great';
}

export function formatValue(key: string, v: unknown): string {
  const fmt = TERM_MAP.get(key)?.fmt ?? 'num';
  if (!isNum(v)) return String(v);
  const f = v;
  switch (fmt) {
    case 'pts':
      return signed(f, Math.abs(f) < 1 ? 2 : 1);
    case 'in':
      return gf('%.1f"', f);
    case 'wounds':
      return gf(Math.abs(f) < 10 ? '%.1f' : '%.0f', f);
    case 'pct':
      return `${roundi(f * 100)}%`;
    case 'mult':
      return gf('×%.2f (%s)', f, multWord(f));
    case 'turns':
      return `${roundi(f)}`;
    case 'vp':
      return gf('%.1f VP', f);
  }
  return gf(Math.abs(f) < 10 ? '%.2f' : '%.1f', f);
}

// ------------------------------------------------------------------ output (_Out)

class Out {
  html: string[] = [];
  text: string[] = [];
  line(h: string, t?: string): void {
    this.html.push(h);
    if (t !== undefined) this.text.push(t);
  }
  gap(): void {
    this.html.push('');
    this.text.push('');
  }
}

const span = (colour: string, s: string): string => `<span style="color:${colour}">${s}</span>`;
const link = (key: string, inner: string, cls = 'ai-link'): string => `<button class="${cls}" data-ui="ai-link" data-key="${esc(key)}">${inner}</button>`;
const hint = (key: string): string => `<abbr title="${esc(glossaryHelp(key))}">${esc(glossaryLabel(key))}</abbr>`;

function heading(o: Out, title: string, linkKey = '', linkText = ''): void {
  if (o.html.length > 0) o.gap();
  o.line(`<b>${span(HEX_GOLD, esc(title))}</b>${linkKey !== '' ? ` ${link(linkKey, span(HEX_LINK, esc(linkText)))}` : ''}`, `== ${title} ==`);
}

const bd = (c: unknown): Dict => (c && typeof c === 'object' && (c as Dict).score_breakdown && typeof (c as Dict).score_breakdown === 'object' ? (c as Dict).score_breakdown : {});
const scoreOf = (c: unknown): number => (c && typeof c === 'object' ? Number((c as Dict).score ?? 0) : 0);
const numericTerms = (b: Dict): Array<[string, number]> => Object.keys(b).filter((k) => isNum(b[k])).map((k) => [k, Number(b[k])]);
const fmtRaw = (v: unknown): string => (typeof v === 'number' && !Number.isInteger(v) ? gf('%.3f', v) : typeof v === 'object' ? JSON.stringify(v) : String(v));

function gapWords(chosen: number, other: number): string {
  if (isEqualApprox(chosen, other)) return 'the same';
  if (chosen > 0) {
    const pct = roundi(((chosen - other) / chosen) * 100);
    return pct > 0 ? `${pct}% lower` : `${-pct}% higher`;
  }
  const d = Math.abs(chosen - other);
  return gf(d < 1 ? '%.2f points %s' : '%.1f points %s', d, other < chosen ? 'lower' : 'higher');
}

function sharesNumericKey(a: Dict, b: Dict): boolean {
  return Object.keys(a).some((k) => k in b && isNum(a[k]));
}

// ------------------------------------------------------------------ the analysis (_analyse)

interface Analysis {
  cands: Dict[];
  chosen: number;
  runner: number;
  order: number[];
  ledger: boolean;
  sumOk: Map<number, boolean>;
  labels: string[];
}

function disambiguator(c: Dict, n: number): string {
  const bits: string[] = [];
  const tid = String(c.target_unit_id ?? '');
  if (tid !== '') {
    const parts = tid.split('_');
    const tail = parts.length > 1 ? parts[parts.length - 1] : '';
    bits.push(tail.length <= 2 && tail !== '' ? `squad ${tail}` : tid);
  }
  const b = bd(c);
  for (const wk of ['kill_threshold', 'target_hp']) {
    if (wk in b) {
      bits.push(`${formatValue('target_hp', b[wk])} W left`);
      break;
    }
  }
  if (bits.length === 0) bits.push(`#${n}`);
  return bits.join(', ');
}

function analyse(rec: Dict): Analysis {
  const cands = (Array.isArray(rec.candidates) ? rec.candidates : []) as Dict[];
  let chosen = Number(rec.chosen_index ?? -1);
  if (chosen < 0 || chosen >= cands.length) chosen = cands.length ? 0 : -1;
  const order = godotSortCustom(cands.map((_, i) => i), (a, b) => scoreOf(cands[a]) > scoreOf(cands[b]));
  let runner = -1;
  for (const i of order) {
    if (i !== chosen && cands[i].eligible !== false) {
      runner = i;
      break;
    }
  }
  const sumOk = new Map<number, boolean>();
  cands.forEach((c, i) => {
    let total = 0;
    let n = 0;
    const b = bd(c);
    for (const k of Object.keys(b)) {
      if (!isNum(b[k])) continue;
      if (isAddend(k)) {
        total += b[k];
        n++;
      }
    }
    sumOk.set(i, n >= 1 && Math.abs(total - scoreOf(c)) <= Math.max(0.01, Math.abs(scoreOf(c)) * 0.001));
  });
  const ledger = chosen >= 0 ? sumOk.get(chosen) === true : false;
  const seen = new Map<string, number>();
  for (const c of cands) {
    const d = String(c.description ?? c.key ?? 'option');
    seen.set(d, (seen.get(d) ?? 0) + 1);
  }
  const nth = new Map<string, number>();
  const labels = cands.map((c) => {
    let d = String(c.description ?? c.key ?? 'option');
    if ((seen.get(d) ?? 0) > 1) {
      nth.set(d, (nth.get(d) ?? 0) + 1);
      d += ` (${disambiguator(c, nth.get(d)!)})`;
    }
    return d;
  });
  return { cands, chosen, runner, order, ledger, sumOk, labels };
}

// ------------------------------------------------------------------ rows

function facts(b: Dict, descriptorsOnly: boolean): string {
  const parts: string[] = [];
  for (const [k] of TERMS) {
    if (!(k in b) || isHidden(k)) continue;
    const v = b[k];
    if (!isNum(v)) continue;
    if (descriptorsOnly && isAddend(k)) continue;
    if (isZeroApprox(v)) continue;
    parts.push(`${glossaryLabel(k)} ${formatValue(k, v)}`);
    if (parts.length >= MAX_SUMMARY_FACTS) break;
  }
  return parts.join(' · ');
}

function summary(b: Dict, ledger: boolean): string {
  const nums = numericTerms(b);
  if (nums.length === 0) return '';
  if (!ledger) return facts(b, false);
  const pos = godotSortCustom(nums.filter((t) => isAddend(t[0]) && t[1] > 0), (x, y) => x[1] > y[1]);
  const neg = godotSortCustom(nums.filter((t) => isAddend(t[0]) && t[1] < 0), (x, y) => x[1] < y[1]);
  const p = pos.slice(0, 3).map((t) => `${glossaryLabel(t[0])} ${formatValue(t[0], t[1])}`);
  const n = neg.slice(0, 2).map((t) => `${glossaryLabel(t[0])} ${formatValue(t[0], t[1])}`);
  let s = p.length ? `Mostly because of: ${p.join(', ')}.` : '';
  if (n.length) s += `${s !== '' ? ' ' : ''}Held back by: ${n.join(', ')}.`;
  const f = facts(b, true);
  if (f !== '') s += ` (${f})`;
  return s;
}

function whyRows(a: Dict, b: Dict, ledger: boolean): Array<[string, string]> {
  const diffs: Array<[string, number, number, number, number]> = [];
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  for (const k of keys) {
    if (isHidden(k)) continue;
    const av = k in a ? a[k] : 0;
    const bv = k in b ? b[k] : 0;
    if (!isNum(av) || !isNum(bv)) continue;
    const isPts = ledger && isAddend(k);
    if (!isPts && !(k in a && k in b)) continue;
    let favour = 0;
    let weight = 0;
    if (isPts) {
      const d = av - bv;
      if (Math.abs(d) < 0.005) continue;
      favour = d > 0 ? 1 : -1;
      weight = Math.abs(d) * 1000;
    } else {
      const rel = (av - bv) / Math.max(Math.abs(av), Math.abs(bv), 0.0001);
      if (Math.abs(rel) < MIN_REL_DIFF) continue;
      const g = goodDirection(k);
      if (g === 'high') favour = av > bv ? 1 : -1;
      else if (g === 'low') favour = av < bv ? 1 : -1;
      weight = Math.abs(rel);
    }
    diffs.push([k, av, bv, favour, weight]);
  }
  godotSortCustom(diffs, (x, y) => x[4] > y[4]);
  const rows: Array<[string, string]> = [];
  for (const d of diffs) {
    if (rows.length >= MAX_WHY_ROWS) break;
    const [k, av, bv, fav] = d;
    const sym = fav > 0 ? '▲' : fav < 0 ? '▼' : '•';
    const col = fav > 0 ? HEX_GOOD : fav < 0 ? HEX_BAD : HEX_DIM;
    const fa = formatValue(k, av);
    const fb = formatValue(k, bv);
    if (fa === fb) continue;
    const vals = `${fa} vs ${fb}`;
    rows.push([`&nbsp;&nbsp;${span(col, sym)} ${hint(k)}: ${esc(vals)}`, `  ${sym} ${glossaryLabel(k)}: ${vals}`]);
  }
  return rows;
}

function detailRows(b: Dict, ledger: boolean): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const parts: Array<[string, number]> = [];
  const fs: Array<[string, number]> = [];
  for (const t of numericTerms(b)) {
    if (isHidden(t[0])) continue;
    if (ledger && isAddend(t[0])) {
      if (!isZeroApprox(t[1])) parts.push(t);
    } else fs.push(t);
  }
  godotSortCustom(parts, (x, y) => Math.abs(x[1]) > Math.abs(y[1]));
  const maxAbs = Math.max(0, ...parts.map((t) => Math.abs(t[1])));
  if (parts.length) rows.push([`<span class="ind2">${span(HEX_DIM, 'Score made of:')}</span>`, '      Score made of:']);
  for (const t of parts) {
    const cells = Math.max(1, roundi((Math.abs(t[1]) / Math.max(maxAbs, 0.0001)) * 6));
    rows.push([`<span class="ind3">${span(t[1] >= 0 ? HEX_GOOD : HEX_BAD, '▮'.repeat(cells))} ${hint(t[0])}: ${esc(formatValue(t[0], t[1]))}</span>`, `        ${glossaryLabel(t[0])}: ${formatValue(t[0], t[1])}`]);
  }
  if (fs.length) {
    const lead = ledger ? 'Facts: ' : '';
    rows.push([`<span class="ind2">${span(HEX_DIM, lead)}${fs.map((t) => `${hint(t[0])} ${esc(formatValue(t[0], t[1]))}`).join(' · ')}</span>`, `      ${lead}${fs.map((t) => `${glossaryLabel(t[0])} ${formatValue(t[0], t[1])}`).join(' · ')}`]);
  }
  if (rows.length === 0) rows.push([`<span class="ind2">${span(HEX_FAINT, '(no values recorded for this option)')}</span>`, '      (no values)']);
  return rows;
}

function subRows(cand: Dict): Array<[string, string]> {
  const rows: Array<[string, string]> = [];
  const subs = cand.sub_breakdowns;
  if (!subs || typeof subs !== 'object') return rows;
  for (const sk of Object.keys(subs)) {
    const terms = subs[sk] as Dict;
    if (!terms || Object.keys(terms).length === 0) continue;
    const parts = godotSortCustom(numericTerms(terms), (x, y) => Math.abs(x[1]) > Math.abs(y[1]));
    const total = parts.reduce((a, t) => a + t[1], 0);
    rows.push([`<span class="ind2">${span(HEX_DIM, `${hint(sk)} ${gf('%.1f', total)} made of:`)}</span>`, `      ${glossaryLabel(sk)} ${gf('%.1f', total)} made of:`]);
    for (const t of parts) {
      if (Math.abs(t[1]) < 0.05) continue;
      rows.push([`<span class="ind3">${t[1] >= 0 ? span(HEX_GOOD, '+') : span(HEX_BAD, '−')} ${hint(t[0])}: ${esc(signed(t[1], 1))}</span>`, `        ${glossaryLabel(t[0])}: ${signed(t[1], 1)}`]);
    }
  }
  return rows;
}

// ------------------------------------------------------------------ sections

function ordinal(n: number): string {
  let suf = 'th';
  if (n % 100 < 11 || n % 100 > 13) suf = ({ 1: 'st', 2: 'nd', 3: 'rd' } as { [k: number]: string })[n % 10] ?? 'th';
  return `${n}${suf}`;
}

/** _render_move_order: which unit acts, why it goes first, and the queue (each a link to that unit's plan). */
function renderMoveOrder(o: Out, mo: Dict): void {
  const order = (Array.isArray(mo?.order) ? mo.order : []) as Dict[];
  if (order.length === 0) return;
  const acting = String(mo.acting_unit_id ?? '');
  const first = order[0];
  const more = order.length - 1;
  o.gap();
  if (acting === String(first.unit_id ?? '')) {
    let t = `${String(mo.first_label ?? 'Moving first')}: ${String(first.name ?? '')} — ${String(mo.first_reason ?? '')}.`;
    if (more > 0) t += ` ${more} more queued — click a unit below (or ◀ / ▶) to see its plan.`;
    o.line(`<span class="warn">${span(HEX_WARN, esc(t))}</span>`, t);
  } else {
    let pos = 0;
    let name = acting;
    order.forEach((e, i) => {
      if (String(e.unit_id ?? '') === acting) {
        pos = i + 1;
        name = String(e.name ?? acting);
      }
    });
    const t = `Showing ${name} — ${ordinal(pos)} in the order. Not what the AI does next: it would ${String(mo.verb ?? 'move')} ${String(first.name ?? '')} first (${String(mo.first_reason ?? '')}). This is what ${name} does once its turn comes.`;
    o.line(`<span class="warn">${span(HEX_WARN, esc(t))}</span> ${link(`unit:${String(first.unit_id ?? '')}`, "Back to the AI's next move")}`, t);
  }
  order.forEach((e, i) => {
    let what = String(e.action ?? 'move');
    if (String(e.target ?? '') !== '') what += ` ${String(e.target)}`;
    let tag = String(e.tag ?? '');
    if ('tag' in e) {
      /* the entry's own tag */
    } else if (e.engaged === true) tag = 'engaged';
    else if (Number(e.tier ?? 1) === 0) tag = 'just disembarked';
    else if (Number(e.tier ?? 1) === 2) tag = 'transport — moves last';
    else if (Number(e.behind_front_in ?? -1) > 0.05) tag = gf('%.1f" behind the front', Number(e.behind_front_in));
    else if (Number(e.behind_front_in ?? -1) >= 0) tag = 'front';
    const nm = String(e.name ?? '');
    const uid = String(e.unit_id ?? '');
    const isActing = uid === acting;
    const tail = ` — ${what}${tag !== '' ? ` · ${tag}` : ''}`;
    o.line(`<span class="order-row" data-unit="${esc(uid)}">${isActing ? span(HEX_GOOD, '▶') : '&nbsp;'} ${i + 1}. ${isActing ? `<b>${esc(nm)}</b>` : link(`unit:${uid}`, esc(nm))}${span(HEX_DIM, esc(tail))}</span>`, `${isActing ? '>' : ' '} ${i + 1}. ${nm}${tail}`);
  });
}

function renderRecord(o: Out, rec: Dict, a: Analysis, ri: number, nRecords: number, expanded: ReadonlySet<string>, everything: boolean): void {
  const { cands, chosen } = a;
  let runner = a.runner;
  let dtype = String(rec.decision_type ?? 'decision').replace(/_/g, ' ').toUpperCase();
  if (dtype === 'RULE BASED') dtype = 'RULE-BASED DECISION';
  const who = String(rec.unit_name ?? rec.unit_id ?? '');
  let title = dtype + (who !== '' ? ` · ${who}` : '');
  if (nRecords > 1) title = `${ri + 1}. ${title}`;
  heading(o, title);
  if (chosen < 0) {
    o.line(span(HEX_DIM, '(no options recorded)'), '(no options recorded)');
    return;
  }
  const cBd = bd(cands[chosen]);
  o.line(`${span(HEX_GOOD, '✔')} <b>${esc(a.labels[chosen])}</b>`, `Picked: ${a.labels[chosen]}`);
  if (String(rec.decision_type ?? '') === 'rule_based') {
    const rb = "This decision is made by a fixed order of checks, not by comparing scores — the AI's notes below are the checks it made. Other actions it could have taken:";
    o.line(span(HEX_DIM, esc(rb)), rb);
    cands.forEach((_, i) => {
      if (i !== chosen) o.line(`&nbsp;&nbsp;${span(HEX_DIM, '•')} ${esc(a.labels[i])}`, `  - ${a.labels[i]}`);
    });
    return;
  }
  const sm = summary(cBd, a.ledger);
  if (sm !== '') o.line(span(HEX_DIM, esc(sm)), sm);
  const top = a.order[0];
  if (top !== chosen && scoreOf(cands[top]) > scoreOf(cands[chosen])) {
    let f = `The AI picked this even though "${a.labels[top]}" scored higher — a plan, a rule or a separate scoring step chose it.`;
    const ov = String(rec.context?.override_reason ?? '');
    if (ov !== '') f = `The AI picked this even though "${a.labels[top]}" scored higher: ${ov}.`;
    o.line(span(HEX_WARN, esc(`⚠ ${f}`)), `! ${f}`);
  }
  if (runner >= 0) {
    const cs = scoreOf(cands[chosen]);
    const rs = scoreOf(cands[runner]);
    if (Math.abs(cs - rs) <= Math.abs(cs) * CLOSE_CALL_REL) {
      const f2 = `Close call: "${a.labels[runner]}" scored almost the same — a small change in the AI's weighting would flip this.`;
      o.line(span(HEX_WARN, esc(`⚖ ${f2}`)), `~ ${f2}`);
    }
  }
  if (String(rec.decision_type ?? '') === 'window_rule') {
    const fr = "A free rule or ability choice: the AI takes it whenever its codex rule handler picks it, before weighing any paid stratagem. The reason above is the handler's own.";
    o.line(span(HEX_DIM, esc(fr)), fr);
    runner = -1;
  }
  if (runner >= 0) {
    o.gap();
    const gw = gapWords(scoreOf(cands[chosen]), scoreOf(cands[runner]));
    o.line(`<b>Why not "${esc(a.labels[runner])}"?</b> ${span(HEX_DIM, `It scored ${esc(gw)}.`)}`, `Why not "${a.labels[runner]}"? It scored ${gw}.`);
    const rows = whyRows(cBd, bd(cands[runner]), a.ledger);
    if (rows.length === 0) {
      let none = 'Nothing the AI recorded differs between the two — the gap comes from something it does not report yet.';
      if (isEqualApprox(scoreOf(cands[chosen]), scoreOf(cands[runner]))) none = 'Exact tie — the AI kept the first option it evaluated. Nothing it scores tells these apart.';
      else if (!sharesNumericKey(cBd, bd(cands[runner]))) none = 'These two are measured differently, so there is nothing to line up — compare their details below.';
      o.line(`&nbsp;&nbsp;${span(HEX_WARN, esc(none))}`, `  ${none}`);
    }
    for (const r of rows) o.line(r[0], r[1]);
  } else if (cands.length === 1) o.line(span(HEX_DIM, 'This was the only option it considered.'), 'Only option considered.');
  else {
    const ro = 'Every other option was ruled out before scores were compared (see the reasons below).';
    o.line(span(HEX_DIM, esc(ro)), ro);
  }
  const ctx = (rec.context ?? {}) as Dict;
  const considered = Number(ctx.options_considered ?? ctx.alternatives_considered ?? cands.length);
  o.gap();
  const more = considered <= cands.length ? '' : ` (top ${cands.length} of ${considered} shown)`;
  o.line(`<b>All options</b>${span(HEX_DIM, `${esc(more)} — bar = how much the AI liked it`)}`, `All options${more}:`);
  let maxS = -Infinity;
  let lo = 0;
  for (const c of cands) {
    maxS = Math.max(maxS, scoreOf(c));
    lo = Math.min(lo, scoreOf(c));
  }
  const cs2 = scoreOf(cands[chosen]);
  for (const i of a.order) {
    const s = scoreOf(cands[i]);
    const frac = maxS > lo ? Math.min(1, Math.max(0, (s - lo) / (maxS - lo))) : 1;
    const cells = roundi(frac * BAR_CELLS);
    const isC = i === chosen;
    const bar = `${span(isC ? HEX_GOOD : HEX_GOLD, '█'.repeat(cells))}${span('#3a352c', '█'.repeat(BAR_CELLS - cells))}`;
    const rel = isC ? 'picked' : gapWords(cs2, s);
    const key = `opt:${ri}:${i}`;
    const open = everything || expanded.has(key);
    const name = `<span class="ai-opt">${isC ? `<b>${esc(a.labels[i])}</b>` : esc(a.labels[i])}</span>`;
    o.line(`<span class="opt-row" data-ai-opt="${ri}:${i}">${bar} ${name} ${span(HEX_DIM, esc(rel))} ${link(key, span(HEX_LINK, open ? '▾ hide' : '▸ details'))}</span>`, `  ${isC ? '*' : '-'} ${a.labels[i]} — ${rel}`);
    if (open) {
      for (const r of detailRows(bd(cands[i]), a.ledger)) o.line(r[0], r[1]);
      for (const r of subRows(cands[i])) o.line(r[0], r[1]);
    }
  }
  const bits: string[] = [];
  for (const [k, lab] of CONTEXT_LABELS) if (k in ctx && String(ctx[k]) !== '') bits.push(`${lab}: ${String(ctx[k]).replace(/_/g, ' ')}`);
  if (bits.length) o.line(span(HEX_FAINT, esc(bits.join(' · '))), bits.join(' · '));
}

function renderDev(o: Out, records: Dict[], analyses: Analysis[]): void {
  const unlabelled = new Set<string>();
  records.forEach((rec, ri) => {
    const a = analyses[ri];
    o.line(span(HEX_GOLD, `<b>${esc(String(rec.decision_type ?? '?'))}</b> (${esc(String(rec.unit_id ?? ''))})`), `[${String(rec.decision_type ?? '?')}] ${String(rec.unit_id ?? '')}`);
    o.line(span(HEX_DIM, `Values read as: ${a.ledger ? 'additive score terms (they sum to the score)' : 'factors (they do not sum to the score)'}`), `  read as: ${a.ledger ? 'ledger' : 'factors'}`);
    for (const i of a.order) {
      const c = a.cands[i];
      const b = bd(c);
      // score terms are computed floats in Godot (_fmt_raw: "%.3f" even when whole); context / tuning values keep their ints
      const raw = Object.keys(b).map((k) => {
        if (!TERM_MAP.has(k)) unlabelled.add(k);
        return `${k}=${typeof b[k] === 'number' ? gf('%.3f', Number(b[k])) : fmtRaw(b[k])}`;
      });
      if (raw.length === 0) raw.push(String(c.description ?? ''));
      const chk = a.ledger && a.sumOk.get(i) !== true ? '  ✗ terms do not sum to score' : '';
      const line = `  ${i === a.chosen ? '*' : '-'} score=${gf('%.3f', scoreOf(c))}${chk}  ${raw.join(', ')}`;
      o.line(span(HEX_FAINT, esc(line)), line);
    }
    const ctx = (rec.context ?? {}) as Dict;
    const cb = Object.keys(ctx).map((k) => `${k}=${fmtRaw(ctx[k])}`);
    if (cb.length) {
      const l2 = `  context: ${cb.join(', ')}`;
      o.line(span(HEX_FAINT, esc(l2)), l2);
    }
    const params = (rec.parameters_used ?? {}) as Dict;
    const pb = Object.keys(params).map((k) => `${k}=${fmtRaw(params[k])}`);
    if (pb.length) {
      const l3 = `  tuning settings read (AIDecisionMaker get_param): ${pb.join(', ')}`;
      o.line(span(HEX_FAINT, esc(l3)), l3);
    }
  });
  if (unlabelled.size) {
    const l4 = `Unlabelled values (add to AIReasoningGlossary.gd): ${[...unlabelled].join(', ')}`;
    o.line(span(HEX_WARN, esc(l4)), l4);
  }
}

export interface Breakdown {
  html: string;
  /** Godot's breakdown_text (what is on screen) — full_text when built with `everything`. */
  text: string;
  records: number;
  candidates: number;
  subtitle: string;
}

/**
 * AISuggestionBreakdownPanel.build_breakdown(decision, meta, expanded, everything): `expanded` holds the open sections
 * ("dev", "notes_closed", "opt:R:I"); `everything` opens all of them (Copy / full_text).
 */
export function buildBreakdown(decision: Dict, meta: Dict = {}, expanded: ReadonlySet<string> = new Set(), everything = false): Breakdown {
  const o = new Out();
  let subtitle = `Player ${String(meta.player ?? '?')} · ${String(meta.phase_name ?? '?')} phase · Round ${String(meta.round ?? '?')}`;
  if (String(meta.refreshed_after ?? '') !== '') subtitle += ` · updated after ${String(meta.refreshed_after)} acted`;
  const done = (records: number, candidates: number): Breakdown => ({ html: o.html.map((h) => `<div class="bd-line">${h || '&nbsp;'}</div>`).join(''), text: o.text.join('\n'), records, candidates, subtitle });
  heading(o, 'THE AI WOULD');
  if (!decision || Object.keys(decision).length === 0) {
    const why = String(meta.empty_reason ?? 'The AI could not find a recommended action here.');
    o.line(span(HEX_WARN, esc(why)), why);
    return done(0, 0);
  }
  const desc = String(decision._ai_description ?? decision.type ?? 'unknown');
  o.line(`<b class="would" style="font-size:1.1em">${span(HEX_CYAN, esc(desc))}</b>`, desc);
  const adj = (Array.isArray(decision._ai_move_adjustments) ? decision._ai_move_adjustments : []) as unknown[];
  if (adj.length) {
    o.line(span(HEX_WARN, "How this turn's move was shaped:"), "How this turn's move was shaped:");
    for (const x of adj) o.line(`&nbsp;&nbsp;${span(HEX_DIM, '↳')} ${esc(String(x))}`, `  -> ${String(x)}`);
  }
  renderMoveOrder(o, (decision._ai_unit_order ?? {}) as Dict);
  const records = (Array.isArray(decision._ai_decision_records) ? decision._ai_decision_records : []) as Dict[];
  const analyses = records.map(analyse);
  if (records.length === 0) {
    o.gap();
    const types = (Array.isArray(meta.available_types) ? meta.available_types : []) as string[];
    const nAvail = Number(meta.available_count ?? -1);
    if (nAvail === 1 || (types.length === 1 && nAvail <= 1)) {
      const only = `This was the only thing that could be done here (${types.length ? String(types[0]).replace(/_/g, ' ').toLowerCase() : 'one action'}) — there was nothing to weigh.`;
      o.line(span(HEX_DIM, esc(only)), only);
    } else {
      let gap = 'The AI did not record the other options it weighed for this decision, so only its final choice can be shown. (This decision type is not instrumented yet.)';
      if (nAvail > 1) gap += ` It had ${nAvail} possible actions (${types.join(', ').replace(/_/g, ' ').toLowerCase()}).`;
      o.line(span(HEX_WARN, esc(`⚠ ${gap}`)), `! ${gap}`);
    }
  }
  let total = 0;
  records.forEach((r, ri) => {
    renderRecord(o, r, analyses[ri], ri, records.length, expanded, everything);
    total += (Array.isArray(r.candidates) ? r.candidates : []).length;
  });
  const steps = (Array.isArray(decision._ai_thinking_steps) ? decision._ai_thinking_steps : []) as unknown[];
  if (steps.length) {
    const open = everything || !expanded.has('notes_closed');
    heading(o, "AI'S NOTES", 'notes_closed', open ? 'hide' : `show ${steps.length}`);
    if (open) for (const s of steps) {
      const st = String(s).trim();
      o.line(`${span(HEX_DIM, '•')} ${esc(st)}`, `- ${st}`);
    }
  }
  const devOpen = everything || expanded.has('dev');
  heading(o, 'DEVELOPER DETAILS', 'dev', devOpen ? 'hide' : 'show');
  if (!devOpen) o.line(span(HEX_FAINT, 'Raw values, tuning settings and unlabelled values.'));
  else renderDev(o, records, analyses);
  return done(records.length, total);
}

/** AISuggestionBoardOverlay.preview_candidate's data: the hovered option's target unit or board point. */
export function candidateOf(decision: Dict, ri: number, ci: number): { record: Dict; cand: Dict } | null {
  const rec = (Array.isArray(decision._ai_decision_records) ? decision._ai_decision_records : [])[ri] as Dict | undefined;
  const cand = rec && Array.isArray(rec.candidates) ? (rec.candidates[ci] as Dict | undefined) : undefined;
  return rec && cand ? { record: rec, cand } : null;
}

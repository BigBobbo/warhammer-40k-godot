// Arena, headless set-up: two list texts + a layout -> the units, the unit-vs-unit odds and the table the Board's
// turn cards work from (the same shapes boardview.nextTurnData builds in the browser), without a DOM.
// Used by tools/arena/run.mjs and the arena tests. Nothing here is shipped to the browser.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as A from '../../public/calc/adapter.mjs';
import { simulate } from '../../public/calc/engine.mjs';
import { resolveScenario, decisions } from '../../public/calc/choose.mjs';
import { LAYOUTS, DEPLOYMENTS, objectiveSides, coherentFormation } from '../../public/calc/board.mjs';

const other = (X) => (X === 'A' ? 'B' : 'A');
export const fixture = (name) => readFileSync(new URL(`../../tests/fixtures/${name}`, import.meta.url), 'utf8');

/** A list text -> the army as the calculator reads it, characters attached as the app suggests. */
export function loadArmy(text) {
  const army = A.importArmy(text);
  A.setAttachments(army, A.suggestAttachments(army));
  return army;
}

// ---- the default matchup of two units (app.js defaultScenarioFor, always-on rules only, both at full strength)
function scenario(atkArmy, defArmy, ac, dc, phase, manual = {}, atkMods = null) {
  const profile = A.defenderProfile(dc, defArmy);
  const onD = new Set(profile.rules.filter(r => r.auto).map(r => r.id));
  const defender = A.buildDefender(profile, onD, phase, manual, {});
  const summary = A.defenderSummary(profile);
  const base = A.attackerRows(ac, phase, summary, { shooting: 'normal', targetEngaged: !!defender?.mods?.engagedMV });
  if (!base.length) return null;
  const { rules } = A.attackerRules(ac, atkArmy);
  const ctx = { charged: false, stationary: !!atkMods?.stationary, halfRange: !!atkMods?.halfRange, targetKeywords: profile.keywords ?? [], attackerKeywords: ac.keywords,
    onObjective: false, doctrine: '', targetShocked: false, targetBelowHalf: false, selfBelowHalf: false, ingress: false, distance: null };
  const inPhase = rules.filter(r => r.phases.includes(phase));
  const on = new Set(inPhase.filter(r => A.attackerRuleOn(r, undefined, ctx)).map(r => r.id));
  const problem = A.choiceProblem(ac, base, {}, inPhase, on, phase, defender, summary);
  const rows = base.map(r => ({ ...r, count: r.blocked ? 0 : Math.min(r.max, r.count) }));
  if (!rows.some(r => r.usable !== false && r.max > 0)) return null;
  const attacker = A.buildAttacker(ac, rows, atkMods ?? {}, inPhase, on, phase);
  if (problem && decisions(problem).length) attacker.choice = { groups: problem.groups, rows: problem.rows, shooting: problem.shooting, target: problem.target };
  else if (!attacker.weapons.length) return null;
  return { phase, attackers: [attacker], defender, seed: 99 };
}

function odds(sc, trials) {
  const r = simulate({ ...resolveScenario(sc), trials });
  let v = 0;
  for (let i = 0; i < r.wounds.length; i++) v += r.wounds[i] * (i - r.meanWounds) ** 2;
  return { pWipe: r.pWipe, mu: r.meanWounds, sd: Math.sqrt(v), W: r.totalWounds, hist: Array.from(r.wounds, x => +x.toFixed(4)) };
}

/**
 * The unit-vs-unit odds of two armies, as missionview.ensurePairs builds them (keys `A:u3`), plus for the arena's
 * dice the whole distribution of the wounds removed: cell.sH / cell.fH (index = wounds, value = probability).
 */
export function pairTable(armies, { trials = 400, cache = null } = {}) {
  const sig = createHash('sha1').update(JSON.stringify(['v2', trials, ...['A', 'B'].map(X => [armies[X].roster, armies[X].attachments])])).digest('hex').slice(0, 16);
  const file = cache ? `${cache}/pair-${sig}.json` : null;
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const table = {};
  for (const X of ['A', 'B']) for (const a of armies[X].units) for (const d of armies[other(X)].units) {
    const cell = ((table[`${X}:${a.key}`] ??= {})[`${other(X)}:${d.key}`] = { shoot: 0, fight: 0, sMu: 0, sSd: 0, fMu: 0, fSd: 0, W: 0 });
    const run = (phase, manual, mods) => { try { const sc = scenario(armies[X], armies[other(X)], a, d, phase, manual, mods); return sc ? odds(sc, trials) : null; } catch (e) { return null; } };
    const s = run('shooting'), f = run('fight');
    if (s) { cell.shoot = s.pWipe; cell.sMu = s.mu; cell.sSd = s.sd; cell.W = s.W; cell.sH = s.hist; }
    if (f) { cell.fight = f.pWipe; cell.fMu = f.mu; cell.fSd = f.sd; cell.W = f.W; cell.fH = f.hist; }
    if (s) {
      const c = run('shooting', { cover: true });
      if (c) { cell.shootC = c.pWipe; cell.sMuC = c.mu; cell.sSdC = c.sd; }
      const rows = A.attackerRows(a, 'shooting', null);
      if (rows.some(r => r.kw?.heavy)) { const h = run('shooting', {}, { stationary: true }); if (h) cell.sMuH = h.mu; }
      if (rows.some(r => r.kw?.rapidFire || r.kw?.melta)) { const h = run('shooting', {}, { halfRange: true }); if (h) cell.sMuR = h.mu; }
    }
    if (!cell.W) { const profile = A.defenderProfile(d, armies[other(X)]); cell.W = (profile.groups ?? []).reduce((n, g) => n + (g.count ?? 0) * (g.W ?? 1), 0) || d.models; }
  }
  if (file) { mkdirSync(cache, { recursive: true }); writeFileSync(file, JSON.stringify(table)); }
  return table;
}

const kindsOf = (cu) => {
  let chars = 0, w10 = 0;
  for (const m of cu.members ?? []) {
    const n = m.ru?.model_count ?? 1, Wm = parseInt(m.dcUnit?.profiles?.[0]?.W, 10) || 1;
    if ((m.dcUnit?.keywords ?? []).some(k => /^CHARACTER$/i.test(k))) chars += n;
    if (Wm >= 10) w10 += n;
  }
  return { chars, w10, ss13: (cu.models ?? 0) >= 13 };
};

/** A combat unit as the turn cards see it (boardview unitOf), not placed yet: x, y are set by the deployment. */
export function tableUnit(X, cu, army) {
  const bu = A.boardUnit(cu, army);
  const models = coherentFormation(bu.members);
  const total = bu.members.reduce((a, m) => a + m.count, 0);
  const oc = bu.members.reduce((a, m) => a + (m.oc || 0) * m.count, 0);
  const wTot = cu.members.reduce((a, m) => a + (m.ru?.model_count ?? 1) * (parseInt(m.dcUnit?.profiles?.[0]?.W, 10) || 1), 0);
  return { key: `${X}:${cu.key}`, name: cu.name, x: 0, y: 0, models, move: bu.move, ranges: bu.ranges, assaultRanges: bu.assaultRanges ?? [], melee: bu.melee, oc, points: cu.points ?? 0,
    keywords: cu.keywords ?? [], lone: bu.flags?.loneOperative || 0, left: total, total, shocked: false, ld: bu.ld ?? null, bands: bu.bands ?? [], wFrac: 1, wTot,
    halfAt: bu.halfRangeWeapons?.length ? Math.min(...bu.halfRangeWeapons) / 2 : 0, flags: bu.flags ?? {}, deepStrike: !!bu.flags?.deepStrike, ...kindsOf(cu) };
}

/** The layout as the turn cards read it: geo (zones, territories, terrain) and the objectives with class, side and a label. */
export function tableGeo(layoutId, zoneA = 1) {
  const l = LAYOUTS.find(x => x.id === layoutId) ?? LAYOUTS[0], dep = DEPLOYMENTS[l.deployment];
  const pick = (list, X) => list?.find(z => z.player === (X === 'A' ? zoneA : 3 - zoneA))?.poly ?? null;
  const geo = { zones: { A: pick(dep.zones, 'A'), B: pick(dep.zones, 'B') }, territories: { A: pick(dep.territories, 'A'), B: pick(dep.territories, 'B') }, pieces: l.pieces, objectives: l.objectives };
  const sides = new Map(objectiveSides(l, dep, zoneA).map(o => [o.id, o]));
  const objs = l.objectives.map(o => { const sd = sides.get(o.id) ?? {}; return { ...o, cls: sd.cls, side: sd.side, label: sd.cls === 'home' ? `${sd.side} home` : sd.cls === 'central' ? 'Centre' : `${sd.side} side` }; });
  const seen = {};
  for (const o of objs) if (objs.filter(x => x.label.replace(/ \d+$/, '') === o.label).length > 1) o.label = `${o.label} ${(seen[o.label] = (seen[o.label] ?? 0) + 1)}`;
  return { layout: l, geo, objs };
}

export { LAYOUTS };

// Arena runner: policy P against policy Q over many games, on real lists and layouts, each scenario played twice
// with the armies swapped between the policies (so the stronger list cannot decide the result).
//   node tools/arena/run.mjs --p v2 --q v1 --pairs 100 [--matchups sw-cus,sw-ork] [--layouts 6] [--workers 4] [--seed 1] [--dump games.json] [--strats 0] [--fight11 0] [--rollfirst 0]
// (--strats 0: no Fire Overwatch / Heroic Intervention; --fight11 0: no overrun fights / consolidation; --rollfirst 0:
//  a charge declares its target before the roll - each the arena as it was before 1.181)
// Prints P's record, win rate with a 95% interval, and the mean VP margin (P minus Q) with its standard error.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { cpus } from 'node:os';
import * as L from './lib.mjs';
import { policy } from './policies.mjs';
import * as AR from '../../public/calc/arena.mjs';
import * as A from '../../public/calc/adapter.mjs';
import { mulberry32 } from '../../public/calc/forecast.mjs';

const CACHE = process.env.ARENA_CACHE ?? '/tmp/arena-cache';
const game = (f) => { const t = A.gameArmyToText(JSON.parse(readFileSync(new URL(`../../../40k/armies/${f}`, import.meta.url), 'utf8')), f); return typeof t === 'string' ? t : t.text; };
export const LISTS = {
  sw: () => L.fixture('gw-space-wolves-2000.txt'), cus: () => L.fixture('nr-custodes-1995.txt'),
  ork: () => game('orks_taktikal.json'), lions: () => game('custodes_lions.json'), wagons: () => game('battlewagons.json'),
};
const loaded = new Map();
export function matchup(id) {
  if (!loaded.has(id)) {
    const [a, b] = id.split('-');
    const armies = { A: L.loadArmy(LISTS[a]()), B: L.loadArmy(LISTS[b]()) };
    const pair = L.pairTable(armies, { cache: CACHE });
    const units = { A: armies.A.units.map(cu => L.tableUnit('A', cu, armies.A)), B: armies.B.units.map(cu => L.tableUnit('B', cu, armies.B)) };
    loaded.set(id, { armies, pair, units });
  }
  return loaded.get(id);
}
/** The scenario of pair number i: the matchup, the layout, the missions, who is set up where and who goes first. */
export function scenario(i, { matchups, layouts, seed }) {
  const rnd = mulberry32(seed * 7919 + i * 104729 + 13);
  const mu = matchups[i % matchups.length];
  const lay = L.LAYOUTS[Math.floor(rnd() * L.LAYOUTS.length) % (layouts || L.LAYOUTS.length)];
  const mission = { A: AR.ARENA_MISSIONS[Math.floor(rnd() * AR.ARENA_MISSIONS.length)], B: AR.ARENA_MISSIONS[Math.floor(rnd() * AR.ARENA_MISSIONS.length)] };
  return { i, mu, layout: lay.id, mission, first: rnd() < 0.5 ? 'A' : 'B', zoneA: rnd() < 0.5 ? 1 : 2, depSeed: Math.floor(rnd() * 1e9), dice: Math.floor(rnd() * 1e9) };
}
export function playPair(sc, P, Q, opts = {}) {
  const m = matchup(sc.mu), table = L.tableGeo(sc.layout, sc.zoneA);
  const out = [];
  for (const seat of ['A', 'B']) {                 // the army P plays
    const pol = seat === 'A' ? { A: P, B: Q } : { A: Q, B: P };
    const rnd = mulberry32(sc.depSeed);
    const dep = { A: (pol.A.deploy ?? AR.autoDeploy)(m.units.A, 'A', table, rnd, { pair: m.pair }), B: (pol.B.deploy ?? AR.autoDeploy)(m.units.B, 'B', table, rnd, { pair: m.pair }) };
    const g = AR.playGame({ ...dep, pair: m.pair, objs: table.objs, geo: table.geo, first: sc.first, mission: sc.mission }, pol, { seed: sc.dice, log: !!opts.log, strats: opts.strats ?? true, fight11: opts.fight11 ?? true, rollFirst: opts.rollFirst ?? true });
    const o = seat === 'A' ? 'B' : 'A';
    out.push({ seat, vpP: g.vp[seat], vpQ: g.vp[o], primP: g.prim[seat], primQ: g.prim[o], secP: g.sec[seat], secQ: g.sec[o], leftP: g.left[seat], leftQ: g.left[o], win: g.winner === seat ? 1 : g.winner == null ? 0.5 : 0, pFirst: sc.first === seat, ...(opts.log ? { game: g } : {}) });
  }
  return out;
}

if (!isMainThread) {
  const { ids, cfg } = workerData;
  const P = await policy(cfg.p), Q = await policy(cfg.q);
  for (const i of ids) {
    const sc = scenario(i, cfg);
    try { parentPort.postMessage({ i, sc, res: playPair(sc, P, Q, { strats: cfg.strats, fight11: cfg.fight11, rollFirst: cfg.rollFirst }) }); } catch (e) { parentPort.postMessage({ i, sc, err: String(e?.stack ?? e) }); }
  }
} else if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const cfg = { p: arg('p', 'v2'), q: arg('q', 'v1'), pairs: +arg('pairs', 40), matchups: arg('matchups', 'sw-cus').split(','), layouts: +arg('layouts', 0), seed: +arg('seed', 1), strats: arg('strats', '1') !== '0', fight11: arg('fight11', '1') !== '0', rollFirst: arg('rollfirst', '1') !== '0' };
  const nW = Math.min(+arg('workers', cpus().length), cfg.pairs);
  const t0 = Date.now();
  for (const m of cfg.matchups) matchup(m);          // the odds tables, once, before the workers start
  const rows = [];
  await Promise.all(Array.from({ length: nW }, (_, w) => new Promise((resolve, reject) => {
    const ids = []; for (let i = w; i < cfg.pairs; i += nW) ids.push(i);
    const wk = new Worker(new URL(import.meta.url), { workerData: { ids, cfg } });
    wk.on('message', (m) => { if (m.err) console.error(`pair ${m.i}: ${m.err}`); else rows.push(m); });
    wk.on('error', reject); wk.on('exit', resolve);
  })));
  const games = rows.flatMap(r => r.res.map(g => ({ ...g, mu: r.sc.mu })));
  const stat = (gs, label) => {
    const n = gs.length; if (!n) return;
    const w = gs.reduce((a, g) => a + g.win, 0), p = w / n, se = Math.sqrt(p * (1 - p) / n);
    const d = gs.map(g => g.vpP - g.vpQ), md = d.reduce((a, x) => a + x, 0) / n, sd = Math.sqrt(d.reduce((a, x) => a + (x - md) ** 2, 0) / Math.max(1, n - 1));
    const avg = (k) => (gs.reduce((a, g) => a + g[k], 0) / n).toFixed(1);
    console.log(`${label.padEnd(22)} n=${String(n).padStart(4)}  ${cfg.p} wins ${(p * 100).toFixed(1)}% ±${(1.96 * se * 100).toFixed(1)}  VP ${avg('vpP')}-${avg('vpQ')} (margin ${md >= 0 ? '+' : ''}${md.toFixed(1)} ±${(1.96 * sd / Math.sqrt(n)).toFixed(1)})  prim ${avg('primP')}-${avg('primQ')}  sec ${avg('secP')}-${avg('secQ')}  pts left ${avg('leftP')}-${avg('leftQ')}`);
  };
  console.log(`${cfg.p} vs ${cfg.q}: ${rows.length} scenarios x 2 seats, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  const dump = arg('dump', '');
  if (dump) (await import('node:fs')).writeFileSync(dump, JSON.stringify(rows.sort((a, b) => a.i - b.i).map(r => ({ i: r.i, mu: r.sc.mu, layout: r.sc.layout, mission: r.sc.mission, first: r.sc.first, res: r.res }))));
  stat(games, 'all');
  for (const m of cfg.matchups) { stat(games.filter(g => g.mu === m && g.seat === 'A'), `${m} as ${m.split('-')[0]}`); stat(games.filter(g => g.mu === m && g.seat === 'B'), `${m} as ${m.split('-')[1]}`); }
  stat(games.filter(g => g.pFirst), 'going first'); stat(games.filter(g => !g.pFirst), 'going second');
}

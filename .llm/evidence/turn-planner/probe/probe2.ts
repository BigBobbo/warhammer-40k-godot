// Probe: turn-level rollout policy improvement over the shipped AI. Scratch only.
import { readFileSync, appendFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { deserialize } from 'node:v8';
import { DeploymentZones, TerrainLayouts } from '@w40k/engine/data';
import { runPlayout } from '@w40k/sim';
import { engineGeneratedDir, nodeGameData } from '@w40k/sim/game-node';
import { createAiGameScenarioFrom } from '@w40k/sim/ai-game-core';
import { DRIVER } from '@w40k/sim/ai-game-browser';
import { aiDataFrom } from '@w40k/ai/data';
const { AI_PARAMS } = await import(new URL('../../../../web/packages/ai/src/params.defaults.ts', import.meta.url).pathname);
import { loadPlayerProfile, clearPlayerProfile } from '@w40k/ai/params';
const W = new URL('../../../../web/packages/', import.meta.url).pathname;
const { calcTableToState } = await import(W + 'whatif/src/calc-table.ts');
const { stampProfile } = await import(W + 'whatif/scripts/exit/roots.ts');
const gen = (f: string) => JSON.parse(readFileSync(engineGeneratedDir() + f, 'utf8'));
const deps = { zones: new DeploymentZones(gen('zones-deployment.json')), layouts: new TerrainLayouts(gen('terrain-layouts.json')) };
const arg = (n: string, d: string) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const rootName = arg('root', 'cus'), me = Number(arg('player', '1')), out = arg('out', 'out.jsonl');
const seeds = arg('seeds', '1').split(',').map(Number), sizes = arg('sizes', '4,8,16').split(',').map(Number);
let root: any = null;

let curMem: any = null, pending: any = null; // profile to load for the current turn
class D extends (DRIVER.AiDriver as any) { constructor(o: any) { super(o); curMem = o.mem; if (pending?.p) loadPlayerProfile(o.mem, me, { parameters: pending.p, rules: [] }); if (pending?.ov) o.mem.config.rolloutOverrides = structuredClone(pending.ov); } }
const sc = createAiGameScenarioFrom({ data: nodeGameData(), aiData: aiDataFrom(JSON.parse(readFileSync(W + 'ai/src/data/generated/ai-data.json', 'utf8'))), driver: { ...DRIVER, AiDriver: D as any }, stamp: null });

const P = AI_PARAMS as any; const mul = (names: string[], f: number) => Object.fromEntries(names.filter((n) => P[n]).map((n) => [n, P[n].default * f]));
const all = Object.keys(P);
const aggr = all.filter((n) => /^FACTION_AGGRESSION|^MELEE_AGGRESSION_(ENEMY_SEEK|CHARGE_RANGE)/.test(n));
const threat = all.filter((n) => /^THREAT_.*PENALTY/.test(n));
const obj = all.filter((n) => /^WEIGHT_(UNCONTROLLED|CONTESTED|ENEMY_WEAK|VP_PER_POINT|SCORING_URGENCY)/.test(n));
const strat = [...aggr, ...threat, ...obj, ...all.filter((n) => /^WEIGHT_(HOME_UNDEFENDED|ENEMY_STRONG|ALREADY_HELD|OC_EFF|FIRING_POSITION)|^STRATEGY_|^CHARGE_(RETALIATION|MELEE_DAMAGE|OBJECTIVE)/.test(n))];
let h = 1; const rnd = () => { h = (Math.imul(h ^ (h >>> 15), 2246822519) + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 13), 3266489917); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; };
const gauss = () => Math.sqrt(-2 * Math.log(rnd() + 1e-12)) * Math.cos(2 * Math.PI * rnd());
function candidates(seed: number, st: any) {
  h = seed | 0; for (let i = 0; i < 5; i++) rnd();
  const c: [string, any][] = [['default', null], ['attack', { p: { ...mul(aggr, 2.5), ...mul(threat, 0.3) } }], ['stage', { p: { ...mul(aggr, 0.3), ...mul(threat, 3) } }], ['control', { p: { ...mul(obj, 2), ...mul(aggr, 0.7) } }]];
  for (let i = 0; i < 2; i++) c.push(['randw' + i, { p: Object.fromEntries(strat.map((n) => [n, P[n].default * Math.exp(0.9 * gauss())])) }]);
  const mine = Object.entries<any>(st.units).filter(([, u]) => Number(u.owner) === me && u.models.some((m: any) => m.alive !== false && m.position)).map(([id]) => id);
  const objs = (st.board.objectives as any[]).map((o) => o.id); const pick = (a: any[]) => a[Math.floor(rnd() * a.length)];
  for (let i = 0; i < 10; i++) { const n = 1 + Math.floor(rnd() * 3); const ov: any[] = []; for (let k = 0; k < n; k++) { const unit = pick(mine); if (ov.some((o) => o.unit === unit)) continue; ov.push({ kind: 'move', player: me, unit, round: Number(st.meta.battle_round), objective: pick(objs), mode: pick(['move', 'move', 'advance', 'hold']) }); } c.push(['orders' + i, { ov }]); }
  return c;
}
const turnKey = (s: any) => `${s.meta.battle_round}|${s.meta.active_player}`;
class Cut extends Error {}
function play(state: any, prof: any, seed: number, start: boolean, cutAtMine: boolean) {
  pending = prof; const k0 = turnKey(state); let left = false, cap: any = null;
  const r = runPlayout(sc, state, null, seed, 0, undefined, { startPhase: start, onAction: (s: any) => {
    if (!left && turnKey(s) !== k0) { left = true; if (prof?.p && curMem) clearPlayerProfile(curMem, me); }
    if (cutAtMine && left && cap === null && Number(s.meta.active_player) === me && !s.meta.game_ended) { cap = structuredClone(s); throw new Cut(); }
  } });
  return { r, cap };
}
const margin = (vp: number[]) => (me === 1 ? vp[0] - vp[1] : vp[1] - vp[0]);
const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
let sims = 0, bad = 0;
function evalC(state: any, prof: any, base: number, n: number, start: boolean) { const o: number[] = []; for (let i = 0; i < n; i++) { const { r } = play(state, prof, base + i, start, false); sims++; if (r.stop !== 'game_end') bad++; o.push(margin(r.vp)); } return o; }

for (const seed of seeds) for (const arm of ['control', 'search']) {
  root = deserialize(readFileSync(`root_${rootName}_${9001 + seed % 8}.bin`));
  const t0 = Date.now(); let st: any = root, start = false; const log: any[] = []; sims = 0; bad = 0; let final: any = null, first = true;
  // reach my first turn
  if (Number(st.meta.active_player) !== me) { const { r, cap } = play(st, null, seed, false, true); if (!cap) { final = r; } else { st = cap; start = false; } }
  while (!final) {
    let prof: any = null, name = 'default', gain = 0;
    if (arm === 'search') {
      const base = 5_000_000 + seed * 10000 + Number(st.meta.battle_round) * 1000; const cs = candidates(base, st);
      const s1 = cs.map((c) => ({ c, v: evalC(st, c[1], base, sizes[0], start) })); const d1 = s1[0].v;
      const spread = s1.map((x) => +(mean(x.v) - mean(d1)).toFixed(1));
      let top = s1.slice(1).sort((a, b) => mean(b.v) - mean(a.v)).slice(0, 4); const d2 = [...d1, ...evalC(st, null, base + 100, sizes[1], start)];
      for (const t of top) t.v.push(...evalC(st, t.c[1], base + 100, sizes[1], start)); top.sort((a, b) => mean(b.v) - mean(a.v));
      const d3 = evalC(st, null, base + 300, sizes[2], start), v3 = evalC(st, top[0].c[1], base + 300, sizes[2], start); gain = mean(v3) - mean(d3);
      const dif = v3.map((x, i) => x - d3[i]); const sd = Math.sqrt(mean(dif.map((x) => (x - gain) ** 2)));
      if (gain > 0) { prof = top[0].c[1]; name = top[0].c[0]; }
      log.push({ round: st.meta.battle_round, pick: name, best: top[0].c[0], gain: +gain.toFixed(1), sdPaired: +sd.toFixed(1), sdDefault: +Math.sqrt(mean(d3.map((x) => (x - mean(d3)) ** 2))).toFixed(1), spread });
    }
    const { r, cap } = play(st, prof, seed, start, true); start = false;
    if (cap) st = cap; else final = r;
  }
  const row = { root: rootName, me, seed, arm, stop: final.stop, err: final.error?.slice(0, 150), round: final.round, vp: final.vp, margin: margin(final.vp), pointsLost: final.pointsLost, sims, bad, sec: (Date.now() - t0) / 1000, log };
  appendFileSync(out, JSON.stringify(row) + '\n'); console.log(JSON.stringify(row));
}

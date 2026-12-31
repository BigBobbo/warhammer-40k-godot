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

let twoProf: any = null; let curMem: any = null, pending: any = null; // profile to load for the current turn
class D extends (DRIVER.AiDriver as any) { constructor(o: any) { super(o); curMem = o.mem; if (pending?.p) loadPlayerProfile(o.mem, me, { parameters: pending.p, rules: [] }); if (twoProf) loadPlayerProfile(o.mem, 3 - me, { parameters: twoProf, rules: [] }); if (pending?.ov) o.mem.config.rolloutOverrides = structuredClone(pending.ov); } }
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


import { modelVisible11e } from '@w40k/engine/geometry';
import { terrainFeatures, geomModel } from '../../../../web/packages/engine/src/phases/setup/placement.ts';
import { victoryPoints } from '../../../../web/packages/sim/src/metrics.ts';
const alive = (u: any) => u.models.filter((m: any) => m.alive !== false);
const frac = (u: any) => alive(u).reduce((a: number, m: any) => a + Number(m.current_wounds ?? m.wounds ?? 1), 0) / u.models.reduce((a: number, m: any) => a + Number(m.wounds ?? 1), 0);
function feats(s: any) {
  const us = Object.values<any>(s.units); const pts = [0, 0], exp = [0, 0], obj = [0, 0]; const tf = terrainFeatures(s.board ? (s as any) : s) as any;
  for (const u of us) { const f = alive(u).length ? frac(u) : 0; const p = Number(u.meta.points ?? 0) * f; pts[u.owner - 1] += p; if (!f) continue;
    const t = alive(u).filter((m: any) => m.position); if (!t.length) continue; let seen = false;
    for (const e of us) { if (e.owner === u.owner || seen) continue; const rg = Math.max(0, ...(e.meta.weapons ?? []).filter((w: any) => /ranged/i.test(w.type)).map((w: any) => parseFloat(w.range) || 0)); if (!rg) continue;
      const reach = (rg + Number(e.meta.stats?.move ?? 6)) * 40; const es = alive(e).filter((m: any) => m.position);
      for (const a of [es[0], es[es.length - 1]]) { if (!a || seen) continue; for (const b of [t[0], t[t.length - 1]]) if (!seen && Math.hypot(a.position.x - b.position.x, a.position.y - b.position.y) <= reach && modelVisible11e(geomModel(a), geomModel(b), tf)) seen = true; } }
    if (seen) exp[u.owner - 1] += p; }
  for (const c of Object.values<any>(s.mission_manager?.objective_control_state ?? {})) if (c === 1 || c === 2) obj[c - 1]++;
  return { vp: [victoryPoints(s, 1), victoryPoints(s, 2)], pts, exp, obj };
}
const t0 = Date.now(); let gi = Number(arg('base', '0'));
while (Date.now() - t0 < 1000 * Number(arg('secs', '75'))) {
  gi++; root = deserialize(readFileSync(`root_${rootName}_${9001 + gi % 8}.bin`)); h = gi * 7919 | 0; for (let i = 0; i < 9; i++) rnd();
  const W1 = Object.fromEntries(strat.map((n) => [n, P[n].default * Math.exp(0.8 * gauss())])), W2 = Object.fromEntries(strat.map((n) => [n, P[n].default * Math.exp(0.8 * gauss())]));
  const ov: any[] = []; const objs = root.board.objectives.map((o: any) => o.id); for (const [id, u] of Object.entries<any>(root.units)) for (let r = 1; r <= 5; r++) if (rnd() < 0.15) ov.push({ kind: 'move', player: u.owner, unit: id, round: r, objective: objs[Math.floor(rnd() * objs.length)], mode: rnd() < 0.7 ? 'move' : 'hold' });
  pending = { ov, p: W1 }; twoProf = W2; const rows: any[] = []; let k = turnKey(root);
  const r = runPlayout(sc, root, null, 777000 + gi, 0, undefined, { startPhase: false, onAction: (s: any) => { const n = turnKey(s); if (n !== k && !s.meta.game_ended) { k = n; rows.push({ round: Number(s.meta.battle_round), next: Number(s.meta.active_player), ...feats(s) }); } } });
  if (r.stop === 'game_end') appendFileSync(out, JSON.stringify({ g: gi, root: rootName, final: r.vp, rows }) + '\n'); else console.log(r.stop, r.error?.slice(0, 120));
}
console.log('done', gi);

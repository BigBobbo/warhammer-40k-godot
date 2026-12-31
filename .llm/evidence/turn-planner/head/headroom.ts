// Is there a clearly better turn to find? Positions x plans x seeds, hidden decks reshuffled. Scratch only.
import { readFileSync, appendFileSync } from 'node:fs'; import { deserialize } from 'node:v8';
import { runPlayout } from '@w40k/sim'; import { nodeGameData } from '@w40k/sim/game-node'; import { createAiGameScenarioFrom } from '@w40k/sim/ai-game-core'; import { DRIVER } from '@w40k/sim/ai-game-browser'; import { aiDataFrom } from '@w40k/ai/data'; import { loadPlayerProfile, clearPlayerProfile } from '@w40k/ai/params';
const W = new URL('../../../../web/packages/', import.meta.url).pathname; const { AI_PARAMS } = await import(W + 'ai/src/params.defaults.ts') as any; const { victoryPoints } = await import(W + 'sim/src/metrics.ts');
const arg = (n: string, d: string) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const out = arg('out', 'h.jsonl'), pos = arg('pos', '1').split(',').map(Number), N = Number(arg('n', '24')), dbg = arg('dbg', '') !== '';
let me = 1, mem: any = null, pending: any = null; const log: string[] = [];
class D extends (DRIVER.AiDriver as any) { constructor(o: any) { super(o); mem = o.mem; if (pending?.p) loadPlayerProfile(o.mem, me, { parameters: pending.p, rules: [] }); if (pending?.ov) o.mem.config.rolloutOverrides = structuredClone(pending.ov); } }
const sc = createAiGameScenarioFrom({ data: nodeGameData(), aiData: aiDataFrom(JSON.parse(readFileSync(W + 'ai/src/data/generated/ai-data.json', 'utf8'))), driver: { ...DRIVER, AiDriver: D as any }, stamp: null });
let h = 1; const seedR = (s: number) => { h = Math.imul(s + 1, 2654435761) | 0; for (let i = 0; i < 6; i++) rnd(); };
const rnd = () => { h = (Math.imul(h ^ (h >>> 15), 2246822519) + 0x6d2b79f5) | 0; let t = Math.imul(h ^ (h >>> 13), 3266489917); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; };
const pick = (a: any[]) => a[Math.floor(rnd() * a.length)];
const P = AI_PARAMS as any, all = Object.keys(P); const mul = (re: RegExp, f: number) => Object.fromEntries(all.filter((n) => re.test(n)).map((n) => [n, P[n].default * f]));
const AG = /^FACTION_AGGRESSION|^MELEE_AGGRESSION_(ENEMY_SEEK|CHARGE_RANGE)/, TH = /^THREAT_.*PENALTY/, OB = /^WEIGHT_(UNCONTROLLED|CONTESTED|ENEMY_WEAK|VP_PER_POINT|SCORING_URGENCY)/;
const alive = (u: any) => u.models.filter((m: any) => m.alive !== false); const cen = (u: any) => { const a = alive(u).filter((m: any) => m.position); return a.length ? { x: a.reduce((s: number, m: any) => s + m.position.x, 0) / a.length, y: a.reduce((s: number, m: any) => s + m.position.y, 0) / a.length } : null; };
function plans(st: any) {
  const r = Number(st.meta.battle_round); const mine = Object.entries<any>(st.units).filter(([, u]) => u.owner === me && !u.attached_to && cen(u)), foe = Object.entries<any>(st.units).filter(([, u]) => u.owner !== me && !u.attached_to && cen(u)); const objs = st.board.objectives as any[];
  const c: [string, any][] = [['default', null], ['w_attack', { p: { ...mul(AG, 2.5), ...mul(TH, 0.3) } }], ['w_stage', { p: { ...mul(AG, 0.3), ...mul(TH, 3) } }]];
  const mv = (u: string, o: any) => ({ kind: 'move', player: me, unit: u, round: r, ...o });
  // family O: whole-army objective orders. each unit gets one of its 3 nearest objectives
  for (let i = 0; i < 6; i++) c.push(['obj' + i, { ov: mine.filter(() => rnd() < 0.6).map(([id, u]) => { const p = cen(u)!; const near = [...objs].sort((a, b) => Math.hypot(a.position.x - p.x, a.position.y - p.y) - Math.hypot(b.position.x - p.x, b.position.y - p.y)).slice(0, 3); return mv(id, { objective: pick(near).id, mode: pick(['move', 'move', 'advance', 'hold']) }); }) }]);
  // family P: whole-army positional orders. each chosen unit goes to a point within its move
  for (let i = 0; i < 6; i++) c.push(['pos' + i, { ov: mine.filter(() => rnd() < 0.6).map(([id, u]) => { const p = cen(u)!, m = Number(u.meta.stats?.move ?? 6) * 40, a = 2 * Math.PI * rnd(), d = m * Math.sqrt(rnd()); return mv(id, { objective: 'pt', pos: { x: Math.min(1720, Math.max(40, p.x + d * Math.cos(a))), y: Math.min(2360, Math.max(40, p.y + d * Math.sin(a))) }, mode: 'move' }); }) }]);
  // family F: army-wide focus on one enemy unit; family C: charge or do not
  if (foe.length) for (let i = 0; i < 2; i++) { const t = pick(foe)[0]; c.push(['focus' + i, { ov: mine.map(([id]) => ({ kind: 'shoot', player: me, unit: id, round: r, target: t })) }]); }
  c.push(['nocharge', { ov: mine.map(([id]) => ({ kind: 'charge', player: me, unit: id, round: r, targets: [] })) }]);
  return c;
}
const key = (s: any) => `${s.meta.battle_round}|${s.meta.active_player}`; class Cut extends Error {}
const mg = (vp: any) => (me === 1 ? vp[0] - vp[1] : vp[1] - vp[0]);
function snap(s: any) { const pts = [0, 0], obj = [0, 0]; for (const u of Object.values<any>(s.units)) pts[u.owner - 1] += Number(u.meta.points ?? 0) * alive(u).reduce((a: number, m: any) => a + Number(m.current_wounds ?? m.wounds ?? 1), 0) / u.models.reduce((a: number, m: any) => a + Number(m.wounds ?? 1), 0); for (const c of Object.values<any>(s.mission_manager?.objective_control_state ?? {})) if (c === 1 || c === 2) obj[c - 1]++; return [mg([victoryPoints(s, 1), victoryPoints(s, 2)]), Math.round(mg(pts)), mg(obj)]; }
// what no player can know: the order of the undrawn cards
function reshuffle(st: any, seed: number) { const s = structuredClone(st); seedR(seed ^ 0x55aa); for (const p of ['1', '2']) { const d = s.secondary_missions?.player_state?.[p]?.deck; if (Array.isArray(d)) for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; } } return s; }
function reach(id: number) { // a varied position: the shipped AI plays to a random turn start
  seedR(id * 31); const root = deserialize(readFileSync(`root_usr_${9001 + id % 8}.bin`)); me = 1 + (id >> 3) % 2; const wantR = 1 + (id % 4); let cap: any = null; pending = null;
  if (Number(root.meta.battle_round) === wantR && Number(root.meta.active_player) === me) return root; let k = key(root);
  runPlayout(sc, reshuffle(root, id), null, 31000 + id, 0, undefined, { startPhase: false, onAction: (s: any) => { const n = key(s); if (n !== k) { k = n; if (Number(s.meta.battle_round) === wantR && Number(s.meta.active_player) === me && !s.meta.game_ended) { cap = structuredClone(s); throw new Cut(); } } } }); return cap; }
for (const id of pos) { const st = reach(id); if (!st) { console.log(id, 'no position'); continue; } seedR(id * 977); const cs = plans(st); const t0 = Date.now(); const res: any = {}; const k0 = key(st), r0 = Number(st.meta.battle_round); let bad = 0;
  for (const [name, prof] of cs) { const rows: any[] = []; for (let i = 0; i < N; i++) { pending = prof; let k = k0, left = false; const snaps: any = {}; const sd = 900000 + id * 1000 + i; let ends = 0; const base = reshuffle(st, sd);
      const r = runPlayout(sc, base, null, sd, 0, undefined, { startPhase: false, onAction: (s: any) => { const n = key(s); if (n !== k) { k = n; ends++; if (!left) { left = true; if (prof?.p) clearPlayerProfile(mem, me); if (dbg && i === 0) for (const o of prof?.ov ?? []) if (o.pos) { const a = cen(st.units[o.unit])!, b = cen(s.units[o.unit]); if (b) console.log(name, o.unit, 'asked', (Math.hypot(o.pos.x - a.x, o.pos.y - a.y) / 40).toFixed(1), 'off by', (Math.hypot(o.pos.x - b.x, o.pos.y - b.y) / 40).toFixed(1)); } } if (ends <= 4 && !s.meta.game_ended) snaps[ends] = snap(s); } } });
      if (r.stop !== 'game_end') bad++; rows.push([mg(r.vp), snaps[1] ?? null, snaps[2] ?? null, snaps[4] ?? null, r.stop === 'game_end' ? 1 : 0]); } res[name] = rows; }
  appendFileSync(out, JSON.stringify({ id, me, round: r0, sec: (Date.now() - t0) / 1000, bad, res }) + '\n'); console.log(id, 'P' + me, 'r' + r0, cs.length, 'plans', bad, 'bad', ((Date.now() - t0) / 1000).toFixed(0) + 's', 'patched', (globalThis as any).__patched); }

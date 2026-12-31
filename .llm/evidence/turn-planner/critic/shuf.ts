// Rebuild each logged search game's turn states, re-measure the chosen option vs default with FRESH seeds.
import { sc, play, evalC, candidates, setMe, loadRoot, readFileSync, appendFileSync, arg, mean, margin } from './lib.ts';
import { existsSync } from 'node:fs';
const shuf = (st: any, seed: number) => { const s = structuredClone(st); let h = seed | 0; const rnd = () => { h = (Math.imul(h ^ (h >>> 15), 2246822519) + 0x6d2b79f5) | 0; const t = Math.imul(h ^ (h >>> 13), 3266489917); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; }; for (let i = 0; i < 6; i++) rnd(); for (const p of ['1', '2']) { const d = s.secondary_missions.player_state[p].deck; for (let i = d.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [d[i], d[j]] = [d[j], d[i]]; } } return s; };
const evalS = (st: any, prof: any, b: number, n: number) => { const o: number[] = []; for (let i = 0; i < n; i++) o.push(...evalC(shuf(st, b + i), prof, b + i, 1, false)); return o; };
const N = Number(arg('n', '12')), t0 = Date.now(), done = new Set(existsSync('shuf.jsonl') ? readFileSync('shuf.jsonl', 'utf8').trim().split('\n').map((l: string) => { const r = JSON.parse(l); return `${r.me}|${r.seed}|${r.round}`; }) : []);
const rows = ['s1', 's2', 's3', 's4'].flatMap((f) => readFileSync(`../probe/${f}.jsonl`, 'utf8').trim().split('\n').map((l: string) => JSON.parse(l))).filter((r: any) => r.arm === 'search');
outer: for (const g of rows) { if (g.log.every((t: any) => done.has(`${g.me}|${g.seed}|${t.round}`))) continue; setMe(g.me); let st: any = loadRoot(g.seed);
  if (Number(st.meta.active_player) !== g.me) st = play(st, null, g.seed, false, true).cap; let fin: any = null;
  for (const t of g.log) { if (Number(st.meta.battle_round) !== t.round) throw new Error('round mismatch');
    const base = 5_000_000 + g.seed * 10000 + t.round * 1000; const cs = candidates(base, st); const pick = t.pick === 'default' ? null : cs.find((c) => c[0] === t.pick)![1]; const best = cs.find((c) => c[0] === t.best)![1];
    const key = `${g.me}|${g.seed}|${t.round}`;
    if (!done.has(key)) { if (Date.now() - t0 > 100000) break outer; const trivial = (t.gain === 0 && t.sdPaired === 0) || t.pick === 'default'; const a = trivial ? [] : evalS(st, best, 70_000_000 + base, N), d = trivial ? [] : evalS(st, null, 70_000_000 + base, N);
      appendFileSync('shuf.jsonl', JSON.stringify({ me: g.me, seed: g.seed, round: t.round, pick: t.pick, best: t.best, claimed: t.gain, trivial, diff: a.map((x, i) => x - d[i]), a, d }) + '\n'); done.add(key); }
    const { r, cap } = play(st, pick, g.seed, false, true); if (cap) st = cap; else { fin = r; break; } }
  if (fin) console.log(g.me, g.seed, 'reproduced', margin(fin.vp) === g.margin, margin(fin.vp), g.margin); }
console.log('done rows', done.size, 'of', rows.reduce((a: number, g: any) => a + g.log.length, 0));

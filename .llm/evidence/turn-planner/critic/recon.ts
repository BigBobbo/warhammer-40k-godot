// Rebuild each logged search game's turn states, re-measure the chosen option vs default with FRESH seeds.
import { sc, play, evalC, candidates, setMe, loadRoot, readFileSync, appendFileSync, arg, mean, margin } from './lib.ts';
import { existsSync } from 'node:fs';
const N = Number(arg('n', '12')), t0 = Date.now(), done = new Set(existsSync('recon.jsonl') ? readFileSync('recon.jsonl', 'utf8').trim().split('\n').map((l: string) => { const r = JSON.parse(l); return `${r.me}|${r.seed}|${r.round}`; }) : []);
const rows = ['s1', 's2', 's3', 's4'].flatMap((f) => readFileSync(`../probe/${f}.jsonl`, 'utf8').trim().split('\n').map((l: string) => JSON.parse(l))).filter((r: any) => r.arm === 'search');
outer: for (const g of rows) { if (g.log.every((t: any) => done.has(`${g.me}|${g.seed}|${t.round}`))) continue; setMe(g.me); let st: any = loadRoot(g.seed);
  if (Number(st.meta.active_player) !== g.me) st = play(st, null, g.seed, false, true).cap; let fin: any = null;
  for (const t of g.log) { if (Number(st.meta.battle_round) !== t.round) throw new Error('round mismatch');
    const base = 5_000_000 + g.seed * 10000 + t.round * 1000; const cs = candidates(base, st); const pick = t.pick === 'default' ? null : cs.find((c) => c[0] === t.pick)![1]; const best = cs.find((c) => c[0] === t.best)![1];
    const key = `${g.me}|${g.seed}|${t.round}`;
    if (!done.has(key)) { if (Date.now() - t0 > 100000) break outer; const trivial = (t.gain === 0 && t.sdPaired === 0) || t.pick === 'default'; const a = trivial ? [] : evalC(st, best, 70_000_000 + base, N, false), d = trivial ? [] : evalC(st, null, 70_000_000 + base, N, false);
      appendFileSync('recon.jsonl', JSON.stringify({ me: g.me, seed: g.seed, round: t.round, pick: t.pick, best: t.best, claimed: t.gain, trivial, diff: a.map((x, i) => x - d[i]), a, d }) + '\n'); done.add(key); }
    const { r, cap } = play(st, pick, g.seed, false, true); if (cap) st = cap; else { fin = r; break; } }
  if (fin) console.log(g.me, g.seed, 'reproduced', margin(fin.vp) === g.margin, margin(fin.vp), g.margin); }
console.log('done rows', done.size, 'of', rows.reduce((a: number, g: any) => a + g.log.length, 0));

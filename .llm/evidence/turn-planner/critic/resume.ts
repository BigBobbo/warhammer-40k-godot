import { sc, play, evalC, turnKey, setMe, loadRoot, runPlayout } from './lib.ts';
let same = 0, tot = 0, t0 = Date.now(); const secs: number[] = [];
for (let seed = 101; seed <= 106; seed++) { const root = loadRoot(seed);
  play(root, null, seed, false, false);
  const a: any = runPlayout(sc, root, null, seed, 0, undefined, { hash: true });
  for (const me of [1, 2]) { setMe(me); let st: any = root, final: any = null, cuts = 0;
    while (!final) { const { r, cap } = play(st, null, seed, false, true); if (cap) { st = cap; cuts++; } else final = r; }
    const b: any = runPlayout(sc, st, null, seed, 0, undefined, { hash: true });
    tot++; const ok = a.hash === b.hash; if (ok) same++; console.log(seed, me, 'cuts', cuts, a.vp.join('-'), final.vp.join('-'), ok ? 'IDENTICAL final hash' : 'DIFF', a.stop, b.stop); } }
console.log('identical', same, '/', tot, 'sec', (Date.now() - t0) / 1000);
// leak: default evaluated before and after perturbed candidates
import { candidates } from './lib.ts';
setMe(1); let st: any = loadRoot(3); if (st.meta.active_player !== 1) st = play(st, null, 3, false, true).cap;
const d1 = evalC(st, null, 9000000, 4, false); for (const c of candidates(77, st)) evalC(st, c[1], 9000000, 1, false); const d2 = evalC(st, null, 9000000, 4, false); console.log('leak check', d1.join(), '|', d2.join());

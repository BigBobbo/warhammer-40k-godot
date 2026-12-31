import { DRIVER } from '@w40k/sim/ai-game-browser';
import { sc, play, turnKey, setMe, loadRoot, runPlayout, appendFileSync, arg } from './lib.ts';
let hold: any = null; const orig = (DRIVER.AiDriver as any).prototype.runGame; (DRIVER.AiDriver as any).prototype.runGame = function (...a: any[]) { hold = this.o.mem; return orig.apply(this, a); };
setMe(1); const t0 = Date.now(); let sameArch = 0, sameCut = 0, n = 0; const d: number[] = [], U: number[] = [];
for (let seed = Number(arg('from', '200')); Date.now() - t0 < 105000; seed++) { const root = loadRoot(seed);
  const u: any = runPlayout(sc, root, null, seed, 0, undefined, {});
  let k = turnKey(root); const c: any = runPlayout(sc, root, null, seed, 0, undefined, { onAction: (s: any) => { const q = turnKey(s); if (q !== k) { k = q; if (Number(s.meta.active_player) === 1) { hold.persist.armyArchetypeCache.clear(); hold.persist.armyArchetypeDetected = false; } } } });
  let st: any = root, fin: any = null; while (!fin) { const { r, cap } = play(st, null, seed, false, true); if (cap) st = cap; else fin = r; }
  n++; const m = (v: number[]) => v[0] - v[1]; d.push(m(fin.vp) - m(u.vp)); U.push(m(u.vp)); if (u.vp.join() === fin.vp.join()) sameCut++; if (c.vp.join() === fin.vp.join()) sameArch++;
  appendFileSync('bias.jsonl', JSON.stringify({ seed, u: u.vp, cut: fin.vp, arch: c.vp }) + '\n'); }
const mean = d.reduce((a, b) => a + b, 0) / n, sd = Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
console.log({ n, sameCut, sameArchResetOnly: sameArch, meanCutMinusUncut: mean, se: sd / Math.sqrt(n), sd });
